import Database from "better-sqlite3";
import { basename, dirname, join } from "node:path";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import log from "electron-log";
import {
  Pdf,
  PdfAnnotation,
  PdfBookmark,
  PdfLibraryItem,
  PdfRelatedItems,
  EHighlightColor,
  PdfAnnotationType,
  type PdfCreateInput,
  type PdfImportResult,
  type PdfMetaPatch,
  type PdfReadingStatus,
} from "@/types";
import { normalizeTags } from "@/utils/tags";
import Operation from "./operation";
import pdfIndexDBManager from "../pdf-index-db";
import ChatSessionTable from "./chat-session";
import EntityLineageTable from "./entity-lineage";
import PdfMetaTable from "./pdf-meta";
import type { SqliteRow } from "../../types/table";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import os from "node:os";

export default class PdfTable {
  static getListenEvents() {
    return {
      "create-pdf": this.createPdf.bind(this),
      "pdf:import": this.importPdf.bind(this),
      "get-pdf-by-id": this.getPdfById.bind(this),
      "get-pdf-list": this.getPdfList.bind(this),
      "update-pdf": this.updatePdf.bind(this),
      "delete-pdf": this.removePdf.bind(this),
      "pdf:library": this.getPdfLibrary.bind(this),
      "pdf:record-open": this.recordOpen.bind(this),
      "pdf:record-page": this.recordPage.bind(this),
      "pdf:save-thumbnail": this.saveThumbnail.bind(this),
      "pdf:list-related": this.listRelated.bind(this),
      "add-pdf-annotation": this.addPdfAnnotation.bind(this),
      "update-pdf-annotation": this.updatePdfAnnotation.bind(this),
      "get-pdf-annotations": this.getPdfAnnotations.bind(this),
      "delete-pdf-annotation": this.removePdfAnnotation.bind(this),
      "add-pdf-bookmark": this.addPdfBookmark.bind(this),
      "update-pdf-bookmark": this.updatePdfBookmark.bind(this),
      "get-pdf-bookmarks": this.getPdfBookmarks.bind(this),
      "delete-pdf-bookmark": this.removePdfBookmark.bind(this),
      ...PdfMetaTable.getListenEvents(),
      "pdf:patch-meta": (db: Database.Database, request: { id: number; patch: PdfMetaPatch }) => {
        PdfMetaTable.patchMeta(db, request);
        return this.getPdfById(db, request.id);
      },
    };
  }

  static parsePdf(pdf: SqliteRow): Pdf {
    return {
      ...pdf,
      tags: JSON.parse((pdf.tags as string) || "[]"),
      isLocal: Boolean(pdf.is_local),
      createTime: pdf.create_time as number,
      updateTime: pdf.update_time as number,
      fileName: pdf.file_name as string,
      filePath: pdf.file_path as string,
      remoteUrl: pdf.remote_url as string,
      pageCount: (pdf.page_count as number | null) ?? null,
      lastOpenTime: (pdf.last_open_time as number | null) ?? null,
      lastPage: (pdf.last_page as number | null) ?? null,
      title: (pdf.title as string | null) ?? null,
      readingStatus: (pdf.reading_status as Pdf["readingStatus"]) ?? "unread",
      author: (pdf.author as string | null) ?? null,
      pubYear: (pdf.pub_year as number | null) ?? null,
      venue: (pdf.venue as string | null) ?? null,
      summary: (pdf.summary as string | null) ?? null,
      doi: (pdf.doi as string | null) ?? null,
      contentHash: (pdf.content_hash as string | null) ?? null,
    } as Pdf;
  }

  static parsePdfAnnotation(record: SqliteRow): PdfAnnotation {
    return {
      id: record.id as number,
      createTime: record.create_time as number,
      updateTime: record.update_time as number,
      pdfId: record.pdf_id as number,
      annotation: JSON.parse(record.annotation_payload as string),
      color: (record.color as EHighlightColor | null) || undefined,
      notes: record.notes ? JSON.parse(record.notes as string) : [],
      type: (record.type as PdfAnnotationType | null) || undefined,
      areaData: record.area_data ? JSON.parse(record.area_data as string) : undefined,
    };
  }

