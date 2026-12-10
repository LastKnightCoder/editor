/**
 * 电子书章节索引队列与 IPC 入口：
 * - 按需解析本地 EPUB 的 XHTML 章节并写入独立 FTS5 + 可选语义向量（sqlite-vec）索引库；
 * - 供阅读页 AI 对话、书库状态点与 MCP 工具（search_ebook / read_ebook_chapters / get_ebook_structure）复用。
 */

import { BrowserWindow, ipcMain } from "electron";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import os from "node:os";
import log from "electron-log";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import type {
  EbookChapterContent,
  EbookDocumentInfo,
  EbookFormat,
  EbookIndexSearchResult,
  EbookIndexStatus,
  EbookOutlineNode,
} from "@/types";
import type { EbookParseOptions } from "@tau/epub-engine";
import type { IpcMainInvokeEvent } from "electron";
import type { Module } from "../types/module";
import { resolveEmbeddingConfig, type ResolvedEmbeddingConfig } from "../utils/embedding-config";
import databaseModule from "./database";
import ebookIndexDBManager, { type EbookIndexChunkRecord } from "./ebook-index-db";
import embeddingService, { type EmbeddingTarget } from "./embedding-service";
import { extractEbookChapters } from "./ebook-parser";
import type { ExtractedEpubChapter } from "./epub-parser";
import { cancelEbookIndexJobs, registerEbookIndexJob } from "./ebook-index-jobs";
import EbookTable from "./tables/ebook";
import userSettingModule from "./user-setting";

export interface EnsureEbookIndexParams {
  bookId: number;
  mainDbName: string;
  resolvedPath?: string;
  forceRebuild?: boolean;
  connectionId?: string;
}

const DEFAULT_CHUNK_MAX = 1600;
const DEFAULT_CHUNK_MIN = 400;

const toEmbeddingTarget = (config: ResolvedEmbeddingConfig): EmbeddingTarget => ({
  provider: config.provider,
  pluginId: config.pluginId,
  model: config.model,
  dimensions: config.dimensions,
  batchSize: config.batchSize,
  devicePolicy: config.devicePolicy,
});

function chunkEbookChapters(chapters: ExtractedEpubChapter[]): EbookIndexChunkRecord[] {
  const chunks: EbookIndexChunkRecord[] = [];
  for (const chapter of chapters) {
    const raw = chapter.text;
    if (!raw.trim()) continue;
    const paragraphs = raw
      .split(/\n{2,}/)
      .map(p => p.trim())
      .filter(Boolean);
    const list = paragraphs.length > 0 ? paragraphs : [raw.trim()];

    let pending: string[] = [];
    let pendingStart = 0;
    let pendingEnd = 0;
    let chunkIndex = 0;
    let cursor = 0;

    const flush = () => {
      if (pending.length === 0) return;
      const content = pending.join("\n\n").trim();
      pending = [];
      if (!content) return;
      chunks.push({
        chapterIndex: chapter.chapterIndex,
        chunkIndex,
        chapterTitle: chapter.chapterTitle,
        href: chapter.href,
        content,
        charStart: pendingStart,
        charEnd: pendingEnd,
      });
      chunkIndex += 1;
    };

    for (const para of list) {
      const start = Math.max(cursor, raw.indexOf(para, cursor));
      const safeStart = start >= 0 ? start : cursor;
      const end = safeStart + para.length;
      cursor = end;

      if (para.length > DEFAULT_CHUNK_MAX) {
        flush();
        for (let offset = 0; offset < para.length; offset += DEFAULT_CHUNK_MAX) {
          const piece = para.slice(offset, offset + DEFAULT_CHUNK_MAX).trim();
          if (!piece) continue;
          chunks.push({
            chapterIndex: chapter.chapterIndex,
            chunkIndex,
            chapterTitle: chapter.chapterTitle,
            href: chapter.href,
            content: piece,
            charStart: safeStart + offset,
            charEnd: safeStart + offset + piece.length,
          });
          chunkIndex += 1;
        }
        continue;
      }

      const nextLen = pending.join("\n\n").length + para.length;
      if (pending.length > 0 && nextLen > DEFAULT_CHUNK_MAX) {
        flush();
      }
      if (pending.length === 0) {
        pendingStart = safeStart;
      }
      pending.push(para);
      pendingEnd = end;
      if (pending.join("\n\n").length >= DEFAULT_CHUNK_MIN) {
        flush();
      }
    }
    flush();
  }
  return chunks;
}

