// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build, createServer } from "vite";
import { chromium } from "@playwright/test";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { compileReplicationProfile, replicaMetadataPolicies } from "@tau/db-schema/replication";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { ReplicaStore } from "@tau/database-replication/store";
import { calendarRecordProjection } from "@tau/database-replication/main/calendar-record-projection";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { ensureMainSchema } from "../../main/modules/main-schema";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import TodoItemTable from "../../main/modules/tables/todo-item";
import CalendarEventTable from "../../main/modules/tables/calendar-event";
import { calendarRecordPolicies } from "./calendar-records-fixture";
import { nativeResourcePort } from "./native-resource-port";
import type { BusinessBrowserFixture } from "../../../../mobile/validation/replication/business-entry";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
type Item = {
  id: string;
  revision: string;
  listId?: string;
  parentId?: string | null;
  completed?: boolean;
};
const logical = (db: Database.Database) =>
  db
    .prepare(
      "SELECT row_key,COALESCE(materialized,baseline) value FROM replica_rows ORDER BY row_key"
    )
    .all();
const visible = (db: Database.Database) =>
  db
    .prepare(
      "SELECT c.title calendar,e.title,e.start_utc_ms,e.end_utc_ms FROM calendar_event e JOIN calendar c ON c.id=e.calendar_id WHERE e.title LIKE '%移动业务%' ORDER BY e.title"
    )
    .safeIntegers(true)
    .all();

