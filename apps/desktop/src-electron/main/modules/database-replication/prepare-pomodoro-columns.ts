import type Database from "better-sqlite3";
import { RecoveryRowStore } from "./recovery-rows";
import { quoteIdentifier } from "@tau/database-replication/catalog";

const retiredColumns = {
  pomodoro_presets: ["rounds", "break_min", "long_break_min", "auto_advance"],
  pomodoro_sessions: ["cycle_id", "cycle_round"],
} as const;
type Table = keyof typeof retiredColumns;
interface Preparation {
  source: string;
  sql: string;
  columns: string[];
  epoch: string;
  after: string | null;
}
export interface PomodoroColumnPreparation {
  readonly table?: Table;
  readonly archived: readonly string[];
  readonly removed: readonly string[];
  readonly reset: boolean;
  readonly hasMore: boolean;
}
const key = (table: Table) => `replica_retired_columns:${table}`;
const epochKey = (table: Table) => `${key(table)}:epoch`;
const triggerName = (table: Table, action: string) => `tau_retired_columns_${table}_${action}`;

/** 退役值或行身份变化使旧扫描失效；其他字段保留当前事实，原件留作历史材料。 */
export function prepareLegacyPomodoroColumns(
  db: Database.Database,
  options: { readonly source: string; readonly limit?: number }
): PomodoroColumnPreparation {
  const limit = options.limit ?? 16;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64)
    throw new Error("退役列保全分页预算无效");
  if (!options.source || options.source.length > 4096 || options.source.includes("\0"))
    throw new Error("退役列保全来源无效");
  if (db.inTransaction) throw new Error("退役列保全不能嵌套业务事务");
  return db
    .transaction(() => {
      if (db.prepare("SELECT 1 FROM replica_state LIMIT 1").get())
        throw new Error("已有复制会话需显式迁移，不能调整退役列");
      const pending = (Object.keys(retiredColumns) as Table[]).flatMap(table => {
        const columns = (
          db.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as { name: string }[]
        ).map(column => column.name);
        const retired = retiredColumns[table].filter(column => columns.includes(column));
        return retired.length ? [{ table, columns: retired }] : [];
      });
      const next = pending[0];
      if (!next) return { archived: [], removed: [], reset: false, hasMore: false };
      const { table, columns } = next;
      const read = (name: string) =>
        db.prepare("SELECT value FROM schema_meta WHERE key=?").pluck().get(name);
      const save = (name: string, value: string) =>
        db
          .prepare(
            "INSERT INTO schema_meta(key,value,updated_at)VALUES(?,?,0) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
          )
          .run(name, value);
      const sql = db
        .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?")
        .pluck()
        .get(table);
      if (typeof sql !== "string") throw new Error("退役列原表缺失，原材料保留");
      const original: unknown = read(key(table));
      let preparation: Preparation;
      if (original === undefined) {
        preparation = { source: options.source, sql, columns, epoch: "0", after: null };
        save(epochKey(table), "0");
        for (const action of ["INSERT", "UPDATE", "DELETE"]) {
          const operation =
            action === "UPDATE"
              ? `UPDATE OF ${["id", ...columns].map(quoteIdentifier).join(",")}`
              : action;
          db.exec(`CREATE TRIGGER ${quoteIdentifier(triggerName(table, action.toLowerCase()))}
          AFTER ${operation} ON ${quoteIdentifier(table)} BEGIN
            UPDATE schema_meta SET value=CAST(value AS INTEGER)+1,updated_at=0
              WHERE key='${epochKey(table)}';
          END`);
        }
      } else {
        if (typeof original !== "string") throw new Error("退役列准备凭据无效");
        const input: unknown = JSON.parse(original);
        if (!input || typeof input !== "object") throw new Error("退役列准备凭据无效");
        preparation = input as Preparation;
        if (
          preparation.source !== options.source ||
          preparation.sql !== sql ||
          JSON.stringify(preparation.columns) !== JSON.stringify(columns) ||
          typeof preparation.epoch !== "string" ||
          (preparation.after !== null &&
            (typeof preparation.after !== "string" ||
              !/^-?(0|[1-9][0-9]{0,18})$/.test(preparation.after)))
        )
          throw new Error("退役列来源或结构已变化，原材料保留");
        if (preparation.after !== null) {
          const after = BigInt(preparation.after);
          if (
            after.toString() !== preparation.after ||
            after < -9223372036854775808n ||
            after > 9223372036854775807n
          )
            throw new Error("退役列准备游标无效，原材料保留");
        }
        for (const action of ["insert", "update", "delete"])
          if (
            !db
              .prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=? AND tbl_name=?")
              .get(triggerName(table, action), table)
          )
            throw new Error("退役列准备的写入屏障缺失，原材料保留");
      }
      const epoch = read(epochKey(table));
      if (
        typeof epoch !== "string" ||
        !/^(0|[1-9][0-9]{0,18})$/.test(epoch) ||
        BigInt(epoch) > 9223372036854775807n
      )
        throw new Error("退役列写入水位无效，原材料保留");
      const reset = preparation.epoch !== epoch;
      if (reset) preparation = { ...preparation, epoch, after: null };
      const after = preparation.after === null ? null : BigInt(preparation.after);
      const rows = db
        .prepare(
          `SELECT id FROM ${quoteIdentifier(table)} WHERE ? IS NULL OR id>? ORDER BY id LIMIT ?`
        )
        .safeIntegers(true)
        .all(after, after, limit + 1) as { id: bigint }[];
      const archive = new RecoveryRowStore(db, options.source, new Set([table]));
      const archived = rows.slice(0, limit).map(({ id }) => {
        const record = archive.capture(
          { table, key: [id] },
          "retired-pomodoro-columns",
          `${table}:${id}`
        );
        archive.verify(record.id);
        return record.id;
      });
      if (rows.length > limit) {
        save(key(table), JSON.stringify({ ...preparation, after: String(rows[limit - 1].id) }));
        return { table, archived, removed: [], reset, hasMore: true };
      }
      for (const action of ["insert", "update", "delete"])
        db.exec(`DROP TRIGGER ${quoteIdentifier(triggerName(table, action))}`);
      for (const column of columns)
        db.exec(`ALTER TABLE ${quoteIdentifier(table)} DROP COLUMN ${quoteIdentifier(column)}`);
      db.prepare("DELETE FROM schema_meta WHERE key IN(?,?)").run(key(table), epochKey(table));
      return { table, archived, removed: columns, reset, hasMore: pending.length > 1 };
    })
    .immediate();
}
