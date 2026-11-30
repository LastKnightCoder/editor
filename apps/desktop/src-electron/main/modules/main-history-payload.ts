import type Database from "better-sqlite3";
import historySchema from "@tau/db-schema/schema/main/14_content_history_versions.sql?raw";
import backupSchema from "@tau/db-schema/src/history-archive/backup.sql?raw";

export function needsHistoryPayloadUpgrade(db: Database.Database): boolean {
  const columns = db.pragma("table_info(content_history_versions)") as { name: string }[];
  return (
    columns.some(column => column.name === "state") ||
    !columns.some(column => column.name === "payload_codec") ||
    !columns.some(column => column.name === "retired")
  );
}

export function upgradeHistoryPayload(db: Database.Database): void {
  const columns = db.pragma("table_info(content_history_versions)") as { name: string }[];
  if (!columns.length) return;
  if (columns.some(column => column.name === "state"))
    db.exec("ALTER TABLE content_history_versions RENAME COLUMN state TO payload");
  if (!columns.some(column => column.name === "payload_codec"))
    db.exec(
      "ALTER TABLE content_history_versions ADD COLUMN payload_codec TEXT NOT NULL DEFAULT 'raw' CHECK(payload_codec IN ('raw','gzip-v1') AND (payload_codec='raw' OR length(payload)>=54))"
    );
  if (!columns.some(column => column.name === "retired")) {
    db.exec(historySchema.replace("content_history_versions", "content_history_versions_next"));
    db.exec(`INSERT INTO content_history_versions_next(document_id,sequence,version_key,previous_key,target_key,checkpoint,metadata,payload,payload_codec)
      SELECT document_id,sequence,version_key,previous_key,target_key,checkpoint,metadata,payload,payload_codec FROM content_history_versions;
      DROP TABLE content_history_versions;
      ALTER TABLE content_history_versions_next RENAME TO content_history_versions;`);
  }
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
