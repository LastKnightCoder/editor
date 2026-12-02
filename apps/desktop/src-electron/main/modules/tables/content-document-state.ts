import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import * as Y from "yjs";
import { ContentDocumentIntents } from "./content-document-intents";
import {
  NODE_DOCUMENT_MAX_BYTES,
  NODE_DOCUMENT_VERSION,
  readDocumentIdentity,
} from "@tau/collaboration";

export interface ContentDocumentState {
  state: Uint8Array;
  hash: string;
}

export interface StoredContentDocumentState extends ContentDocumentState {
  projectionRevision: string;
}

const digest = (state: Uint8Array) => createHash("sha256").update(state).digest("hex");

function assertComplete(doc: Y.Doc): void {
  if (
    readDocumentIdentity(doc).version !== NODE_DOCUMENT_VERSION ||
    doc.store.pendingStructs ||
    doc.store.pendingDs
  )
    throw new Error("正文检查点缺少完整结构");
}

export class ContentDocumentStateTable {
  static capture(doc: Y.Doc): ContentDocumentState {
    assertComplete(doc);
    const state = Y.encodeStateAsUpdate(doc);
    if (state.byteLength > NODE_DOCUMENT_MAX_BYTES) throw new Error("正文检查点超过容量限制");
    return { state, hash: digest(state) };
  }

  static read(db: Database.Database, contentId: number): StoredContentDocumentState | undefined {
    const row = db
      .prepare(
        "SELECT projection_revision,state_hash,state FROM content_document_states WHERE content_id=?"
      )
      .get(contentId) as
      | { projection_revision: string; state_hash: string; state: Buffer }
      | undefined;
    if (!row) {
      const established = db
        .prepare(`SELECT d.state_established OR EXISTS(SELECT 1 FROM content_document_intents i WHERE i.content_id=d.content_id)
          FROM content_documents d WHERE d.content_id=?`)
        .pluck()
        .get(contentId);
      if (established === 1 && !ContentDocumentIntents.initial(db, contentId))
        throw new Error("CONTENT_STATE_CONFLICT: 正文原检查点缺失，原数据已保留");
      return;
    }
    if (row.state.byteLength > NODE_DOCUMENT_MAX_BYTES || digest(row.state) !== row.state_hash)
      throw new Error("正文检查点摘要或容量不一致，原数据已保留");
    return { projectionRevision: row.projection_revision, hash: row.state_hash, state: row.state };
  }

  static restore(checkpoint: ContentDocumentState): Y.Doc {
    if (
      checkpoint.state.byteLength > NODE_DOCUMENT_MAX_BYTES ||
      digest(checkpoint.state) !== checkpoint.hash
    )
      throw new Error("正文检查点摘要或容量不一致，原数据已保留");
    const doc = new Y.Doc({ gc: false });
    try {
      Y.applyUpdate(doc, checkpoint.state);
      assertComplete(doc);
      return doc;
    } catch (error) {
      doc.destroy();
      throw error;
    }
  }

  /** 调用方在投影事务内核对来源、修订与完整候选。 */
  static commit(
    db: Database.Database,
    contentId: number,
    projectionRevision: string,
    checkpoint: ContentDocumentState
  ): void {
    if (!db.inTransaction) throw new Error("正文检查点必须与投影一起提交");
    ContentDocumentIntents.assertSettled(db, contentId);
    const row = db
      .prepare("SELECT revision FROM content_documents WHERE content_id=?")
      .get(contentId) as { revision: string } | undefined;
    if (row?.revision !== projectionRevision) throw new Error("正文检查点与投影修订不一致");
    db.prepare(`INSERT INTO content_document_states(content_id,projection_revision,state_hash,state) VALUES (?,?,?,?)
      ON CONFLICT(content_id) DO UPDATE SET projection_revision=excluded.projection_revision,state_hash=excluded.state_hash,state=excluded.state
      WHERE projection_revision<>excluded.projection_revision OR state_hash<>excluded.state_hash`).run(
      contentId,
      projectionRevision,
      checkpoint.hash,
      checkpoint.state
    );
  }
}
