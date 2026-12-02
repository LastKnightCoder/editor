import type Database from "better-sqlite3";
import backupSchema from "@tau/db-schema/src/history-archive/backup.sql?raw";

export function needsHistoryPayloadUpgrade(db: Database.Database): boolean {
  const columns = db.pragma("table_info(content_history_versions)") as { name: string }[];
  return (
    columns.some(column => column.name === "payload") ||
    !columns.some(column => column.name === "payload_codec") ||
    !columns.some(column => column.name === "retired")
  );
}

export function upgradeHistoryPayload(db: Database.Database): void {
  const columns = db.pragma("table_info(content_history_versions)") as { name: string }[];
  if (!columns.length) return;
  if (columns.some(column => column.name === "payload"))
    db.exec("ALTER TABLE content_history_versions RENAME COLUMN payload TO state");
  if (!columns.some(column => column.name === "payload_codec"))
    db.exec(
      "ALTER TABLE content_history_versions ADD COLUMN payload_codec TEXT NOT NULL DEFAULT 'raw' CHECK(payload_codec IN ('raw','gzip-v1') AND (payload_codec='raw' OR length(state)>=54))"
    );
  if (!columns.some(column => column.name === "retired"))
    db.exec(
      "ALTER TABLE content_history_versions ADD COLUMN retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1))"
    );
}

export function upgradeHistoryBackup(
  db: Database.Database,
  schema: "main" | "history_cache" = "history_cache"
): void {
  const columns = db.pragma(`${schema}.table_info(library_history_backup)`) as {
    name: string;
  }[];
  if (!columns.length) return;
  if (!columns.some(column => column.name === "payload_codec"))
    db.exec(
      `ALTER TABLE ${schema}.library_history_backup ADD COLUMN payload_codec TEXT NOT NULL DEFAULT 'raw' CHECK(payload_codec IN ('raw','gzip-v1'))`
    );
  if (!columns.some(column => column.name === "retired")) {
    db.exec(
      backupSchema
        .replace("history_cache.", `${schema}.`)
        .replace("library_history_backup", "library_history_backup_next")
    );
    db.exec(`INSERT INTO ${schema}.library_history_backup_next(cache_id,sequence,version_key,previous_key,target_key,checkpoint,metadata,state,payload_codec)
      SELECT cache_id,sequence,version_key,previous_key,target_key,checkpoint,metadata,state,payload_codec FROM ${schema}.library_history_backup;
      DROP TABLE ${schema}.library_history_backup;
      ALTER TABLE ${schema}.library_history_backup_next RENAME TO library_history_backup;`);
  }
}
