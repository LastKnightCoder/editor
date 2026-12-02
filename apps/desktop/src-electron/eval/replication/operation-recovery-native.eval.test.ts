import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { canonicalJson } from "@tau/db-schema/replication";
import {
  prepareLegacyOperations,
  type OperationPreparationPage,
} from "../../main/modules/database-replication/operation-preparation";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { nativePeerRequest } from "../../main/modules/database-replication/native-endpoint";
import OperationTable from "../../main/modules/tables/operation";
import { createHash } from "node:crypto";
import { readRecoveryHeader } from "@tau/db-schema/recovery";

function seed(db: Database.Database) {
  db.exec(MAIN_SQL);
  db.exec(
    "DROP TRIGGER trg_operation_subject;INSERT INTO schema_meta(key,value,updated_at)VALUES('operation_subject_source','source',1),('local_generation','generation',1)"
  );
  const at = new Date(2026, 1, 1, 12).getTime();
  db.prepare(
    "INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(-7,?,42,'content','update'),(1,?,9223372036854775800,'card','update'),(2,?,42,CAST(x'61FF0062' AS TEXT),'update'),(3,?,42,'content',?)"
  ).run(at, at, at, at, "a".repeat(70000));
  for (const id of [4, 5])
    db.prepare(
      "INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(?,?,?,'content','update')"
    ).run(id, at, Buffer.alloc(70000, 0x7f));
  db.prepare(
    "INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(6,?,7,'content','update')"
  ).run(Infinity);
}
const dump = (db: Database.Database, table: string, order: string) =>
  db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).safeIntegers(true).all();

it("原生与桌面分页生成相同原件和主体，大地址去重且坏文本与无穷时间原位型保留", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-recovery-native-parity-")),
    nativeDirectory = join(directory, "native");
  mkdirSync(nativeDirectory);
  const db = new Database(join(directory, "desktop.db"));
  seed(db);
  await db.backup(join(nativeDirectory, "main.db"));
  const process = await openRustReplicaPeer(nativeDirectory, MAIN_SQL);
  try {
    await expect(
      nativePeerRequest(process.connection, {
        command: "prepareOperations",
        expectedGeneration: "stale",
        limit: 2,
      })
    ).rejects.toThrow("DATABASE_REPLACED");
    let afterId: string | undefined;
    let recovered = 0,
      prepared = 0;
    for (;;) {
      const left = prepareLegacyOperations(db, afterId, 2),
        right = (await nativePeerRequest(process.connection, {
          command: "prepareOperations",
          expectedGeneration: "generation",
          afterId,
          limit: 2,
        })) as OperationPreparationPage;
      expect(right).toEqual(left);
      afterId = left.afterId;
      recovered += left.recovered;
      prepared += left.prepared;
      if (!left.hasMore) break;
    }
    expect({ prepared, recovered }).toEqual({ prepared: 2, recovered: 5 });
    expect(prepareLegacyOperations(db).prepared).toBe(0);
    const archive = new RecoveryRowStore(db, "source", new Set(["operation"]));
    const packets = db
      .prepare("SELECT id,reason_code,component_id FROM recovery_records ORDER BY id")
      .all() as { id: string; reason_code: string; component_id: string }[];
    for (const packet of packets) {
      const read = archive.read(packet.id);
      if (packet.component_id === "operation:2")
        expect(read.values[3]).toEqual({ type: "text", bytes: Uint8Array.from([97, 255, 0, 98]) });
      if (packet.component_id === "operation:3")
        expect(read.values[4]).toEqual({
          type: "text",
          bytes: new Uint8Array(Buffer.from("a".repeat(70000))),
        });
      if (packet.component_id === "operation:4" || packet.component_id === "operation:5")
        expect(read.values[2]).toEqual({
          type: "blob",
          bytes: new Uint8Array(Buffer.alloc(70000, 0x7f)),
        });
      if (packet.component_id === "operation:6")
        expect(read.values[1]).toEqual({ type: "real", bits: "7ff0000000000000" });
    }
    expect(OperationTable.getOperationDailyCounts(db, 2026)).toEqual([
      { time: "2026-02-01", count: 4 },
    ]);
    const digestSubjects = db
      .prepare(
        "SELECT subject FROM operation_recovery WHERE json_extract(subject,'$.kind')='legacy-digest'"
      )
      .pluck()
      .all();
    expect(digestSubjects).toHaveLength(2);
    expect(new Set(digestSubjects).size).toBe(1);
    await process.close();
    const native = new Database(join(nativeDirectory, "main.db"), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      for (const [table, order] of [
        ["operation", "id"],
        ["operation_recovery", "record_id"],
        ["recovery_records", "id"],
        ["recovery_record_parts", "record_id,part_index"],
      ])
        expect(
          canonicalJson(
            dump(native, table, order).map(row =>
              JSON.parse(
                JSON.stringify(row, (_key, value) =>
                  typeof value === "bigint" ? String(value) : value
                )
              )
            )
          )
        ).toBe(
          canonicalJson(
            dump(db, table, order).map(row =>
              JSON.parse(
                JSON.stringify(row, (_key, value) =>
                  typeof value === "bigint" ? String(value) : value
                )
              )
            )
          )
        );
      for (const packet of packets)
        new RecoveryRowStore(native, "source", new Set(["operation"])).verify(packet.id);
    } finally {
      native.close();
    }
  } finally {
    db.close();
    await process.close();
  }
}, 30000);

