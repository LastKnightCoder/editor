import Database from "better-sqlite3";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import { quoteIdentifier } from "@tau/database-replication/catalog";

export function restoreRetiredPomodoroRows(
  db: Database.Database,
  source: string
): Database.Database {
  const restored = new Database(":memory:");
  const archive = new RecoveryRowStore(
    db,
    source,
    new Set(["pomodoro_presets", "pomodoro_sessions"])
  );
  const records = db
    .prepare(
      "SELECT id FROM recovery_records WHERE reason_code='retired-pomodoro-columns' AND source_id=? ORDER BY rowid"
    )
    .pluck()
    .iterate(source) as Iterable<string>;
  let count = 0;
  try {
    for (const id of records) {
      const record = archive.read(id);
      if (!count) restored.pragma(`encoding='${record.header.encoding}'`);
      restored.exec(record.header.sql.replace(/^CREATE TABLE /i, "CREATE TABLE IF NOT EXISTS "));
      const bindings = record.values.map(value =>
        value.type === "integer"
          ? BigInt(value.value)
          : value.type === "real"
            ? Buffer.from(value.bits, "hex").readDoubleBE()
            : value.type === "null"
              ? null
              : Buffer.from(value.bytes)
      );
      restored
        .prepare(`INSERT OR REPLACE INTO ${quoteIdentifier(record.header.table)}(${record.header.columns.map(column => quoteIdentifier(column.name)).join(",")})
        VALUES(${record.values.map(value => (value.type === "text" ? "CAST(? AS TEXT)" : "?")).join(",")})`)
        .run(...bindings);
      count++;
    }
    if (!count) throw new Error("退役列原件扫描为空");
    return restored;
  } catch (error) {
    restored.close();
    throw error;
  }
}
