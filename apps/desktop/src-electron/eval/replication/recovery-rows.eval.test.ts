import { afterEach, expect, it } from "vitest";
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import recoverySql from "@tau/db-schema/schema/main/57_recovery_records.sql?raw";
import declarations from "@tau/db-schema/schema/main/57_recovery_records.replication";
import {
  RECOVERY_PART_BYTES,
  readRecoveryHeader,
  decodeRecoveryRecord,
} from "@tau/db-schema/recovery";
import { canonicalJson } from "@tau/db-schema/replication";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import type { ReplicaStore } from "@tau/database-replication/store";
import { peer, policies, namespace } from "./fixture";

const databases: Database.Database[] = [],
  stores: ReplicaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
  for (const db of databases.splice(0)) if (db.open) db.close();
});
const sourceSchema =
  "CREATE TABLE old_values(id INTEGER PRIMARY KEY,wide INTEGER,real_value REAL,bytes BLOB,text_value TEXT,nullable TEXT,empty_text TEXT,empty_blob BLOB,integral_real REAL)";
function database(encoding = "UTF-8") {
  const db = new Database(":memory:");
  databases.push(db);
  db.pragma(`encoding='${encoding}'`);
  db.exec(recoverySql + sourceSchema);
  return db;
}
const archive = (db: Database.Database) =>
  new RecoveryRowStore(db, "library-origin", new Set(["old_values"]));

it("保全并还原整数极值、实数位型、坏 UTF8 文本和空值，不以 JSON number 或转码损坏原件", () => {
  const db = database();
  db.prepare(
    "INSERT INTO old_values VALUES(1,?,?,?,CAST(x'61FF0062' AS TEXT),NULL,'',x'',1.0)"
  ).run(9223372036854775807n, Infinity, Buffer.from([0, 255, 1, 128]));
  const store = archive(db),
    result = store.capture({ table: "old_values", key: [1n] }, "missing-owner", "todo:220"),
    read = store.read(result.id);
  expect(read.header).toMatchObject({
    source: "library-origin",
    table: "old_values",
    encoding: "UTF-8",
  });
  expect(read.values).toEqual([
    { type: "integer", value: "1" },
    { type: "integer", value: "9223372036854775807" },
    { type: "real", bits: "7ff0000000000000" },
    { type: "blob", bytes: Uint8Array.from([0, 255, 1, 128]) },
    { type: "text", bytes: Uint8Array.from([97, 255, 0, 98]) },
    { type: "null" },
    { type: "text", bytes: new Uint8Array() },
    { type: "blob", bytes: new Uint8Array() },
    { type: "real", bits: "3ff0000000000000" },
  ]);
  const restored = database();
  const values = read.values.map(value =>
    value.type === "integer"
      ? BigInt(value.value)
      : value.type === "real"
        ? Buffer.from(value.bits, "hex").readDoubleBE()
        : value.type === "null"
          ? null
          : Buffer.from(value.bytes)
  );
  restored
    .prepare("INSERT INTO old_values VALUES(?,?,?,?,CAST(? AS TEXT),?,CAST(? AS TEXT),?,?)")
    .run(...values);
  const sql =
    "SELECT id,wide,typeof(wide) AS wt,real_value,typeof(real_value) AS rt,hex(bytes) AS bytes,hex(CAST(text_value AS BLOB)) AS text,nullable,typeof(empty_text) AS et,typeof(empty_blob) AS eb,integral_real,typeof(integral_real) AS ir FROM old_values";
  expect(restored.prepare(sql).safeIntegers(true).get()).toEqual(
    db.prepare(sql).safeIntegers(true).get()
  );
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  expect(store.capture({ table: "old_values", key: [1n] }, "missing-owner", "todo:220")).toEqual({
    ...result,
    created: false,
  });
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
  db.prepare("INSERT INTO old_values(id,wide)VALUES(2,?)").run(-9223372036854775808n);
  expect(
    store.read(store.capture({ table: "old_values", key: [2n] }, "missing-owner", "todo:220").id)
      .values[1]
  ).toEqual({ type: "integer", value: "-9223372036854775808" });
});

it("分片中途或原行退出失败时整笔回滚，重试成功后才允许移除原行", () => {
  const db = database(),
    bytes = Buffer.alloc(RECOVERY_PART_BYTES * 3 + 7, 0xab);
  db.prepare("INSERT INTO old_values(id,bytes)VALUES(1,?)").run(bytes);
  db.exec(
    "CREATE TRIGGER fail_part BEFORE INSERT ON recovery_record_parts WHEN NEW.part_index=1 BEGIN SELECT RAISE(ABORT,'recovery-part-fault'); END;"
  );
  let store = archive(db);
  const transfer = () =>
    db
      .transaction(() => {
        const record = store.capture({ table: "old_values", key: [1n] }, "missing-owner", "task:1");
        db.exec("DELETE FROM old_values WHERE id=1");
        return record;
      })
      .immediate();
  expect(transfer).toThrow("recovery-part-fault");
  expect(db.prepare("SELECT bytes FROM old_values").pluck().get()).toEqual(bytes);
  expect(db.prepare("SELECT id FROM recovery_records").all()).toEqual([]);
  expect(db.prepare("SELECT record_id FROM recovery_record_parts").all()).toEqual([]);
  db.exec(
    "DROP TRIGGER fail_part;CREATE TRIGGER fail_exit BEFORE DELETE ON old_values BEGIN SELECT RAISE(ABORT,'recovery-exit-fault'); END;"
  );
  store = archive(db);
  expect(transfer).toThrow("recovery-exit-fault");
  expect(db.prepare("SELECT bytes FROM old_values").pluck().get()).toEqual(bytes);
  expect(db.prepare("SELECT id FROM recovery_records").all()).toEqual([]);
  db.exec("DROP TRIGGER fail_exit");
  store = archive(db);
  const result = transfer();
  expect(db.prepare("SELECT * FROM old_values").all()).toEqual([]);
  expect(store.read(result.id).values[3]).toEqual({ type: "blob", bytes: new Uint8Array(bytes) });
});

