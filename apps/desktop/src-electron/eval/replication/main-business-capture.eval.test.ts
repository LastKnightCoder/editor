// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  canonicalJson,
  compileReplicationProfile,
  replicaMetadataPolicies,
} from "@tau/db-schema/replication";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { nativeResourcePort, nativeCaptureTail } from "./native-resource-port";
import { WasmReplicaRuntime } from "@tau/database-replication/wasm";
import { calendarRecordPolicies } from "./calendar-records-fixture";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import {
  CapturedSourcePlanner,
  type CapturedSourceAccess,
} from "@tau/database-replication/captured-source";
import { ReplicaStore } from "@tau/database-replication/store";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { calendarRecordProjection } from "@tau/database-replication/main/calendar-record-projection";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";

const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
type Business = {
  kind: string;
  request?: Record<string, unknown>;
  method?: string;
  sql?: string;
  id?: string;
};
type Item = {
  id: string;
  revision: string;
  listId?: string;
  parentId?: string | null;
  completed?: boolean;
  [key: string]: unknown;
};

it.runIf(process.env.TAU_MAIN_BUSINESS_CAPTURE === "1")(
  "真实资料副本经主库门面和生产业务处理器混合提交，捕获故障及进程退出后逐批物理回放仍保全全部事实",
  async () => {
    const material = JSON.parse(
      readFileSync(
        resolve("../../output/replica-business/mobile-resource-input-latest.json"),
        "utf8"
      )
    ) as { directory: string };
    const sourceFile = join(material.directory, "main.db"),
      sourceHash = hash(readFileSync(sourceFile));
    const directory = resolve("../../output/replica-business/main-business-capture", randomUUID());
    mkdirSync(directory, { recursive: true });
    const source = new Database(sourceFile, { readonly: true, fileMustExist: true }),
      file = join(directory, "main.db");
    await source.backup(file);
    source.close();
    const db = new Database(file);
    ensureMainSchema(db);
    db.pragma("foreign_keys=ON");
    const tables = (
      db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'replica_%' ORDER BY name"
        )
        .all() as { name: string }[]
    )
      .map(row => row.name)
      .filter(name => {
        if (["data_change_log", "data_change_state"].includes(name)) return false;
        const keys = (
          db.prepare(`PRAGMA table_info("${name}")`).all() as {
            pk: number;
            notnull: number;
            type: string;
          }[]
        ).filter(column => column.pk);
        return (
          keys.length &&
          keys.every(
            column =>
              column.notnull || (keys.length === 1 && column.type.toUpperCase() === "INTEGER")
          )
        );
      });
    expect(tables.length).toBeGreaterThan(0);
    const policies = calendarRecordPolicies(db);
    const profile = await compileReplicationProfile(
      readReplicationCatalog(db),
      { ...policies, ...replicaMetadataPolicies },
      async value => hash(value)
    );
    const configuration = {
      sourceId: "library",
      generation: "generation",
      epoch: "business-capture",
      actor: "native-business",
      profileHash: profile.hash,
      tables,
    };
    const digest = (connection: Database.Database, names = tables) =>
      names.map(table => {
        const rows = connection
          .prepare(`SELECT * FROM "${table}"`)
          .safeIntegers(true)
          .iterate() as Iterable<Record<string, unknown>>;
        return {
          table,
          rows: [...rows]
            .map(row =>
              hash(
                canonicalJson(
                  Object.entries(row).map(([field, value]) =>
                    value instanceof Uint8Array
                      ? [field, "blob", value.length, hash(value)]
                      : [field, typeof value, typeof value === "bigint" ? String(value) : value]
                  )
                )
              )
            )
            .sort(),
        };
      });
    const originalBodies = digest(db, [
      "contents",
      "content_documents",
      "content_document_states",
      "content_history_versions",
      "content_history_resources",
      "resource_blobs",
    ]);
    const activeFile = file;
    const open = () =>
      nativeResourcePort(directory, join(directory, "native.log"), {
        test: "database::capture::tests::native_capture_ports",
        environment: { TAU_NATIVE_CAPTURE_DB: activeFile },
        marker: "TAU_NATIVE_CAPTURE_REPLY:",
      });
    let port = open(),
      replay: Database.Database | undefined;
    let batches = 0,
      bytes = 0,
      actions = 0,
      faults = 0,
      crashes = 0,
      reopens = 0,
      duplicates = 0,
      staleRejected = 0,
      last = 0;
    const observed: { id: number; transaction: string; hash: string; bytes: number }[] = [];
    const currentCount = () =>
      Number(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get());
    try {
      await port.request({ action: "configure", configuration });
      const baseline = await ReplicaStore.open(
        new ReplicaDriver({}, file),
        { source: "library", epoch: configuration.epoch, actor: configuration.actor },
        policies,
        undefined,
        undefined,
        desktopReplicaCodecs
      );
      const checkpoint = baseline.checkpoint();
      baseline.close();
      await db.backup(join(directory, "baseline.db"));
      await db.backup(join(directory, "replay.db"));
      replay = new Database(join(directory, "replay.db"));
      const replayDb = replay;
      const driver = new ReplicaDriver({}, replayDb);
      const advance = () => {
        const headers = db
          .prepare(
            "SELECT id,transaction_id,payload_hash,byte_length FROM replica_capture_batches WHERE id>? ORDER BY id"
          )
          .all(last) as {
          id: number;
          transaction_id: string;
          payload_hash: string;
          byte_length: number;
        }[];
        for (const header of headers) {
          const parts = db
            .prepare(
              "SELECT part,bytes,sha256 FROM replica_capture_parts WHERE batch_id=? ORDER BY part"
            )
            .all(header.id) as { part: number; bytes: Buffer; sha256: string }[];
          for (const [part, row] of parts.entries()) {
            expect(row.part).toBe(part);
            expect(hash(row.bytes)).toBe(row.sha256);
          }
          const raw = Buffer.concat(parts.map(row => row.bytes));
          expect(hash(raw)).toBe(header.payload_hash);
          expect(raw.length).toBe(header.byte_length);
          replayDb.transaction(() =>
            driver.runVerified(driver.inspect(raw), tables, () => driver.applyCaptured(raw))
          )();
          observed.push({
            id: header.id,
            transaction: header.transaction_id,
            hash: header.payload_hash,
            bytes: raw.length,
          });
          last = header.id;
          batches++;
          bytes += raw.length;
        }
        expect(digest(replayDb)).toEqual(digest(db));
      };
      const call = async <T>(input: Business, control = true): Promise<T> => {
        const before = currentCount();
        if (control && actions % 13 === 0) {
          const facts = digest(db),
            notifications = db.prepare("SELECT count(*) FROM data_change_log").pluck().get();
          await port.request({ action: "fail" });
          await expect(port.request({ action: "business", ...input })).rejects.toThrow(
            "native capture fault"
          );
          expect(digest(db)).toEqual(facts);
          expect(currentCount()).toBe(before);
          expect(db.prepare("SELECT count(*) FROM data_change_log").pluck().get()).toBe(
            notifications
          );
          await port.request({ action: "resume" });
          faults++;
        }
        const result = await port.request<T>({ action: "business", ...input });
        actions++;
        advance();
        return result;
      };
      const groupA = await call<Item>({
        kind: "directory",
        request: {
          entity: "todo-list",
          action: "create",
          requestId: "group-A",
          input: { title: "捕获业务 A" },
        },
      });
      const groupB = await call<Item>({
        kind: "directory",
        request: {
          entity: "todo-list",
          action: "create",
          requestId: "group-B",
          input: { title: "捕获业务 B" },
        },
      });
      const calendar = await call<Item>({
        kind: "directory",
        request: {
          entity: "calendar",
          action: "create",
          requestId: "calendar",
          input: { title: "捕获日程" },
        },
      });
      const deck = await call<{ id: number }>({
        kind: "flashcard",
        method: "createDeck",
        request: { name: "捕获闪卡" },
      });
      const tasks: string[] = [],
        events: string[] = [];
      for (let round = 0; round < 16; round++) {
        const create = {
          kind: "todo",
          request: {
            action: "create",
            requestId: `parent-${round}`,
            input: {
              title: `父任务 ${round}`,
              listId: groupA.id,
              priority: "high",
              tags: ["原生", `轮次${round}`],
            },
          },
        };
        const pending = currentCount();
        if (round === 3 || round === 9) {
          const before = digest(db);
          if (round === 3) await port.request({ action: "armCrash" });
          await expect(
            port.request({ action: "business", ...create, crashAfter: round === 9 })
          ).rejects.toThrow("exited 93");
          await port.close().catch(() => undefined);
          crashes++;
          port = open();
          expect(currentCount()).toBe(pending + (round === 9 ? 1 : 0));
          if (round === 3) expect(digest(db)).toEqual(before);
          else advance();
        }
        let parent = await call<Item>(create, round !== 9);
        if (round % 4 === 0 || round === 9) {
          const before = currentCount();
          await call(create, false);
          expect(currentCount()).toBe(before);
          duplicates++;
        }
        let child = await call<Item>({
          kind: "todo",
          request: {
            action: "create",
            requestId: `child-${round}`,
            input: { title: `子任务 ${round}`, listId: groupA.id, parentId: parent.id },
          },
        });
        parent = await port.request<Item>({ action: "business", kind: "readTodo", id: parent.id });
        const old = parent.revision;
        parent = await call<Item>({
          kind: "todo",
          request: {
            action: "update",
            id: parent.id,
            expectedRevision: parent.revision,
            patch: { listId: groupB.id, tags: ["移动"] },
          },
        });
        child = await port.request<Item>({ action: "business", kind: "readTodo", id: child.id });
        expect(child.listId).toBe(groupB.id);
        expect(child.parentId).toBe(parent.id);
        const facts = digest(db),
          count = currentCount();
        await expect(
          port.request({
            action: "business",
            kind: "todo",
            request: {
              action: "update",
              id: parent.id,
              expectedRevision: old,
              patch: { title: "过期输入" },
            },
          })
        ).rejects.toThrow();
        expect(digest(db)).toEqual(facts);
        expect(currentCount()).toBe(count);
        staleRejected++;
        parent = await call<Item>({
          kind: "todo",
          request: {
            action: "complete",
            id: parent.id,
            expectedRevision: parent.revision,
            completed: true,
          },
        });
        child = await port.request<Item>({ action: "business", kind: "readTodo", id: child.id });
        expect(child.completed).toBe(true);
        parent = await call<Item>({
          kind: "todo",
          request: {
            action: "complete",
            id: parent.id,
            expectedRevision: parent.revision,
            completed: false,
          },
        });
        tasks.push(parent.id, child.id);
        let event = await call<Item>({
          kind: "calendar",
          request: {
            action: "create",
            requestId: `event-${round}`,
            input: {
              calendarId: calendar.id,
              title: `日程 ${round}`,
              start: "2026-12-01T10:00:00Z",
              end: "2026-12-01T11:00:00Z",
              allDay: false,
            },
          },
        });
        event = await call<Item>({
          kind: "calendar",
          request: {
            action: "update",
            id: event.id,
            expectedRevision: event.revision,
            patch: {
              title: `改期日程 ${round}`,
              start: "2026-12-02T10:00:00Z",
              end: "2026-12-02T12:00:00Z",
              allDay: false,
            },
          },
        });
        if (round % 2 === 0)
          await call({
            kind: "calendar",
            request: { action: "delete", id: event.id, expectedRevision: event.revision },
          });
        else events.push(event.id);
        const card = await call<Item>({
          kind: "plugin",
          request: {
            entity: "card",
            method: "create",
            input: {},
            content: { nodes: [], contracts: {}, count: 0 },
          },
        });
        await call({
          kind: "plugin",
          request: {
            entity: "card",
            method: "update",
            id: card.id,
            expectedRevision: card.revision,
            patch: { tags: ["业务捕获"], pinned: round % 2 === 0 },
          },
        });
        await call({
          kind: "plugin",
          request: {
            entity: "article",
            method: "create",
            input: { title: `文章 ${round}` },
            content: { nodes: [], contracts: {}, count: 0 },
          },
        });
        const project = await call<Item>({
          kind: "plugin",
          request: { entity: "project", method: "create", input: { title: `项目 ${round}` } },
        });
        await call({
          kind: "plugin",
          request: {
            entity: "project",
            method: "update",
            id: project.id,
            expectedRevision: project.revision,
            patch: { title: `项目更新 ${round}` },
          },
        });
        await call({
          kind: "flashcard",
          method: "createCard",
          request: { deckId: deck.id, type: "qa", prompt: [], detail: [], tags: ["真实捕获"] },
        });
        const diary = await call<{ id: number }>({
          kind: "diary",
          request: {
            type: "daily",
            date: `2026-12-${String(round + 1).padStart(2, "0")}`,
            content: [],
            contracts: {},
            wordCount: 0,
            newSegment: true,
          },
        });
        await call({ kind: "diaryTag", request: { name: `记录${round}`, color: "#123456" } });
        if (round % 3 === 0) await call({ kind: "deleteDiary", request: { id: diary.id } });
        await call({
          kind: "statement",
          sql: `UPDATE flashcard_decks SET description='独立SQL ${round}' WHERE id=${deck.id}`,
        });
        await call({
          kind: "transaction",
          sql: `SAVEPOINT probe;UPDATE flashcard_decks SET description='必须回滚' WHERE id=${deck.id};ROLLBACK TO probe;RELEASE probe;UPDATE flashcard_decks SET description='事务最终 ${round}' WHERE id=${deck.id};`,
        });
        if (round % 4 === 3) {
          await port.request({ action: "reopen" });
          reopens++;
        }
      }
      expect(batches).toBe(currentCount());
      expect(new Set(observed.map(row => row.transaction)).size).toBe(batches);
      for (const baseline of originalBodies) {
        const found = digest(db, [baseline.table])[0];
        if (!found) throw new Error("original capture table absent");
        const current = new Set(found.rows);
        for (const row of baseline.rows) expect(current.has(row)).toBe(true);
      }
      for (const connection of [db, replay]) {
        expect(connection.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(connection.pragma("foreign_key_check")).toEqual([]);
      }
      expect(hash(readFileSync(sourceFile))).toBe(sourceHash);
      const incremental = process.env.TAU_MAIN_BUSINESS_INCREMENTAL === "1";
      let incrementalEvents = 0;
      if (incremental) {
        const wasm=process.env.TAU_MAIN_BUSINESS_WASM==="1"?await WasmReplicaRuntime.create():undefined;
        await db.backup(join(directory, "raw-main.db"));
        const access: CapturedSourceAccess = {
          observe: () =>
            port.request({ action: "observe", scope: { database: "library", configuration } }),
          tail: input => nativeCaptureTail(port, configuration, input),
          async snapshot() {
            const value = await port.request<{ stamp: string; image: string }>({
              action: "snapshot",
            });
            return { stamp: value.stamp, image: Buffer.from(value.image, "base64") };
          },
          async inverse(receipt) {
            return Buffer.from(
              await port.request<string>({
                action: "inverse",
                scope: { database: "library", configuration },
                receipt,
              }),
              "base64"
            );
          },
          commit: input =>
            port.request({
              action: "convert",
              scope: { database: "library", configuration },
              ...input,
              bytes: Buffer.from(input.bytes).toString("base64"),
            }),
          check() {
            if (!db.open) throw new Error("business source closed");
          },
        };
        const planner = new CapturedSourcePlanner(access, {
          createDriver: (image: Uint8Array) => wasm?wasm.open(image):new ReplicaDriver({}, Buffer.from(image)),
          configuration,
          policies,
          codecs: desktopReplicaCodecs,
          maxBatches: 31,
        });
        let consumed = 0;
        try {
          for (;;) {
            const result = await planner.convert();
            if (result.status === "idle") break;
            if (result.status !== "committed")
              throw new Error("business conversion stale without another writer");
            consumed += result.converted;
            incrementalEvents = result.eventCount;
          }
        } finally {
          await planner.close();
        }
        expect(consumed).toBe(batches);
        expect(incrementalEvents).toBeGreaterThan(0);
        const sender = await ReplicaStore.open(
          new ReplicaDriver({}, activeFile),
          { source: "library", epoch: configuration.epoch, actor: configuration.actor },
          policies,
          undefined,
          undefined,
          desktopReplicaCodecs
        );
        const receiverDriver = new ReplicaDriver({}, join(directory, "incremental-receiver.db"));
        receiverDriver.db.exec(schema);
        const receiver = await ReplicaStore.open(
          receiverDriver,
          { source: "library", epoch: configuration.epoch, actor: "receiver" },
          policies,
          checkpoint,
          undefined,
          desktopReplicaCodecs,
          { projector: calendarRecordProjection }
        );
        const oracleDriver = new ReplicaDriver({}, join(directory, "incremental-full-replay.db"));
        oracleDriver.db.exec(schema);
        const full = await ReplicaStore.open(
          oracleDriver,
          { source: "library", epoch: configuration.epoch, actor: "full-replay" },
          policies,
          checkpoint,
          undefined,
          desktopReplicaCodecs,
          { projector: calendarRecordProjection, eventWindow: false }
        );
        const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
        const outgoing = new AutomaticReplicaSync(
            sender,
            new LoopbackReplicaProvider(relay.url, relay.token),
            1,
            60000
          ),
          incoming = new AutomaticReplicaSync(
            receiver,
            new LoopbackReplicaProvider(relay.url, relay.token),
            1,
            60000
          );
        try {
          await outgoing.start();
          await incoming.start();
          await outgoing.flush();
          await incoming.flush();
          for (const frame of [...sender.frames()].reverse()) {
            await full.receive(frame);
            await full.receive(frame);
          }
          full.reconcile();
          expect(canonicalJson(receiver.logicalRows())).toBe(canonicalJson(sender.logicalRows()));
          expect(canonicalJson(full.logicalRows())).toBe(canonicalJson(sender.logicalRows()));
          const visible = (connection: Database.Database) =>
            connection
              .prepare(
                "SELECT c.title AS calendar,e.title,e.start_utc_ms,e.end_utc_ms FROM calendar_event e JOIN calendar c ON c.id=e.calendar_id WHERE e.title LIKE '改期日程 %' ORDER BY e.title"
              )
              .safeIntegers(false)
              .all();
          expect(visible(receiver.driver.db)).toEqual(visible(db));
          expect(visible(full.driver.db)).toEqual(visible(db));
          for (const store of [sender, receiver, full]) {
            expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
            expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
          }
        } finally {
          await outgoing.stop();
          await incoming.stop();
          await relay.close();
          sender.close();
          receiver.close();
          full.close();
        }
      }
      const report = {
        directory,
        sourceFile,
        sourceHash,
        tables,
        rounds: 16,
        actions,
        batches,
        capturedBytes: bytes,
        faults,
        crashes,
        reopens,
        duplicates,
        staleRejected,
        taskIds: tasks,
        eventIds: events,
        observed,
        mainConnectionFactoryUsed: true,
        productionBusinessHandlersUsed: true,
        everyPhysicalBatchReplayed: true,
        originalBodiesAndHistoryKept: true,
        originalSourceUnchanged: true,
        stableEventCoverageSeparate: true,
        incremental,
        rawFile: incremental ? join(directory, "raw-main.db") : file,
        incrementalEvents,
        wasmPlanner: process.env.TAU_MAIN_BUSINESS_WASM === "1",
        calendarAndTodoStableEventsOnly: incremental,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/main-business-capture-latest.json"),
        JSON.stringify(report, null, 2)
      );
    } finally {
      await port.close();
      replay?.close();
      db.close();
    }
  },
  300000
);
