import Database from "better-sqlite3";
import type { ImportDatabaseRow } from "@tau/content-import";

const ROW_BUDGET = 16 * 1024 * 1024;
const quote = (name: string) => {
  if (typeof name !== "string" || !/^[\p{L}_][\p{L}\p{N}_]{0,127}$/u.test(name))
    throw new Error("无效的来源数据库标识符");
  return `"${name}"`;
};

/** Only stored columns from ordinary source tables can be read; no SQL reaches this boundary. */
export class ImportDatabaseReader {
  private readonly database: Database.Database;
  private readonly rows: IterableIterator<Record<string, unknown>>;
  private pending?: ImportDatabaseRow;
  private done = false;
  constructor(path: string, table: string, columns: readonly string[]) {
    quote(table);
    if (
      !Array.isArray(columns) ||
      !columns.length ||
      columns.length > 128 ||
      new Set(columns).size !== columns.length ||
      columns.includes("__tau_oversize")
    )
      throw new Error("无效的来源数据库字段");
    columns.forEach(quote);
    this.database = new Database(path, { readonly: true, fileMustExist: true });
    try {
      this.database.exec(
        "PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA cache_size=-4096; PRAGMA mmap_size=0"
      );
      const definition = this.database
        .prepare("SELECT type,sql FROM sqlite_schema WHERE name=?")
        .get(table) as { type: string; sql: string } | undefined;
      if (definition?.type !== "table" || !/^CREATE\s+TABLE\b/i.test(definition.sql ?? ""))
        throw new Error("只能读取来源中的普通数据表");
      const stored = this.database.prepare(`PRAGMA table_xinfo(${quote(table)})`).all() as {
        name: string;
        hidden: number;
      }[];
      if (columns.some(name => !stored.some(column => column.name === name && column.hidden === 0)))
        throw new Error("来源表缺少请求的存储字段");
      // Stored byte counts reject huge cells before SQLite or JS materializes their payloads.
      const size = columns.map(name => `coalesce(octet_length(${quote(name)}),0)`).join("+");
      const fields = columns
        .map(
          name =>
            `CASE WHEN (${size})<=${ROW_BUDGET} THEN ${quote(name)} ELSE NULL END AS ${quote(name)}`
        )
        .join(",");
      this.rows = this.database
        .prepare(
          `SELECT ${fields},(${size})>${ROW_BUDGET} AS "__tau_oversize" FROM ${quote(table)}`
        )
        .safeIntegers(true)
        .iterate() as IterableIterator<Record<string, unknown>>;
    } catch (error) {
      this.database.close();
      throw error;
    }
  }
  next(): ImportDatabaseRow[] | null {
    if (this.done && !this.pending) return null;
    const page: ImportDatabaseRow[] = [];
    let bytes = 0;
    while (page.length < 128) {
      let row = this.pending;
      this.pending = undefined;
      if (!row) {
        const next = this.rows.next();
        if (next.done) {
          this.done = true;
          break;
        }
        if (next.value.__tau_oversize === 1n) throw new Error("来源数据库单条记录超过 16 MiB 预算");
        row = Object.fromEntries(
          Object.entries(next.value)
            .filter(([key]) => key !== "__tau_oversize")
            .map(([key, value]) => {
              if (typeof value === "bigint")
                return [
                  key,
                  value <= BigInt(Number.MAX_SAFE_INTEGER) &&
                  value >= BigInt(Number.MIN_SAFE_INTEGER)
                    ? Number(value)
                    : String(value),
                ];
              return [key, value];
            })
        ) as ImportDatabaseRow;
      }
      const size = Object.values(row).reduce<number>(
        (total, value) =>
          total +
          (typeof value === "string"
            ? Buffer.byteLength(value)
            : value instanceof Uint8Array
              ? value.byteLength
              : 8),
        0
      );
      if (size > ROW_BUDGET) throw new Error("来源数据库单条记录超过 16 MiB 预算");
      if (page.length && bytes + size > 256 * 1024) {
        this.pending = row;
        break;
      }
      page.push(row);
      bytes += size;
    }
    return page.length ? page : null;
  }
  close() {
    this.pending = undefined;
    this.rows.return?.();
    if (this.database.open) this.database.close();
  }
}
