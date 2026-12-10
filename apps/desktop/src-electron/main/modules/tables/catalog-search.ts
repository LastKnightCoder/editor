import type Database from "better-sqlite3";
import { clampText } from "@tau/shared/rich-text-text";
import { contentBlockLines } from "@/entity/text-digest";
import {
  CATALOG_SEARCH_TYPES,
  type CatalogSearchResult,
  type CatalogSearchType,
} from "@/types/search";
import type { EntityKind, FlashcardData } from "@/types";
import EntitySearchTable from "./entity-search";
import { mediaSourceTitle } from "@/utils/mediaNoteSource";

interface SearchParams {
  types: CatalogSearchType[];
  keyword: string;
  limit?: number;
}

const ENTITY_KINDS: Partial<Record<CatalogSearchType, EntityKind>> = {
  todo: "todo",
  "calendar-event": "calendar-event",
  project: "project",
  whiteboard: "white_board",
  notebook: "notebook",
  pdf: "pdf",
};

export default class CatalogSearchTable {
  static getListenEvents() {
    return { "catalog:search": this.search.bind(this) };
  }

  static search(db: Database.Database, params: SearchParams): CatalogSearchResult[] {
    const keyword = params.keyword.trim();
    if (!keyword) return [];
    const limit = Math.min(Math.max(params.limit ?? 24, 1), 100);
    const results: CatalogSearchResult[] = [];
    for (const type of new Set(params.types)) {
      if (!CATALOG_SEARCH_TYPES.includes(type)) throw new Error("不支持的搜索类型");
      const kind = ENTITY_KINDS[type];
      if (kind) {
        results.push(
          ...EntitySearchTable.search(db, { kind, keyword, limit }).map(item => ({
            type,
            id: item.id,
            title: item.title,
            snippet: item.excerpt,
            meta: item.meta,
            updateTime: item.time,
          }))
        );
      } else if (type === "database") {
        const rows = db
          .prepare(`SELECT id, title, update_time AS updateTime FROM database_item
          WHERE archived = 0 AND instr(lower(title), lower(?)) > 0
          ORDER BY update_time DESC LIMIT ?`)
          .all(keyword, limit) as Array<{
          id: number;
          title: string;
          updateTime: number;
        }>;
        results.push(...rows.map(row => ({ ...row, type, snippet: "", meta: "" })));
      } else if (type === "chat-session") {
        results.push(...this.searchChats(db, keyword, limit));
      } else if (type === "flashcard") {
        results.push(...this.searchFlashcards(db, keyword, limit));
      } else if (type === "ebook") {
        results.push(...this.searchEbooks(db, keyword, limit));
      } else if (type === "video-note" || type === "audio-note") {
        results.push(...this.searchMediaNotes(db, type, keyword, limit));
      }
    }
    return results.sort((a, b) => b.updateTime - a.updateTime).slice(0, limit);
  }

