// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { compileReplicationProfile } from "@tau/db-schema/replication";
import OperationTable from "../../main/modules/tables/operation";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { operationCountPolicies } from "./operation-counts-fixture";
import { operationCountProjection } from "../../main/modules/database-replication/operation-count-projection";
import { readReplicationCatalog } from "@tau/database-replication/catalog";

async function checksum(path: string) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest("hex");
}
const json = (value: unknown) =>
  JSON.stringify(value, (_key, item) =>
    typeof item === "bigint" ? { integer: String(item) } : item
  );
function digest(db: Database.Database, table: string, until?: bigint, originalColumns?: string[]) {
  const hash = createHash("sha256");
  const columns =
    originalColumns ??
    (db.pragma(`table_info(${table})`) as { name: string }[]).map(column => column.name);
  if (!columns.length) throw new Error("扫描为空");
  const fields = columns.flatMap((name, index) => [
    `typeof(\"${name}\") AS t${index}`,
    `hex(CAST(\"${name}\" AS BLOB)) AS b${index}`,
  ]);
  for (const row of db
    .prepare(
      `SELECT ${fields.join(",")} FROM ${table}${until === undefined ? "" : " WHERE id<=?"} ORDER BY \"${columns[0]}\"`
    )
    .iterate(...(until === undefined ? [] : [until])))
    hash.update(json(row));
  return hash.digest("hex");
}
function oracle(db: Database.Database, year: number) {
  const days = new Map<string, Set<string>>();
  for (const row of db
    .prepare(
      "SELECT operation_time,operation_id,operation_content_type FROM operation WHERE operation_time>=? AND operation_time<?"
    )
    .iterate(new Date(year, 0, 1).getTime(), new Date(year + 1, 0, 1).getTime()) as Iterable<{
    operation_time: bigint;
    operation_id: bigint | null;
    operation_content_type: string | null;
  }>) {
    const date = new Date(Number(row.operation_time)),
      day = `${year}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    const set = days.get(day) ?? new Set<string>();
    set.add(json([row.operation_content_type, row.operation_id]));
    days.set(day, set);
  }
  return [...days]
    .map(([time, subjects]) => ({ time, count: subjects.size }))
    .sort((a, b) => b.time.localeCompare(a.time));
}
it.runIf(
  Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE) &&
    process.env.TAU_OPERATION_COUNTS_STRESS === "1"
)(
  "实际大库的历史统计升级、同事务活动增量、缓存复用、失败重试和只读来源保全",
  async () => {
    const sourcePath = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!sourcePath) throw new Error("需要安全只读来源");
    const sourceChecksum = await checksum(sourcePath);
    const directory = resolve(
      "../../output/replica-business/operation-counts-business",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const source = new Database(sourcePath, { readonly: true, fileMustExist: true });
    source.defaultSafeIntegers();
    let left: ReplicaDriver | undefined, right: ReplicaDriver | undefined;
    try {
      const operationColumns = (source.pragma("table_info(operation)") as { name: string }[]).map(
        column => column.name
      );
      const original = digest(source, "operation"),
        notes = digest(source, "contents"),
        high = source.prepare("SELECT max(id) FROM operation").pluck().get() as bigint;
      await source.backup(join(directory, "left.db"));
      const raw = new Database(join(directory, "left.db"));
      ensureMainSchema(raw);
      raw.exec("CREATE TABLE count_capture_receipts(id INTEGER PRIMARY KEY,payload BLOB NOT NULL)");
      await raw.backup(join(directory, "right.db"));
      left = new ReplicaDriver({}, raw);
      right = new ReplicaDriver({}, join(directory, "right.db"));
      const policies = operationCountPolicies(left),
        profile = await compileReplicationProfile(
          readReplicationCatalog(left.db),
          policies,
          async bytes => createHash("sha256").update(bytes).digest("hex")
        );
      const projection = operationCountProjection(right.db, profile);
      right.db.transaction(() => projection.apply(undefined))();
      const timings: { phase: string; elapsedMs: number }[] = [];
      const run = (db: Database.Database, phase: string) => {
        const start = performance.now();
        const value = OperationTable.getOperationDailyCounts(db, 2026);
        timings.push({ phase, elapsedMs: performance.now() - start });
        return value;
      };
      expect(run(left.db, "cold-left")).toEqual(oracle(left.db, 2026));
      expect(run(right.db, "cold-right")).toEqual(oracle(right.db, 2026));
      const cacheBefore = digest(left.db, "operation_daily_counts");
      for (let repeat = 0; repeat < 5; repeat++) run(left.db, "warm-left");
      expect(digest(left.db, "operation_daily_counts")).toBe(cacheBefore);
      let sourceFailures = 0,
        targetFailures = 0,
        duplicates = 0;
      const sourcePeer = left,
        targetPeer = right;
      for (let index = 0; index < 64; index++) {
        const at = new Date(2026, 0, 1 + (index % 16), 12).getTime();
        const capture = (fail: boolean) =>
          sourcePeer.db.transaction(() => {
            sourcePeer.start(["operation"]);
            try {
              sourcePeer.db
                .prepare(
                  "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(?,?,?,?)"
                )
                .run(at, index % 8, index % 2 ? "sync-probe-card" : "sync-probe-article", "probe");
              const bytes = sourcePeer.take();
              sourcePeer.db
                .prepare("INSERT INTO count_capture_receipts VALUES(?,?)")
                .run(index, bytes);
              if (fail) throw new Error("actual-capture-persist-failure");
              return bytes;
            } finally {
              sourcePeer.stop();
            }
          })();
        if (index % 13 === 0) {
          const rows = left.db.prepare("SELECT count(*) FROM operation").pluck().get(),
            cache = digest(left.db, "operation_daily_counts");
          expect(() => capture(true)).toThrow("actual-capture-persist-failure");
          expect(left.db.prepare("SELECT count(*) FROM operation").pluck().get()).toBe(rows);
          expect(digest(left.db, "operation_daily_counts")).toBe(cache);
          sourceFailures++;
        }
        const bytes = capture(false);
        writeFileSync(join(directory, `delta-${index}.bin`), bytes);
        const install = (fail: boolean) =>
          targetPeer.db.transaction(() => {
            const known = targetPeer.db
              .prepare("SELECT payload FROM count_capture_receipts WHERE id=?")
              .pluck()
              .get(index) as Buffer | undefined;
            if (known) {
              expect(known.equals(bytes)).toBe(true);
              return;
            }
            targetPeer.applyVerified(bytes, ["operation"]);
            projection.apply(targetPeer.inspect(bytes));
            targetPeer.db
              .prepare("INSERT INTO count_capture_receipts VALUES(?,?)")
              .run(index, bytes);
            if (fail) throw new Error("actual-projection-failure");
          })();
        if (index % 11 === 0) {
          const rows = right.db.prepare("SELECT count(*) FROM operation").pluck().get(),
            cache = digest(right.db, "operation_daily_counts");
          expect(() => install(true)).toThrow("actual-projection-failure");
          expect(right.db.prepare("SELECT count(*) FROM operation").pluck().get()).toBe(rows);
          expect(digest(right.db, "operation_daily_counts")).toBe(cache);
          targetFailures++;
        }
        install(false);
        if (index % 8 === 0) {
          install(false);
          duplicates++;
        }
        if (index % 8 === 7) {
          expect(run(left.db, "source-after-append")).toEqual(
            run(right.db, "receive-after-append")
          );
          await setImmediate();
        }
      }
      const counts = run(left.db, "final-left");
      expect(counts).toEqual(oracle(left.db, 2026));
      expect(run(right.db, "final-right")).toEqual(counts);
      expect(digest(left.db, "operation")).toBe(digest(right.db, "operation"));
      for (const peer of [left, right]) {
        expect(digest(peer.db, "operation", high, operationColumns)).toBe(original);
        expect(digest(peer.db, "contents")).toBe(notes);
        expect(peer.db.prepare("SELECT count(*) FROM count_capture_receipts").pluck().get()).toBe(
          64n
        );
        expect(peer.db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(peer.db.pragma("foreign_key_check")).toEqual([]);
      }
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            sourcePath,
            sourceChecksum: await checksum(sourcePath),
            sourceUnchanged: true,
            originalRows: Number(source.prepare("SELECT count(*) FROM operation").pluck().get()),
            originalHigh: String(high),
            originalRawDigest: original,
            contentsRawDigest: notes,
            transactions: 64,
            sourceFailures,
            targetFailures,
            duplicates,
            timings,
            counts,
            scope:
              "Production statistics on the full isolated backup with real SQLite Session capture/apply and transaction-local durable packet receipts. Source operation bytes/notes retained; same addresses, sequential append probes. Does not prove immutable operation identity, deleted target remapping or full-library activation.",
          },
          null,
          2
        )
      );
    } finally {
      left?.close();
      right?.close();
      source.close();
    }
    expect(await checksum(sourcePath)).toBe(sourceChecksum);
  },
  240000
);
