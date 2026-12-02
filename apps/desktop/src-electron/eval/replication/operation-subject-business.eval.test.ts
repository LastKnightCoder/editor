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
import { ensureMainSchema } from "../../main/modules/main-schema";
import {
  prepareLegacyOperations,
  requirePreparedOperations,
} from "../../main/modules/database-replication/operation-preparation";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { operationCountPolicies } from "./operation-counts-fixture";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { operationCountProjection } from "../../main/modules/database-replication/operation-count-projection";
import OperationTable from "../../main/modules/tables/operation";
import { LibraryMemorySources } from "../../main/modules/assistant-memory/sources";

async function checksum(path: string) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest("hex");
}
const json = (value: unknown) =>
  JSON.stringify(value, (_key, item) =>
    typeof item === "bigint" ? { integer: String(item) } : item
  );
function rawDigest(db: Database.Database, table: string, columns?: string[], high?: bigint) {
  const names =
    columns ?? (db.pragma(`table_info(${table})`) as { name: string }[]).map(column => column.name);
  if (!names.length) throw new Error("原始字节扫描为空");
  const fields = names.flatMap((name, index) => [
      `typeof("${name}") AS t${index}`,
      `hex(CAST("${name}" AS BLOB)) AS b${index}`,
    ]),
    hash = createHash("sha256");
  for (const row of db
    .prepare(
      `SELECT ${fields.join(",")} FROM ${table}${high === undefined ? "" : " WHERE id<=?"} ORDER BY "${names[0]}"`
    )
    .iterate(...(high === undefined ? [] : [high])))
    hash.update(json(row));
  return hash.digest("hex");
}
it.runIf(
  Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE) &&
    process.env.TAU_OPERATION_SUBJECT_BUSINESS === "1"
)(
  "完整实际备份的旧活动分页整理保全原始证据，新增正文活动由真实 Session 增量接收",
  async () => {
    const sourcePath = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!sourcePath) throw new Error("安全只读来源缺失");
    const sourceHash = await checksum(sourcePath);
    const directory = resolve(
      "../../output/replica-business/operation-subject-business",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const source = new Database(sourcePath, { readonly: true, fileMustExist: true });
    source.defaultSafeIntegers();
    let left: ReplicaDriver | undefined,
      right: ReplicaDriver | undefined,
      preparationDb: Database.Database | undefined;
    try {
      const columns = (source.pragma("table_info(operation)") as { name: string }[]).map(
          column => column.name
        ),
        high = source.prepare("SELECT max(id) FROM operation").pluck().get() as bigint,
        rows = Number(source.prepare("SELECT count(*) FROM operation").pluck().get()),
        original = rawDigest(source, "operation", columns),
        contents = rawDigest(source, "contents");
      await source.backup(join(directory, "left.db"));
      let raw = new Database(join(directory, "left.db"));
      preparationDb = raw;
      ensureMainSchema(raw);
      expect(
        raw.prepare("SELECT count(*) FROM operation WHERE subject IS NULL").pluck().get()
      ).toBe(rows);
      let after: string | undefined,
        prepared = 0,
        pages = 0,
        reopens = 0;
      const durations: number[] = [],
        issues: unknown[] = [];
      const started = performance.now();
      for (;;) {
        const begin = performance.now(),
          page = prepareLegacyOperations(raw, after, 500);
        durations.push(performance.now() - begin);
        after = page.afterId;
        prepared += page.prepared;
        issues.push(...page.issues);
        pages++;
        if (pages === 3) {
          const first = raw
            .prepare("SELECT subject FROM operation ORDER BY id LIMIT 1")
            .pluck()
            .get();
          raw.close();
          raw = new Database(join(directory, "left.db"));
          preparationDb = raw;
          expect(
            raw.prepare("SELECT subject FROM operation ORDER BY id LIMIT 1").pluck().get()
          ).toBe(first);
          reopens++;
        }
        if (!page.hasMore) break;
        if (pages % 8 === 0) await setImmediate();
      }
      const continuing = raw;
      expect(issues).toEqual([]);
      expect(prepared).toBe(rows);
      requirePreparedOperations(continuing);
      expect(
        continuing
          .prepare(
            "SELECT count(*) FROM operation WHERE json_extract(subject,'$.kind')<>'legacy' OR json_extract(subject,'$.target') IS NOT NULL"
          )
          .pluck()
          .get()
      ).toBe(0);
      expect(
        continuing
          .prepare(
            "SELECT count(*) FROM operation WHERE json_extract(subject,'$.key') IS NOT json_array(typeof(operation_content_type),hex(CAST(operation_content_type AS BLOB)),typeof(operation_id),hex(CAST(operation_id AS BLOB)))"
          )
          .pluck()
          .get()
      ).toBe(0);
      expect(rawDigest(continuing, "operation", columns, high)).toBe(original);
      expect(rawDigest(continuing, "contents")).toBe(contents);
      const preparationMs = performance.now() - started;
      continuing.exec(
        "CREATE TABLE subject_capture_receipts(id INTEGER PRIMARY KEY,payload BLOB NOT NULL)"
      );
      await continuing.backup(join(directory, "right.db"));
      left = new ReplicaDriver({}, continuing);
      right = new ReplicaDriver({}, join(directory, "right.db"));
      const profile = await compileReplicationProfile(
          readReplicationCatalog(left.db),
          operationCountPolicies(left),
          async bytes => createHash("sha256").update(bytes).digest("hex")
        ),
        projection = operationCountProjection(right.db, profile);
      const contentId = left.db
        .prepare("SELECT id FROM contents WHERE ref_count>0 ORDER BY id LIMIT 1")
        .pluck()
        .get() as bigint;
      if (contentId === undefined) throw new Error("实际正文不存在");
      let sourceRollbacks = 0,
        receiveRollbacks = 0,
        duplicates = 0;
      for (let index = 0; index < 64; index++) {
        const sender = left,
          receiver = right;
        const capture = (fail: boolean) =>
          sender.db.transaction(() => {
            sender.start(["operation"]);
            try {
              sender.db
                .prepare(
                  "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(?,?,'content','update')"
                )
                .run(Date.now(), contentId);
              const bytes = sender.take();
              sender.db
                .prepare("INSERT INTO subject_capture_receipts VALUES(?,?)")
                .run(index, bytes);
              if (fail) throw new Error("subject-business-capture");
              return bytes;
            } finally {
              sender.stop();
            }
          })();
        if (index % 13 === 0) {
          expect(() => capture(true)).toThrow("subject-business-capture");
          sourceRollbacks++;
        }
        const bytes = capture(false);
        writeFileSync(join(directory, `delta-${index}.bin`), bytes);
        const install = (fail: boolean) =>
          receiver.db.transaction(() => {
            const known = receiver.db
              .prepare("SELECT payload FROM subject_capture_receipts WHERE id=?")
              .pluck()
              .get(index) as Buffer | undefined;
            if (known) {
              expect(known.equals(bytes)).toBe(true);
              return;
            }
            receiver.applyVerified(bytes, ["operation"]);
            projection.apply(receiver.inspect(bytes));
            receiver.db
              .prepare("INSERT INTO subject_capture_receipts VALUES(?,?)")
              .run(index, bytes);
            if (fail) throw new Error("subject-business-apply");
          })();
        if (index % 11 === 0) {
          const before = right.db.prepare("SELECT count(*) FROM operation").pluck().get();
          expect(() => install(true)).toThrow("subject-business-apply");
          expect(right.db.prepare("SELECT count(*) FROM operation").pluck().get()).toBe(before);
          receiveRollbacks++;
        }
        install(false);
        if (index % 8 === 0) {
          install(false);
          duplicates++;
        }
        if (index % 8 === 7) await setImmediate();
      }
      for (const peer of [left, right]) {
        expect(rawDigest(peer.db, "operation", columns, high)).toBe(original);
        expect(rawDigest(peer.db, "contents")).toBe(contents);
        expect(
          peer.db
            .prepare(
              "SELECT count(*) FROM operation WHERE id>? AND json_extract(subject,'$.table')='contents' AND json_extract(subject,'$.target')=?"
            )
            .pluck()
            .get(high, String(contentId))
        ).toBe(64n);
        expect(peer.db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(peer.db.pragma("foreign_key_check")).toEqual([]);
      }
      expect(rawDigest(left.db, "operation")).toBe(rawDigest(right.db, "operation"));
      expect(OperationTable.getOperationDailyCounts(left.db, 2026)).toEqual(
        OperationTable.getOperationDailyCounts(right.db, 2026)
      );
      const visibleActivities = new LibraryMemorySources(left.db).list("activity", "", 10);
      expect(visibleActivities).toHaveLength(1);
      expect(visibleActivities[0].id.startsWith(String(contentId) + ":")).toBe(true);
      expect(await checksum(sourcePath)).toBe(sourceHash);
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            sourcePath,
            sourceHash,
            sourceUnchanged: true,
            originalRows: rows,
            originalHigh: String(high),
            originalColumns: columns,
            originalRawDigest: original,
            contentsRawDigest: contents,
            prepared,
            pages,
            reopens,
            preparationMs,
            largestObservedPageMs: Math.max(...durations),
            issues,
            sourceTransactions: 64,
            sourceRollbacks,
            receiveRollbacks,
            duplicates,
            contentId: String(contentId),
            scope:
              "Full isolated actual backup, bounded resumable legacy subject preparation and raw production Session capture/apply with transaction-local receipts. Original raw values remain, same physical addresses. Generic remapping/concurrency is established separately, not full-library bootstrap or production mobile preparation service.",
          },
          null,
          2
        )
      );
    } finally {
      left?.close();
      right?.close();
      if (preparationDb?.open) preparationDb.close();
      source.close();
    }
  },
  300000
);
