import type Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import * as Y from "yjs";
import {
  DocumentHistoryStore,
  NodeTree,
  applyContentTitleIntents,
  type DocumentHistoryActor,
} from "@tau/collaboration";
import { applyNodeTreeContent } from "@tau/editor-collab";
import type { StoredContentDocument } from "@tau/database-replication/main/content-document";
import { findContentTitle, projectContentTitle } from "../collaboration/content-sessions";
import { ContentDocumentStateTable } from "../tables/content-document-state";
import { ContentDocumentIntents } from "../tables/content-document-intents";

const revision = (state: Uint8Array) => createHash("sha256").update(state).digest("hex");

export function sqliteDocumentHistory(db: Database.Database): DocumentHistoryStore {
  return new DocumentHistoryStore({
    exec: (sql, ...values) => {
      db.prepare(sql).run(...values);
    },
    all: <Row>(sql: string, ...values: (string | number | Uint8Array)[]) =>
      db.prepare(sql).all(...values) as Row[],
  });
}

/** 调用方在提交主库快照的同一 SQLite 事务中记录。 */
export function recordClosedContent(
  db: Database.Database,
  contentId: number,
  before: StoredContentDocument,
  after: StoredContentDocument,
  actor: DocumentHistoryActor
): void {
  if (before.revision === after.revision) return;
  const history = sqliteDocumentHistory(db);
  const id = before.documentId;
  const title = findContentTitle(db, contentId);
  const checkpoint = ContentDocumentStateTable.read(db, contentId);
  const intents = ContentDocumentIntents.read(db, contentId);
  if (!checkpoint || intents.some(intent => intent.kind !== "title")) {
    const sourceId = db.prepare("SELECT source_id FROM library_identity WHERE id=1").pluck().get();
    if (typeof sourceId !== "string") throw new Error("正文缺少资料库来源身份");
    const initial = checkpoint ? undefined : ContentDocumentIntents.initial(db, contentId);
    const projection = (content: StoredContentDocument) => ({
      revision: content.revision,
      content: content.content,
      contracts: content.contracts,
    });
    db.prepare(`INSERT INTO content_document_intents(intent_id,content_id,base_hash,kind,payload)
      VALUES(?,?,?,'snapshot',?)`).run(
      randomUUID().replaceAll("-", ""),
      contentId,
      checkpoint?.hash ?? `initial:${JSON.stringify([sourceId, id])}`,
      JSON.stringify({
        before: projection(before),
        after: projection(after),
        time: Date.now(),
        actor,
        ...(!checkpoint && !initial
          ? { initial: { sourceId, documentId: id, title, ...projection(before) } }
          : {}),
      })
    );
    return;
  }
  if (checkpoint && checkpoint.projectionRevision !== before.revision)
    throw new Error("正文检查点落后于冷写基准，已保留原数据");
  const doc = ContentDocumentStateTable.restore(checkpoint);
  const tree = new NodeTree(doc);
  try {
    const state = Y.encodeStateAsUpdate(doc),
      vector = Y.encodeStateVector(doc);
    if (checkpoint) applyContentTitleIntents(doc, checkpoint.hash, intents);
    for (const [id, contract] of Object.entries(after.contracts))
      if (!tree.contracts.has(id)) tree.contracts.set(id, contract);
    applyNodeTreeContent(tree, after.content, {});
    const current = Y.encodeStateAsUpdate(doc);
    history.append(id, {
      operationId: randomUUID(),
      actor,
      previousRevision: revision(state),
      revision: revision(current),
      update: Y.encodeStateAsUpdate(doc, vector),
      before: () => state,
      after: () => current,
      sourceRevision: after.revision,
      // 打开正文时按序号游标导入，已导入的记录不能再被合并改写
      mergeable: false,
    });
    if (intents.length) {
      projectContentTitle(db, contentId, doc.getText("title").toString());
      ContentDocumentIntents.clear(db, contentId);
    }
    ContentDocumentStateTable.commit(
      db,
      contentId,
      after.revision,
      ContentDocumentStateTable.capture(doc)
    );
  } finally {
    tree.dispose();
    doc.destroy();
  }
}

export function importClosedContentHistory(
  db: Database.Database,
  archiveDb: Database.Database,
  target: DocumentHistoryStore,
  documentId: string,
  historyId: string
): void {
  const source = sqliteDocumentHistory(db);
  const key = `closed-history:${historyId}:${documentId}`;
  const cursor = archiveDb.prepare("SELECT value FROM settings WHERE key=?").get(key) as
    | { value: string }
    | undefined;
  let sequence = cursor ? Number(cursor.value) : -1;
  archiveDb.transaction(() => {
    for (;;) {
      const rows = source.entriesAfter(documentId, sequence);
      if (!rows.length) break;
      for (const row of rows) {
        sequence = row.sequence;
        if (row.kind === "baseline" || target.operation(historyId, row.operationId)) continue;
        const before = source.replay(documentId, row.sequence - 1);
        const after = source.replay(documentId, row.sequence);
        try {
          const state = Y.encodeStateAsUpdate(before),
            current = Y.encodeStateAsUpdate(after);
          target.append(historyId, {
            operationId: row.operationId,
            actor: { actorId: row.actorId, actorName: row.actorName, source: row.source },
            previousRevision: revision(state),
            revision: revision(current),
            update: Y.encodeStateAsUpdate(after, Y.encodeStateVector(before)),
            before: () => state,
            after: () => current,
            time: row.time,
            sourceRevision: row.sourceRevision,
            mergeable: false,
          });
        } finally {
          before.destroy();
          after.destroy();
        }
      }
      archiveDb
        .prepare(
          "INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
        )
        .run(key, String(sequence));
    }
  })();
}