  static parsePdfBookmark(record: SqliteRow): PdfBookmark {
    return {
      id: record.id as number,
      createTime: record.create_time as number,
      updateTime: record.update_time as number,
      pdfId: record.pdf_id as number,
      bookmark: JSON.parse(record.bookmark_payload as string),
    };
  }

  static createPdf(db: Database.Database, pdf: PdfCreateInput): Pdf {
    const stmt = db.prepare(`
      INSERT INTO pdfs
      (tags, is_local, category, file_name, file_path, remote_url, title, author, content_hash, create_time, update_time)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const now = Date.now();
    const res = stmt.run(
      JSON.stringify(normalizeTags(pdf.tags ?? [], { hierarchical: true })),
      Number(pdf.isLocal),
      pdf.category,
      pdf.fileName,
      pdf.filePath,
      pdf.remoteUrl,
      pdf.title?.trim() || null,
      pdf.author?.trim() || null,
      pdf.contentHash || null,
      now,
      now
    );

    Operation.insertOperation(db, "pdf", "insert", res.lastInsertRowid, now);

    return this.getPdfById(db, Number(res.lastInsertRowid));
  }

  static importPdf(db: Database.Database, pdf: PdfCreateInput): PdfImportResult {
    if (!pdf.contentHash?.trim()) throw new Error("导入 PDF 缺少内容哈希");
    return db
      .transaction(() => {
        const existing = db
          .prepare("SELECT id FROM pdfs WHERE content_hash = ? ORDER BY id LIMIT 1")
          .get(pdf.contentHash) as { id: number } | undefined;
        if (existing) {
          PdfMetaTable.batchUpdate(db, { ids: [existing.id], addTags: pdf.tags });
          return { pdf: this.getPdfById(db, existing.id), created: false };
        }
        return { pdf: this.createPdf(db, pdf), created: true };
      })
      .immediate();
  }

  static updatePdf(db: Database.Database, pdf: Pdf): Pdf {
    const stmt = db.prepare(`
      UPDATE pdfs SET
        tags = ?,
        is_local = ?,
        category = ?,
        file_name = ?,
        file_path = ?,
        remote_url = ?,
        update_time = ?
      WHERE id = ?
    `);
    const now = Date.now();
    stmt.run(
      JSON.stringify(pdf.tags),
      Number(pdf.isLocal),
      pdf.category,
      pdf.fileName,
      pdf.filePath,
      pdf.remoteUrl,
      now,
      pdf.id
    );

    Operation.insertOperation(db, "pdf", "update", pdf.id, now);

    return this.getPdfById(db, pdf.id);
  }

  static getPdfById(db: Database.Database, id: number): Pdf {
    const stmt = db.prepare("SELECT * FROM pdfs WHERE id = ?");
    const pdf = stmt.get(id) as SqliteRow;
    return this.parsePdf(pdf);
  }

  static getPdfList(db: Database.Database): Pdf[] {
    const stmt = db.prepare("SELECT * FROM pdfs ORDER BY create_time DESC");
    const pdfs = stmt.all() as SqliteRow[];
    return pdfs.map(pdf => this.parsePdf(pdf));
  }

  /** 缩略图按工作区数据库分目录：<编辑器目录>/pdf-thumbnails/<库名>/<id>.webp */
  static getThumbnailPath(db: Database.Database, id: number): string {
    const dbName = basename(db.name).replace(/\.db$/, "");
    return join(dirname(db.name), "pdf-thumbnails", dbName, `${id}.webp`);
  }

  static getPdfLibrary(db: Database.Database): PdfLibraryItem[] {
    const context = { directory: dirname(db.name), home: os.homedir(), locationId: "local" };
    const rows = db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM pdf_annotations a WHERE a.pdf_id = p.id) AS annotation_count
         FROM pdfs p ORDER BY p.create_time DESC`
      )
      .all() as SqliteRow[];
    return rows.map(row => {
      const thumbnailPath = this.getThumbnailPath(db, row.id as number);
      const thumbnailVersion = existsSync(thumbnailPath) ? statSync(thumbnailPath).mtimeMs : null;
      return {
        ...this.parsePdf(row),
        annotationCount: Number(row.annotation_count) || 0,
        thumbnailPath: thumbnailVersion === null ? null : thumbnailPath,
        thumbnailVersion,
        fileMissing:
          Boolean(row.is_local) &&
          (!row.file_path ||
            !existsSync(resolveLibraryResourcePath(row.file_path as string, context))),
      };
    });
  }