class EbookIndexQueue implements Module {
  name = "ebook-index-queue";
  private inFlight = new Map<
    string,
    {
      token: symbol;
      version: string;
      db: ReturnType<typeof databaseModule.getDatabase>;
      promise: Promise<EbookIndexStatus>;
    }
  >();
  private failedEmbeddingFingerprints = new Map<string, string>();
  private activeMainDbName: string | null = null;

  async init() {
    const handle = <P extends { mainDbName: string; connectionId?: string }>(
      channel: string,
      handler: (event: IpcMainInvokeEvent, params: P) => unknown
    ) =>
      ipcMain.handle(
        channel,
        async (
          event,
          params: P,
          scope?: { toolDatabaseName?: string; toolDatabaseConnection?: string }
        ) => {
          if (event.senderFrame?.isDestroyed()) throw new Error("资料库窗口已重新加载");
          if (
            scope?.toolDatabaseName &&
            (scope.toolDatabaseName.replace(/\.db$/, "") !==
              params.mainDbName.replace(/\.db$/, "") ||
              scope.toolDatabaseConnection !== params.connectionId)
          )
            throw new Error("电子书索引目标与命令所属资料库不一致");
          const assertConnection = () => {
            if (
              params.connectionId !==
              databaseModule.commandConnection(params.mainDbName).connectionId
            )
              throw new Error("DATABASE_CONNECTION_CHANGED: 电子书索引连接已失效");
          };
          assertConnection();
          const result = await handler(event, params);
          assertConnection();
          return result;
        }
      );
    handle("ebook-index:ensure", async (_event, params: EnsureEbookIndexParams) => {
      return await this.ensureIndex(params);
    });
    handle("ebook-index:rebuild", async (_event, params: EnsureEbookIndexParams) => {
      return await this.ensureIndex({ ...params, forceRebuild: true });
    });
    handle(
      "ebook-index:status",
      async (_event, params: { bookId: number; mainDbName: string }): Promise<EbookIndexStatus> => {
        return this.getCurrentIndexStatus(params.mainDbName, params.bookId);
      }
    );
    handle(
      "ebook-index:statuses",
      async (
        _event,
        params: { bookIds: number[]; mainDbName: string }
      ): Promise<Record<number, EbookIndexStatus>> => {
        const result: Record<number, EbookIndexStatus> = {};
        for (const id of params.bookIds) {
          result[id] = this.getCurrentIndexStatus(params.mainDbName, id);
        }
        return result;
      }
    );
    handle(
      "ebook-index:document-info",
      async (
        _event,
        params: { bookId: number; mainDbName: string }
      ): Promise<EbookDocumentInfo> => {
        return await this.getDocumentInfo(params);
      }
    );
    handle(
      "ebook-index:outline",
      async (
        _event,
        params: { bookId: number; mainDbName: string }
      ): Promise<EbookOutlineNode[]> => {
        await this.ensureReadyIfPossible(params.mainDbName, params.bookId);
        return ebookIndexDBManager.getOutline(params.mainDbName, params.bookId);
      }
    );
    handle(
      "ebook-index:read-chapters",
      async (
        _event,
        params: {
          bookId: number;
          mainDbName: string;
          startChapter: number;
          endChapter: number;
          charOffset?: number;
          maxChars?: number;
        }
      ): Promise<EbookChapterContent[]> => {
        await this.ensureReadyIfPossible(params.mainDbName, params.bookId);
        return ebookIndexDBManager.readChapters(
          params.mainDbName,
          params.bookId,
          params.startChapter,
          params.endChapter,
          params.charOffset,
          params.maxChars
        );
      }
    );
    handle(
      "ebook-index:search",
      async (
        _event,
        params: { bookId: number; mainDbName: string; query: string; limit?: number }
      ): Promise<EbookIndexSearchResult[]> => {
        return await this.searchContent(params);
      }
    );

    databaseModule.onDatabaseChange(dbName => {
      const previousDbName = this.activeMainDbName;
      this.activeMainDbName = dbName;
      if (!previousDbName || previousDbName === dbName) return;
      cancelEbookIndexJobs(previousDbName);
      ebookIndexDBManager.closeAllForMainDB(previousDbName);
    });
    databaseModule.onDatabaseClosing(dbName => {
      cancelEbookIndexJobs(dbName);
      ebookIndexDBManager.closeAllForMainDB(dbName);
    });
    log.info("[EbookIndexQueue] Module initialized");
  }