it("原生分片故障时原行、包和索引一起回滚，移除故障后重开可安全重试", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-recovery-native-rollback-")),
    db = new Database(join(directory, "main.db"));
  seed(db);
  db.close();
  let process = await openRustReplicaPeer(
    directory,
    MAIN_SQL +
      ";CREATE TRIGGER IF NOT EXISTS fail_recovery BEFORE INSERT ON recovery_record_parts WHEN NEW.part_index=1 BEGIN SELECT RAISE(ABORT,'native-recovery-failure');END"
  );
  try {
    await expect(
      nativePeerRequest(process.connection, { command: "prepareOperations", limit: 100 })
    ).rejects.toThrow("native-recovery-failure");
    expect(
      await nativePeerRequest(process.connection, {
        command: "query",
        sql: "SELECT count(*) AS count FROM operation",
      })
    ).toMatchObject({ rows: [{ count: { kind: "integer", value: "7" } }] });
    expect(
      await nativePeerRequest(process.connection, {
        command: "query",
        sql: "SELECT count(*) AS count FROM recovery_records",
      })
    ).toMatchObject({ rows: [{ count: { kind: "integer", value: "0" } }] });
    await process.close();
    const repair = new Database(join(directory, "main.db"));
    repair.exec("DROP TRIGGER fail_recovery");
    repair.close();
    process = await openRustReplicaPeer(directory, MAIN_SQL);
    const page = await nativePeerRequest(process.connection, {
      command: "prepareOperations",
      limit: 100,
    });
    expect(page).toMatchObject({ prepared: 2, recovered: 5, hasMore: false, issues: [] });
    expect(await nativePeerRequest(process.connection, { command: "snapshot" })).toMatchObject({
      connectionGeneration: 1,
    });
  } finally {
    await process.close();
  }
}, 30000);

it("UTF16 原件按数据库实际编码保全，桌面和原生的头部及正文分片完全一致", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-recovery-utf16-")),
    db = new Database(join(directory, "desktop.db"));
  db.pragma("encoding='UTF-16le'");
  db.exec(MAIN_SQL);
  db.exec(
    "DROP TRIGGER trg_operation_subject;INSERT INTO schema_meta(key,value,updated_at)VALUES('operation_subject_source','utf16-source',1)"
  );
  db.prepare(
    "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(1,42,'content',?)"
  ).run("原字节🙂\0".repeat(10000));
  const nativeDirectory = join(directory, "native");
  mkdirSync(nativeDirectory);
  await db.backup(join(nativeDirectory, "main.db"));
  const process = await openRustReplicaPeer(nativeDirectory, MAIN_SQL);
  try {
    expect(prepareLegacyOperations(db)).toMatchObject({ prepared: 0, recovered: 1 });
    expect(
      await nativePeerRequest(process.connection, { command: "prepareOperations", limit: 10 })
    ).toMatchObject({ prepared: 0, recovered: 1 });
    const id = db.prepare("SELECT id FROM recovery_records").pluck().get() as string,
      archive = new RecoveryRowStore(db, "source", new Set(["operation"])),
      packet = archive.read(id);
    expect(packet.header.encoding).toBe("UTF-16le");
    expect(packet.values[4]).toEqual({
      type: "text",
      bytes: new Uint8Array(Buffer.from("原字节🙂\0".repeat(10000), "utf16le")),
    });
    const response = await nativePeerRequest(process.connection, {
      command: "query",
      sql: "SELECT id FROM recovery_records",
    });
    expect(response).toMatchObject({ rows: [{ id: { kind: "text", value: id } }] });
    await process.close();
    const native = new Database(join(nativeDirectory, "main.db"), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      expect([...new RecoveryRowStore(native, "source", new Set(["operation"])).parts(id)]).toEqual(
        [...archive.parts(id)]
      );
    } finally {
      native.close();
    }
  } finally {
    db.close();
    await process.close();
  }
}, 30000);