  // 阅读记录不是内容修改：不动 update_time（阅读器以 updateTime 作为重载键），也不记 operation。
  // 返回推进后的阅读状态，渲染端据此决定是否提示「已标为…」
  static recordOpen(db: Database.Database, id: number): PdfReadingStatus | null {
    return db.transaction(() => {
      db.prepare("UPDATE pdfs SET last_open_time = ? WHERE id = ?").run(Date.now(), id);
      return PdfMetaTable.advanceOnOpen(db, id);
    })();
  }

  static recordPage(db: Database.Database, id: number, page: number): PdfReadingStatus | null {
    return db.transaction(() => {
      db.prepare("UPDATE pdfs SET last_page = ? WHERE id = ?").run(page, id);
      return PdfMetaTable.advanceOnPage(db, id, page);
    })();
  }

  static saveThumbnail(
    db: Database.Database,
    id: number,
    image: Uint8Array,
    pageCount: number
  ): void {
    // 生成期间文件可能已被删除：行不存在就不落盘，免得留下孤儿缩略图
    const { changes } = db
      .prepare("UPDATE pdfs SET page_count = ? WHERE id = ?")
      .run(pageCount, id);
    if (changes === 0) return;
    const thumbnailPath = this.getThumbnailPath(db, id);
    mkdirSync(dirname(thumbnailPath), { recursive: true });
    writeFileSync(thumbnailPath, image);
  }

  static removePdf(db: Database.Database, id: number): number {
    const startedAt = Date.now();
    const context = { databaseName: basename(db.name), pdfId: id };
    let stage = "database";
    let changes = 0;
    log.info("[pdf-delete] database.start", context);
    try {
      const removeAnnotations = db.prepare("DELETE FROM pdf_annotations WHERE pdf_id = ?");
      const removeBookmarks = db.prepare("DELETE FROM pdf_bookmarks WHERE pdf_id = ?");
      const removePdf = db.prepare("DELETE FROM pdfs WHERE id = ?");
      const tx = db.transaction(() => {
        removeAnnotations.run(id);
        removeBookmarks.run(id);
        const result = removePdf.run(id);
        if (result.changes > 0) {
          Operation.insertOperation(db, "pdf", "delete", id, Date.now());
        }
        return result.changes;
      });
      changes = tx();
      log.info("[pdf-delete] database.committed", {
        ...context,
        changes,
        elapsedMs: Date.now() - startedAt,
      });
      if (changes > 0) {
        stage = "index-cleanup";
        pdfIndexDBManager.deleteDatabase(basename(db.name), id);
        // 清理遗留旧 pdf-chat 桶与谱系关联（跨文档的 main-chat 会话本体不删除）
        stage = "chat-cleanup";
        ChatSessionTable.removeByDomain(db, "pdf-chat", String(id));
        stage = "lineage-cleanup";
        EntityLineageTable.removeFromSrc(db, { kind: "pdf", id }, "discussed_in");
        try {
          rmSync(this.getThumbnailPath(db, id), { force: true });
        } catch (error) {
          log.error("[pdf-delete] thumbnail.cleanup.failed", context, error);
        }
      }
      log.info("[pdf-delete] database.done", {
        ...context,
        changes,
        elapsedMs: Date.now() - startedAt,
      });
      return changes;
    } catch (error) {
      log.error(
        "[pdf-delete] database.failed",
        { ...context, stage, changes, elapsedMs: Date.now() - startedAt },
        error
      );
      throw error;
    }
  }