  private async getEmbeddingConfig(): Promise<ResolvedEmbeddingConfig | null> {
    try {
      const setting = await userSettingModule.getSettingSnapshot();
      return resolveEmbeddingConfig(setting);
    } catch {
      return null;
    }
  }

  private broadcastStatus(mainDbName: string, status: EbookIndexStatus): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send("ebook-index:status-changed", { mainDbName, status });
      }
    }
  }

  private resolveLocalBookPath(
    mainDbName: string,
    bookId: number
  ): {
    absPath: string | null;
    updateTime: number;
    isLocal: boolean;
    format: EbookFormat;
    parseOptions: EbookParseOptions | null;
  } {
    const db = databaseModule.getDatabase(mainDbName);
    if (!db)
      return {
        absPath: null,
        updateTime: 0,
        isLocal: false,
        format: "epub",
        parseOptions: null,
      };
    const book = EbookTable.getEbookById(db, bookId);
    if (!book || !book.isLocal || !book.filePath) {
      return {
        absPath: null,
        updateTime: book?.updateTime ?? 0,
        isLocal: book?.isLocal ?? false,
        format: book?.format ?? "epub",
        parseOptions: book?.parseOptions ?? null,
      };
    }
    const context = { directory: dirname(db.name), home: os.homedir(), locationId: "local" };
    const absPath = resolveLibraryResourcePath(book.filePath, context);
    return {
      absPath: existsSync(absPath) ? absPath : null,
      updateTime: book.updateTime,
      isLocal: true,
      format: book.format,
      parseOptions: book.parseOptions ?? null,
    };
  }

  private async ensureReadyIfPossible(mainDbName: string, bookId: number): Promise<void> {
    const status = await this.ensureIndex({ mainDbName, bookId });
    if (status.state !== "ready") throw new Error(status.error || "电子书索引尚未就绪");
  }

  private getCurrentIndexStatus(mainDbName: string, bookId: number): EbookIndexStatus {
    const db = databaseModule.getDatabase(mainDbName);
    const book = db?.open ? EbookTable.getEbookById(db, bookId) : null;
    if (!book)
      return {
        bookId,
        state: "failed",
        chapterCount: 0,
        updatedAt: null,
        error: "电子书不存在或已被删除",
      };
    const status = ebookIndexDBManager.getIndexStatus(mainDbName, bookId);
    return status.state === "ready" &&
      ebookIndexDBManager.getSourceVersion(mainDbName, bookId) !== book.updateTime
      ? { ...status, state: "pending" }
      : status;
  }

  async searchContent(params: {
    bookId: number;
    mainDbName: string;
    query: string;
    limit?: number;
  }): Promise<EbookIndexSearchResult[]> {
    const clean = params.query.trim();
    if (!clean) return [];
    await this.ensureReadyIfPossible(params.mainDbName, params.bookId);

    const sourceDb = databaseModule.getDatabase(params.mainDbName);
    const source = sourceDb && EbookTable.getEbookById(sourceDb, params.bookId);
    const connectionId = databaseModule.commandConnection(params.mainDbName).connectionId;
    const assertSource = () => {
      const currentDb = databaseModule.getDatabase(params.mainDbName);
      const current = currentDb?.open && EbookTable.getEbookById(currentDb, params.bookId);
      if (
        currentDb !== sourceDb ||
        !current ||
        current.updateTime !== source?.updateTime ||
        ebookIndexDBManager.getSourceVersion(params.mainDbName, params.bookId) !==
          current.updateTime ||
        connectionId !== databaseModule.commandConnection(params.mainDbName).connectionId
      )
        throw new Error("电子书索引来源已变更，请重新检索");
    };
    const embeddingConfig = await this.getEmbeddingConfig();
    assertSource();
    const currentEmbeddingFingerprint = ebookIndexDBManager.getEmbeddingFingerprint(
      params.mainDbName,
      params.bookId
    );
    const currentVecDimensions = ebookIndexDBManager.getVectorDimensions(
      params.mainDbName,
      params.bookId
    );
    const vectorAvailable =
      Boolean(embeddingConfig) &&
      currentEmbeddingFingerprint === (embeddingConfig?.fingerprint ?? null) &&
      (!currentVecDimensions || currentVecDimensions === embeddingConfig?.dimensions);

    let queryEmbedding: number[] | null = null;
    if (vectorAvailable && embeddingConfig) {
      try {
        const vectors = await embeddingService.embedTexts(
          toEmbeddingTarget(embeddingConfig),
          [clean],
          { interactive: true, databaseName: params.mainDbName }
        );
        queryEmbedding = vectors[0] ?? null;
      } catch (error) {
        log.warn(`[ebook-index] 查询向量化失败，降级为纯全文检索: bookId=${params.bookId}`, error);
      }
    }

    assertSource();
    if (
      ebookIndexDBManager.getEmbeddingFingerprint(params.mainDbName, params.bookId) !==
      currentEmbeddingFingerprint
    )
      queryEmbedding = null;
    return ebookIndexDBManager.searchHybrid(params.mainDbName, params.bookId, clean, {
      limit: params.limit,
      queryEmbedding,
      distance: embeddingConfig?.distance,
    });
  }

  async getDocumentInfo(params: {
    bookId: number;
    mainDbName: string;
  }): Promise<EbookDocumentInfo> {
    const db = databaseModule.getDatabase(params.mainDbName);
    const book = db ? EbookTable.getEbookById(db, params.bookId) : null;
    const status = this.getCurrentIndexStatus(params.mainDbName, params.bookId);
    if (!book) {
      return {
        bookId: params.bookId,
        format: "epub",
        fileName: "",
        title: `电子书 #${params.bookId}`,
        author: null,
        publisher: null,
        pubYear: null,
        isbn: null,
        language: null,
        chapterCount: status.chapterCount,
        readingStatus: "unread",
        progress: 0,
        indexStatus: { ...status, state: "failed", error: "电子书不存在或已被删除" },
      };
    }
    return {
      bookId: book.id,
      format: book.format,
      fileName: book.fileName,
      title: book.title?.trim() || book.fileName.replace(/\.[^.]+$/, ""),
      author: book.author ?? null,
      publisher: book.publisher ?? null,
      pubYear: book.pubYear ?? null,
      isbn: book.isbn ?? null,
      language: book.language ?? null,
      chapterCount: status.chapterCount || book.chapterCount || 0,
      readingStatus: book.readingStatus,
      progress: book.progress,
      indexStatus: status,
    };
  }

  async ensureIndex(params: EnsureEbookIndexParams): Promise<EbookIndexStatus> {
    const { mainDbName, bookId } = params;
    if (!Number.isSafeInteger(bookId) || bookId <= 0) throw new Error("电子书 ID 不合法");
    const db = databaseModule.getDatabase(mainDbName);
    if (!db?.open) throw new Error("资料库尚未连接");
    const connectionId = databaseModule.commandConnection(mainDbName).connectionId;
    if (params.connectionId && params.connectionId !== connectionId)
      throw new Error("DATABASE_CONNECTION_CHANGED: 电子书索引连接已失效");
    const source = EbookTable.getEbookById(db, bookId);
    if (!source)
      return {
        bookId,
        state: "failed",
        chapterCount: 0,
        updatedAt: null,
        error: "电子书不存在或已被删除",
      };
    const sourceVersion = (book: typeof source) =>
      JSON.stringify([
        book.updateTime,
        book.isLocal,
        book.filePath,
        book.remoteUrl,
        book.contentHash,
        book.format,
        book.parseOptions ?? null,
      ]);
    const version = `${connectionId}:${sourceVersion(source)}`;
    const key = `${mainDbName.replace(/\.db$/, "")}:${bookId}`;
    const existing = this.inFlight.get(key);
    if (existing?.db === db && existing.version === version && !params.forceRebuild)
      return await existing.promise;
    const token = Symbol(key);
    const controller = new AbortController();
    const release = registerEbookIndexJob(mainDbName, bookId, controller);
    const active = () => {
      if (
        controller.signal.aborted ||
        this.inFlight.get(key)?.token !== token ||
        databaseModule.getDatabase(mainDbName) !== db ||
        !db.open
      )
        return false;
      if (databaseModule.commandConnection(mainDbName).connectionId !== connectionId) return false;
      const current = EbookTable.getEbookById(db, bookId);
      return Boolean(current && sourceVersion(current) === sourceVersion(source));
    };
    const promise = Promise.resolve()
      .then(() => this.runIndex(params, active, controller.signal))
      .finally(() => {
        release();
        if (this.inFlight.get(key)?.token === token) this.inFlight.delete(key);
      });
    this.inFlight.set(key, { token, version, db, promise });
    return await promise;
  }

  private async runIndex(
    params: EnsureEbookIndexParams,
    active: () => boolean,
    signal: AbortSignal
  ): Promise<EbookIndexStatus> {
    const assertActive = () => {
      if (!active()) throw new Error("电子书或索引任务已变更，请重新尝试");
    };
    assertActive();
    const { mainDbName, bookId, forceRebuild } = params;
    const key = `${mainDbName}:${bookId}`;
    if (forceRebuild) {
      this.failedEmbeddingFingerprints.delete(key);
    }

    const {
      absPath: resolvedFromDb,
      updateTime,
      isLocal,
      format,
      parseOptions,
    } = this.resolveLocalBookPath(mainDbName, bookId);
    const absPath = isLocal
      ? resolvedFromDb
      : params.resolvedPath && existsSync(params.resolvedPath)
        ? params.resolvedPath
        : null;

    const current = ebookIndexDBManager.getIndexStatus(mainDbName, bookId);
    const cachedVersion = ebookIndexDBManager.getSourceVersion(mainDbName, bookId);
    const embeddingConfig = await this.getEmbeddingConfig();
    assertActive();
    const expectedEmbeddingFingerprint = embeddingConfig?.fingerprint ?? null;
    const cachedEmbeddingFingerprint = ebookIndexDBManager.getEmbeddingFingerprint(
      mainDbName,
      bookId
    );
    const embeddingMatches =
      cachedEmbeddingFingerprint === expectedEmbeddingFingerprint ||
      (expectedEmbeddingFingerprint !== null &&
        this.failedEmbeddingFingerprints.get(key) === expectedEmbeddingFingerprint);

    if (
      !forceRebuild &&
      current.state === "ready" &&
      cachedVersion === updateTime &&
      (embeddingMatches || !absPath)
    ) {
      return current;
    }

    if (!absPath) {
      const failed = ebookIndexDBManager.setIndexState(mainDbName, bookId, "failed", {
        error: "找不到本地电子书文件，无法建立章节索引",
      });
      this.broadcastStatus(mainDbName, failed);
      return failed;
    }

    const building = ebookIndexDBManager.setIndexState(mainDbName, bookId, "building");
    this.broadcastStatus(mainDbName, building);

    try {
      const chapters = await extractEbookChapters(absPath, format, parseOptions, signal);
      assertActive();
      const chunks = chunkEbookChapters(chapters);

      let embeddings: number[][] | undefined;
      let vecDimensions: number | undefined;
      let embeddingFingerprint: string | null = null;
      if (embeddingConfig && chunks.length > 0) {
        try {
          const vectors = await embeddingService.embedTexts(
            toEmbeddingTarget(embeddingConfig),
            chunks.map(chunk => chunk.content),
            { interactive: false, databaseName: mainDbName, signal }
          );
          assertActive();
          if (vectors.length === chunks.length) {
            embeddings = vectors;
            vecDimensions = embeddingConfig.dimensions;
            embeddingFingerprint = embeddingConfig.fingerprint;
            this.failedEmbeddingFingerprints.delete(key);
          }
        } catch (embedError) {
          assertActive();
          // 向量化不可用时降级为纯 FTS5 索引，不阻断整书索引完成
          this.failedEmbeddingFingerprints.set(key, embeddingConfig.fingerprint);
          log.warn(`[ebook-index] 向量生成失败，已降级为全文索引: bookId=${bookId}`, embedError);
        }
      }

      assertActive();
      const ready = ebookIndexDBManager.persistChapters(mainDbName, bookId, chapters, updateTime, {
        chunks,
        embeddings,
        vecDimensions,
        embeddingFingerprint,
      });
      this.broadcastStatus(mainDbName, ready);
      return ready;
    } catch (error) {
      assertActive();
      const message = error instanceof Error ? error.message : String(error);
      log.warn(`[ebook-index] 建立索引失败: bookId=${bookId}`, error);
      const failed = ebookIndexDBManager.setIndexState(mainDbName, bookId, "failed", {
        error: message,
      });
      this.broadcastStatus(mainDbName, failed);
      return failed;
    }
  }
}

export default new EbookIndexQueue();
