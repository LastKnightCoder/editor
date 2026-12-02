import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import {
  RECOVERY_HEADER_BYTES,
  RECOVERY_PART_BYTES,
  encodeRecoveryHeader,
  readRecoveryHeader,
  decodeRecoveryRecord,
  type RecoveryHeader,
  type RecoveryStorageClass,
} from "@tau/db-schema/recovery";
import { quoteIdentifier } from "@tau/database-replication/catalog";
import type { NativeScalar } from "./driver";

export interface RecoveryRowReference {
  readonly table: string;
  readonly key: readonly NativeScalar[];
}
interface RecoveryRecord {
  id: string;
  source_id: string;
  component_id: string;
  reason_code: string;
  table_name: string;
  byte_length: bigint | number;
  part_count: bigint | number;
}
interface Column {
  name: string;
  type: string;
  pk: bigint;
  hidden: bigint;
}
interface Table {
  sql: string;
  columns: readonly Column[];
  keys: readonly Column[];
  where: string;
}
interface Cell {
  column: Column;
  storage: RecoveryStorageClass;
  bytes: number;
  scalar: NativeScalar;
}
const binding = (value: NativeScalar) => (value instanceof Uint8Array ? Buffer.from(value) : value);
const integer = (value: unknown) => {
  if (typeof value !== "bigint" || value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("恢复材料长度无效，原记录保留");
  return Number(value);
};

/** 初次复制前的保全原语；原表行的退出由上层在同一事务中完成。 */
export class RecoveryRowStore {
  readonly #tables = new Map<string, Table>();
  readonly #schema: unknown;
  constructor(
    readonly db: Database.Database,
    readonly source: string,
    private readonly allowedTables: ReadonlySet<string>
  ) {
    if (!source || source.length > 4096 || source.includes("\0"))
      throw new Error("恢复材料来源无效");
    this.#schema = db.pragma("schema_version", { simple: true });
  }
  private table(name: string): Table {
    if (
      !this.allowedTables.has(name) ||
      name.startsWith("recovery_") ||
      name.startsWith("replica_") ||
      name.startsWith("sqlite_")
    )
      throw new Error("该表不在本次保全范围内");
    const known = this.#tables.get(name);
    if (known) return known;
    const sql = this.db
      .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?")
      .pluck()
      .get(name);
    if (typeof sql !== "string") throw new Error("待保全的原表不存在");
    const columns = this.db
      .prepare(`PRAGMA table_xinfo(${quoteIdentifier(name)})`)
      .safeIntegers(true)
      .all() as Column[];
    const keys = columns.filter(column => column.pk > 0n).sort((a, b) => Number(a.pk - b.pk));
    if (!columns.length || !keys.length) throw new Error("保全原行需要明确主键");
    const table = {
      sql,
      columns,
      keys,
      where: keys.map(column => `${quoteIdentifier(column.name)} IS ?`).join(" AND "),
    };
    this.#tables.set(name, table);
    return table;
  }
  private cells(ref: RecoveryRowReference, table: Table): Cell[] {
    if (ref.key.length !== table.keys.length) throw new Error("保全主键列数不符");
    return table.columns.map(column => {
      const name = quoteIdentifier(column.name);
      const rows = this.db
        .prepare(
          `SELECT typeof(${name}),CASE WHEN typeof(${name}) IN('text','blob') THEN length(CAST(${name} AS BLOB)) ELSE 0 END,CASE WHEN typeof(${name}) IN('integer','real') THEN ${name} ELSE NULL END FROM ${quoteIdentifier(ref.table)} WHERE ${table.where} LIMIT 2`
        )
        .raw()
        .safeIntegers(true)
        .all(...ref.key.map(binding)) as unknown[][];
      if (rows.length !== 1) throw new Error("原记录不存在或主键不唯一，未移除任何原件");
      const [storage, length, scalar] = rows[0];
      if (!["null", "integer", "real", "text", "blob"].includes(String(storage)))
        throw new Error("原记录存储类型未知");
      const kind = storage as RecoveryStorageClass;
      if (
        (kind === "integer" && typeof scalar !== "bigint") ||
        (kind === "real" && typeof scalar !== "number")
      )
        throw new Error("原记录数值读取无效");
      return {
        column,
        storage: kind,
        bytes: kind === "integer" || kind === "real" ? 8 : kind === "null" ? 0 : integer(length),
        scalar: scalar as NativeScalar,
      };
    });
  }
  private streamSource(
    ref: RecoveryRowReference,
    table: Table,
    cells: readonly Cell[],
    prefix: Uint8Array,
    write: (bytes: Uint8Array) => void
  ) {
    write(prefix);
    for (const cell of cells) {
      if (cell.storage === "null") continue;
      if (cell.storage === "integer" || cell.storage === "real") {
        const bytes = Buffer.alloc(8);
        if (cell.storage === "integer") bytes.writeBigInt64BE(cell.scalar as bigint);
        else bytes.writeDoubleBE(cell.scalar as number);
        write(bytes);
        continue;
      }
      const query = this.db
        .prepare(
          `SELECT substr(CAST(${quoteIdentifier(cell.column.name)} AS BLOB),?,?) FROM ${quoteIdentifier(ref.table)} WHERE ${table.where}`
        )
        .pluck();
      for (let offset = 0; offset < cell.bytes; offset += RECOVERY_PART_BYTES) {
        const count = Math.min(RECOVERY_PART_BYTES, cell.bytes - offset);
        const bytes = query.get(offset + 1, count, ...ref.key.map(binding));
        if (!Buffer.isBuffer(bytes) || bytes.length !== count)
          throw new Error("原记录在保全过程中发生变化，原件保留");
        write(bytes);
      }
    }
  }
  capture(
    ref: RecoveryRowReference,
    reason: string,
    component: string
  ): { id: string; bytes: number; parts: number; created: boolean } {
    return this.db
      .transaction(() => {
        if (this.db.pragma("schema_version", { simple: true }) !== this.#schema)
          throw new Error("保全期间结构发生变化，请重新检查");
        if (
          this.db
            .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='replica_state'")
            .get() &&
          this.db.prepare("SELECT 1 FROM replica_state LIMIT 1").get()
        )
          throw new Error("已有复制会话需经过显式迁移，不能绕过会话保全");
        const table = this.table(ref.table),
          cells = this.cells(ref, table);
        const encoding = this.db.pragma("encoding", { simple: true }) as RecoveryHeader["encoding"];
        const header: RecoveryHeader = {
          format: "tau/sqlite-row",
          version: 1,
          source: this.source,
          component,
          reason,
          table: ref.table,
          sql: table.sql,
          encoding,
          columns: cells.map(cell => ({
            name: cell.column.name,
            declaration: cell.column.type,
            primaryKey: Number(cell.column.pk),
            hidden: Number(cell.column.hidden),
            storage: cell.storage,
            bytes: cell.bytes,
          })),
        };
        const prefix = encodeRecoveryHeader(header),
          length = prefix.length + cells.reduce((sum, cell) => sum + cell.bytes, 0);
        if (!Number.isSafeInteger(length)) throw new Error("恢复材料超出可表示长度，原件保留");
        const hash = createHash("sha256");
        this.streamSource(ref, table, cells, prefix, bytes => hash.update(bytes));
        const id = hash.digest("hex"),
          parts = Math.ceil(length / RECOVERY_PART_BYTES);
        const previous = this.db.prepare("SELECT * FROM recovery_records WHERE id=?").get(id) as
          | RecoveryRecord
          | undefined;
        if (previous) {
          this.verify(id);
          return { id, bytes: length, parts, created: false };
        }
        this.db
          .prepare(
            "INSERT INTO recovery_records(id,source_id,component_id,reason_code,table_name,byte_length,part_count) VALUES(?,?,?,?,?,?,?)"
          )
          .run(id, this.source, component, reason, ref.table, length, parts);
        const insert = this.db.prepare(
          "INSERT INTO recovery_record_parts(record_id,part_index,data) VALUES(?,?,?)"
        );
        let buffer = Buffer.alloc(RECOVERY_PART_BYTES),
          used = 0,
          index = 0;
        const flush = () => {
          if (!used) return;
          insert.run(id, index++, buffer.subarray(0, used));
          buffer = Buffer.alloc(RECOVERY_PART_BYTES);
          used = 0;
        };
        this.streamSource(ref, table, cells, prefix, bytes => {
          let at = 0;
          while (at < bytes.length) {
            const count = Math.min(buffer.length - used, bytes.length - at);
            buffer.set(bytes.subarray(at, at + count), used);
            used += count;
            at += count;
            if (used === buffer.length) flush();
          }
        });
        flush();
        this.verify(id);
        return { id, bytes: length, parts, created: true };
      })
      .immediate();
  }
  private record(id: string): RecoveryRecord {
    const record = this.db.prepare("SELECT * FROM recovery_records WHERE id=?").get(id) as
      | RecoveryRecord
      | undefined;
    if (!record) throw new Error("恢复材料不存在");
    return record;
  }
  *parts(id: string): Generator<Uint8Array> {
    const record = this.record(id),
      count = Number(record.part_count);
    let index = 0;
    for (const row of this.db
      .prepare(
        "SELECT part_index,data FROM recovery_record_parts WHERE record_id=? ORDER BY part_index"
      )
      .iterate(id) as Iterable<{ part_index: bigint | number; data: Buffer }>) {
      if (
        Number(row.part_index) !== index ||
        !Buffer.isBuffer(row.data) ||
        !row.data.length ||
        row.data.length > RECOVERY_PART_BYTES ||
        (index < count - 1 && row.data.length !== RECOVERY_PART_BYTES)
      )
        throw new Error("恢复材料分片不完整，现有分片仍保留");
      index++;
      yield row.data;
    }
    if (index !== count) throw new Error("恢复材料分片缺失，现有分片仍保留");
  }
  verify(id: string): RecoveryHeader {
    const record = this.record(id),
      hash = createHash("sha256");
    let length = 0,
      prefix = Buffer.alloc(0),
      parsed: ReturnType<typeof readRecoveryHeader>;
    for (const bytes of this.parts(id)) {
      hash.update(bytes);
      length += bytes.length;
      if (!parsed) {
        prefix = Buffer.concat([prefix, bytes]);
        parsed = readRecoveryHeader(prefix);
        if (prefix.length > RECOVERY_HEADER_BYTES + 12 + RECOVERY_PART_BYTES && !parsed)
          throw new Error("恢复材料头超过预算");
      }
    }
    if (length !== Number(record.byte_length) || hash.digest("hex") !== id || !parsed)
      throw new Error("恢复材料摘要或长度不符，现有分片仍保留");
    const value = parsed.header;
    if (
      value.source !== record.source_id ||
      value.component !== record.component_id ||
      value.reason !== record.reason_code ||
      value.table !== record.table_name ||
      parsed.offset + value.columns.reduce((sum, column) => sum + column.bytes, 0) !== length
    )
      throw new Error("恢复材料头与索引不符，原件保留");
    return value;
  }
  read(id: string, maxBytes = 1024 * 1024): ReturnType<typeof decodeRecoveryRecord> {
    const record = this.record(id);
    if (Number(record.byte_length) > maxBytes)
      throw new Error("材料超过内存查看预算，请流式读取原分片");
    this.verify(id);
    return decodeRecoveryRecord(Buffer.concat([...this.parts(id)]));
  }
}