  static getPdfAnnotationById(db: Database.Database, id: number): PdfAnnotation {
    const stmt = db.prepare("SELECT * FROM pdf_annotations WHERE id = ?");
    const record = stmt.get(id) as SqliteRow;
    return this.parsePdfAnnotation(record);
  }

  static addPdfAnnotation(
    db: Database.Database,
    annotation: Omit<PdfAnnotation, "id" | "createTime" | "updateTime"> & { id?: number }
  ): PdfAnnotation {
    // 撤销删除带回原 id：仍空着就沿用，被占用则分配新 id
    const reuseId =
      Number.isSafeInteger(annotation.id) &&
      (annotation.id as number) > 0 &&
      !db.prepare("SELECT 1 FROM pdf_annotations WHERE id = ?").get(annotation.id)
        ? (annotation.id as number)
        : null;
    const stmt = db.prepare(`
      INSERT INTO pdf_annotations
      (id, pdf_id, page_num, annotation_payload, color, notes, type, area_data, create_time, update_time)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const now = Date.now();
    const res = stmt.run(
      reuseId,
      annotation.pdfId,
      annotation.annotation.pageIndex ?? 0,
      JSON.stringify(annotation.annotation),
      annotation.color ?? null,
      JSON.stringify(annotation.notes ?? []),
      annotation.type ?? null,
      annotation.areaData ? JSON.stringify(annotation.areaData) : null,
      now,
      now
    );

    Operation.insertOperation(db, "pdf-annotation", "insert", res.lastInsertRowid, now);

    return this.getPdfAnnotationById(db, Number(res.lastInsertRowid));
  }

  static updatePdfAnnotation(db: Database.Database, annotation: PdfAnnotation): PdfAnnotation {
    const stmt = db.prepare(`
      UPDATE pdf_annotations SET
        pdf_id = ?,
        page_num = ?,
        annotation_payload = ?,
        color = ?,
        notes = ?,
        type = ?,
        area_data = ?,
        update_time = ?
      WHERE id = ?
    `);
    const now = Date.now();
    stmt.run(
      annotation.pdfId,
      annotation.annotation.pageIndex ?? 0,
      JSON.stringify(annotation.annotation),
      annotation.color ?? null,
      JSON.stringify(annotation.notes ?? []),
      annotation.type ?? null,
      annotation.areaData ? JSON.stringify(annotation.areaData) : null,
      now,
      annotation.id
    );

    Operation.insertOperation(db, "pdf-annotation", "update", annotation.id, now);

    return this.getPdfAnnotationById(db, annotation.id);
  }

  static getPdfAnnotations(db: Database.Database, pdfId: number): PdfAnnotation[] {
    const stmt = db.prepare(
      "SELECT * FROM pdf_annotations WHERE pdf_id = ? ORDER BY create_time ASC"
    );
    const annotations = stmt.all(pdfId) as SqliteRow[];
    return annotations.map(record => this.parsePdfAnnotation(record));
  }

  static removePdfAnnotation(db: Database.Database, id: number): number {
    const stmt = db.prepare("DELETE FROM pdf_annotations WHERE id = ?");
    Operation.insertOperation(db, "pdf-annotation", "delete", id, Date.now());
    return stmt.run(id).changes;
  }

  static getPdfBookmarkById(db: Database.Database, id: number): PdfBookmark {
    const stmt = db.prepare("SELECT * FROM pdf_bookmarks WHERE id = ?");
    const record = stmt.get(id) as SqliteRow;
    return this.parsePdfBookmark(record);
  }

  static addPdfBookmark(
    db: Database.Database,
    bookmark: Omit<PdfBookmark, "id" | "createTime" | "updateTime">
  ): PdfBookmark {
    const stmt = db.prepare(`
      INSERT INTO pdf_bookmarks
      (pdf_id, bookmark_payload, create_time, update_time)
      VALUES (?, ?, ?, ?)
    `);
    const now = Date.now();
    const res = stmt.run(bookmark.pdfId, JSON.stringify(bookmark.bookmark), now, now);

    Operation.insertOperation(db, "pdf-bookmark", "insert", res.lastInsertRowid, now);

    return this.getPdfBookmarkById(db, Number(res.lastInsertRowid));
  }

  static updatePdfBookmark(db: Database.Database, bookmark: PdfBookmark): PdfBookmark {
    const stmt = db.prepare(`
      UPDATE pdf_bookmarks SET
        pdf_id = ?,
        bookmark_payload = ?,
        update_time = ?
      WHERE id = ?
    `);
    const now = Date.now();
    stmt.run(bookmark.pdfId, JSON.stringify(bookmark.bookmark), now, bookmark.id);

    Operation.insertOperation(db, "pdf-bookmark", "update", bookmark.id, now);

    return this.getPdfBookmarkById(db, bookmark.id);
  }

  static getPdfBookmarks(db: Database.Database, pdfId: number): PdfBookmark[] {
    const stmt = db.prepare(
      "SELECT * FROM pdf_bookmarks WHERE pdf_id = ? ORDER BY create_time ASC"
    );
    const bookmarks = stmt.all(pdfId) as SqliteRow[];
    return bookmarks.map(record => this.parsePdfBookmark(record));
  }

  static removePdfBookmark(db: Database.Database, id: number): number {
    const stmt = db.prepare("DELETE FROM pdf_bookmarks WHERE id = ?");
    Operation.insertOperation(db, "pdf-bookmark", "delete", id, Date.now());
    return stmt.run(id).changes;
  }

  /**
   * 聚合与单篇 PDF 关联的对话、文档（卡片 / 文章 / 项目文档）与白板：
   * - 对话：entity_lineage(pdf -> discussed_in -> chat-session)
   * - 文档：entity_lineage(pdf -> card/article/project-item) 与 pdf_annotations -> excerpt_of -> 文档合并去重
   * - 白板：entity_lineage(pdf -> whiteboard)
   */
  static listRelated(db: Database.Database, pdfId: number): PdfRelatedItems {
    const pdfKey = String(pdfId);
    const chatRows = db
      .prepare(
        `SELECT DISTINCT s.id, s.title, s.update_time
         FROM entity_lineage l
         JOIN chat_session s ON s.id = l.dst_id
         WHERE l.src_kind = 'pdf' AND l.src_id = ?
           AND l.dst_kind = 'chat-session' AND l.relation = 'discussed_in'
         ORDER BY s.update_time DESC`
      )
      .all(pdfKey) as Array<{ id: string; title: string; update_time: number }>;

    const docLinks = db
      .prepare(
        `SELECT DISTINCT dst_kind, dst_id FROM (
           SELECT dst_kind, dst_id
           FROM entity_lineage
           WHERE src_kind = 'pdf' AND src_id = ?
             AND dst_kind IN ('card', 'article', 'project-item')
           UNION
           SELECT l.dst_kind, l.dst_id
           FROM entity_lineage l
           JOIN pdf_annotations a ON CAST(a.id AS TEXT) = l.src_id
           WHERE l.src_kind = 'pdf-annotation' AND a.pdf_id = ?
             AND l.dst_kind IN ('card', 'article', 'project-item')
         )`
      )
      .all(pdfKey, pdfId) as Array<{
      dst_kind: "card" | "article" | "project-item";
      dst_id: string;
    }>;

    const documents: PdfRelatedItems["documents"] = [];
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
         WHERE l.src_kind = 'pdf' AND l.src_id = ?
           AND l.dst_kind = 'whiteboard'
         ORDER BY w.update_time DESC`
      )
      .all(pdfKey) as Array<{ id: number; title: string | null; update_time: number }>;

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
