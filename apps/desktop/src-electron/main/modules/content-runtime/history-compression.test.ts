// @vitest-environment node
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import * as Y from "yjs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import {
  compressHistoryPayload,
  decodeHistoryPayload,
  MAX_HISTORY_PAYLOAD_BYTES,
} from "../history-payload";
import { compressLibraryHistory, requestHistoryCompression } from "./history-compression";
import { LibraryHistory } from "./library-history";
import { upgradeHistoryPayload } from "../main-history-payload";
import { mkdtempSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let db: Database.Database;
const now = Date.UTC(2026, 11, 30);
const cutoff = now - 30 * 86_400_000;
const historyBytes = (text = "历史正文".repeat(2000)) => {
  const doc = new Y.Doc();
  doc.getText("text").insert(0, text);
  const state = Buffer.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return state;
};
function insert(document: string, sequence: number, state: Buffer, time: number, sealed = true) {
  if (sequence === 0) {
    const id = Number(
      db
        .prepare(
          "INSERT INTO contents(create_time,update_time,content,count,ref_count) VALUES(1,1,'[]',0,1)"
        )
        .run().lastInsertRowid
    );
    db.prepare(
      "INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES(?,?,4,'[]','revision')"
    ).run(id, document);
  }
  db.prepare(
    "INSERT INTO content_history_versions(id,document_id,sequence,version_key,previous_id,checkpoint,metadata,state) VALUES(?,?,?,?,?,?,?,?)"
  ).run(
    JSON.stringify([document, `v${sequence}`]),
    document,
    sequence,
    `v${sequence}`,
    sequence ? JSON.stringify([document, `v${sequence - 1}`]) : null,
    sequence === 0 ? 1 : 0,
    JSON.stringify({ time, kind: sequence === 0 ? "baseline" : "edit", sealed }),
    state
  );
}
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(schema);
  db.exec("INSERT INTO library_identity VALUES(1,'source','baseline',NULL,1)");
});
afterEach(() => {
  if (db.open) db.close();
});

it("只压缩超过30天的固定版本，边界、近期及未封口编辑保持原字节", async () => {
  const state = historyBytes();
  insert("old", 0, state, cutoff - 1);
  insert("boundary", 0, state, cutoff);
  insert("recent", 0, state, now);
  insert("open", 0, Buffer.from([0, 0]), cutoff - 1);
  insert("open", 1, state, cutoff - 1, false);
  const metadata = db
    .prepare(
      "SELECT document_id,sequence,version_key,previous_id,target_id,checkpoint,metadata FROM content_history_versions ORDER BY document_id,sequence"
    )
    .all();
  const result = await compressLibraryHistory(db, { now });
  expect(result.compressed).toBe(1);
  const rows = db
    .prepare("SELECT document_id,sequence,state,payload_codec FROM content_history_versions")
    .all() as { document_id: string; sequence: number; state: Buffer; payload_codec: string }[];
  for (const row of rows) {
    expect(decodeHistoryPayload(row.payload_codec, row.state)).toEqual(
      row.document_id === "open" && row.sequence === 0 ? Buffer.from([0, 0]) : state
    );
    if (row.document_id !== "old") expect(row.payload_codec).toBe("raw");
  }
  expect(
    db
      .prepare(
        "SELECT document_id,sequence,version_key,previous_id,target_id,checkpoint,metadata FROM content_history_versions ORDER BY document_id,sequence"
      )
      .all()
  ).toEqual(metadata);
  const replay = new LibraryHistory(db).replay("old", 0);
  expect(replay.getText("text").toString()).toBe("历史正文".repeat(2000));
  replay.destroy();
  expect((await compressLibraryHistory(db, { now })).compressed).toBe(0);
});

it("收益不足的载荷保持raw并继续扫描后面的版本", async () => {
  const doc = new Y.Doc();
  doc.getArray("binary").insert(0, [Uint8Array.from({ length: 256 }, (_, i) => i)]);
  const noise = Buffer.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  insert("noise", 0, noise, cutoff - 2);
  insert("compressible", 0, historyBytes(), cutoff - 1);
  const result = await compressLibraryHistory(db, { now });
  expect(result.skipped).toBe(1);
  expect(result.compressed).toBe(1);
  expect(
    db.prepare("SELECT state FROM content_history_versions WHERE document_id='noise'").get()
  ).toEqual({ state: noise });
});

