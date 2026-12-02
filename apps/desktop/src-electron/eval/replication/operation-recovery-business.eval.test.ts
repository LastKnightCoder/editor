// @vitest-environment jsdom
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { ensureMainSchema } from "../../main/modules/main-schema";
import {
  prepareLegacyOperations,
  type OperationPreparationPage,
} from "../../main/modules/database-replication/operation-preparation";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { nativePeerRequest } from "../../main/modules/database-replication/native-endpoint";
import OperationTable from "../../main/modules/tables/operation";
import { OperationPreparationService } from "../../main/modules/database-replication/operation-preparation-service";

async function checksum(path: string) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest("hex");
}
const json = (value: unknown) =>
  JSON.stringify(value, (_key, item) =>
    typeof item === "bigint" ? { integer: String(item) } : item
  );
function raw(db: Database.Database, table: string, columns?: string[], high?: bigint) {
  const names =
    columns ?? (db.pragma(`table_info(${table})`) as { name: string }[]).map(column => column.name);
  if (!names.length) throw new Error("实际来源扫描为空");
  const fields = names.flatMap((name, index) => [
      `typeof("${name}") AS t${index}`,
      `hex(CAST("${name}" AS BLOB)) AS b${index}`,
    ]),
    hash = createHash("sha256");
  for (const row of db
    .prepare(
      `SELECT ${fields.join(",")} FROM ${table}${high === undefined ? "" : " WHERE id>0 AND id<=?"} ORDER BY "${names[0]}"`
    )
    .iterate(...(high === undefined ? [] : [high])))
    hash.update(json(row));
  return hash.digest("hex");
}
it.runIf(
  Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE) &&
    (process.env.TAU_OPERATION_RECOVERY_BUSINESS === "1" ||
      process.env.TAU_OPERATION_BACKGROUND_BUSINESS === "1")
)(
  "实际完整备份的桌面和原生分页保全一致，中断与分片故障后原始活动正文仍完整",
  async () => {
    const sourcePath = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    const automatic = process.env.TAU_OPERATION_BACKGROUND_BUSINESS === "1";
    if (!sourcePath) throw new Error("安全只读来源缺失");
    const sourceChecksum = await checksum(sourcePath);
    const directory = resolve(
        automatic
          ? "../../output/replica-business/operation-background-business"
          : "../../output/replica-business/operation-recovery-business",
        randomUUID()
      ),
      nativeDirectory = join(directory, "native");
    mkdirSync(nativeDirectory, { recursive: true });
    const source = new Database(sourcePath, { readonly: true, fileMustExist: true });
    source.defaultSafeIntegers();
    const columns = (source.pragma("table_info(operation)") as { name: string }[]).map(
        column => column.name
      ),
      originalCount = Number(source.prepare("SELECT count(*) FROM operation").pluck().get()),
      high = source.prepare("SELECT max(id) FROM operation").pluck().get() as bigint,
      original = raw(source, "operation", columns),
      contents = raw(source, "contents");
    let desktop: Database.Database | undefined,
      nativePeer: Awaited<ReturnType<typeof openRustReplicaPeer>> | undefined;
    let worker: OperationPreparationService | undefined;
    try {
      await source.backup(join(directory, "desktop.db"));
      desktop = new Database(join(directory, "desktop.db"));
      ensureMainSchema(desktop);
      const sourceId = "actual-copy-source";
      desktop
        .prepare(
          "INSERT OR REPLACE INTO schema_meta(key,value,updated_at)VALUES('operation_subject_source',?,1),('local_generation','generation',1)"
        )
        .run(sourceId);
      const at = new Date(2026, 1, 1, 12).getTime();
      const writable = desktop;
      desktop.transaction(() => {
        for (let index = 0; index < 64; index++) {
          const id = -64 + index,
            kind = index % 4;
          if (kind === 0)
            writable
              .prepare(
                "INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action,subject)VALUES(?,?,?,CAST(? AS TEXT),'update',NULL)"
              )
              .run(id, at, index, Buffer.from([97, 255, 0, index]));
          else if (kind === 1)
            writable
              .prepare(
                "INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action,subject)VALUES(?,?,?,'content',?,NULL)"
              )
              .run(id, at, index, "x".repeat(70000 + index));
          else if (kind === 2)
            writable
              .prepare(
                "INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action,subject)VALUES(?,?,?,'content','update',NULL)"
              )
              .run(id, at, Buffer.alloc(70000 + index, index));
          else
            writable
              .prepare(
                "INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action,subject)VALUES(?,?,?,'content','update',NULL)"
              )
              .run(id, at, index);
        }
      })();
      // 来源触发器只服务后续新活动；探针和旧行都按首次准备材料处理。
      desktop.exec(
        "UPDATE operation SET subject=NULL WHERE id<0;CREATE TRIGGER fail_actual_recovery BEFORE INSERT ON recovery_record_parts WHEN NEW.part_index=1 BEGIN SELECT RAISE(ABORT,'actual-recovery-failure');END"
      );
      await desktop.backup(join(nativeDirectory, "main.db"));
      nativePeer = await openRustReplicaPeer(nativeDirectory, MAIN_SQL);
      if (automatic)
        worker = new OperationPreparationService(
          () => (desktop?.open ? new Map([["actual", desktop]]) : new Map()),
          500
        );
      expect(() =>
        worker
          ? worker.flush()
          : prepareLegacyOperations(desktop as Database.Database, undefined, 100)
      ).toThrow("actual-recovery-failure");
      await expect(
        nativePeerRequest(nativePeer.connection, {
          command: automatic ? "prepareOperationsBackground" : "prepareOperations",
          limit: 100,
          expectedGeneration: "generation",
        })
      ).rejects.toThrow("actual-recovery-failure");
      for (const table of ["operation_recovery", "recovery_records", "recovery_record_parts"])
        expect(desktop.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(0);
      expect(
        desktop
          .prepare("SELECT count(*) FROM operation WHERE id<0 AND subject IS NULL")
          .pluck()
          .get()
      ).toBe(64);
      await nativePeer.close();
      nativePeer = undefined;
      const repair = new Database(join(nativeDirectory, "main.db"));
      repair.exec("DROP TRIGGER fail_actual_recovery");
      repair.close();
      desktop.exec("DROP TRIGGER fail_actual_recovery");
      nativePeer = await openRustReplicaPeer(nativeDirectory, MAIN_SQL);
      const preparationStats = automatic
        ? OperationTable.getOperationDailyCounts(desktop, 2026)
        : undefined;
      let statisticsCheckpoints = 0;
      worker?.start();
      let afterId: string | undefined,
        prepared = 0,
        recovered = 0,
        pages = 0,
        reopens = 1;
      const pageTimings: { desktop?: number; native: number }[] = [];
      for (;;) {
        const start = performance.now(),
          left = automatic ? undefined : prepareLegacyOperations(desktop, afterId, 500),
          middle = performance.now(),
          right = (await nativePeerRequest(nativePeer.connection, {
            command: automatic ? "prepareOperationsBackground" : "prepareOperations",
            afterId,
            limit: 500,
            expectedGeneration: "generation",
          })) as OperationPreparationPage;
        pageTimings.push({
          ...(automatic ? {} : { desktop: middle - start }),
          native: performance.now() - middle,
        });
        if (left) expect(right).toEqual(left);
        else expect(right).toMatchObject({ phase: "prepared" });
        prepared += right.prepared;
        recovered += right.recovered;
        afterId = right.afterId;
        pages++;
        if (preparationStats && pages % 128 === 0) {
          expect(OperationTable.getOperationDailyCounts(desktop, 2026)).toEqual(preparationStats);
          statisticsCheckpoints++;
        }
        if (pages === 3) {
          await nativePeer.close();
          worker?.stop();
          desktop.close();
          desktop = new Database(join(directory, "desktop.db"));
          worker?.start();
          nativePeer = await openRustReplicaPeer(nativeDirectory, MAIN_SQL);
          reopens++;
        }
        if (!right.hasMore) break;
        if (pages % 8 === 0) await setImmediate();
      }
      if (worker) {
        await vi.waitFor(
          () =>
            expect(
              desktop?.prepare("SELECT count(*) FROM operation WHERE subject IS NULL").pluck().get()
            ).toBe(0),
          { timeout: 220000 }
        );
        worker.stop();
      }
      expect(prepared).toBe(originalCount + 16);
      expect(recovered).toBe(48);
      await nativePeer.close();
      nativePeer = undefined;
      const native = new Database(join(nativeDirectory, "main.db"), {
        readonly: true,
        fileMustExist: true,
      });
      native.defaultSafeIntegers();
      desktop.defaultSafeIntegers();
      try {
        for (const db of [desktop, native]) {
          expect(raw(db, "operation", columns, high)).toBe(original);
          expect(raw(db, "contents")).toBe(contents);
          expect(
            db.prepare("SELECT count(*) FROM operation WHERE subject IS NULL").pluck().get()
          ).toBe(0n);
          expect(db.prepare("SELECT count(*) FROM operation_recovery").pluck().get()).toBe(48n);
          const archive = new RecoveryRowStore(db, sourceId, new Set(["operation"]));
          for (const row of db.prepare("SELECT id FROM recovery_records").iterate() as Iterable<{
            id: string;
          }>)
            archive.verify(row.id);
          expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
          expect(db.pragma("foreign_key_check")).toEqual([]);
        }
        for (const table of [
          "operation",
          "operation_recovery",
          "recovery_records",
          "recovery_record_parts",
        ])
          expect(raw(desktop, table)).toBe(raw(native, table));
        const stats = OperationTable.getOperationDailyCounts(desktop, 2026);
        if (preparationStats) expect(stats).toEqual(preparationStats);
        expect(stats.length).toBeGreaterThan(0);
        const readonlyChanges = native.prepare("SELECT total_changes()").pluck().get();
        expect(readonlyChanges).toBe(0n);
        expect(await checksum(sourcePath)).toBe(sourceChecksum);
        writeFileSync(
          join(directory, "summary.json"),
          JSON.stringify(
            {
              sourcePath,
              sourceChecksum,
              sourceUnchanged: true,
              automaticDesktopLifecycle: automatic,
              nativeBackgroundPages: automatic,
              statisticsCheckpoints,
              originalCount,
              originalHigh: String(high),
              originalColumns: columns,
              originalRawDigest: original,
              contentsRawDigest: contents,
              probeActivities: 64,
              recovered,
              prepared,
              pages,
              reopens,
              injectedPartFailures: 2,
              pageTimings,
              allRawOriginalsPreserved: true,
              desktopNativePacketsEqual: true,
              scope:
                "Actual complete isolated backup with production desktop/native preparation, stale-scope proof in separate contracts, partition failure and restart. Added malformed/oversized probes are synthetic; actual phone and full generic library bootstrap remain separate.",
            },
            null,
            2
          )
        );
      } finally {
        native.close();
      }
    } finally {
      worker?.stop();
      if (desktop?.open) desktop.close();
      await nativePeer?.close();
      source.close();
    }
  },
  300000
);