  private static searchEbooks(
    db: Database.Database,
    keyword: string,
    limit: number
  ): CatalogSearchResult[] {
    const out: CatalogSearchResult[] = [];
    const bookRows = db
      .prepare(
        `SELECT id, format, title, file_name, author, publisher, summary, progress,
                COALESCE(last_open_time, update_time) AS sort_time
         FROM ebooks
         WHERE instr(lower(COALESCE(title, '')), lower(@keyword)) > 0
            OR instr(lower(file_name), lower(@keyword)) > 0
            OR instr(lower(COALESCE(author, '')), lower(@keyword)) > 0
            OR instr(lower(COALESCE(publisher, '')), lower(@keyword)) > 0
            OR instr(lower(COALESCE(isbn, '')), lower(@keyword)) > 0
            OR instr(lower(COALESCE(summary, '')), lower(@keyword)) > 0
            OR instr(lower(COALESCE(tags, '')), lower(@keyword)) > 0
         ORDER BY sort_time DESC
         LIMIT @limit`
      )
      .all({ keyword, limit }) as Array<{
      id: number;
      format: string;
      title: string | null;
      file_name: string;
      author: string | null;
      publisher: string | null;
      summary: string | null;
      progress: number;
      sort_time: number;
    }>;

    for (const row of bookRows) {
      const displayTitle =
        row.title?.trim() || row.file_name.replace(/\.[^.]+$/, "") || row.file_name;
      const pct = Math.round(Math.max(0, Math.min(1, Number(row.progress) || 0)) * 100);
      out.push({
        type: "ebook",
        id: row.id,
        title: displayTitle,
        snippet: clampText(row.summary || "", 140),
        meta: [row.format.toUpperCase(), row.author, row.publisher, pct > 0 ? `${pct}%` : ""]
          .filter(Boolean)
          .join(" · "),
        updateTime: row.sort_time,
      });
    }

    const annLimit = Math.max(4, Math.floor(limit / 2));
    const annRows = db
      .prepare(
        `SELECT a.id AS ann_id, a.book_id, a.chapter_title, a.quote_text, a.notes, a.update_time,
                e.title AS book_title, e.file_name
         FROM ebook_annotations a
         JOIN ebooks e ON e.id = a.book_id
         WHERE instr(lower(a.quote_text), lower(@keyword)) > 0
            OR instr(lower(a.notes), lower(@keyword)) > 0
            OR instr(lower(a.chapter_title), lower(@keyword)) > 0
         ORDER BY a.update_time DESC
         LIMIT @limit`
      )
      .all({ keyword, limit: annLimit }) as Array<{
      ann_id: number;
      book_id: number;
      chapter_title: string;
      quote_text: string;
      notes: string;
      update_time: number;
      book_title: string | null;
      file_name: string;
    }>;

    for (const row of annRows) {
      const bookTitle =
        row.book_title?.trim() || row.file_name.replace(/\.[^.]+$/, "") || row.file_name;
      out.push({
        type: "ebook",
        id: row.book_id,
        annotationId: row.ann_id,
        title: bookTitle,
        snippet: clampText(row.quote_text || "", 140),
        meta: [row.chapter_title || "电子书标注", "标注"].filter(Boolean).join(" · "),
        updateTime: row.update_time,
      });
    }

    return out.sort((a, b) => b.updateTime - a.updateTime).slice(0, limit);
  }

  private static searchChats(
    db: Database.Database,
    keyword: string,
    limit: number
  ): CatalogSearchResult[] {
    const rows = db
      .prepare(`SELECT s.id, s.title, s.scope, s.domain_ref, s.update_time
      FROM chat_session s WHERE s.archived = 0 AND instr(lower(s.title), lower(@keyword)) > 0
      AND (s.scope = 'main-chat'
        OR (s.scope = 'pdf-chat' AND EXISTS (SELECT 1 FROM pdfs p WHERE p.id = CAST(s.domain_ref AS INTEGER)))
        OR (s.scope = 'vibe-learning-chat' AND EXISTS (SELECT 1 FROM vibe_learning_project p WHERE p.id = CAST(s.domain_ref AS INTEGER))))
      ORDER BY s.update_time DESC LIMIT @limit`)
      .all({ keyword, limit }) as Array<{
      id: string;
      title: string;
      scope: NonNullable<CatalogSearchResult["chatScope"]>;
      domain_ref: string | null;
      update_time: number;
    }>;
    return rows.map(row => ({
      type: "chat-session",
      id: 0,
      sessionId: row.id,
      chatScope: row.scope,
      ...(row.domain_ref == null ? {} : { domainId: Number(row.domain_ref) }),
      title: row.title,
      snippet: "",
      meta:
        row.scope === "pdf-chat"
          ? "PDF 对话"
          : row.scope === "vibe-learning-chat"
            ? "Notebook 对话"
            : "AI 对话",
      updateTime: row.update_time,
    }));
  }

