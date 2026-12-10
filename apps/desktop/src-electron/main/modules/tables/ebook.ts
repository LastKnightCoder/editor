import Database from "better-sqlite3";
import { basename, dirname, join } from "node:path";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import log from "electron-log";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import type {
  CreateEbookAnnotation,
  CreateEbookBookmark,
  Ebook,
  EbookAnnotation,
  EbookBookmark,
  EbookCreateInput,
  EbookFormat,
  EbookImportResult,
  EbookLibraryItem,
  EbookMetaPatch,
  EbookParseOptionsUpdate,
  EbookReadingStatus,
  EbookRelatedItems,
  EHighlightColor,
} from "@/types";
import type { EbookMarkupStyle, EbookParseOptions, EbookQuoteContext } from "@tau/epub-engine";
import {
  DEFAULT_TXT_PARSE_OPTIONS,
  parseEbookParseOptionsJson,
  serializeEbookParseOptions,
} from "@tau/epub-engine/txt";
import { normalizeTags } from "@/utils/tags";
import Operation from "./operation";
import EntityLineageTable from "./entity-lineage";
import EbookMetaTable from "./ebook-meta";
import { cancelEbookIndexJob } from "../ebook-index-jobs";
import ebookIndexDBManager from "../ebook-index-db";
import { isMobiDrmError, parseEbookMetadataAndCover } from "../ebook-parser";
import { broadcastDatabaseChange } from "../database-notifications";
import type { SqliteRow } from "../../types/table";

function extractCardPreviewTitle(rawContent: string | null): string {
  if (!rawContent) return "";
  try {
    const parsed = JSON.parse(rawContent) as unknown;
    const collect = (node: unknown): string => {
      if (!node || typeof node !== "object") return "";
      if ("text" in node && typeof (node as { text?: unknown }).text === "string") {
        return (node as { text: string }).text;
      }
      if ("children" in node && Array.isArray((node as { children?: unknown }).children)) {
        return (node as { children: unknown[] }).children.map(collect).join("");
      }
      return "";
    };
    const nodes = Array.isArray(parsed) ? parsed : [parsed];
    for (const block of nodes) {
      const line = collect(block).replace(/\s+/g, " ").trim();
      if (line) return line.length > 36 ? `${line.slice(0, 36)}…` : line;
    }
  } catch {
    return "";
  }
  return "";
}

function notifyEbookChanged(db: Database.Database, extra?: Record<string, unknown>): void {
  const dbName = basename(db.name || "");
  if (dbName && dbName !== ":memory:") {
    broadcastDatabaseChange("ebook:changed", dbName, extra);
  }
}

