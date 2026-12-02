import type Database from "better-sqlite3";
import { isSupportedContentStorageVersion } from "@tau/db-schema";
import type { ContentIntentReplay, DocumentHistoryWrite } from "@tau/collaboration";
import { findCollaborationBinding } from "../collaboration-guard";
import { repairContentForOpen } from "../content-repair";
import { ContentDocumentTable } from "../tables/content-document";
import { ContentIdentityTable } from "../tables/content-identity";
import {
  ContentDocumentStateTable,
  type ContentDocumentState,
} from "../tables/content-document-state";
import { sqliteDocumentHistory } from "./closed-content-history";
import { ContentDocumentIntents } from "../tables/content-document-intents";
import { findContentTitle, projectContentTitle } from "../collaboration/content-sessions";

/** 打开时使用固定连接的读写入口。正文头可以独立于整篇快照读取。 */
export class LocalContentSource {
  constructor(
    private readonly db: Database.Database,
    private readonly name: string,
    private readonly contentId: number
  ) {}

  shared() {
    return Boolean(findCollaborationBinding(this.db, this.contentId));
  }

  repair(check: () => void) {
    this.checkpoint();
    if (ContentDocumentIntents.watermark(this.db, this.contentId)) return Promise.resolve(false);
    return repairContentForOpen(this.db, this.name, this.contentId, () => {
      check();
      return true;
    });
  }

  head() {
    const row = this.db
      .prepare(
        `SELECT c.create_time AS createdAt,d.document_id AS documentId,d.format_version AS format,
                d.revision FROM contents c LEFT JOIN content_documents d ON c.id=d.content_id WHERE c.id=?`
      )
      .get(this.contentId) as
      | {
          createdAt: number;
          documentId: string | null;
          format: number | null;
          revision: string | null;
        }
      | undefined;
    if (!row) return;
    if (row.format !== null && !isSupportedContentStorageVersion(row.format))
      throw new Error("正文数据格式不兼容");
    return { ...row, librarySourceId: ContentIdentityTable.library(this.db)?.sourceId };
  }

  snapshot() {
    return ContentDocumentTable.read(this.db, this.contentId);
  }

  checkpoint() {
    return ContentDocumentStateTable.read(this.db, this.contentId);
  }

  pendingIntents() {
    return ContentDocumentIntents.read(this.db, this.contentId);
  }

  initial() {
    return ContentDocumentIntents.initial(this.db, this.contentId);
  }
  title() {
    return findContentTitle(this.db, this.contentId);
  }

  commitCheckpoint(write: {
    documentId: string;
    librarySourceId: string;
    revision: string;
    checkpoint: ContentDocumentState;
    expectedHash?: string;
    history?: DocumentHistoryWrite;
    intentWatermark?: string;
    title?: string;
    intentHistory?: ContentIntentReplay[];
    expectedTitle?: string;
    initial?: { id: string; base: ContentDocumentState };
  }) {
    return this.db
      .transaction(() => {
        const head = this.head();
        if (
          this.shared() ||
          head?.documentId !== write.documentId ||
          head.librarySourceId !== write.librarySourceId ||
          head.revision !== write.revision ||
          this.checkpoint()?.hash !== write.expectedHash ||
          this.initial()?.initial.id !== write.initial?.id ||
          ContentDocumentIntents.watermark(this.db, this.contentId) !== write.intentWatermark ||
          (write.expectedTitle !== undefined &&
            findContentTitle(this.db, this.contentId) !== write.expectedTitle)
        )
          throw new Error("正文在初始化协同检查点期间已变化，请重试");
        if (write.initial && !write.intentHistory) throw new Error("正文初始化锚缺少逐次历史");
        if (write.intentHistory && (write.intentHistory.length || write.initial)) {
          const base = write.initial?.base ?? this.checkpoint();
          if (!base) throw new Error("正文意图的原检查点缺失");
          ContentDocumentIntents.archive(
            this.db,
            this.contentId,
            base,
            write.intentHistory,
            write.initial ? this.initial()?.initial : undefined
          );
        }
        if (write.history) sqliteDocumentHistory(this.db).append(write.documentId, write.history);
        const titles =
          write.title === undefined
            ? []
            : projectContentTitle(this.db, this.contentId, write.title);
        ContentDocumentIntents.clear(this.db, this.contentId, write.initial?.base.hash);
        ContentDocumentStateTable.commit(this.db, this.contentId, write.revision, write.checkpoint);
        return titles;
      })
      .immediate();
  }
}