  private static searchFlashcards(
    db: Database.Database,
    keyword: string,
    limit: number
  ): CatalogSearchResult[] {
    const rows = db
      .prepare(`SELECT f.id,
      CASE WHEN json_valid(f.prompt) THEN f.prompt ELSE '[]' END AS prompt,
      CASE WHEN json_valid(f.detail) THEN f.detail ELSE '[]' END AS detail,
      CASE WHEN json_valid(f.data) THEN f.data ELSE '{}' END AS data,
      f.update_time, d.name
      FROM flashcards f JOIN flashcard_decks d ON d.id = f.deck_id
      WHERE instr(lower((SELECT group_concat(value, '') FROM json_tree(CASE WHEN json_valid(f.prompt) THEN f.prompt ELSE '[]' END) WHERE key = 'text' AND type = 'text')), lower(@keyword)) > 0
        OR instr(lower((SELECT group_concat(value, '') FROM json_tree(CASE WHEN json_valid(f.detail) THEN f.detail ELSE '[]' END) WHERE key = 'text' AND type = 'text')), lower(@keyword)) > 0
        OR EXISTS (SELECT 1 FROM json_tree(CASE WHEN json_valid(f.data) THEN f.data ELSE '{}' END) WHERE type = 'text' AND key != 'id' AND instr(lower(value), lower(@keyword)) > 0)
      ORDER BY f.update_time DESC LIMIT @limit`)
      .all({ keyword, limit }) as Array<{
      id: number;
      prompt: string;
      detail: string;
      data: string;
      update_time: number;
      name: string;
    }>;
    return rows.map(row => {
      const data = JSON.parse(row.data) as FlashcardData;
      return {
        type: "flashcard",
        id: row.id,
        title: clampText(contentBlockLines(JSON.parse(row.prompt)).join(" "), 100) || "未命名闪卡",
        snippet: clampText(
          [
            contentBlockLines(JSON.parse(row.detail)).join(" "),
            data.answer,
            data.explanation,
            ...(data.blanks?.map(blank => blank.answer) ?? []),
            ...(data.options?.filter(option => option.isCorrect).map(option => option.label) ?? []),
          ]
            .filter(Boolean)
            .join(" · "),
          160
        ),
        meta: row.name,
        updateTime: row.update_time,
      };
    });
  }

  private static searchMediaNotes(
    db: Database.Database,
    type: "video-note" | "audio-note",
    keyword: string,
    limit: number
  ): CatalogSearchResult[] {
    const table = type === "video-note" ? "video_notes" : "audio_note_sources";
    const rows = db
      .prepare(
        `SELECT m.id, m.title, m.author, m.venue, m.memo, m.tags, m.meta_info,
                COALESCE(m.last_open_time, m.update_time) AS sort_time,
                (SELECT pi.title FROM project_item pi
                 WHERE pi.ref_id = m.id AND (pi.project_item_type = @type OR pi.ref_type = @type)
                 ORDER BY pi.update_time DESC LIMIT 1) AS project_item_title
         FROM ${table} m
         WHERE instr(lower(m.title), lower(@keyword)) > 0
            OR instr(lower(m.author), lower(@keyword)) > 0
            OR instr(lower(m.venue), lower(@keyword)) > 0
            OR instr(lower(m.memo), lower(@keyword)) > 0
            OR instr(lower(m.tags), lower(@keyword)) > 0
            OR instr(lower(CASE WHEN json_valid(m.meta_info) THEN json_extract(m.meta_info, '$.title') END), lower(@keyword)) > 0
            OR instr(lower(CASE WHEN json_valid(m.meta_info) THEN json_extract(m.meta_info, '$.filePath') END), lower(@keyword)) > 0
            OR EXISTS (
              SELECT 1 FROM project_item pi
              WHERE pi.ref_id = m.id
                AND (pi.project_item_type = @type OR pi.ref_type = @type)
                AND instr(lower(pi.title), lower(@keyword)) > 0
            )
         ORDER BY sort_time DESC LIMIT @limit`
      )
      .all({ type, keyword, limit }) as Array<{
      id: number;
      title: string;
      author: string;
      venue: string;
      memo: string;
      tags: string;
      meta_info: string;
      sort_time: number;
      project_item_title: string | null;
    }>;

    return rows.map(row => {
      let metaTitle = "";
      try {
        const parsed = JSON.parse(row.meta_info) as { title?: unknown };
        if (parsed && typeof parsed === "object") metaTitle = mediaSourceTitle(parsed);
      } catch {
        // 忽略损坏 JSON
      }
      const title = row.title.trim() || row.project_item_title?.trim() || metaTitle;
      let tagsText = "";
      try {
        const parsedTags = JSON.parse(row.tags || "[]");
        if (Array.isArray(parsedTags) && parsedTags.length > 0) {
          tagsText = parsedTags.slice(0, 3).join(" / ");
        }
      } catch {
        // 忽略标签解析异常
      }
      const meta = [row.author.trim(), row.venue.trim(), tagsText].filter(Boolean).join(" · ");
      return {
        type,
        id: row.id,
        title: clampText(title, 100),
        snippet: clampText(row.memo.trim(), 160),
        meta,
        updateTime: row.sort_time,
      };
    });
  }
}