it("后台分批越过收益不足的记录，重复维护请求仍能处理最后的版本", async () => {
  const doc = new Y.Doc();
  doc.getArray("binary").insert(0, [Uint8Array.from({ length: 256 }, (_, i) => i)]);
  const noise = Buffer.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  const old = Date.now() - 31 * 86_400_000;
  insert("first", 0, historyBytes(), old - 1);
  for (let i = 0; i < 70; i++) insert(`noise-${i}`, 0, noise, old);
  insert("last", 0, historyBytes(), old + 1);
  db.function("request_again", () => {
    requestHistoryCompression(db);
    return 0;
  });
  db.exec(
    "CREATE TEMP TRIGGER ask_again AFTER UPDATE OF state ON content_history_versions WHEN NEW.document_id='first' BEGIN SELECT request_again(); END"
  );
  requestHistoryCompression(db);
  requestHistoryCompression(db);
  await vi.waitFor(() =>
    expect(
      db
        .prepare("SELECT payload_codec FROM content_history_versions WHERE document_id='last'")
        .get()
    ).toEqual({ payload_codec: "gzip-v1" })
  );
  expect(
    (
      db
        .prepare(
          "SELECT count(*) n FROM content_history_versions WHERE document_id LIKE 'noise-%' AND payload_codec='raw'"
        )
        .get() as { n: number }
    ).n
  ).toBe(70);
});

it("压缩期间元数据改变时放弃过期候选，不能覆盖新的历史状态", async () => {
  const state = historyBytes();
  insert("raced", 0, state, cutoff - 1);
  const pending = compressLibraryHistory(db, { now });
  db.prepare("UPDATE content_history_versions SET metadata=json_set(metadata,'$.time',?)").run(now);
  const result = await pending;
  expect(result.conflicted).toBe(1);
  expect(db.prepare("SELECT state,payload_codec FROM content_history_versions").get()).toEqual({
    state: state,
    payload_codec: "raw",
  });
});

it("SQLite写入失败保留原载荷及编码，重试可以完成", async () => {
  const state = historyBytes();
  insert("failed", 0, state, cutoff - 1);
  const before = db.prepare("SELECT * FROM content_history_versions").all();
  db.exec(
    "CREATE TEMP TRIGGER fail_compression BEFORE UPDATE ON content_history_versions BEGIN SELECT RAISE(ABORT,'disk interruption'); END"
  );
  await expect(compressLibraryHistory(db, { now })).rejects.toThrow("disk interruption");
  expect(db.prepare("SELECT * FROM content_history_versions").all()).toEqual(before);
  db.exec("DROP TRIGGER fail_compression");
  expect((await compressLibraryHistory(db, { now })).compressed).toBe(1);
});

it("旧导入留下TEXT载荷时明确拒绝，不能隐式转码后覆盖历史", async () => {
  insert("wrong-type", 0, historyBytes(), cutoff - 1);
  db.prepare("UPDATE content_history_versions SET state=?").run("异常文本".repeat(100));
  const before = db.prepare("SELECT * FROM content_history_versions").all();
  await expect(compressLibraryHistory(db, { now })).rejects.toThrow("HISTORY_PAYLOAD_INVALID");
  expect(db.prepare("SELECT * FROM content_history_versions").all()).toEqual(before);
});

it("前台事务存在或计算期间开始事务时，后台维护不参与该事务", async () => {
  const state = historyBytes();
  insert("foreground", 0, state, cutoff - 1);
  db.exec("BEGIN IMMEDIATE");
  expect((await compressLibraryHistory(db, { now })).deferred).toBe(true);
  db.exec("ROLLBACK");
  const pending = compressLibraryHistory(db, { now });
  db.exec("BEGIN IMMEDIATE");
  expect((await pending).deferred).toBe(true);
  expect(db.prepare("SELECT payload_codec FROM content_history_versions").get()).toEqual({
    payload_codec: "raw",
  });
  db.exec("ROLLBACK");
});

it("另一连接持有写锁时让位，并恢复前台连接的busy timeout", async () => {
  const state = historyBytes();
  insert("locked", 0, state, cutoff - 1);
  const root = mkdtempSync(join(tmpdir(), "tau-history-busy-"));
  const file = join(root, "library.db");
  await db.backup(file);
  const readonly = new Database(file, { readonly: true });
  try {
    expect((await compressLibraryHistory(readonly, { now })).deferred).toBe(true);
  } finally {
    readonly.close();
  }
  const maintenance = new Database(file),
    writer = new Database(file);
  try {
    maintenance.pragma("busy_timeout=321");
    writer.exec("BEGIN IMMEDIATE");
    const result = await compressLibraryHistory(maintenance, { now });
    expect(result.deferred).toBe(true);
    expect(result.compressed).toBe(0);
    expect(maintenance.pragma("busy_timeout", { simple: true })).toBe(321);
    expect(maintenance.prepare("SELECT state FROM content_history_versions").get()).toEqual({
      state: state,
    });
  } finally {
    if (writer.inTransaction) writer.exec("ROLLBACK");
    maintenance.close();
    writer.close();
    unlinkSync(file);
    rmdirSync(root);
  }
});

