// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
import Database from "better-sqlite3";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { canonicalJson, type TablePolicy } from "@tau/db-schema/replication";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import {
  convertCapturedSource,
  CapturedSourcePlanner,
  type CapturedSourceAccess,
} from "@tau/database-replication/captured-source";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";
import { nativeResourcePort, nativeCaptureTail } from "./native-resource-port";

const business = `
CREATE TABLE capture_facts(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,score INTEGER NOT NULL,note TEXT,paint TEXT);
CREATE TABLE capture_links(owner INTEGER NOT NULL REFERENCES capture_facts(id),kind TEXT NOT NULL,PRIMARY KEY(kind,owner));
CREATE TABLE capture_projection(id INTEGER PRIMARY KEY,value TEXT NOT NULL);`;
const namespace = { source: "library", epoch: "capture-conversion" },
  actor = "native-source";
const logical = (store: ReplicaStore) => canonicalJson(store.logicalRows());

it.runIf(process.env.TAU_CAPTURE_CONVERSION_PRESSURE === "1")(
  "真实原生积压按原事务观察转事件，CAS、确认故障与退出不吞批次且多端增量和完整重放一致",
  async () => {
    const retained = process.env.TAU_CAPTURE_RETAINED === "1";
    const tailMode = process.env.TAU_CAPTURE_TAIL === "1";
    const runName = tailMode ? "capture-tail" : retained ? "capture-planner" : "capture-conversion";
    const directory = resolve(`../../output/replica-business/${runName}`, randomUUID());
    mkdirSync(directory, { recursive: true });
    const file = join(directory, "main.db"),
      db = new Database(file);
    db.exec(schema + business);
    db.pragma("foreign_keys=ON");
    db.exec(
      "INSERT INTO library_identity VALUES(1,'library','base',NULL,1);INSERT INTO schema_meta VALUES('local_generation','generation',1)"
    );
    for (let id = 1; id <= 16; id++) {
      db.prepare("INSERT INTO capture_facts VALUES(?,?,0,NULL,'original')").run(
        id,
        `initial-${id}`
      );
      db.prepare("INSERT INTO capture_projection VALUES(?,?)").run(id, `initial-${id}`);
    }
    const policies: Record<string, TablePolicy> = Object.fromEntries(
      readReplicationCatalog(db).map(t => [t.name, { scope: "local" }])
    );
    policies.capture_facts = { columnScopes: { paint: "projection" } };
    policies.capture_links = {};
    policies.capture_projection = { scope: "projection" };
    const baseline = await ReplicaStore.open(
      new ReplicaDriver({}, db),
      { ...namespace, actor },
      policies
    );
    const configuration = {
      sourceId: namespace.source,
      generation: "generation",
      epoch: namespace.epoch,
      actor,
      profileHash: baseline.profile.hash,
      tables: ["capture_facts", "capture_links", "capture_projection"],
    };
    // 正常启用在业务捕获前建立共同基线；原生测试端配置仍拒绝未迁移的旧日志。
    const state = db.prepare("SELECT * FROM replica_state").get() as Record<string, unknown>;
    db.exec("DELETE FROM replica_state");
    const open = () =>
      nativeResourcePort(directory, join(directory, "native.log"), {
        test: "database::capture::tests::native_capture_ports",
        environment: { TAU_NATIVE_CAPTURE_DB: file },
        marker: "TAU_NATIVE_CAPTURE_REPLY:",
      });
    let port = open();
    const stores: ReplicaStore[] = [],
      syncs: AutomaticReplicaSync[] = [];
    let relay: Awaited<ReturnType<typeof startLocalReplicaRelay>> | undefined;
    let planner: CapturedSourcePlanner | undefined;
    try {
      await port.request({ action: "configure", configuration });
      const keys = Object.keys(state);
      db.prepare(
        `INSERT INTO replica_state(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`
      ).run(...Object.values(state));
      await db.backup(join(directory, "oracle.db"));
      const oracle = await ReplicaStore.open(
        new ReplicaDriver({}, join(directory, "oracle.db")),
        { ...namespace, actor },
        policies
      );
      stores.push(oracle);
      const checkpoint = oracle.checkpoint();
      const peer = async (name: string, full = false) => {
        const driver = new ReplicaDriver({}, join(directory, `${name}.db`));
        driver.db.exec(schema + business);
        const store = await ReplicaStore.open(
          driver,
          { ...namespace, actor: name },
          policies,
          checkpoint,
          undefined,
          undefined,
          { eventWindow: full ? false : undefined }
        );
        stores.push(store);
        return store;
      };
      const target = await peer("receiver"),
        replay = await peer("full-replay", true);
      target.write(connection =>
        connection.exec(
          "UPDATE capture_facts SET note='concurrent receiver input' WHERE title='initial-1'"
        )
      );
      let writes = 0,
        converted = 0,
        stale = 0,
        faults = 0,
        crashes = 0,
        reopens = 0,
        metadataBytes = 0;
      let lateAtCommit = false;
      const write = async (sql: string) => {
        await port.request({ action: "write", sql });
        oracle.write(connection => connection.exec(sql));
        writes++;
      };
      const count = (table: string) =>
        Number(db.prepare(`SELECT count(*) FROM ${table}`).pluck().get());
      const access: CapturedSourceAccess = {
        tail: input => nativeCaptureTail(port, configuration, input),
        observe: () =>
          port.request<{ stamp: string; pending: boolean }>({
            action: "observe",
            scope: { database: "library", configuration },
          }),
        async snapshot() {
          const result = await port.request<{ stamp: string; image: string }>({
            action: "snapshot",
          });
          return { stamp: result.stamp, image: Buffer.from(result.image, "base64") };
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
        async commit(input) {
          if (lateAtCommit) {
            lateAtCommit = false;
            await write("UPDATE capture_facts SET score=123456 WHERE id=16");
          }
          return port.request<string | null>({
            action: "convert",
            scope: { database: "library", configuration },
            ...input,
            bytes: Buffer.from(input.bytes).toString("base64"),
          });
        },
        check() {
          if (!db.open) throw new Error("capture fixture database closed");
        },
      };
      const options = {
        createDriver: (image: Uint8Array) => new ReplicaDriver({}, Buffer.from(image)),
        configuration,
        policies,
        maxBatches: 7,
        storeOptions: {
          projector: () => {
            throw new Error("historical source projection must not rerun");
          },
        },
      };
      const checkPrefix = () => {
        const observedEvents = (connection: Database.Database, payloads: Buffer[]) =>
          payloads.map(bytes => {
            const event = JSON.parse(bytes.toString(), (_key: string, value: unknown) => {
              if (
                value &&
                typeof value === "object" &&
                "table" in value &&
                "key" in value &&
                "birth" in value
              ) {
                const row = value as { table: string; key: string; birth: string };
                const local = connection
                  .prepare(
                    "SELECT local_key FROM replica_identity WHERE table_name=? AND global_key=? AND birth=?"
                  )
                  .pluck()
                  .get(row.table, row.key, row.birth);
                if (typeof local !== "string")
                  throw new Error("event reference lost its durable local binding");
                return { table: row.table, local, birth: row.birth };
              }
              return value;
            }) as { mutations: unknown[] };
            event.mutations.sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)));
            return event;
          });
        const actual = db
          .prepare("SELECT payload FROM replica_events ORDER BY sequence")
          .pluck()
          .all() as Buffer[];
        const expected = oracle.driver.db
          .prepare("SELECT payload FROM replica_events ORDER BY sequence LIMIT ?")
          .pluck()
          .all(converted) as Buffer[];
        expect(observedEvents(db, actual)).toEqual(observedEvents(oracle.driver.db, expected));
        expect(count("replica_capture_batches")).toBe(writes - converted);
      };
      planner = new CapturedSourcePlanner(access, options);
      const activePlanner = planner;
      const convert = async (override: Partial<CapturedSourceAccess> = {}) => {
        const result =
          retained && !Object.keys(override).length
            ? await activePlanner.convert()
            : await convertCapturedSource({ ...access, ...override }, options);
        if (result.status === "committed") {
          converted += result.converted;
          metadataBytes += result.metadataBytes;
        }
        checkPrefix();
        return result;
      };
      for (let round = 0; round < 12; round++) {
        for (let id = 1; id <= 8; id++)
          await write(
            `UPDATE capture_facts SET title='round-${round}-${id}',paint='projection-${round}',score=score+1 WHERE id=${id};UPDATE capture_projection SET value='projection-${round}-${id}' WHERE id=${id}`
          );
        const id = 100 + round;
        await write(
          `INSERT INTO capture_facts VALUES(${id},'temporary-${round}',0,NULL,'new');INSERT INTO capture_links VALUES(${id},'owner')`
        );
        await write(`UPDATE capture_facts SET score=9,title='edited-${round}' WHERE id=${id}`);
        await write(
          `DELETE FROM capture_links WHERE owner=${id};DELETE FROM capture_facts WHERE id=${id}`
        );
        if (round === 1) {
          const before = count("replica_events");
          const result = await convert({
            async commit(input) {
              await write("UPDATE capture_facts SET score=1234 WHERE id=16");
              return access.commit(input);
            },
          });
          expect(result.status).toBe("stale");
          stale++;
          expect(count("replica_events")).toBe(before);
        }
        if (round === 2) {
          const outcomes = await Promise.all([
            convert({ observe: access.observe }),
            convert({ observe: access.observe }),
          ]);
          expect(outcomes.map(result => result.status).sort()).toEqual(["committed", "stale"]);
          stale++;
        }
        if (round % 3 === 0) {
          await port.request({ action: "failConversion" });
          const before = count("replica_events"),
            pending = count("replica_capture_batches");
          await expect(convert()).rejects.toThrow("native conversion fault");
          faults++;
          expect(count("replica_events")).toBe(before);
          expect(count("replica_capture_batches")).toBe(pending);
          await port.request({ action: "resumeConversion" });
        }
        if (round === 3 || round === 7) {
          const before = count("replica_events"),
            pending = count("replica_capture_batches");
          if (round === 3) await port.request({ action: "crashConversion" });
          await expect(
            convert({
              async commit(input) {
                return port.request({
                  action: "convert",
                  scope: { database: "library", configuration },
                  ...input,
                  bytes: Buffer.from(input.bytes).toString("base64"),
                  crashAfter: round === 7,
                });
              },
            })
          ).rejects.toThrow("exited 94");
          await port.close().catch(() => undefined);
          crashes++;
          port = open();
          if (round === 3) {
            expect(count("replica_events")).toBe(before);
            expect(count("replica_capture_batches")).toBe(pending);
          } else {
            const consumed = pending - count("replica_capture_batches");
            expect(consumed).toBeGreaterThan(0);
            converted += consumed;
          }
          checkPrefix();
        }
        if (round === 5) {
          const row = db
            .prepare(
              "SELECT batch_id,part,bytes FROM replica_capture_parts ORDER BY batch_id,part LIMIT 1"
            )
            .get() as { batch_id: number; part: number; bytes: Buffer };
          db.prepare(
            "UPDATE replica_capture_parts SET bytes=x'FF' WHERE batch_id=? AND part=?"
          ).run(row.batch_id, row.part);
          await expect(convert()).rejects.toThrow("分片");
          db.prepare("UPDATE replica_capture_parts SET bytes=? WHERE batch_id=? AND part=?").run(
            row.bytes,
            row.batch_id,
            row.part
          );
          await expect(convertCapturedSource(access, { ...options, maxBytes: 1 })).rejects.toThrow(
            "预算"
          );
          await expect(
            convertCapturedSource(access, {
              ...options,
              configuration: { ...configuration, profileHash: "b".repeat(64) },
            })
          ).rejects.toThrow();
          checkPrefix();
        }
        await convert();
        if (round % 4 === 3) {
          await port.request({ action: "reopen" });
          reopens++;
        }
      }
      while (count("replica_capture_batches")) await convert();
      expect((await convert()).status).toBe("idle");
      if (retained) {
        const snapshots = planner.diagnostics.snapshots;
        expect((await convert()).status).toBe("idle");
        expect(planner.diagnostics.snapshots).toBe(snapshots);
        expect(planner.diagnostics.reuses).toBeGreaterThan(0);
        await write("UPDATE capture_facts SET score=9876 WHERE id=16");
        lateAtCommit = true;
        expect((await convert()).status).toBe("stale");
        stale++;
        await convert();
        expect(planner.diagnostics.snapshots).toBeGreaterThan(snapshots);
        if (tailMode) {
          const current = planner.diagnostics.snapshots;
          for (let index = 0; index < 32; index++) {
            await write(`UPDATE capture_facts SET score=${200000 + index} WHERE id=16`);
            await convert();
          }
          expect(planner.diagnostics.snapshots).toBe(current);
          expect(planner.diagnostics.tailBatches).toBeGreaterThanOrEqual(32);
          await write("UPDATE capture_facts SET score=250000 WHERE id=16");
          lateAtCommit = true;
          expect((await convert()).status).toBe("stale");
          stale++;
          await convert();
          expect(planner.diagnostics.snapshots).toBeGreaterThan(current);
          const beforeUnmanaged = planner.diagnostics.snapshots;
          await port.request({
            action: "unmanaged",
            sql: "UPDATE replica_state SET revision=revision+1",
          });
          await write("UPDATE capture_facts SET score=300000 WHERE id=16");
          await convert();
          expect(planner.diagnostics.snapshots).toBeGreaterThan(beforeUnmanaged);
        }
        await port.request({ action: "reopen" });
        const afterWrite = planner.diagnostics.snapshots;
        expect((await convert()).status).toBe("idle");
        expect(planner.diagnostics.snapshots).toBe(afterWrite);
      }
      const plannerDiagnostics = planner.diagnostics;
      await planner.close();
      await expect(planner.convert()).rejects.toThrow("已关闭");
      expect(count("replica_capture_parts")).toBe(0);
      // 确认只能安装元数据，原库已领先的业务与投影必须逐列保留。
      for (const table of configuration.tables)
        expect(
          db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).safeIntegers(true).all()
        ).toEqual(
          oracle.driver.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).safeIntegers(true).all()
        );
      await db.backup(join(directory, "sender.db"));
      const sender = await ReplicaStore.open(
        new ReplicaDriver({}, join(directory, "sender.db")),
        { ...namespace, actor },
        policies
      );
      stores.push(sender);
      relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
      for (const store of [sender, target]) {
        const sync = new AutomaticReplicaSync(
          store,
          new LoopbackReplicaProvider(relay.url, relay.token),
          3,
          60000
        );
        syncs.push(sync);
        await sync.start();
      }
      for (let round = 0; round < 3; round++) for (const sync of syncs) await sync.flush();
      for (const frame of [...sender.frames()].reverse()) {
        await replay.receive(frame);
        await replay.receive(frame);
      }
      replay.reconcile();
      for (const store of [target, replay]) expect(logical(store)).toBe(logical(sender));
      expect(
        target.driver.db
          .prepare("SELECT note FROM capture_facts WHERE title='round-11-1'")
          .pluck()
          .get()
      ).toBe("concurrent receiver input");
      for (const connection of [db, ...stores.map(s => s.driver.db)]) {
        expect(connection.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(connection.pragma("foreign_key_check")).toEqual([]);
      }
      const report = {
        directory,
        writes,
        converted,
        stale,
        faults,
        crashes,
        reopens,
        metadataBytes,
        retained,
        plannerDiagnostics,
        exactHistoricalEvents: true,
        newerBusinessPreserved: true,
        receiverConcurrentFieldPreserved: true,
        httpAndFullReplayEqual: true,
        automaticMobileHostPending: true,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve(`../../output/replica-business/${runName}-latest.json`),
        JSON.stringify(report, null, 2)
      );
    } finally {
      await planner?.close();
      for (const sync of syncs.reverse()) await sync.stop();
      await relay?.close();
      await port.close();
      for (const store of stores.reverse()) if (store.driver.db.open) store.close();
      if (db.open) baseline.close();
    }
  },
  240000
);