export default class EbookTable {
  static getListenEvents() {
    return {
      "ebook:create": this.createEbook.bind(this),
      "ebook:import": this.importEbook.bind(this),
      "ebook:get-by-id": this.getEbookById.bind(this),
      "ebook:list": this.getEbookList.bind(this),
      "ebook:library": this.getEbookLibrary.bind(this),
      "ebook:update-file": this.updateEbookFile.bind(this),
      "ebook:update-parse-options": this.updateParseOptions.bind(this),
      "ebook:delete": this.removeEbook.bind(this),
      "ebook:record-open": this.recordOpen.bind(this),
      "ebook:record-progress": this.recordProgress.bind(this),
      "ebook:save-cover": this.saveCover.bind(this),
      "ebook:list-related": this.listRelated.bind(this),
      "ebook:add-annotation": this.addAnnotation.bind(this),
      "ebook:update-annotation": this.updateAnnotation.bind(this),
      "ebook:get-annotations": this.getAnnotations.bind(this),
      "ebook:delete-annotation": this.removeAnnotation.bind(this),
      "ebook:add-bookmark": this.addBookmark.bind(this),
      "ebook:get-bookmarks": this.getBookmarks.bind(this),
      "ebook:delete-bookmark": this.removeBookmark.bind(this),
      "ebook:patch-meta": (
        db: Database.Database,
        request: { id: number; patch: EbookMetaPatch }
      ) => {
        EbookMetaTable.patchMeta(db, request);
        notifyEbookChanged(db, { id: request.id });
        return this.getEbookById(db, request.id);
      },
      "ebook:batch-update": (
        db: Database.Database,
        request: Parameters<typeof EbookMetaTable.batchUpdate>[1]
      ) => {
        const result = EbookMetaTable.batchUpdate(db, request);
        if (result.updatedIds.length > 0) notifyEbookChanged(db);
        return result;
      },
      "ebook:rename-tag": (db: Database.Database, request: { from: string; to: string }) => {
        const result = EbookMetaTable.renameTag(db, request);
        const dbName = basename(db.name || "");
        if (dbName && dbName !== ":memory:") {
          if (result.affectedEbooks > 0) broadcastDatabaseChange("ebook:changed", dbName);
          if (result.affectedPdfs > 0) broadcastDatabaseChange("pdf:changed", dbName);
        }
        return result;
      },
      "ebook:delete-tag": (db: Database.Database, request: { tag: string }) => {
        const result = EbookMetaTable.deleteTag(db, request);
        const dbName = basename(db.name || "");
        if (dbName && dbName !== ":memory:") {
          if (result.affectedEbooks > 0) broadcastDatabaseChange("ebook:changed", dbName);
          if (result.affectedPdfs > 0) broadcastDatabaseChange("pdf:changed", dbName);
        }
        return result;
      },
      "ebook:find-by-hash": EbookMetaTable.findByHash.bind(EbookMetaTable),
    };
  }

  static parseEbook(row: SqliteRow): Ebook {
    return {
      id: Number(row.id),
      format: ((row.format as string) || "epub") as EbookFormat,
      createTime: Number(row.create_time),
      updateTime: Number(row.update_time),
      isLocal: Boolean(row.is_local),
      fileName: String(row.file_name ?? ""),
      filePath: String(row.file_path ?? ""),
      remoteUrl: String(row.remote_url ?? ""),
      title: (row.title as string | null) ?? null,
      author: (row.author as string | null) ?? null,
      publisher: (row.publisher as string | null) ?? null,
      pubYear: row.pub_year == null ? null : Number(row.pub_year),
      isbn: (row.isbn as string | null) ?? null,
      language: (row.language as string | null) ?? null,
      summary: (row.summary as string | null) ?? null,
      tags: JSON.parse((row.tags as string) || "[]"),
      readingStatus: (row.reading_status as EbookReadingStatus) || "unread",
      lastOpenTime: row.last_open_time == null ? null : Number(row.last_open_time),
      lastCfi: (row.last_cfi as string | null) ?? null,
      lastChapterTitle: (row.last_chapter_title as string | null) ?? null,
      progress: Number(row.progress ?? 0),
      chapterCount: row.chapter_count == null ? null : Number(row.chapter_count),
      coverPath: (row.cover_path as string | null) ?? null,
      contentHash: (row.content_hash as string | null) ?? null,
      parseOptions: parseEbookParseOptionsJson(row.parse_options as string | null),
    };
  }

  static parseAnnotation(row: SqliteRow): EbookAnnotation {
    let quoteContext: EbookQuoteContext = {};
    try {
      quoteContext = JSON.parse((row.quote_context as string) || "{}") as EbookQuoteContext;
    } catch {
      quoteContext = {};
    }
    return {
      id: Number(row.id),
      createTime: Number(row.create_time),
      updateTime: Number(row.update_time),
      bookId: Number(row.book_id),
      cfi: String(row.cfi ?? ""),
      spineIndex: Number(row.spine_index ?? 0),
      chapterTitle: String(row.chapter_title ?? ""),
      progress: Number(row.progress ?? 0),
      quoteText: String(row.quote_text ?? ""),
      quoteContext,
      color: ((row.color as EHighlightColor) || "yellow") as EHighlightColor,
      style: ((row.style as EbookMarkupStyle) || "highlight") as EbookMarkupStyle,
      notes: row.notes ? JSON.parse(row.notes as string) : [],
    };
  }

