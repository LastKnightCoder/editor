import * as Y from "yjs";
import type { ContentSessionRuntime } from ".";
import type { RuntimeSession } from "../collaboration/types";
import type Database from "better-sqlite3";
import type { ContentDocumentState } from "../tables/content-document-state";
import { ContentDocumentStateTable } from "../tables/content-document-state";
import { captureLibraryHistory } from "./library-history";
import { HistoryResourceSets } from "./history-resources";
import databaseModule from "../database";

/** 状态向量不包含删除；合入后完整编码不变才证明已覆盖耐久缓存输入。 */
export function prepareContentHistory(
  runtime: ContentSessionRuntime,
  db: Database.Database,
  session: RuntimeSession,
  documentId: string,
  contentId: number,
  checkpoint: ContentDocumentState
): boolean {
  const receipt = db
    .prepare("SELECT state_hash FROM content_document_history_receipts WHERE content_id=?")
    .pluck()
    .get(contentId);
  if (
    receipt === checkpoint.hash &&
    !db
      .prepare(`SELECT 1 FROM content_history_versions WHERE document_id=?
    AND json_extract(metadata,'$.kind')='edit' AND json_extract(metadata,'$.sealed') IS NOT 1 LIMIT 1`)
      .get(documentId)
  )
    return databaseModule.replicaIncludes(
      session.info.source?.databaseName ?? "",
      "content_history_resources"
    )
      ? new HistoryResourceSets(db).prepare(documentId)
      : true;
  const current = ContentDocumentStateTable.restore(checkpoint),
    cached = runtime.store.load(session.info.id);
  try {
    const before = Y.encodeStateAsUpdate(current);
    Y.applyUpdate(current, Y.encodeStateAsUpdate(cached.doc));
    if (
      current.store.pendingStructs ||
      current.store.pendingDs ||
      !Buffer.from(Y.encodeStateAsUpdate(current)).equals(Buffer.from(before))
    )
      return false;
    captureLibraryHistory(db, runtime.store, documentId, false, undefined, {
      contentId,
      stateHash: checkpoint.hash,
    });
    return databaseModule.replicaIncludes(
      session.info.source?.databaseName ?? "",
      "content_history_resources"
    )
      ? new HistoryResourceSets(db).prepare(documentId)
      : true;
  } finally {
    current.destroy();
    cached.doc.destroy();
  }
}
