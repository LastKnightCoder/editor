import type Database from "better-sqlite3";

/** 备份的原压缩字节继续保留；只放宽退役标记的空载荷，不重写有效版本。 */
export function prepareHistoryBackup(db: Database.Database) {
  const columns = db.pragma("table_info(library_history_backup)") as {
    name: string;
    notnull: number;
  }[];
  if (columns.length)
    db.transaction(() => {
      if (!columns.some(column => column.name === "retired"))
        db.exec("ALTER TABLE library_history_backup ADD COLUMN retired INTEGER NOT NULL DEFAULT 0");
      if (columns.some(column => column.name === "state" && column.notnull)) {
        const sql = db
          .prepare("SELECT sql FROM sqlite_schema WHERE name='library_history_backup'")
          .pluck()
          .get();
        if (typeof sql !== "string" || !/state\s+BLOB\s+NOT\s+NULL/i.test(sql))
          throw new Error("历史备份布局无法读取，原文件保留");
        const objects = db
          .prepare(
            "SELECT sql FROM sqlite_schema WHERE tbl_name='library_history_backup' AND type IN('index','trigger') AND sql IS NOT NULL ORDER BY rowid"
          )
          .pluck()
          .all() as string[];
        db.exec(
          sql
            .replace(/state\s+BLOB\s+NOT\s+NULL/i, "state BLOB")
            .replace("library_history_backup", "_tau_history_backup")
        );
        db.exec(
          "INSERT INTO _tau_history_backup SELECT * FROM library_history_backup;DROP TABLE library_history_backup;ALTER TABLE _tau_history_backup RENAME TO library_history_backup"
        );
        for (const object of objects) db.exec(object);
      }
    })();
  return columns.some(column => column.name === "payload_codec");
}
