/**
 * 通用实体检索（renderer EntityPicker 的后端）：按类型 LIKE 检索标题 / 正文，空关键字按最近更新。
 * 只读、无自有表；问题材料选择、待办关联笔记等「关联已有」场景共用。
 */

import Database from "better-sqlite3";
import dayjs from "dayjs";
import { normalizeDiaryDay } from "@/utils/diary-day";
import type {
  EntityCandidate,
  EntityKind,
  EntityLocation,
  EntityLocationKind,
  EntitySearchParams,
} from "@/types";
import type {
  ContentLinkItem,
  ContentLinkKind,
  ContentLinkRef,
  ResolvedContentLink,
} from "@/features/shared/database/plugins/ContentLinkPlugin/types";
import {
  contentLinkKey,
  isContentLinkKind,
} from "@/features/shared/database/plugins/ContentLinkPlugin/model";
import { ENTITY_REF_PRIORITY, type EntityRef, type EntityRefKind } from "@/entity/ref";
import { contentBlockLines } from "@/entity/text-digest";
import { contentTitles } from "./content-ai-meta";
import ContentTable from "./content";
import MaterialTable from "./material";
import type { SqliteRow } from "../../types/table";
import { reportStoredJsonFailure } from "../../utils/stored-json";

/** Slate 文档按块取纯文本：第一块即卡片的开头 */
export const blockLines = contentBlockLines;