it.each(["close", "abort", "switch"])("计算期间%s时不向过期资料库写回", async action => {
  insert("stopped", 0, historyBytes(), cutoff - 1);
  const controller = new AbortController();
  const pending = compressLibraryHistory(db, { now, signal: controller.signal });
  if (action === "close") db.close();
  else if (action === "abort") controller.abort();
  else db.exec("UPDATE library_identity SET source_id='other'");
  expect((await pending).compressed).toBe(0);
});

it("旧布局改名升级保留原始载荷和版本链，失败事务整体回滚", () => {
  const legacy = new Database(":memory:");
  try {
    legacy.pragma("foreign_keys=OFF");
    legacy.exec(
      "CREATE TABLE content_history_versions(document_id TEXT,sequence INTEGER,version_key TEXT,previous_key TEXT,target_key TEXT,checkpoint INTEGER,state BLOB,metadata TEXT)"
    );
    const state = historyBytes();
    legacy
      .prepare(
        "INSERT INTO content_history_versions VALUES('old',0,'base',NULL,NULL,1,?,'{\"kind\":\"baseline\"}')"
      )
      .run(state);
    expect(() =>
      legacy.transaction(() => {
        upgradeHistoryPayload(legacy);
        throw new Error("interrupted");
      })()
    ).toThrow("interrupted");
    expect(legacy.prepare("SELECT state FROM content_history_versions").get()).toEqual({ state });
    legacy.transaction(() => upgradeHistoryPayload(legacy))();
    expect(
      legacy.prepare("SELECT state,payload_codec FROM content_history_versions").get()
    ).toEqual({ state: state, payload_codec: "raw" });
    legacy.transaction(() => upgradeHistoryPayload(legacy))();
    expect(legacy.prepare("SELECT count(*) n FROM content_history_versions").get()).toEqual({
      n: 1,
    });
  } finally {
    legacy.close();
  }
});

it("压缩格式完整回环，损坏、未知编码和超限头拒绝解压", async () => {
  const raw = historyBytes();
  const encoded = await compressHistoryPayload(raw);
  if (!encoded) throw new Error("Fixture should compress");
  expect(decodeHistoryPayload("gzip-v1", encoded)).toEqual(raw);
  for (const offset of [4, 36, encoded.length - 5]) {
    const broken = Buffer.from(encoded);
    broken[offset] ^= 0xff;
    expect(() => decodeHistoryPayload("gzip-v1", broken)).toThrow("HISTORY_PAYLOAD_INVALID");
  }
  const oversized = Buffer.from(encoded);
  oversized.writeUInt32LE(MAX_HISTORY_PAYLOAD_BYTES + 1, 0);
  expect(() => decodeHistoryPayload("gzip-v1", oversized)).toThrow("HISTORY_PAYLOAD_INVALID");
  const undersized = Buffer.from(encoded);
  undersized.writeUInt32LE(1, 0);
  expect(() => decodeHistoryPayload("gzip-v1", undersized)).toThrow("HISTORY_PAYLOAD_INVALID");
  expect(() => decodeHistoryPayload("future", encoded)).toThrow("HISTORY_PAYLOAD_INVALID");
  await expect(compressHistoryPayload(Buffer.alloc(MAX_HISTORY_PAYLOAD_BYTES + 1))).rejects.toThrow(
    "HISTORY_PAYLOAD_INVALID"
  );
});

it("最大合法载荷可以解压，损坏版本回放失败时原记录保持不变", async () => {
  const large = Buffer.alloc(MAX_HISTORY_PAYLOAD_BYTES, 0x61);
  const largeEncoded = await compressHistoryPayload(large);
  if (!largeEncoded) throw new Error("large fixture did not compress");
  expect(hashBytes(decodeHistoryPayload("gzip-v1", largeEncoded))).toBe(hashBytes(large));
  const state = historyBytes();
  insert("damaged", 0, state, cutoff - 1);
  const encoded = await compressHistoryPayload(state);
  if (!encoded) throw new Error("fixture did not compress");
  const damaged = Buffer.from(encoded);
  damaged[4] ^= 0xff;
  db.prepare("UPDATE content_history_versions SET state=?,payload_codec='gzip-v1'").run(damaged);
  expect(() => new LibraryHistory(db).replay("damaged", 0)).toThrow("HISTORY_PAYLOAD_INVALID");
  expect(db.prepare("SELECT state,payload_codec FROM content_history_versions").get()).toEqual({
    state: damaged,
    payload_codec: "gzip-v1",
  });
});

function hashBytes(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}