it.runIf(process.env.TAU_MOBILE_BUSINESS_BROWSER === "1")(
  "真实资料副本在移动WASM工作线程和Rust主库原位接收任务与日程，业务并发及故障后与完整重放一致",
  async () => {
    const material = JSON.parse(
      readFileSync(
        resolve("../../output/replica-business/mobile-resource-input-latest.json"),
        "utf8"
      )
    ) as { directory: string };
    const sourceFile = join(material.directory, "main.db"),
      sourceHash = hash(readFileSync(sourceFile));
    const directory = resolve(
      "../../output/replica-business/mobile-business-browser",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const original = new Database(sourceFile, { readonly: true, fileMustExist: true });
    const file = join(directory, "main.db");
    await original.backup(file);
    original.close();
    const db = new Database(file);
    ensureMainSchema(db);
    db.pragma("foreign_keys=ON");
    const retainedTables = [
      "contents",
      "content_documents",
      "content_document_states",
      "content_history_versions",
      "content_history_resources",
      "resource_blobs",
    ];
    const retained = (connection: Database.Database) =>
      retainedTables.map(table => ({
        table,
        rows: Array.from(connection.prepare(`SELECT * FROM "${table}"`).raw().iterate(), row =>
          hash(
            Buffer.from(
              JSON.stringify(row, (_, value) => (typeof value === "bigint" ? String(value) : value))
            )
          )
        ).sort(),
      }));
    const originalRows = retained(db);
    const catalog = readReplicationCatalog(db),
      policies = calendarRecordPolicies(db);
    const profile = await compileReplicationProfile(
      catalog,
      { ...policies, ...replicaMetadataPolicies },
      async bytes => hash(bytes)
    );
    const tables = catalog
      .filter(
        table =>
          !table.name.startsWith("replica_") &&
          !table.name.startsWith("sqlite_") &&
          !["data_change_log", "data_change_state"].includes(table.name) &&
          table.columns.some(column => column.primaryKey > 0)
      )
      .map(table => table.name)
      .sort();
    const configuration = {
      sourceId: "library",
      generation: "generation",
      epoch: "mobile-business",
      actor: "mobile",
      profileHash: profile.hash,
      tables,
    };
    const scope = { database: "library", configuration };
    const openNative = () =>
      nativeResourcePort(directory, join(directory, "native.log"), {
        test: "database::capture::tests::native_capture_ports",
        environment: { TAU_NATIVE_CAPTURE_DB: file },
        marker: "TAU_NATIVE_CAPTURE_REPLY:",
      });
    let port = openNative();
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let desktop: ReplicaStore | undefined,
      full: ReplicaStore | undefined,
      outgoing: AutomaticReplicaSync | undefined;
    const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
    const site = join(directory, "site");
    await build({
      configFile: false,
      root: resolve("../mobile"),
      logLevel: "error",
      build: {
        outDir: site,
        rolldownOptions: { input: resolve("../mobile/validation/replication/business.html") },
      },
    });
    const server = await createServer({
      configFile: false,
      root: site,
      logLevel: "error",
      plugins: [
        {
          name: "native-business-verification",
          configureServer(current) {
            current.middlewares.use((request, response, next) => {
              if (request.url !== "/replica-native") {
                next();
                return;
              }
              void (async () => {
                try {
                  let raw = "";
                  for await (const chunk of request) raw += String(chunk);
                  const input = JSON.parse(raw) as { action: string };
                  const result = await port.request(input);
                  response.setHeader("content-type", "application/json");
                  response.end(JSON.stringify({ result }));
                } catch (error) {
                  response.statusCode = 500;
                  response.end(
                    JSON.stringify({
                      error: error instanceof Error ? error.message : String(error),
                    })
                  );
                }
              })();
            });
          },
        },
      ],
      server: {
        host: "127.0.0.1",
        port: 0,
        proxy: { "/objects": relay.url, "/changes": relay.url },
      },
    });
    let actions = 0,
      faults = 0,
      reopens = 0;
    const call = <T>(kind: string, request: Record<string, unknown>) => {
      actions++;
      return port.request<T>({ action: "business", kind, request });
    };
    try {
      await port.request({ action: "configure", configuration });
      const baseline = await ReplicaStore.open(
        new ReplicaDriver({}, file),
        { source: "library", epoch: configuration.epoch, actor: "mobile" },
        policies,
        undefined,
        undefined,
        standardReplicaCodecs
      );
      const checkpoint = baseline.checkpoint();
      baseline.close();
      await db.backup(join(directory, "baseline.db"));
      const create = async (actor: string) => {
        const driver = new ReplicaDriver({}, join(directory, `${actor}.db`));
        driver.db.exec(schema);
        return ReplicaStore.open(
          driver,
          { source: "library", epoch: configuration.epoch, actor },
          policies,
          checkpoint,
          undefined,
          standardReplicaCodecs,
          { projector: calendarRecordProjection, eventWindow: actor === "full" ? false : undefined }
        );
      };
      desktop = await create("desktop");
      full = await create("full");
      const store = desktop,
        managed = managedReplicaDatabase(store);
      outgoing = new AutomaticReplicaSync(
        store,
        new LoopbackReplicaProvider(relay.url, relay.token),
        1,
        60000
      );
      await outgoing.start();
      await server.listen();
      const address = server.httpServer?.address();
      if (!address || typeof address === "string") throw new Error("business server absent");
      browser = await chromium.launch({
        headless: true,
        channel: process.env.TAU_BROWSER_CHANNEL ?? "msedge",
      });
      const page = await browser.newPage(),
        errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${address.port}/validation/replication/business.html`);
      await page.waitForFunction(() => Boolean(window.mobileBusiness), {}, { timeout: 30000 });
      const fixture: BusinessBrowserFixture = {
        scope,
        options: { policies, maxBatches: 31, projections: ["calendar-records"] },
        relayToken: relay.token,
      };
      await page.evaluate(value => window.mobileBusiness.open(value), fixture);
      const flush = async () => {
        await page.evaluate(() => window.mobileBusiness.flush());
        await outgoing?.flush();
        await page.evaluate(() => window.mobileBusiness.flush());
      };
      const groupA = await call<Item>("directory", {
        entity: "todo-list",
        action: "create",
        requestId: "mobile-A",
        input: { title: "移动业务 A" },
      });
      const groupB = await call<Item>("directory", {
        entity: "todo-list",
        action: "create",
        requestId: "mobile-B",
        input: { title: "移动业务 B" },
      });
      const calendar = await call<Item>("directory", {
        entity: "calendar",
        action: "create",
        requestId: "mobile-calendar",
        input: { title: "移动业务日历" },
      });
      await flush();
      for (let round = 0; round < 12; round++) {
        const request = {
          action: "create",
          requestId: `mobile-parent-${round}`,
          input: { title: `手机父任务 ${round}`, listId: groupA.id, priority: "high" },
        };
        if (round % 4 === 0) {
          const before = db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get();
          await port.request({ action: "fail" });
          await expect(call("todo", request)).rejects.toThrow("native capture fault");
          expect(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()).toBe(
            before
          );
          await port.request({ action: "resume" });
          faults++;
        }
        let parent = await call<Item>("todo", request);
        const child = await call<Item>("todo", {
          action: "create",
          requestId: `mobile-child-${round}`,
          input: { title: `手机子任务 ${round}`, listId: groupA.id, parentId: parent.id },
        });
        parent = await port.request<Item>({ action: "business", kind: "readTodo", id: parent.id });
        parent = await call<Item>("todo", {
          action: "update",
          id: parent.id,
          expectedRevision: parent.revision,
          patch: { listId: groupB.id },
        });
        parent = await call<Item>("todo", {
          action: "complete",
          id: parent.id,
          expectedRevision: parent.revision,
          completed: true,
        });
        expect(
          (await port.request<Item>({ action: "business", kind: "readTodo", id: child.id }))
            .completed
        ).toBe(true);
        parent = await call<Item>("todo", {
          action: "complete",
          id: parent.id,
          expectedRevision: parent.revision,
          completed: false,
        });
        const event = await call<Item>("calendar", {
          action: "create",
          requestId: `mobile-event-${round}`,
          input: {
            calendarId: calendar.id,
            title: `手机移动业务 ${round}`,
            start: "2026-12-01T10:00:00Z",
            end: "2026-12-01T11:00:00Z",
            allDay: false,
          },
        });
        await flush();
        const parentId = Number(
          store.driver.db
            .prepare("SELECT id FROM todo_item WHERE title=?")
            .pluck()
            .get(`手机父任务 ${round}`)
        );
        TodoItemTable.updateItem(managed, { id: parentId, priority: "low", tags: ["电脑并发"] });
        const row = managed
          .prepare(
            "SELECT id,calendar_id,detail_content_id,start_date,end_date,start_time,end_time,all_day FROM calendar_event WHERE title=?"
          )
          .get(`手机移动业务 ${round}`) as {
          id: number;
          calendar_id: number;
          detail_content_id: number;
          start_date: number;
          end_date: number | null;
          start_time: number | null;
          end_time: number | null;
          all_day: number;
        };
        CalendarEventTable.updateEvent(
          managed,
          {
            id: row.id,
            calendarId: row.calendar_id,
            title: `电脑移动业务 ${round}`,
            detailContentId: row.detail_content_id,
            startDate: row.start_date,
            endDate: row.end_date,
            startTime: row.start_time,
            endTime: row.end_time,
            allDay: Boolean(row.all_day),
            color: null,
          },
          false
        );
        parent = await port.request<Item>({ action: "business", kind: "readTodo", id: parent.id });
        await call<Item>("todo", {
          action: "update",
          id: parent.id,
          expectedRevision: parent.revision,
          patch: { title: `手机父任务 已改名 ${round}` },
        });
        const changedEvent = await port.request<Item>({
          action: "business",
          kind: "readEvent",
          id: event.id,
        });
        await call<Item>("calendar", {
          action: "update",
          id: event.id,
          expectedRevision: changedEvent.revision,
          patch: { start: "2026-12-02T10:00:00Z", end: "2026-12-02T12:00:00Z", allDay: false },
        });
        await outgoing.flush();
        if (round % 4 === 0) {
          const before = visible(db);
          await port.request({
            action: "unmanaged",
            sql: "CREATE TEMP TRIGGER fail_business_receive BEFORE UPDATE ON main.calendar_event WHEN NEW.title LIKE '电脑移动业务%' BEGIN SELECT RAISE(ABORT,'business receive fault');END",
          });
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "Native apply refused"
          );
          expect(visible(db)).toEqual(before);
          await port.request({ action: "unmanaged", sql: "DROP TRIGGER fail_business_receive" });
          faults++;
        }
        if (round % 4 === 1) {
          await page.evaluate(() => window.mobileBusiness.arm("late"));
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "CAPTURE_PENDING"
          );
          faults++;
        }
        if (round % 4 === 2) {
          await page.evaluate(() => window.mobileBusiness.arm("lost"));
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "acknowledgement lost"
          );
          faults++;
        }
        if (round === 7) {
          await page.evaluate(() => window.mobileBusiness.arm("crash"));
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "exited 95"
          );
          await port.close().catch(error => {
            if (!(error instanceof Error) || !error.message.includes("exited 95")) throw error;
          });
          port = openNative();
          faults++;
          reopens++;
        }
        await flush();
        if (round % 3 === 0) {
          const current = await port.request<Item>({
            action: "business",
            kind: "readEvent",
            id: event.id,
          });
          await call("calendar", {
            action: "delete",
            id: event.id,
            expectedRevision: current.revision,
          });
          await flush();
          expect(
            store.driver.db
              .prepare("SELECT count(*) FROM calendar_event WHERE title=?")
              .pluck()
              .get(`电脑移动业务 ${round}`)
          ).toBe(0n);
        }
        if (round % 4 === 3) {
          await port.request({ action: "reopen" });
          reopens++;
          await flush();
        }
        expect(visible(db)).toEqual(visible(store.driver.db));
        expect(logical(db)).toEqual(logical(store.driver.db));
        const concurrent = db
          .prepare("SELECT priority,tags FROM todo_item WHERE title=?")
          .get(`手机父任务 已改名 ${round}`) as { priority: string; tags: string };
        expect(concurrent.priority).toBe("low");
        expect(JSON.parse(concurrent.tags)).toEqual(["电脑并发"]);
      }
      for (const frame of [...store.frames()].reverse()) {
        await full.receive(frame);
        await full.receive(frame);
      }
      full.reconcile();
      expect(logical(db)).toEqual(logical(full.driver.db));
      expect(visible(db)).toEqual(visible(full.driver.db));
      expect(retained(db)).toEqual(originalRows);
      expect(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()).toBe(0);
      for (const connection of [db, store.driver.db, full.driver.db]) {
        expect(connection.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(connection.pragma("foreign_key_check")).toEqual([]);
      }
      expect(hash(readFileSync(sourceFile))).toBe(sourceHash);
      expect(errors).toEqual([]);
      const diagnostics = await page.evaluate(() => window.mobileBusiness.diagnostics());
      await page.evaluate(() => window.mobileBusiness.close());
      await db.backup(join(directory, "final-native.db"));
      const report = {
        directory,
        sourceFile,
        sourceHash,
        rounds: 12,
        actions,
        faults,
        reopens,
        configuration,
        diagnostics,
        originalBodiesAndHistoryKept: true,
        nativeDesktopAndFullReplayEqual: true,
        productionBrowser: true,
        calendarAndTodoProfileOnly: true,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/mobile-business-browser-latest.json"),
        JSON.stringify(report, null, 2)
      );
    } finally {
      await outgoing?.stop();
      await browser?.close();
      await server.close();
      await relay.close();
      await port.close();
      desktop?.close();
      full?.close();
      if (db.open) db.close();
    }
  },
  600000
);