const parseJsonArray = (raw: unknown, field: string): unknown[] => {
  if (typeof raw !== "string") return Array.isArray(raw) ? raw : [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch (error) {
    reportStoredJsonFailure(field, error);
    return [];
  }
};

const EXCERPT = 160;
/** IN 列表每批的正文数（一条语句里同一批参数要绑定 5 次，需低于 SQLite 变量上限） */
const LOCATE_BATCH = 180;

type RowKind = Exclude<EntityKind, "chat-session">;

const SEARCH_SQL: Record<RowKind, (kw: boolean) => string> = {
  card: kw => `SELECT c.id, c.update_time AS t FROM cards c LEFT JOIN content_snapshots ct ON ct.id = c.content_id
    ${kw ? "WHERE ct.content LIKE @kw" : ""} ORDER BY c.update_time DESC LIMIT @limit`,
  article:
    kw => `SELECT a.id, a.update_time AS t FROM articles a LEFT JOIN content_snapshots ct ON ct.id = a.content_id
    WHERE a.is_delete = 0 ${kw ? "AND (a.title LIKE @kw OR ct.content LIKE @kw)" : ""}
    ORDER BY a.update_time DESC LIMIT @limit`,
  project_item:
    kw => `SELECT p.id, p.update_time AS t FROM project_item p LEFT JOIN content_snapshots ct ON ct.id = p.content_id
    WHERE p.project_item_type = 'document' AND p.content_id > 0 ${kw ? "AND (p.title LIKE @kw OR ct.content LIKE @kw)" : ""}
    ORDER BY p.update_time DESC LIMIT @limit`,
  project:
    kw => `SELECT id, update_time AS t FROM project WHERE archived = 0 ${kw ? "AND title LIKE @kw" : ""}
    ORDER BY update_time DESC LIMIT @limit`,
  notebook:
    kw => `SELECT id, update_time AS t FROM vibe_learning_project WHERE archived = 0 ${kw ? "AND title LIKE @kw" : ""}
    ORDER BY update_time DESC LIMIT @limit`,
  white_board: kw => `SELECT id, update_time AS t FROM white_boards
    ${kw ? "WHERE title LIKE @kw OR description LIKE @kw" : ""} ORDER BY update_time DESC LIMIT @limit`,
  "diary-moment": kw => `SELECT s.id, MAX(s.update_time, ct.update_time) AS t FROM diary_segments s
    JOIN content_snapshots ct ON ct.id = s.content_id
    ${kw ? "WHERE ct.content LIKE @kw" : ""}
    ORDER BY t DESC, s.id DESC LIMIT @limit`,
  // 摘录可达数万条：LIKE 全表扫 + LIMIT，规模实测见 entity-search-scale.eval.test.ts
  excerpt: kw => `SELECT id, update_time AS t FROM excerpt WHERE is_deleted = 0
    ${kw ? "AND (quote LIKE @kw OR note LIKE @kw OR source_title LIKE @kw)" : ""}
    ORDER BY update_time DESC LIMIT @limit`,
  pdf: kw => `SELECT id, COALESCE(last_open_time, update_time) AS t FROM pdfs
    ${kw ? "WHERE file_name LIKE @kw" : ""} ORDER BY t DESC LIMIT @limit`,
  "pdf-annotation":
    kw => `SELECT a.id, a.update_time AS t FROM pdf_annotations a JOIN pdfs p ON p.id = a.pdf_id
    ${kw ? "WHERE a.annotation_payload LIKE @kw OR a.notes LIKE @kw OR p.file_name LIKE @kw" : ""}
    ORDER BY a.update_time DESC LIMIT @limit`,
  todo: kw => `SELECT i.id, i.update_time AS t FROM todo_item i
    JOIN todo_group g ON g.id = i.group_id
    WHERE i.is_archived = 0 AND g.is_system = 0 ${kw ? "AND i.title LIKE @kw" : ""}
    ORDER BY i.update_time DESC LIMIT @limit`,
  // 系统日历只承载截止 / 周期标记，不是用户的日程
  "calendar-event": kw => `WITH RECURSIVE system_groups(id) AS (
    SELECT id FROM calendar_group WHERE is_system = 1
    UNION SELECT g.id FROM calendar_group g JOIN system_groups s ON g.parent_group_id = s.id
    ) SELECT e.id, e.update_time AS t FROM calendar_event e
    JOIN calendar c ON c.id = e.calendar_id
    WHERE (c.group_id IS NULL OR c.group_id NOT IN (SELECT id FROM system_groups))
    ${kw ? "AND e.title LIKE @kw" : ""}
    ORDER BY e.update_time DESC LIMIT @limit`,
  "plugin-entity":
    kw => `SELECT e.id, MAX(e.update_time, ct.update_time) AS t FROM plugin_entities e
    JOIN content_snapshots ct ON ct.id = e.content_id
    ${kw ? "WHERE e.title LIKE @kw OR ct.content LIKE @kw" : ""}
    ORDER BY t DESC, e.id DESC LIMIT @limit`,
  // 只列仍挂在网页条目上的剪藏（孤儿剪藏打不开）
  "web-clip": kw => `SELECT c.id, c.update_time AS t FROM web_clip c
    WHERE EXISTS (SELECT 1 FROM entity_lineage l JOIN project_item i ON i.id = CAST(l.src_id AS INTEGER)
      WHERE l.dst_kind = 'web-clip' AND l.dst_id = CAST(c.id AS TEXT)
        AND l.relation = 'clipped_from' AND l.src_kind = 'project-item')
    ${kw ? "AND (c.title LIKE @kw OR c.url LIKE @kw)" : ""}
    ORDER BY c.update_time DESC LIMIT @limit`,
};

const MATERIAL_KINDS = new Set<EntityKind>(["excerpt", "pdf-annotation", "web-clip"]);

const CHAT_SCOPE_LABEL: Record<string, string> = {
  "main-chat": "对话",
  "pdf-chat": "PDF 对话",
  "video-note-chat": "视频笔记对话",
  "audio-note-chat": "音频笔记对话",
  "vibe-learning-chat": "Notebook 对话",
};

export default class EntitySearchTable {
  static getListenEvents() {
    return {
      "entity:search": this.search.bind(this),
      "entity:locate": this.locate.bind(this),
      "entity:resolve-batch": this.resolveBatch.bind(this),
    } as const;
  }

  /**
   * 批量解析「关联内容」引用（避免大表逐格 IPC）：按类型汇总后分批查询，
   * 已删除的目标返回 missing=true，日记附带规范化 date 供直达定位。
   */
  static resolveBatch(
    db: Database.Database,
    params: { refs: ContentLinkRef[] }
  ): Record<string, ResolvedContentLink> {
    const rawRefs = Array.isArray(params?.refs) ? params.refs : [];
    const unique = new Map<string, ContentLinkRef>();
    for (const raw of rawRefs) {
      if (!raw || !isContentLinkKind(raw.kind)) continue;
      const id = Number(raw.id);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      const ref: ContentLinkRef = { kind: raw.kind, id };
      unique.set(contentLinkKey(ref), ref);
    }
    const result: Record<string, ResolvedContentLink> = {};
    if (unique.size === 0) return result;

    const byKind = new Map<ContentLinkKind, number[]>();
    for (const ref of unique.values()) {
      const list = byKind.get(ref.kind) ?? [];
      list.push(ref.id);
      byKind.set(ref.kind, list);
    }

    const markMissing = (kind: ContentLinkKind, id: number) => {
      const key = `${kind}:${id}`;
      if (!result[key]) result[key] = { kind, id, title: "", meta: "", missing: true };
    };

    const chunked = <T>(arr: T[], size = LOCATE_BATCH): T[][] => {
      const chunks: T[][] = [];
      for (let i = 0; i < arr.length; i += size) chunks.push(arr.slice(i, i + size));
      return chunks;
    };

    for (const [kind, ids] of byKind) {
      for (const batch of chunked(ids)) {
        const marks = batch.map(() => "?").join(",");
        switch (kind) {
          case "card": {
            const rows = db
              .prepare(
                `SELECT c.id, c.content_id, ct.content FROM cards c
                 LEFT JOIN content_snapshots ct ON ct.id = c.content_id
                 WHERE c.id IN (${marks})`
              )
              .all(...batch) as Array<{ id: number; content_id: number; content: string | null }>;
            const aiTitles = contentTitles(
              db,
              rows.map(r => r.content_id),
              0
            );
            for (const row of rows) {
              let parsed: unknown = null;
              if (row.content) {
                try {
                  parsed = JSON.parse(row.content);
                } catch {
                  parsed = null;
                }
              }
              const lines = blockLines(parsed);
              const title = aiTitles.get(row.content_id) || lines[0]?.slice(0, 80) || "无标题卡片";
              result[`card:${row.id}`] = {
                kind: "card",
                id: row.id,
                title,
                meta: "",
                missing: false,
              };
            }
            break;
          }
          case "article": {
            const rows = db
              .prepare(`SELECT id, title FROM articles WHERE id IN (${marks}) AND is_delete = 0`)
              .all(...batch) as Array<{ id: number; title: string | null }>;
            for (const row of rows) {
              result[`article:${row.id}`] = {
                kind: "article",
                id: row.id,
                title: row.title || "无标题文章",
                meta: "",
                missing: false,
              };
            }
            break;
          }
          case "project_item": {
            const rows = db
              .prepare(`SELECT id, title, projects FROM project_item WHERE id IN (${marks})`)
              .all(...batch) as Array<{
              id: number;
              title: string | null;
              projects: string | null;
            }>;
            const projectIds = [
              ...new Set(
                rows
                  .map(r => Number(parseJsonArray(r.projects, "project_item.projects")[0]) || 0)
                  .filter(pid => pid > 0)
              ),
            ];
            const projectTitles = new Map<number, string>();
            if (projectIds.length) {
              const pMarks = projectIds.map(() => "?").join(",");
              const projects = db
                .prepare(`SELECT id, title FROM project WHERE id IN (${pMarks})`)
                .all(...projectIds) as Array<{ id: number; title: string | null }>;
              for (const p of projects) projectTitles.set(p.id, p.title || "");
            }
            for (const row of rows) {
              const pid = Number(parseJsonArray(row.projects, "project_item.projects")[0]) || 0;
              result[`project_item:${row.id}`] = {
                kind: "project_item",
                id: row.id,
                title: row.title || "无标题文档",
                meta: projectTitles.get(pid) ?? "",
                missing: false,
              };
            }
            break;
          }
          case "white_board": {
            const rows = db
              .prepare(
                `SELECT id, title, white_board_content_ids FROM white_boards WHERE id IN (${marks})`
              )
              .all(...batch) as Array<{
              id: number;
              title: string | null;
              white_board_content_ids: string | null;
            }>;
            for (const row of rows) {
              const pages = parseJsonArray(
                row.white_board_content_ids,
                "white_boards.white_board_content_ids"
              ).length;
              result[`white_board:${row.id}`] = {
                kind: "white_board",
                id: row.id,
                title: row.title || "无标题白板",
                meta: pages > 1 ? `${pages} 页` : "",
                missing: false,
              };
            }
            break;
          }
          case "pdf": {
            const rows = db
              .prepare(
                `SELECT id, file_name, page_count, last_page FROM pdfs WHERE id IN (${marks})`
              )
              .all(...batch) as Array<{
              id: number;
              file_name: string | null;
              page_count: number | null;
              last_page: number | null;
            }>;
            for (const row of rows) {
              const pages = row.page_count;
              const lastPage = row.last_page;
              result[`pdf:${row.id}`] = {
                kind: "pdf",
                id: row.id,
                title: (row.file_name || "未命名 PDF").replace(/\.pdf$/i, ""),
                meta: pages
                  ? lastPage && lastPage > 1
                    ? `读到 ${lastPage} / ${pages} 页`
                    : `${pages} 页`
                  : "",
                missing: false,
              };
            }
            break;
          }
          case "diary-moment": {
            const rows = db
              .prepare(
                `SELECT s.id, s.create_time, d.date, d.create_time AS day_create_time, ct.content
                 FROM diary_segments s
                 JOIN diary_entries d ON d.id = s.diary_id
                 LEFT JOIN content_snapshots ct ON ct.id = s.content_id
                 WHERE s.id IN (${marks})`
              )
              .all(...batch) as Array<{
              id: number;
              create_time: number;
              date: string;
              day_create_time: number;
              content: string | null;
            }>;
            for (const row of rows) {
              let parsed: unknown = null;
              if (row.content) {
                try {
                  parsed = JSON.parse(row.content);
                } catch {
                  parsed = null;
                }
              }
              const lines = blockLines(parsed);
              const date = normalizeDiaryDay(row.date, row.day_create_time);
              result[`diary-moment:${row.id}`] = {
                kind: "diary-moment",
                id: row.id,
                title: lines[0]?.slice(0, 40) || "空白日记",
                meta: `${date} ${dayjs(row.create_time).format("HH:mm")}`,
                missing: false,
                date,
              };
            }
            break;
          }
        }
        for (const id of batch) markMissing(kind, id);
      }
    }
    return result;
  }

  /** 将 content-link 单元格解析为可读标题列表（优先实时标题，已删除或缺失时回退缓存） */
  static resolveContentLinkTitles(
    db: Database.Database,
    items: ContentLinkItem[],
    cache?: Map<string, ResolvedContentLink>
  ): string[] {
    if (items.length === 0) return [];
    const unresolved = cache ? items.filter(item => !cache.has(contentLinkKey(item))) : items;
    const fetched = unresolved.length ? this.resolveBatch(db, { refs: unresolved }) : {};
    if (cache) {
      for (const [key, entry] of Object.entries(fetched)) cache.set(key, entry);
    }
    return items.flatMap(item => {
      const key = contentLinkKey(item);
      const live = cache ? cache.get(key) : fetched[key];
      if (live && !live.missing && live.title) return [live.title];
      return item.title ? [item.title] : [];
    });
  }

  static search(db: Database.Database, params: EntitySearchParams): EntityCandidate[] {
    const limit = Math.min(Math.max(params.limit ?? 40, 1), 100);
    const kw = params.keyword?.trim() ? `%${params.keyword.trim()}%` : null;
    if (!Array.isArray(params.kind)) return this.searchKind(db, params.kind, kw, limit);
    // 每种类型各取前 limit 条再合并，保证合并后的前 limit 条按时间正确
    return [...new Set(params.kind)]
      .flatMap(kind => this.searchKind(db, kind, kw, limit))
      .sort((a, b) => b.time - a.time)
      .slice(0, limit);
  }

  private static searchKind(
    db: Database.Database,
    kind: EntityKind,
    kw: string | null,
    limit: number
  ): EntityCandidate[] {
    if (kind === "chat-session") return this.searchChats(db, kw, limit);
    const build = SEARCH_SQL[kind];
    if (!build) return [];
    const rows = db.prepare(build(kw != null)).all(kw ? { kw, limit } : { limit }) as {
      id: number;
      t: number;
    }[];
    if (MATERIAL_KINDS.has(kind)) return this.resolveMaterials(db, kind, rows);
    return rows
      .map(row => this.resolve(db, kind, row.id, row.t))
      .filter((c): c is EntityCandidate => c !== null);
  }

  private static resolveMaterials(
    db: Database.Database,
    kind: EntityKind,
    rows: { id: number; t: number }[]
  ): EntityCandidate[] {
    const time = new Map(rows.map(row => [row.id, row.t]));
    const refs = rows.map(row => ({ kind: kind as "excerpt", id: row.id }));
    return MaterialTable.resolve(db, refs).map(info => ({
      kind,
      id: info.ref.id,
      contentId: null,
      title: info.title,
      excerpt: (info.ref.kind === "web-clip" ? "" : info.note).slice(0, EXCERPT),
      meta: info.meta,
      time: time.get(info.ref.id) ?? 0,
    }));
  }

  private static searchChats(
    db: Database.Database,
    kw: string | null,
    limit: number
  ): EntityCandidate[] {
    const rows = db
      .prepare(
        `SELECT id, title, scope, message_count, update_time FROM chat_session
         ${kw ? "WHERE title LIKE @kw" : ""} ORDER BY update_time DESC LIMIT @limit`
      )
      .all(kw ? { kw, limit } : { limit }) as {
      id: string;
      title: string;
      scope: string;
      message_count: number;
      update_time: number;
    }[];
    return rows.map(row => ({
      kind: "chat-session",
      id: 0,
      sessionId: row.id,
      contentId: null,
      title: row.title || "未命名对话",
      excerpt: "",
      meta: [
        row.scope === "main-chat" ? "" : (CHAT_SCOPE_LABEL[row.scope] ?? ""),
        row.message_count ? `${row.message_count} 条消息` : "",
      ]
        .filter(Boolean)
        .join(" · "),
      time: row.update_time,
    }));
  }

  /** 由 content 反查所属实体；kind 缺省时依次尝试卡片 / 文章 / 项目文档 / 日记 / 插件内容 / 音视频笔记 */
  static locate(
    db: Database.Database,
    params: { contentId: number; kind?: EntityLocationKind }
  ): EntityLocation | null {
    const kinds: EntityLocationKind[] = params.kind
      ? [params.kind]
      : [
          "card",
          "article",
          "project_item",
          "diary-moment",
          "plugin-entity",
          "video-note-item",
          "audio-note-item",
        ];
    const get = (sql: string) => db.prepare(sql).get(params.contentId) as SqliteRow | undefined;
    for (const kind of kinds) {
      switch (kind) {
        case "card": {
          const row = get(`SELECT id FROM cards WHERE content_id = ?`);
          if (row) return { kind, id: row.id as number };
          break;
        }
        case "article": {
          const row = get(`SELECT id, title FROM articles WHERE content_id = ? AND is_delete = 0`);
          if (row)
            return {
              kind,
              id: row.id as number,
              title: (row.title as string | null) || undefined,
            };
          break;
        }
        case "project_item": {
          const row = get(`SELECT id, projects, title FROM project_item WHERE content_id = ?`);
          if (row)
            return {
              kind,
              id: row.id as number,
              projectId: Number(parseJsonArray(row.projects, "project_item.projects")[0]) || null,
              title: (row.title as string | null) || undefined,
            };
          break;
        }
        case "diary-moment": {
          const row = get(
            `SELECT s.id, s.diary_id, d.date, d.create_time FROM diary_segments s
             JOIN diary_entries d ON d.id = s.diary_id WHERE s.content_id = ?`
          );
          if (row)
            return {
              kind,
              id: row.id as number,
              diaryId: row.diary_id as number,
              date: normalizeDiaryDay(row.date as string, row.create_time as number),
            };
          break;
        }
        case "plugin-entity": {
          const row = get(`SELECT id FROM plugin_entities WHERE content_id = ?`);
          if (row) return { kind, id: row.id as number };
          break;
        }
        case "video-note-item": {
          const row = get(
            `SELECT vni.id, vni.video_note_id, vni.title, vn.title AS media_title, vn.description AS media_description,
               (SELECT i.title FROM project_item i
                WHERE i.ref_type = 'video-note' AND i.project_item_type = 'video-note' AND i.ref_id = vni.video_note_id
                ORDER BY i.id LIMIT 1) AS project_title
             FROM video_note_item vni
             LEFT JOIN video_notes vn ON vn.id = vni.video_note_id
             WHERE vni.content_id = ?
             ORDER BY vni.id LIMIT 1`
          );
          if (row) {
            const title =
              (row.title as string | null)?.trim() ||
              (row.media_title as string | null)?.trim() ||
              (row.project_title as string | null)?.trim() ||
              (row.media_description as string | null)?.trim() ||
              undefined;
            return {
              kind,
              id: row.id as number,
              videoNoteId: row.video_note_id as number,
              title,
            };
          }
          break;
        }
        case "audio-note-item": {
          const row = get(
            `SELECT ane.id, ane.source_id, ane.title, ans.title AS media_title,
               (SELECT i.title FROM project_item i
                WHERE i.ref_type = 'audio-note' AND i.project_item_type = 'audio-note' AND i.ref_id = ane.source_id
                ORDER BY i.id LIMIT 1) AS project_title
             FROM audio_note_entries ane
             LEFT JOIN audio_note_sources ans ON ans.id = ane.source_id
             WHERE ane.content_id = ?
             ORDER BY ane.id LIMIT 1`
          );
          if (row) {
            const title =
              (row.title as string | null)?.trim() ||
              (row.media_title as string | null)?.trim() ||
              (row.project_title as string | null)?.trim() ||
              undefined;
            return {
              kind,
              id: row.id as number,
              audioNoteId: row.source_id as number,
              title,
            };
          }
          break;
        }
      }
    }
    return null;
  }

  /**
   * 一批正文各自对应的全部实体（一份正文可被卡片、文章、项目文档同时共用）。
   * 已软删的文章不计；同一份正文内按 卡片 > 文章 > 项目文档 > 日记 > 插件内容 排序。
   */
  static locateAll(db: Database.Database, contentIds: number[]): Map<number, EntityRef[]> {
    const result = new Map<number, EntityRef[]>();
    const ids = [...new Set(contentIds.filter(id => Number.isSafeInteger(id) && id > 0))];
    for (let start = 0; start < ids.length; start += LOCATE_BATCH) {
      const batch = ids.slice(start, start + LOCATE_BATCH);
      const marks = batch.map(() => "?").join(",");
      const rows = db
        .prepare(
          `SELECT 'card' AS kind, id, content_id AS contentId FROM cards WHERE content_id IN (${marks})
           UNION ALL SELECT 'article', id, content_id FROM articles WHERE content_id IN (${marks}) AND is_delete = 0
           UNION ALL SELECT 'project-item', id, content_id FROM project_item WHERE content_id IN (${marks})
           UNION ALL SELECT DISTINCT 'diary-moment', s.id, s.content_id FROM diary_segments s
             JOIN diary_entries d ON d.id = s.diary_id WHERE s.content_id IN (${marks})
           UNION ALL SELECT 'plugin-entity', id, content_id FROM plugin_entities WHERE content_id IN (${marks})`
        )
        .all(...batch, ...batch, ...batch, ...batch, ...batch) as Array<{
        kind: EntityRefKind;
        id: number;
        contentId: number;
      }>;
      for (const row of rows) {
        const list = result.get(row.contentId) ?? [];
        list.push({ kind: row.kind, id: row.id });
        result.set(row.contentId, list);
      }
    }
    for (const list of result.values()) {
      list.sort((a, b) => ENTITY_REF_PRIORITY[a.kind] - ENTITY_REF_PRIORITY[b.kind] || a.id - b.id);
    }
    return result;
  }

  /** 单个实体的展示信息；已不存在返回 null */
  static resolve(
    db: Database.Database,
    kind: EntityKind,
    id: number,
    time: number
  ): EntityCandidate | null {
    const get = (sql: string) => db.prepare(sql).get(id) as SqliteRow | undefined;
    const content = (contentId: number | null | undefined) =>
      contentId != null ? ContentTable.getContentById(db, contentId) : null;
    const base = { kind, id, time, meta: "", excerpt: "" };
    switch (kind) {
      case "card": {
        const card = get(`SELECT content_id FROM cards WHERE id = ?`);
        if (!card) return null;
        const cardContentId = card.content_id as number;
        const lines = blockLines(content(cardContentId)?.content);
        const aiTitle = contentTitles(db, [cardContentId], 0).get(cardContentId);
        // 有 AI 标题时开头那一块也是正文的一部分，留在摘要里
        return {
          ...base,
          contentId: cardContentId,
          title: aiTitle || lines[0]?.slice(0, 80) || "无标题卡片",
          excerpt: (aiTitle ? lines : lines.slice(1)).join(" ").slice(0, EXCERPT),
        };
      }
      case "article": {
        const article = get(`SELECT title, content_id, is_delete FROM articles WHERE id = ?`);
        if (!article || article.is_delete) return null;
        return {
          ...base,
          contentId: article.content_id as number,
          title: (article.title as string | null) || "无标题文章",
          excerpt: blockLines(content(article.content_id as number)?.content)
            .join(" ")
            .slice(0, EXCERPT),
        };
      }
      case "project_item": {
        const item = get(`SELECT title, content_id, projects FROM project_item WHERE id = ?`);
        if (!item) return null;
        const projectId = Number(parseJsonArray(item.projects, "project_item.projects")[0]) || null;
        const project =
          projectId != null
            ? (db.prepare(`SELECT title FROM project WHERE id = ?`).get(projectId) as
                | { title: string }
                | undefined)
            : undefined;
        return {
          ...base,
          contentId: item.content_id as number,
          title: (item.title as string | null) || "无标题文档",
          excerpt: blockLines(content(item.content_id as number)?.content)
            .join(" ")
            .slice(0, EXCERPT),
          meta: project?.title ?? "",
        };
      }
      case "project": {
        const project = get(`SELECT title, "desc" AS d, children FROM project WHERE id = ?`);
        if (!project) return null;
        return {
          ...base,
          contentId: null,
          title: (project.title as string | null) || "无标题项目",
          excerpt: blockLines(parseJsonArray(project.d, "project_item.d"))
            .join(" ")
            .slice(0, EXCERPT),
          meta: `${parseJsonArray(project.children, "project.children").length} 篇文档`,
        };
      }
      case "notebook": {
        const notebook = get(`SELECT title, "desc" AS d FROM vibe_learning_project WHERE id = ?`);
        if (!notebook) return null;
        return {
          ...base,
          contentId: null,
          title: (notebook.title as string | null) || "无标题 Notebook",
          excerpt: blockLines(parseJsonArray(notebook.d, "vibe_learning_project.d"))
            .join(" ")
            .slice(0, EXCERPT),
        };
      }
      case "pdf": {
        const pdf = get(`SELECT file_name, page_count, last_page FROM pdfs WHERE id = ?`);
        if (!pdf) return null;
        const pages = pdf.page_count as number | null;
        const lastPage = pdf.last_page as number | null;
        return {
          ...base,
          contentId: null,
          title: ((pdf.file_name as string | null) || "未命名 PDF").replace(/\.pdf$/i, ""),
          excerpt: "",
          meta: pages
            ? lastPage && lastPage > 1
              ? `读到 ${lastPage} / ${pages} 页`
              : `${pages} 页`
            : "",
        };
      }
      case "white_board": {
        const board = get(
          `SELECT title, description, white_board_content_ids FROM white_boards WHERE id = ?`
        );
        if (!board) return null;
        const pages = parseJsonArray(
          board.white_board_content_ids,
          "white_boards.white_board_content_ids"
        ).length;
        return {
          ...base,
          contentId: null,
          title: (board.title as string | null) || "无标题白板",
          excerpt: ((board.description as string | null) || "").slice(0, EXCERPT),
          meta: pages > 1 ? `${pages} 页` : "",
        };
      }
      case "todo": {
        const todo = get(
          `SELECT i.title, i.create_time, i.due_at, i.is_completed, g.title AS group_title
           FROM todo_item i LEFT JOIN todo_group g ON g.id = i.group_id WHERE i.id = ?`
        );
        if (!todo) return null;
        return {
          ...base,
          contentId: null,
          createdAt: todo.create_time as number,
          title: (todo.title as string | null) || "无标题待办",
          meta: [
            (todo.group_title as string | null) ?? "",
            todo.is_completed ? "已完成" : "",
            todo.due_at ? `截止 ${dayjs(todo.due_at as number).format("M月D日")}` : "",
          ]
            .filter(Boolean)
            .join(" · "),
        };
      }
      case "calendar-event": {
        const event = get(
          `SELECT e.title, e.create_time, COALESCE(e.start_utc_ms,e.start_date) AS start_date, e.all_day, c.title AS calendar_title
           FROM calendar_event e LEFT JOIN calendar c ON c.id = e.calendar_id WHERE e.id = ?`
        );
        if (!event) return null;
        return {
          ...base,
          contentId: null,
          createdAt: event.create_time as number,
          title: (event.title as string | null) || "无标题日程",
          meta: [
            (event.calendar_title as string | null) ?? "",
            dayjs(event.start_date as number).format("M月D日"),
          ]
            .filter(Boolean)
            .join(" · "),
        };
      }
      case "diary-moment": {
        const row = get(
          `SELECT s.content_id, s.diary_id, s.create_time, d.date, d.create_time AS day_create_time
           FROM diary_segments s JOIN diary_entries d ON d.id = s.diary_id WHERE s.id = ?`
        );
        if (!row) return null;
        const lines = blockLines(content(row.content_id as number)?.content);
        return {
          ...base,
          diaryId: row.diary_id as number,
          contentId: row.content_id as number,
          title: lines[0]?.slice(0, 40) || "空白日记",
          excerpt: lines.slice(1).join(" ").slice(0, EXCERPT),
          meta: `${normalizeDiaryDay(row.date as string, row.day_create_time as number)} ${dayjs(row.create_time as number).format("HH:mm")}`,
        };
      }
      case "plugin-entity": {
        const entity = get(`SELECT title, content_id FROM plugin_entities WHERE id = ?`);
        if (!entity) return null;
        const lines = blockLines(content(entity.content_id as number)?.content);
        return {
          ...base,
          contentId: entity.content_id as number,
          title: (entity.title as string | null) || lines[0]?.slice(0, 80) || "无标题",
          excerpt: (entity.title ? lines : lines.slice(1)).join(" ").slice(0, EXCERPT),
        };
      }
      default:
        return null;
    }
  }
}
