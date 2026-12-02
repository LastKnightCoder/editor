import type Database from "better-sqlite3";
import schema from "@tau/db-schema/schema/main/14_content_history_versions.sql?raw";
import upgrade from "@tau/db-schema/src/history-archive/upgrade.sql?raw";
import recoverySchema from "@tau/db-schema/schema/main/57_recovery_records.sql?raw";
import { RecoveryRowStore } from "./database-replication/recovery-rows";
import { decodeLegacyHistoryPayload } from "./legacy-history-payload";

/** 先转换历史身份，再执行只允许补全既有主键的通用升级。 */
export function upgradeContentHistory(db: Database.Database): void {
  const columns = db.pragma("table_info(content_history_versions)") as { name: string }[];
  if (!columns.length || columns.some(column => column.name === "id")) return;
  if (!db.inTransaction) throw new Error("正文历史升级必须在开库事务中执行");
  if (
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='replica_state'").get() &&
    db.prepare("SELECT 1 FROM replica_state LIMIT 1").get()
  )
    throw new Error("旧复制日志必须先完成显式历史身份迁移，原队列已保留");
  const encoded = columns.some(column => column.name === "payload");
  const known = new Set([
    "document_id",
    "sequence",
    "version_key",
    "previous_key",
    "target_key",
    "checkpoint",
    "metadata",
    "state",
  ]);
  if (encoded) {
    known.delete("state");
    for (const name of ["payload", "payload_codec", "retired"]) known.add(name);
  }
  if (columns.some(column => !known.has(column.name)) || columns.length !== known.size)
    throw new Error("正文历史包含未知字段，已保留原资料");
  if (encoded) {
    db.exec(recoverySchema);
    const source = db.prepare("SELECT source_id FROM library_identity WHERE id=1").pluck().get();
    if (typeof source !== "string") throw new Error("旧历史保全缺少资料库来源");
    const archive = new RecoveryRowStore(db, source, new Set(["content_history_versions"]));
    for (const row of db
      .prepare("SELECT document_id,sequence FROM content_history_versions ORDER BY rowid")
      .safeIntegers(true)
      .all() as { document_id: string; sequence: bigint }[]) {
      const record = archive.capture(
        { table: "content_history_versions", key: [row.document_id, row.sequence] },
        "legacy-history-payload",
        JSON.stringify([row.document_id, String(row.sequence)])
      );
      archive.verify(record.id);
    }
  }
  const objects = db
    .prepare(
      "SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND (type IN ('view','trigger') OR (type='index' AND tbl_name='content_history_versions')) ORDER BY rowid"
    )
    .all() as { type: string; name: string; sql: string }[];
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
  for (const object of objects.filter(object => object.type !== "index"))
    db.exec(`DROP ${object.type} ${quote(object.name)}`);
  db.exec(
    schema
      .slice(0, schema.indexOf(";") + 1)
      .replaceAll("content_history_versions", "_tau_history_versions")
  );
  if (encoded) {
    const insert =
      db.prepare(`INSERT INTO _tau_history_versions(rowid,id,document_id,sequence,version_key,previous_id,target_id,checkpoint,metadata,state,retired)
      SELECT rowid,json_array(document_id,version_key),document_id,sequence,version_key,
        CASE WHEN previous_key IS NOT NULL THEN json_array(document_id,previous_key) END,
        CASE WHEN target_key IS NOT NULL THEN json_array(document_id,target_key) END,checkpoint,metadata,@state,retired
      FROM content_history_versions WHERE rowid=@rowid`);
    const rows = db
      .prepare("SELECT rowid FROM content_history_versions ORDER BY rowid")
      .safeIntegers(true)
      .pluck()
      .all() as bigint[];
    for (const rowid of rows) {
      const row = db
        .prepare("SELECT payload,payload_codec FROM content_history_versions WHERE rowid=?")
        .safeIntegers(true)
        .get(rowid) as {
        payload: Buffer | null;
        payload_codec: string;
      };
      insert.run({
        rowid,
        state:
          row.payload === null ? null : decodeLegacyHistoryPayload(row.payload_codec, row.payload),
      });
    }
    db.exec(
      "DROP TABLE content_history_versions; ALTER TABLE _tau_history_versions RENAME TO content_history_versions"
    );
  } else db.exec(upgrade);
  db.exec(schema);
  for (const type of ["index", "view", "trigger"])
    for (const object of objects.filter(
      object =>
        object.type === type &&
        !(
          encoded &&
          ["idx_content_history_cold", "idx_content_history_recent"].includes(object.name)
        )
    ))
      db.exec(object.sql);
}
