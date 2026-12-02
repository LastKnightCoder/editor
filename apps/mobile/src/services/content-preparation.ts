import * as tauri from "./tauri";
import { assertContentWriteContext, type ContentWriteContext } from "./content-write-context";
import { hasContentWriters, flushContentWriters } from "./contentWriteCoordinator";
import { flushRetiredLocalContent } from "./localContentRetirement";
import { loadLocalContent, localContentCacheId, projectLocalContent } from "./load-local-content";
import { LocalContentCheckpoint } from "./local-content-checkpoint";
import { publishContentUpdate } from "../features/cards/contentSyncBus";
import { parseInvokeError } from "./errors";

export type ContentPreparationResult =
  | {
      contentId: number;
      cacheId: string;
      status: "prepared" | "pending" | "deleted" | "shared";
      stateHash?: string;
      pending?: boolean;
    }
  | { contentId: number; cacheId?: string; status: "failed"; error: string };

/** 后台只保存缓存前缀的候选并确认提示，原日志、草稿和会话保持原样。 */
export async function prepareLocalContent(
  contentId: number,
  context: ContentWriteContext,
  checkScope?: () => void,
  cacheHint?: tauri.LocalCachePreparationEntry
): Promise<ContentPreparationResult> {
  const check = () => {
    assertContentWriteContext(context);
    checkScope?.();
  };
  check();
  if (!Number.isSafeInteger(contentId) || contentId <= 0) throw new Error("内容 ID 不合法");
  let cacheId = cacheHint?.cacheId ?? "";
  try {
    const source = await tauri.getContentDetail(contentId);
    check();
    if (!source.librarySourceId || !source.documentId) throw new Error("正文来源身份尚未建立");
    const library = source.librarySourceId,
      document = source.documentId;
    cacheId = localContentCacheId(source, context);
    if (
      cacheHint &&
      (cacheHint.contentId !== contentId ||
        cacheHint.cacheId !== cacheId ||
        cacheHint.librarySourceId !== library ||
        cacheHint.documentId !== document ||
        cacheHint.createdAt !== source.createTime)
    )
      throw new Error("CONTENT_SOURCE_CONFLICT: 缓存准备项与当前正文身份不一致");
    if (hasContentWriters(library, document)) {
      await tauri.readContentState(source, context);
      check();
      const writers = await flushContentWriters(library, document, source);
      check();
      const current = await tauri.getContentDetail(contentId);
      check();
      if (
        current.librarySourceId !== library ||
        current.documentId !== document ||
        current.createTime !== source.createTime
      )
        throw new Error("CONTENT_SOURCE_CONFLICT: 正文来源已变化，原输入已保留");
      const history =
        current.stateHash && !current.stateIntent && writers && !writers.pending
          ? await tauri.prepareContentHistory(context, current)
          : undefined;
      check();
      return {
        contentId,
        cacheId,
        status: current.stateHash && !current.stateIntent ? "prepared" : "pending",
        stateHash: current.stateHash ?? undefined,
        pending:
          !writers ||
          writers.pending ||
          !current.stateHash ||
          Boolean(current.stateIntent) ||
          !history?.prepared,
      };
    }
    const checkClosed = () => {
      check();
      if (hasContentWriters(library, document))
        throw new Error("CONTENT_SESSION_CHANGED: 编辑视图已接管正文，后台候选停止提交");
    };
    await flushRetiredLocalContent(JSON.stringify([context.database, context.version, cacheId]));
    checkClosed();
    const loaded = await loadLocalContent({
      source,
      context,
      cacheId,
      cacheMode: "read-only",
      check: checkClosed,
      load: () => tauri.getContentDetail(contentId),
      project: projectLocalContent,
    });
    let checkpoint: LocalContentCheckpoint | undefined;
    try {
      const cacheReceipt =
        loaded.cached && Object.freeze({ cacheId, cacheRevision: loaded.cached.revision });
      checkpoint = new LocalContentCheckpoint(loaded.doc, loaded.source, loaded.base, context, {
        assertActive: checkClosed,
        load: () => tauri.getContentDetail(contentId),
        read: detail => tauri.readContentState(detail, context),
        flush: async () => {
          checkClosed();
        },
        observed: async () => {
          checkClosed();
        },
        initialMetadata: loaded.metadata,
        paths: new Map(Object.entries(loaded.metadata.resourcePaths ?? {})),
        hasDrafts: () => Boolean(loaded.cached?.inputDrafts.length),
      });
      const saved = await checkpoint.save(
        payload => tauri.updateContent({ ...payload, ...(cacheReceipt ? { cacheReceipt } : {}) }),
        { force: Boolean(cacheReceipt) }
      );
      checkClosed();
      const history = await tauri.prepareContentHistory(context, saved);
      checkClosed();
      const confirmed = cacheReceipt
        ? await tauri.confirmPreparedContentCache(context, saved, cacheReceipt)
        : true;
      checkClosed();
      publishContentUpdate({
        contentId,
        sourceId: "local-content-preparation",
        content: saved.content,
        count: saved.count,
        updateTime: saved.updateTime,
        document: saved,
      });
      return {
        contentId,
        cacheId,
        status: "prepared",
        stateHash: saved.stateHash ?? undefined,
        pending: checkpoint.dirty || !confirmed || !history.prepared,
      };
    } finally {
      checkpoint?.dispose();
      loaded.doc.destroy();
    }
  } catch (error) {
    check();
    const code = parseInvokeError(error).code;
    if (code === "CONTENT_NOT_FOUND") return { contentId, cacheId, status: "deleted" };
    if (code === "COLLABORATION_WRITE_REQUIRED") return { contentId, cacheId, status: "shared" };
    throw error;
  }
}

export class LocalContentPreparation {
  private after = 0;
  private cacheAfter = "";
  private context = "";
  private stopped = false;
  private task?: Promise<ContentPreparationResult[]>;

  stop() {
    this.stopped = true;
  }

  flush(context: ContentWriteContext, checkScope?: () => void) {
    if (this.task) return this.task;
    const check = () => {
      if (this.stopped) throw new Error("CONTENT_SESSION_CHANGED: 正文后台准备已停止");
      assertContentWriteContext(context);
      checkScope?.();
    };
    const task = (async () => {
      check();
      const key = JSON.stringify(context);
      if (this.context !== key) {
        this.context = key;
        this.after = 0;
        this.cacheAfter = "";
      }
      const page = await tauri.readContentPreparationPage(context, {
        after: this.after,
        pendingOnly: true,
        limit: 4,
      });
      check();
      const cachePage = await tauri.readLocalCachePreparationPage(context, {
        after: this.cacheAfter,
        limit: 4,
      });
      check();
      const results: ContentPreparationResult[] = [];
      for (const id of page.contentIds) {
        check();
        try {
          results.push(await prepareLocalContent(id, context, check));
        } catch (error) {
          check();
          results.push({
            contentId: id,
            status: "failed",
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const prepared = new Set(
        results.filter(result => result.status !== "failed").map(result => result.cacheId)
      );
      for (const entry of cachePage.entries) {
        check();
        if (prepared.has(entry.cacheId)) continue;
        try {
          results.push(await prepareLocalContent(entry.contentId, context, check, entry));
        } catch (error) {
          check();
          results.push({
            contentId: entry.contentId,
            cacheId: entry.cacheId,
            status: "failed",
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      this.after = page.hasMore ? page.after : 0;
      this.cacheAfter = cachePage.hasMore ? cachePage.after : "";
      return results;
    })().finally(() => {
      this.task = undefined;
    });
    this.task = task;
    return task;
  }
}