it("原生查看器拒绝摘要正确但头部格式错误的包，也拒绝缺片和正文损坏", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-recovery-native-invalid-")),
    db = new Database(join(directory, "main.db"));
  seed(db);
  prepareLegacyOperations(db);
  const store = new RecoveryRowStore(db, "source", new Set(["operation"])),
    id = db
      .prepare("SELECT id FROM recovery_records WHERE component_id='operation:2'")
      .pluck()
      .get() as string,
    packet = Buffer.concat([...store.parts(id)].map(bytes => Buffer.from(bytes))),
    parsed = readRecoveryHeader(packet);
  if (!parsed) throw new Error("夹具恢复头缺失");
  const forged: string[] = [];
  for (const change of [
    (header: Record<string, unknown>) => ({ ...header, encoding: "UTF-32" }),
    (header: Record<string, unknown>) => ({
      ...header,
      columns: (header.columns as Record<string, unknown>[]).map((column, index) =>
        index ? column : { ...column, name: "" }
      ),
    }),
    (header: Record<string, unknown>) => ({
      ...header,
      columns: (header.columns as Record<string, unknown>[]).map((column, index, columns) =>
        index === 1 ? { ...column, name: columns[0].name } : column
      ),
    }),
  ]) {
    const header = Buffer.from(canonicalJson(change(JSON.parse(JSON.stringify(parsed.header))))),
      prefix = Buffer.alloc(12);
    prefix.write("TAUREC01");
    prefix.writeUInt32BE(header.length, 8);
    const bytes = Buffer.concat([prefix, header, packet.subarray(parsed.offset)]),
      digest = createHash("sha256").update(bytes).digest("hex");
    forged.push(digest);
    db.prepare(
      "INSERT INTO recovery_records(id,source_id,component_id,reason_code,table_name,byte_length,part_count)VALUES(?,'source',?,'activity-text-not-lossless','operation',?,1)"
    ).run(digest, parsed.header.component, bytes.length);
    db.prepare("INSERT INTO recovery_record_parts VALUES(?,0,?)").run(digest, bytes);
  }
  db.prepare("DELETE FROM recovery_record_parts WHERE record_id=? AND part_index=1").run(
    db.prepare("SELECT id FROM recovery_records WHERE component_id='operation:3'").pluck().get()
  );
  const missing = db
    .prepare("SELECT id FROM recovery_records WHERE component_id='operation:3'")
    .pluck()
    .get() as string;
  db.prepare("UPDATE recovery_record_parts SET data=zeroblob(length(data)) WHERE record_id=?").run(
    id
  );
  db.close();
  const process = await openRustReplicaPeer(directory, MAIN_SQL);
  try {
    for (const id of forged)
      await expect(
        nativePeerRequest(process.connection, { command: "verifyRecovery", id })
      ).rejects.toThrow(/无效|不兼容/);
    await expect(
      nativePeerRequest(process.connection, { command: "verifyRecovery", id: missing })
    ).rejects.toThrow(/分片/);
    await expect(
      nativePeerRequest(process.connection, { command: "verifyRecovery", id })
    ).rejects.toThrow(/格式|摘要/);
  } finally {
    await process.close();
  }
}, 30000);
