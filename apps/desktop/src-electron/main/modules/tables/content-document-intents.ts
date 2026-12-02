import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import {
  NODE_DOCUMENT_MAX_BYTES,
  type ContentDocumentIntent,
  type ContentIntentReplay,
  readContentInitialState,
} from "@tau/collaboration";
import intentEntry from "@tau/db-schema/src/history-archive/intent-entry.sql?raw";
import { decodeHistoryPayload } from "../history-payload";
import type { ContentDocumentState } from "./content-document-state";
import { canonicalContractJson } from "@tau/db-schema/content-contracts";

export class ContentDocumentIntents {
  static read(db: Database.Database, contentId: number): ContentDocumentIntent[] {
    return db
      .prepare(`SELECT intent_id AS id,base_hash AS baseHash,kind,payload
      FROM content_document_intents WHERE content_id=? ORDER BY sequence`)
      .all(contentId) as ContentDocumentIntent[];
  }

  static watermark(db: Database.Database, contentId: number): string | undefined {
    return db
      .prepare(`SELECT intent_id FROM content_document_intents
      WHERE content_id=? ORDER BY sequence DESC LIMIT 1`)
      .pluck()
      .get(contentId) as string | undefined;
  }

  static initial(db: Database.Database, contentId: number) {
    const records = this.read(db, contentId);
    if (!records.some(record => record.kind === "initial")) return;
    const source = db
      .prepare(`SELECT l.source_id AS sourceId,d.document_id AS documentId,d.state_established AS established
      FROM content_documents d JOIN library_identity l ON l.id=1 WHERE d.content_id=?`)
      .get(contentId) as { sourceId: string; documentId: string; established: number } | undefined;
    if (!source || source.established)
      throw new Error("CONTENT_STATE_CONFLICT: 正文初始化锚来源不一致，原输入已保留");
    return readContentInitialState(source, records);
  }

  static assertSettled(db: Database.Database, contentId: number): void {
    if (this.watermark(db, contentId)) throw new Error("正文有待处理改名，原输入已保留，请重试");
  }

  static archive(
    db: Database.Database,
    contentId: number,
    base: ContentDocumentState,
    entries: readonly ContentIntentReplay[],
    initial?: ContentDocumentIntent
  ): void {
    if (!db.inTransaction) throw new Error("正文意图历史必须与检查点同事务提交");
    const all = this.read(db, contentId);
    if (initial && this.initial(db, contentId)?.initial.id !== initial.id)
      throw new Error("正文初始化锚已变化，原输入已保留");
    if (!initial && all.some(record => record.kind === "initial"))
      throw new Error("正文初始化锚尚未确认");
    const intents = all.filter(record => record.kind !== "initial");
    if (
      intents.length !== entries.length ||
      intents.some(
        (intent, index) =>
          intent.id !== entries[index].id || intent.baseHash !== (initial?.baseHash ?? base.hash)
      )
    )
      throw new Error("正文意图历史与待确认水位不对应，原输入已保留");
    if (!entries.length && !initial) return;
    const documentId = db
      .prepare("SELECT document_id FROM content_documents WHERE content_id=?")
      .pluck()
      .get(contentId) as string;
    const insert = (
      key: string,
      previous: string | null,
      checkpoint: boolean,
      metadata: string,
      state: Uint8Array
    ) => {
      if (!state.byteLength || state.byteLength > NODE_DOCUMENT_MAX_BYTES)
        throw new Error("正文意图历史超过容量限制");
      const old = db
        .prepare(`SELECT json_extract(previous_id,'$[1]') AS previous_key,checkpoint,metadata,state,payload_codec FROM content_history_versions
        WHERE document_id=? AND version_key=?`)
        .get(documentId, key) as
        | {
            previous_key: string | null;
            checkpoint: number;
            metadata: string;
            state: Buffer;
            payload_codec: string;
          }
        | undefined;
      if (old) {
        if (
          old.previous_key !== previous ||
          !!old.checkpoint !== checkpoint ||
          !decodeHistoryPayload(old.payload_codec, old.state).equals(Buffer.from(state)) ||
          (previous !== null &&
            canonicalContractJson(JSON.parse(old.metadata)) !==
              canonicalContractJson(JSON.parse(metadata)))
        )
          throw new Error("同一正文历史身份对应不同记录，原输入已保留");
        return;
      }
      db.prepare(`INSERT INTO content_history_versions(id,document_id,sequence,version_key,previous_id,checkpoint,metadata,state)
        SELECT json_array(@document,@key),@document,COALESCE(MAX(sequence),-1)+1,@key,
          CASE WHEN @previous IS NOT NULL THEN json_array(@document,@previous) END,@checkpoint,@metadata,@state
        FROM content_history_versions WHERE document_id=@document`).run({
        document: documentId,
        key,
        previous,
        checkpoint: Number(checkpoint),
        metadata,
        state,
      });
    };
    let previous = `base:${base.hash}`;
    insert(
      previous,
      null,
      true,
      JSON.stringify({
        operationId: `baseline:${base.hash}`,
        kind: "baseline",
        time: 0,
        actorId: "",
        actorName: "",
      }),
      base.state
    );
    for (const entry of entries) {
      if (
        !/^[a-f0-9]{64}$/.test(entry.hash) ||
        (entry.checkpoint && createHash("sha256").update(entry.state).digest("hex") !== entry.hash)
      )
        throw new Error("正文意图历史摘要无效，原输入已保留");
      const row = db
        .prepare(
          intentEntry
            .replaceAll("?1", "@content")
            .replaceAll("?2", "@intent")
            .replaceAll("?3", "@hash")
        )
        .get({ content: contentId, intent: entry.id, hash: entry.hash }) as
        | {
            version_key: string;
            metadata: string;
          }
        | undefined;
      if (!row) throw new Error("正文意图已变化，原输入已保留");
      insert(row.version_key, previous, entry.checkpoint, row.metadata, entry.state);
      previous = row.version_key;
    }
  }

  static clear(db: Database.Database, contentId: number, initialHash?: string): void {
    if (!db.inTransaction) throw new Error("正文意图必须与检查点同事务确认");
    const unarchived = db
      .prepare(`SELECT 1 FROM content_document_intents i JOIN content_documents d USING(content_id)
      WHERE i.content_id=@id AND (i.kind NOT IN ('initial','title','snapshot') OR (i.kind='initial' AND
        (@base IS NULL OR NOT EXISTS(SELECT 1 FROM content_history_versions v WHERE v.document_id=d.document_id AND v.version_key='base:'||@base))) OR (i.kind='snapshot' AND NOT EXISTS(
        SELECT 1 FROM content_history_versions v WHERE v.document_id=d.document_id
          AND v.version_key='op:content-intent:'||i.intent_id))) LIMIT 1`)
      .get({ id: contentId, base: initialHash ?? null });
    if (unarchived) throw new Error("正文快照意图尚未归档，原输入已保留");
    db.prepare("DELETE FROM content_document_intents WHERE content_id=?").run(contentId);
  }
}
