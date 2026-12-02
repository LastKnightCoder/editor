import type Database from "better-sqlite3";

/** 来源采用文档稳定身份，设备本机content_id不参与转出槽位。 */
export function documentTaskOrigin(
  database: Database.Database,
  contentId: number,
  taskId: string
): string | null {
  const document = database
    .prepare("SELECT document_id FROM content_documents WHERE content_id=?")
    .pluck()
    .get(contentId);
  if (typeof document === "string" && document.length && taskId.length)
    return JSON.stringify(["document-task", document, taskId]);
  if (database.prepare("SELECT 1 FROM replica_state LIMIT 1").get())
    throw new Error("正文任务尚未建立稳定来源，保留原文并等待准备");
  return null;
}