  static parseBookmark(row: SqliteRow): EbookBookmark {
    return {
      id: Number(row.id),
      createTime: Number(row.create_time),
      updateTime: Number(row.update_time),
      bookId: Number(row.book_id),
      cfi: String(row.cfi ?? ""),
      spineIndex: Number(row.spine_index ?? 0),
      chapterTitle: String(row.chapter_title ?? ""),
      excerpt: String(row.excerpt ?? ""),
      progress: Number(row.progress ?? 0),
    };
  }

  static getCoverDir(db: Database.Database): string {
    const dbName = basename(db.name).replace(/\.db$/, "");
    return join(dirname(db.name), "ebook-covers", dbName);
  }

  static getEbookById(db: Database.Database, id: number): Ebook | null {
    const row = db.prepare("SELECT * FROM ebooks WHERE id = ?").get(id) as SqliteRow | undefined;
    return row ? this.parseEbook(row) : null;
  }

  static getEbookList(db: Database.Database): Ebook[] {
    const rows = db.prepare("SELECT * FROM ebooks ORDER BY create_time DESC").all() as SqliteRow[];
    return rows.map(row => this.parseEbook(row));
  }

  static createEbook(db: Database.Database, input: EbookCreateInput): Ebook {
    const now = Date.now();
    const format = input.format ?? "epub";
    const resolvedParseOptions: EbookParseOptions | null =
      input.parseOptions ?? (format === "txt" ? { txt: DEFAULT_TXT_PARSE_OPTIONS } : null);
    const res = db
      .prepare(
        `INSERT INTO ebooks (
          format, create_time, update_time, is_local, file_name, file_path, remote_url,
          title, author, publisher, pub_year, isbn, language, summary, tags,
          chapter_count, content_hash, parse_options
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        format,
        now,
        now,
        Number(input.isLocal),
        input.fileName,
        input.filePath ?? "",
        input.remoteUrl ?? "",
        input.title?.trim() || null,
        input.author?.trim() || null,
        input.publisher?.trim() || null,
        input.pubYear ?? null,
        input.isbn?.trim() || null,
        input.language?.trim() || null,
        input.summary?.trim() || null,
        JSON.stringify(normalizeTags(input.tags ?? [], { hierarchical: true })),
        input.chapterCount ?? null,
        input.contentHash || null,
        serializeEbookParseOptions(resolvedParseOptions)
      );
    const id = Number(res.lastInsertRowid);
    Operation.insertOperation(db, "ebook", "insert", id, now);
    notifyEbookChanged(db, { id });
    return this.getEbookById(db, id)!;
  }

  /** 按 contentHash 事务查重；新导入本地 EPUB 时自动抽取 OPF 书目元信息与封面落盘 */
  static async importEbook(
    db: Database.Database,
    input: EbookCreateInput
  ): Promise<EbookImportResult> {
    if (!input.contentHash?.trim()) throw new Error("导入电子书缺少内容哈希");
    const existing = db
      .prepare("SELECT id FROM ebooks WHERE content_hash = ? ORDER BY id LIMIT 1")
      .get(input.contentHash) as { id: number } | undefined;
    if (existing) {
      if (input.tags?.length) {
        EbookMetaTable.batchUpdate(db, { ids: [existing.id], addTags: input.tags });
        notifyEbookChanged(db, { id: existing.id });
      }
      return { book: this.getEbookById(db, existing.id)!, created: false };
    }

    const format = input.format ?? "epub";
    const resolvedParseOptions: EbookParseOptions | null =
      input.parseOptions ?? (format === "txt" ? { txt: DEFAULT_TXT_PARSE_OPTIONS } : null);
    let enriched: EbookCreateInput = {
      ...input,
      format,
      parseOptions: resolvedParseOptions,
    };
    let coverAsset: { bytes: Buffer; ext: string } | null = null;
    if (
      input.isLocal &&
      input.filePath &&
      (format === "epub" || format === "mobi" || format === "azw3" || format === "txt")
    ) {
      const context = { directory: dirname(db.name), home: os.homedir(), locationId: "local" };
      const absPath = resolveLibraryResourcePath(input.filePath, context);
      if (existsSync(absPath)) {
        try {
          const parsed = await parseEbookMetadataAndCover(absPath, format, resolvedParseOptions);
          enriched = {
            ...enriched,
            title: enriched.title?.trim() || parsed.title,
            author: enriched.author?.trim() || parsed.author,
            publisher: enriched.publisher?.trim() || parsed.publisher,
            pubYear: enriched.pubYear ?? parsed.pubYear,
            isbn: enriched.isbn?.trim() || parsed.isbn,
            language: enriched.language?.trim() || parsed.language,
            summary: enriched.summary?.trim() || parsed.summary,
            chapterCount: enriched.chapterCount ?? (parsed.chapterCount || null),
          };
          coverAsset = parsed.cover;
        } catch (error) {
          if (format === "mobi" || format === "azw3" || isMobiDrmError(error)) {
            throw error;
          }
          log.warn(
            `[ebook] 解析 ${format.toUpperCase()} 元数据失败，使用基础字段入库`,
            { fileName: input.fileName },
            error
          );
        }
      }
    }

    const result = db
      .transaction(() => {
        const dup = db
          .prepare("SELECT id FROM ebooks WHERE content_hash = ? ORDER BY id LIMIT 1")
          .get(enriched.contentHash) as { id: number } | undefined;
        if (dup) {
          if (enriched.tags?.length) {
            EbookMetaTable.batchUpdate(db, { ids: [dup.id], addTags: enriched.tags });
          }
          return { book: this.getEbookById(db, dup.id)!, created: false };
        }
        return { book: this.createEbook(db, enriched), created: true };
      })
      .immediate();

    if (result.created && coverAsset && db.name && db.name !== ":memory:") {
      this.saveCover(db, result.book.id, coverAsset.bytes, coverAsset.ext);
      return { book: this.getEbookById(db, result.book.id)!, created: true };
    }
    return result;
  }

  /** 仅用于底层文件替换/重定位/上传云端，会推进 update_time 触发阅读器重载 */
  static updateEbookFile(
    db: Database.Database,
    patch: {
      id: number;
      isLocal?: boolean;
      fileName?: string;
      filePath?: string;
      remoteUrl?: string;
    }
  ): Ebook {
    const existing = this.getEbookById(db, patch.id);
    if (!existing) throw new Error("电子书不存在或已被删除");
    const now = Math.max(Date.now(), existing.updateTime + 1);
    db.prepare(
      `UPDATE ebooks SET is_local = ?, file_name = ?, file_path = ?, remote_url = ?, update_time = ? WHERE id = ?`
    ).run(
      Number(patch.isLocal ?? existing.isLocal),
      patch.fileName ?? existing.fileName,
      patch.filePath ?? existing.filePath,
      patch.remoteUrl ?? existing.remoteUrl,
      now,
      patch.id
    );
    Operation.insertOperation(db, "ebook", "update", patch.id, now);
    notifyEbookChanged(db, { id: patch.id });
    return this.getEbookById(db, patch.id)!;
  }

  /** 更新每本书固化的格式解析参数（如 TXT 分章规则），会推进 update_time 触发阅读器重载与 AI 索引重建 */
  static updateParseOptions(db: Database.Database, params: EbookParseOptionsUpdate): Ebook {
    db.transaction(() => {
      const existing = this.getEbookById(db, params.id);
      if (!existing) throw new Error("电子书不存在或已被删除");
      if (
        params.expectedUpdateTime !== undefined &&
        params.expectedUpdateTime !== existing.updateTime
      )
        throw new Error("电子书已变化，请重新调整分章规则");
      const now = Math.max(Date.now(), existing.updateTime + 1);
      const annotations = this.getAnnotations(db, params.id);
      const bookmarks = this.getBookmarks(db, params.id);
      if (!params.anchors && (annotations.length || bookmarks.length))
        throw new Error("重新分章需要同时迁移标注与书签定位");
      if (params.anchors) {
        for (const [table, type, rows, patches] of [
          ["ebook_annotations", "ebook-annotation", annotations, params.anchors.annotations],
          ["ebook_bookmarks", "ebook-bookmark", bookmarks, params.anchors.bookmarks],
        ] as const) {
          const byId = new Map(patches.map(patch => [patch.id, patch]));
          if (
            rows.length !== patches.length ||
            byId.size !== rows.length ||
            rows.some(row => byId.get(row.id)?.expectedUpdateTime !== row.updateTime)
          )
            throw new Error("标注或书签已变化，请重新调整分章规则");
          for (const row of rows) {
            const patch = byId.get(row.id);
            if (!patch) throw new Error("定位迁移结果不完整");
            if (
              !Number.isInteger(patch.spineIndex) ||
              !Number.isFinite(patch.progress) ||
              patch.progress < 0 ||
              patch.progress > 1 ||
              (patch.cfi
                ? patch.spineIndex < 0 ||
                  (params.chapterCount != null && patch.spineIndex >= params.chapterCount)
                : patch.spineIndex !== -1)
            )
              throw new Error("定位迁移结果无效");
            const updatedAt = Math.max(now, row.updateTime + 1);
            db.prepare(
              `UPDATE ${table} SET cfi = ?, spine_index = ?, chapter_title = ?, progress = ?, update_time = ? WHERE id = ? AND book_id = ?`
            ).run(
              patch.cfi,
              patch.spineIndex,
              patch.chapterTitle,
              patch.progress,
              updatedAt,
              row.id,
              params.id
            );
            Operation.insertOperation(db, type, "update", row.id, updatedAt);
          }
        }
      }
      const anchors = params.anchors;
      db.prepare(
        `UPDATE ebooks SET parse_options = ?, chapter_count = COALESCE(?, chapter_count), update_time = ?,
         last_cfi = ?, last_chapter_title = ?, progress = ? WHERE id = ?`
      ).run(
        serializeEbookParseOptions(params.parseOptions),
        params.chapterCount ?? null,
        now,
        anchors?.lastCfi ?? null,
        anchors?.lastChapterTitle ?? null,
        Math.max(0, Math.min(1, anchors?.progress ?? existing.progress)),
        params.id
      );
      Operation.insertOperation(db, "ebook", "update", params.id, now);
    }).immediate();
    cancelEbookIndexJob(db.name, params.id);
    notifyEbookChanged(db, { id: params.id });
    const updated = this.getEbookById(db, params.id);
    if (!updated) throw new Error("电子书已被删除");
    return updated;
  }

  static getEbookLibrary(db: Database.Database): EbookLibraryItem[] {
    const context = { directory: dirname(db.name), home: os.homedir(), locationId: "local" };
    const rows = db
      .prepare(
        `SELECT e.*, (SELECT COUNT(*) FROM ebook_annotations a WHERE a.book_id = e.id) AS annotation_count
         FROM ebooks e ORDER BY e.create_time DESC`
      )
      .all() as SqliteRow[];
    return rows.map(row => {
      const parsed = this.parseEbook(row);
      const coverExists = Boolean(parsed.coverPath && existsSync(parsed.coverPath));
      const coverVersion =
        coverExists && parsed.coverPath ? statSync(parsed.coverPath).mtimeMs : null;
      return {
        ...parsed,
        coverPath: coverExists ? parsed.coverPath : null,
        coverVersion,
        annotationCount: Number(row.annotation_count) || 0,
        fileMissing:
          parsed.isLocal &&
          (!parsed.filePath || !existsSync(resolveLibraryResourcePath(parsed.filePath, context))),
      };
    });
  }

  static saveCover(db: Database.Database, id: number, image: Uint8Array, ext = ".jpg"): void {
    const exists = db.prepare("SELECT 1 FROM ebooks WHERE id = ?").get(id);
    if (!exists) return;
    const safeExt = /^\.[a-z0-9]{1,5}$/i.test(ext) ? ext.toLowerCase() : ".jpg";
    const coverPath = join(this.getCoverDir(db), `${id}${safeExt}`);
    mkdirSync(dirname(coverPath), { recursive: true });
    writeFileSync(coverPath, image);
    // 封面缓存不改动 update_time
    db.prepare("UPDATE ebooks SET cover_path = ? WHERE id = ?").run(coverPath, id);
  }

  static recordOpen(db: Database.Database, id: number): EbookReadingStatus | null {
    const next = db.transaction(() => {
      db.prepare("UPDATE ebooks SET last_open_time = ? WHERE id = ?").run(Date.now(), id);
      return EbookMetaTable.advanceOnOpen(db, id);
    })();
    notifyEbookChanged(db, { id });
    return next;
  }

  static recordProgress(
    db: Database.Database,
    request: {
      id: number;
      sourceUpdateTime?: number;
      cfi?: string | null;
      chapterTitle?: string | null;
      progress: number;
      chapterCount?: number | null;
      atEnd?: boolean;
      linearChapterCount?: number;
    }
  ): EbookReadingStatus | null {
    if (
      request.sourceUpdateTime !== undefined &&
      this.getEbookById(db, request.id)?.updateTime !== request.sourceUpdateTime
    )
      throw new Error("电子书版本已变化，旧阅读进度已失效");
    const clamped = Math.max(0, Math.min(1, Number(request.progress) || 0));
    const next = db.transaction(() => {
      db.prepare(
        `UPDATE ebooks
         SET last_cfi = COALESCE(?, last_cfi),
             last_chapter_title = COALESCE(?, last_chapter_title),
             progress = ?,
             chapter_count = COALESCE(?, chapter_count)
         WHERE id = ?`
      ).run(
        request.cfi ?? null,
        request.chapterTitle?.trim() || null,
        clamped,
        request.chapterCount ?? null,
        request.id
      );
      return EbookMetaTable.advanceOnProgress(
        db,
        request.id,
        clamped,
        request.atEnd === true,
        request.linearChapterCount
      );
    })();
    notifyEbookChanged(db, { id: request.id });
    return next;
  }

  static removeEbook(db: Database.Database, id: number): number {
    const existing = this.getEbookById(db, id);
    const changes = db.transaction(() => {
      db.prepare("DELETE FROM ebook_annotations WHERE book_id = ?").run(id);
      db.prepare("DELETE FROM ebook_bookmarks WHERE book_id = ?").run(id);
      const res = db.prepare("DELETE FROM ebooks WHERE id = ?").run(id);
      if (res.changes > 0) Operation.insertOperation(db, "ebook", "delete", id, Date.now());
      return res.changes;
    })();
    if (changes > 0) {
      if (db.name && db.name !== ":memory:") {
        ebookIndexDBManager.deleteDatabase(basename(db.name), id);
      }
      EntityLineageTable.removeFromSrc(db, { kind: "ebook", id }, "discussed_in");
      EntityLineageTable.removeFromSrc(db, { kind: "ebook", id }, "derived");
      EntityLineageTable.removeFromSrc(db, { kind: "ebook", id }, "excerpt_of");
      if (existing?.coverPath) {
        try {
          rmSync(existing.coverPath, { force: true });
        } catch (error) {
          log.warn(`[ebook] 删除封面缓存失败: id=${id}`, error);
        }
      }
      notifyEbookChanged(db, { id });
    }
    return changes;
  }

  static getAnnotationById(db: Database.Database, id: number): EbookAnnotation | null {
    const row = db.prepare("SELECT * FROM ebook_annotations WHERE id = ?").get(id) as
      | SqliteRow
      | undefined;
    return row ? this.parseAnnotation(row) : null;
  }

  static addAnnotation(db: Database.Database, input: CreateEbookAnnotation): EbookAnnotation {
    const reuseId =
      Number.isSafeInteger(input.id) &&
      (input.id as number) > 0 &&
      !db.prepare("SELECT 1 FROM ebook_annotations WHERE id = ?").get(input.id)
        ? (input.id as number)
        : null;
    const now = Date.now();
    const res = db
      .prepare(
        `INSERT INTO ebook_annotations (
          id, create_time, update_time, book_id, cfi, spine_index, chapter_title,
          progress, quote_text, quote_context, color, style, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        reuseId,
        now,
        now,
        input.bookId,
        input.cfi,
        input.spineIndex ?? 0,
        input.chapterTitle ?? "",
        input.progress ?? 0,
        input.quoteText ?? "",
        JSON.stringify(input.quoteContext ?? {}),
        input.color ?? "yellow",
        input.style ?? "highlight",
        JSON.stringify(input.notes ?? [])
      );
    const id = Number(res.lastInsertRowid);
    Operation.insertOperation(db, "ebook-annotation", "insert", id, now);
    notifyEbookChanged(db, { id: input.bookId });
    return this.getAnnotationById(db, id)!;
  }

  static updateAnnotation(db: Database.Database, annotation: EbookAnnotation): EbookAnnotation {
    const existing = this.getAnnotationById(db, annotation.id);
    if (!existing) throw new Error("标注不存在或已被删除");
    const now = Math.max(Date.now(), existing.updateTime + 1);
    db.prepare(
      `UPDATE ebook_annotations SET
        cfi = ?, spine_index = ?, chapter_title = ?, progress = ?,
        quote_text = ?, quote_context = ?, color = ?, style = ?, notes = ?, update_time = ?
       WHERE id = ?`
    ).run(
      annotation.cfi,
      annotation.spineIndex,
      annotation.chapterTitle,
      annotation.progress,
      annotation.quoteText,
      JSON.stringify(annotation.quoteContext ?? {}),
      annotation.color,
      annotation.style,
      JSON.stringify(annotation.notes ?? []),
      now,
      annotation.id
    );
    Operation.insertOperation(db, "ebook-annotation", "update", annotation.id, now);
    notifyEbookChanged(db, { id: annotation.bookId });
    return this.getAnnotationById(db, annotation.id)!;
  }

  static getAnnotations(db: Database.Database, bookId: number): EbookAnnotation[] {
    const rows = db
      .prepare(
        "SELECT * FROM ebook_annotations WHERE book_id = ? ORDER BY spine_index ASC, progress ASC, create_time ASC"
      )
      .all(bookId) as SqliteRow[];
    return rows.map(row => this.parseAnnotation(row));
  }

  static removeAnnotation(db: Database.Database, id: number): number {
    const existing = this.getAnnotationById(db, id);
    const res = db.prepare("DELETE FROM ebook_annotations WHERE id = ?").run(id);
    if (res.changes > 0) {
      Operation.insertOperation(db, "ebook-annotation", "delete", id, Date.now());
      if (existing) notifyEbookChanged(db, { id: existing.bookId });
    }
    return res.changes;
  }

  static addBookmark(db: Database.Database, input: CreateEbookBookmark): EbookBookmark {
    const now = Date.now();
    const res = db
      .prepare(
        `INSERT INTO ebook_bookmarks (
          create_time, update_time, book_id, cfi, spine_index, chapter_title, excerpt, progress
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        now,
        now,
        input.bookId,
        input.cfi,
        input.spineIndex ?? 0,
        input.chapterTitle ?? "",
        input.excerpt ?? "",
        input.progress ?? 0
      );
    const id = Number(res.lastInsertRowid);
    Operation.insertOperation(db, "ebook-bookmark", "insert", id, now);
    const row = db.prepare("SELECT * FROM ebook_bookmarks WHERE id = ?").get(id) as SqliteRow;
    return this.parseBookmark(row);
  }

  static getBookmarks(db: Database.Database, bookId: number): EbookBookmark[] {
    const rows = db
      .prepare(
        "SELECT * FROM ebook_bookmarks WHERE book_id = ? ORDER BY spine_index ASC, progress ASC, create_time DESC"
      )
      .all(bookId) as SqliteRow[];
    return rows.map(row => this.parseBookmark(row));
  }

  static removeBookmark(db: Database.Database, id: number): number {
    const res = db.prepare("DELETE FROM ebook_bookmarks WHERE id = ?").run(id);
    if (res.changes > 0) Operation.insertOperation(db, "ebook-bookmark", "delete", id, Date.now());
    return res.changes;
  }

  static listRelated(db: Database.Database, bookId: number): EbookRelatedItems {
    const key = String(bookId);
    const chatRows = db
      .prepare(
        `SELECT DISTINCT s.id, s.title, s.update_time
         FROM entity_lineage l
         JOIN chat_session s ON s.id = l.dst_id
         WHERE l.src_kind = 'ebook' AND l.src_id = ?
           AND l.dst_kind = 'chat-session' AND l.relation = 'discussed_in'
         ORDER BY s.update_time DESC`
      )
      .all(key) as Array<{ id: string; title: string; update_time: number }>;

    const docLinks = db
      .prepare(
        `SELECT DISTINCT dst_kind, dst_id FROM (
           SELECT dst_kind, dst_id
           FROM entity_lineage
           WHERE src_kind = 'ebook' AND src_id = ?
             AND dst_kind IN ('card', 'article', 'project-item')
           UNION
           SELECT l.dst_kind, l.dst_id
           FROM entity_lineage l
           JOIN ebook_annotations a ON CAST(a.id AS TEXT) = l.src_id
           WHERE l.src_kind = 'ebook-annotation' AND a.book_id = ?
             AND l.dst_kind IN ('card', 'article', 'project-item')
         )`
      )
      .all(key, bookId) as Array<{
      dst_kind: "card" | "article" | "project-item";
      dst_id: string;
    }>;

    const documents: EbookRelatedItems["documents"] = [];
    for (const link of docLinks) {
      const id = Number(link.dst_id);
      if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== link.dst_id) continue;
      if (link.dst_kind === "card") {
        const row = db
          .prepare(
            `SELECT c.id, c.update_time, ct.content
             FROM cards c
             LEFT JOIN content_snapshots ct ON ct.id = c.content_id
             WHERE c.id = ?`
          )
          .get(id) as { id: number; update_time: number; content: string | null } | undefined;
        if (!row) continue;
        documents.push({
          kind: "card",
          id: row.id,
          title: extractCardPreviewTitle(row.content) || `卡片 #${row.id}`,
          updateTime: row.update_time,
        });
      } else if (link.dst_kind === "article") {
        const row = db
          .prepare(`SELECT id, title, update_time FROM articles WHERE id = ? AND is_delete = 0`)
          .get(id) as { id: number; title: string; update_time: number } | undefined;
        if (!row) continue;
        documents.push({
          kind: "article",
          id: row.id,
          title: row.title?.trim() || "未命名文章",
          updateTime: row.update_time,
        });
      } else if (link.dst_kind === "project-item") {
        const row = db
          .prepare(`SELECT id, title, update_time FROM project_item WHERE id = ?`)
          .get(id) as { id: number; title: string; update_time: number } | undefined;
        if (!row) continue;
        documents.push({
          kind: "project-item",
          id: row.id,
          title: row.title?.trim() || "未命名文档",
          updateTime: row.update_time,
        });
      }
    }
    documents.sort((a, b) => b.updateTime - a.updateTime);

    const wbRows = db
      .prepare(
        `SELECT DISTINCT w.id, w.title, w.update_time
         FROM entity_lineage l
         JOIN white_boards w ON CAST(w.id AS TEXT) = l.dst_id
         WHERE l.src_kind = 'ebook' AND l.src_id = ?
           AND l.dst_kind = 'whiteboard'
         ORDER BY w.update_time DESC`
      )
      .all(key) as Array<{ id: number; title: string | null; update_time: number }>;

    return {
      chats: chatRows.map(r => ({
        id: r.id,
        title: r.title?.trim() || "未命名对话",
        updateTime: r.update_time,
      })),
      documents,
      whiteboards: wbRows.map(r => ({
        id: r.id,
        title: r.title?.trim() || "未命名白板",
        updateTime: r.update_time,
      })),
    };
  }
}