it("缺片、字节损坏与头部伪造明确报错，现有原件和分片不被覆盖修好", () => {
  const db = database();
  db.prepare("INSERT INTO old_values(id,bytes)VALUES(1,?)").run(
    Buffer.alloc(RECOVERY_PART_BYTES * 2, 7)
  );
  const store = archive(db),
    record = store.capture({ table: "old_values", key: [1n] }, "unresolved", "component"),
    parts = [...store.parts(record.id)].map(bytes => Buffer.from(bytes));
  db.prepare("DELETE FROM recovery_record_parts WHERE record_id=? AND part_index=1").run(record.id);
  expect(() => store.verify(record.id)).toThrow("分片");
  expect(() =>
    store.capture({ table: "old_values", key: [1n] }, "unresolved", "component")
  ).toThrow("分片");
  expect(db.prepare("SELECT id FROM old_values").pluck().get()).toBe(1);
  db.prepare("INSERT INTO recovery_record_parts VALUES(?,1,?)").run(record.id, parts[1]);
  const corrupt = Buffer.from(parts.at(-1) ?? []);
  corrupt[corrupt.length - 1] ^= 1;
  db.prepare("UPDATE recovery_record_parts SET data=? WHERE record_id=? AND part_index=?").run(
    corrupt,
    record.id,
    parts.length - 1
  );
  expect(() => store.verify(record.id)).toThrow("摘要");
  const packet = Buffer.concat(parts),
    bad = Buffer.from(packet);
  bad[0] = 0;
  expect(() => decodeRecoveryRecord(bad)).toThrow("格式");
  const oversized = Buffer.from(packet);
  oversized.writeUInt32BE(2 * 1024 * 1024, 8);
  expect(() => readRecoveryHeader(oversized)).toThrow("预算");
  expect(() => decodeRecoveryRecord(packet.subarray(0, packet.length - 1))).toThrow("未齐");
});

it("保留 UTF16 文本原字节，超过查看预算可流式验证而不丢弃大材料", () => {
  const db = database("UTF-16le"),
    text = "保留\0原字节🙂";
  db.prepare("INSERT INTO old_values(id,text_value,bytes)VALUES(1,?,?)").run(
    text,
    Buffer.alloc(RECOVERY_PART_BYTES * 5, 42)
  );
  const store = archive(db),
    record = store.capture({ table: "old_values", key: [1n] }, "unresolved", "component");
  const read = store.read(record.id);
  expect(read.header.encoding).toBe("UTF-16le");
  expect(read.values[4]).toEqual({
    type: "text",
    bytes: new Uint8Array(Buffer.from(text, "utf16le")),
  });
  expect(() => store.read(record.id, RECOVERY_PART_BYTES)).toThrow("预算");
  const hash = createHash("sha256");
  for (const bytes of store.parts(record.id)) hash.update(bytes);
  expect(hash.digest("hex")).toBe(record.id);
  expect(() =>
    store.capture({ table: "recovery_records", key: [record.id] }, "invalid", "component")
  ).toThrow("范围");
});

it("通用复制检查点携带完整恢复材料，接收方按来源地址查看而不生成同号业务对象", async () => {
  let id = "";
  const declared = {
    ...policies,
    ...Object.fromEntries(
      Object.entries(declarations).map(([name, value]) => [name, value.policy])
    ),
    old_values: { scope: "local" as const },
  };
  const pc = await peer(undefined, ":memory:", "source", {
    policies: declared,
    initialize: db => {
      db.exec(recoverySql + sourceSchema);
      db.prepare("INSERT INTO old_values(id,wide,text_value)VALUES(220,?,?)").run(
        9223372036854775807n,
        "原件"
      );
      id = new RecoveryRowStore(db, namespace.source, new Set(["old_values"])).capture(
        { table: "old_values", key: [220n] },
        "missing-owner",
        "todo:220"
      ).id;
    },
  });
  stores.push(pc);
  const target = await peer(pc.checkpoint(), ":memory:", "target", {
    policies: declared,
    initialize: db => db.exec(recoverySql + sourceSchema),
  });
  stores.push(target);
  const remote = new RecoveryRowStore(target.driver.db, namespace.source, new Set(["old_values"]));
  expect(remote.read(id).values[0]).toEqual({ type: "integer", value: "220" });
  expect(target.driver.db.prepare("SELECT * FROM old_values").all()).toEqual([]);
  expect(canonicalJson(pc.logicalRows())).toBe(canonicalJson(target.logicalRows()));
  expect(() =>
    remote.capture({ table: "old_values", key: [220n] }, "unresolved", "component")
  ).toThrow("已有复制会话");
});
