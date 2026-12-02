import type Database from "better-sqlite3";
import backfill from "@tau/db-schema/src/whiteboard-page-keys.sql?raw";

export function upgradeWhiteboardPageKeys(db: Database.Database): void {
  const columns = db.pragma("table_info(white_board_contents)") as { name: string }[];
  if (!columns.length) return;
  if (!db.inTransaction) throw new Error("白板页身份升级必须在开库事务中执行");
  if (!columns.some(column => column.name === "page_key"))
    db.exec("ALTER TABLE white_board_contents ADD COLUMN page_key TEXT");
  const createIndex = () =>
    db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_whiteboard_page_key ON white_board_contents(page_key) WHERE page_key IS NOT NULL"
    );
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE name='whiteboard_document_pages' AND type='table'"
      )
      .get()
  ) {
    createIndex();
    return;
  }
  if (
    db
      .prepare(`SELECT 1 FROM whiteboard_document_pages p LEFT JOIN white_board_contents c ON c.id=p.content_id
    WHERE c.id IS NULL OR p.content_created_at IS NOT c.create_time OR (c.page_key IS NOT NULL AND c.page_key<>json_array(p.document_id,p.page_id)) LIMIT 1`)
      .get()
  )
    throw new Error("白板页来源或稳定槽位不一致，原资料保留");
  const pending = db
    .prepare(
      "SELECT 1 FROM whiteboard_document_pages p JOIN white_board_contents c ON c.id=p.content_id WHERE c.page_key IS NULL LIMIT 1"
    )
    .get();
  if (
    pending &&
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='replica_state' AND type='table'").get() &&
    db.prepare("SELECT 1 FROM replica_state LIMIT 1").get()
  )
    throw new Error("旧复制日志需要显式白板页身份迁移，原队列保留");
  db.exec(backfill);
  createIndex();
}
