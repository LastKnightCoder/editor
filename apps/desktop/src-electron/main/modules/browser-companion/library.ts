/**
 * 伴读写入当前库的数据：网页标注即「web」来源的摘录（与知识库的划线、索引、谱系同一份），
 * 页面笔记（编辑器原生节点）存为一张新卡片（正文末尾附来源链接）。写完补发写事件，索引与脉络按既有链路刷新。
 */
import { basename } from "node:path";
import type Database from "better-sqlite3";
import type { IContent } from "@/types/content";
import {
  HIGHLIGHT_COLORS,
  LIBRARY_PAGE_LIMIT,
  LIBRARY_SORTS,
  WEB_HIGHLIGHT_HASH,
  type AnnotationToCardParams,
  type AnnotationToCardResult,
  type HighlightColor,
  type LibraryFeedItem,
  type LibraryList,
  type LibraryNotePage,
  type LibraryNotesResult,
  type LibrarySite,
  type LibrarySort,
  type NoteContextParams,
  type NoteContextResult,
  type NoteSaveParams,
  type NoteSaveResult,
  type NoteSavedCard,
  type WebAnchor,
  type WebAnnotation,
  type WebPageSummary,
} from "@tau/shared/browser-companion";
import { WEB_EXCERPT_SOURCE, type Excerpt } from "@/entity/excerpt/types";
import { normalizeWebPageUrl, parseWebPagePayload, WEB_PAGE_LIMITS } from "@/entity/excerpt/web";
import type { SqliteRow } from "../../types/table";
import databaseModule from "../database";
import { broadcastDatabaseChange } from "../database-notifications";
import ExcerptTable, { WEB_EXCERPT_SYNCED_EVENT } from "../tables/excerpt";
import CardTable from "../tables/card";
import { parseContentAiMeta } from "../tables/content-ai-meta";
import EntityLineageTable from "../tables/entity-lineage";
import WebPageTable from "../tables/web-page";
import { contentExecutor } from "../../services/content-execution";
import { assertContentNodes } from "@tau/plugins/content-input";
import { listArchivesForUrls } from "./clip-archives";
import { topRecentTags } from "./clip-targets";
import { ensureNormalizedWebPageUrls } from "./url-migration";

/** 笔记节点序列化后的上限 */
const NOTE_MAX_BYTES = 2 * 1024 * 1024;
const NOTE_MAX_TAGS = 20;
const NOTE_TAG_MAX_CHARS = 50;
const CARD_PREVIEW_MAX_CHARS = 140;

function currentDatabase(): Database.Database {
  const db = databaseModule.getCurrentDatabase();
  if (!db?.open) throw new Error("Tau 还没有打开知识库");
  if (ensureNormalizedWebPageUrls(db) > 0) {
    databaseModule.notifyExternalWrite(WEB_EXCERPT_SYNCED_EVENT);
  }
  return db;
}

/** 早期网页划线存的是别的色名与 XPath 锚点：颜色归到黄色，锚点置空（扩展按原文重新定位） */
const toHighlightColor = (color: string | null): HighlightColor =>
  (HIGHLIGHT_COLORS as readonly string[]).includes(color ?? "")
    ? (color as HighlightColor)
    : "yellow";

const toWebAnchor = (anchor: unknown): WebAnchor | null => {
  const value = anchor as Partial<WebAnchor> | null;
  return typeof value?.quote?.exact === "string" && typeof value.position?.start === "number"
    ? (value as WebAnchor)
    : null;
};

const connectionIdOf = (db: Database.Database) =>
  databaseModule.commandConnection(basename(db.name)).connectionId;

function findCardIdsForExcerpts(db: Database.Database, ids: number[], latestOnly = false) {
  const result = new Map<number, number[]>();
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    const rows = db
      .prepare(
        `SELECT l.src_id AS excerpt_id, ${latestOnly ? "MAX(c.id)" : "c.id"} AS card_id
         FROM entity_lineage l JOIN cards c ON c.id = CAST(l.dst_id AS INTEGER)
        WHERE l.src_kind = 'excerpt' AND l.dst_kind = 'card' AND l.relation = 'excerpt_of'
          AND l.src_id IN (${batch.map(() => "?").join(",")})
        ${latestOnly ? "GROUP BY l.src_id" : "ORDER BY c.id DESC"}`
      )
      .all(...batch.map(String)) as SqliteRow[];
    for (const row of rows) {
      const id = Number(row.excerpt_id);
      const cards = result.get(id) ?? [];
      cards.push(Number(row.card_id));
      result.set(id, cards);
    }
  }
  return result;
}

const toAnnotation = (row: Excerpt, connectionId: string, cardIds?: number[]): WebAnnotation => ({
  id: row.externalId,
  color: toHighlightColor(row.color),
  text: row.quote,
  note: row.note,
  anchor: toWebAnchor(row.anchor),
  createdAt: row.sourceTime ?? row.createTime,
  connectionId,
  ...(cardIds?.length ? { cardId: cardIds[0], cardIds } : {}),
});

export function assertAnnotationCardOpen(cardId: number, connectionId: unknown): void {
  const db = currentDatabase();
  if (connectionId !== connectionIdOf(db)) throw new Error("资料库已切换，请刷新标注");
  if (!db.prepare("SELECT 1 FROM cards WHERE id = ?").get(cardId))
    throw new Error("卡片已删除，请刷新标注");
}

const requirePageUrl = (url: unknown): string => {
  const pageUrl = normalizeWebPageUrl(url as string);
  if (!pageUrl) throw new Error("url 必须是 http(s) 地址");
  return pageUrl;
};

export function listAnnotations(url: unknown): WebAnnotation[] {
  const db = currentDatabase();
  const rows = ExcerptTable.listWebPage(db, requirePageUrl(url));
  const cards = findCardIdsForExcerpts(
    db,
    rows.map(row => row.id)
  );
  const connectionId = connectionIdOf(db);
  return rows.map(row => toAnnotation(row, connectionId, cards.get(row.id)));
}

/** 写入时 source_title 用页面显示名：用户起过名就一直用它，网页标题只记进 web_page */
export function syncAnnotations(payload: unknown): { ok: true; connectionId: string } {
  const db = currentDatabase();
  const { url, title, inputs } = parseWebPagePayload(payload);
  db.transaction(() => {
    ExcerptTable.syncSource(
      db,
      WEB_EXCERPT_SOURCE,
      url,
      WebPageTable.touch(db, url, title),
      inputs
    );
  })();
  databaseModule.notifyExternalWrite(WEB_EXCERPT_SYNCED_EVENT);
  return { ok: true, connectionId: connectionIdOf(db) };
}

// ———————— 伴读库 ————————

const record = (raw: unknown): Record<string, unknown> =>
  raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};

const paging = (value: Record<string, unknown>) => ({
  offset:
    Number.isSafeInteger(value.offset) && (value.offset as number) > 0
      ? (value.offset as number)
      : 0,
  limit:
    Number.isSafeInteger(value.limit) && (value.limit as number) > 0
      ? Math.min(value.limit as number, LIBRARY_PAGE_LIMIT)
      : LIBRARY_PAGE_LIMIT,
});

const optionalText = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : undefined;

export function listLibraryPages(raw: unknown): LibraryList<WebPageSummary> {
  const value = record(raw);
  const db = currentDatabase();
  const list = WebPageTable.listPages(db, {
    ...paging(value),
    sort: (LIBRARY_SORTS as readonly unknown[]).includes(value.sort)
      ? (value.sort as LibrarySort)
      : "recent",
    query: optionalText(value.query),
    host: optionalText(value.host),
    url: value.url === undefined ? undefined : requirePageUrl(value.url),
    noted: value.noted === true,
    archived: value.archived === true,
  });
  const archivesByUrl = listArchivesForUrls(
    db,
    list.items.map(item => item.url)
  );
  return {
    items: list.items.map(item => {
      const archives = archivesByUrl.get(item.url);
      return archives?.length ? { ...item, archives } : item;
    }),
    total: list.total,
  };
}

export function listLibrarySites(): LibrarySite[] {
  return WebPageTable.listSites(currentDatabase());
}

export function listLibraryFeed(raw: unknown): LibraryList<LibraryFeedItem> {
  const value = record(raw);
  const color = (HIGHLIGHT_COLORS as readonly unknown[]).includes(value.color)
    ? (value.color as HighlightColor)
    : undefined;
  const db = currentDatabase();
  const { items, total } = WebPageTable.listFeed(db, {
    ...paging(value),
    color,
    noted: value.noted === true,
    query: optionalText(value.query),
  });
  const cards = findCardIdsForExcerpts(
    db,
    items.map(row => row.id),
    true
  );
  const connectionId = connectionIdOf(db);
  return {
    items: items.map(row => ({
      ...toAnnotation(row, connectionId, cards.get(row.id)),
      url: row.sourceKey,
      title: row.sourceTitle,
    })),
    total,
  };
}

/** 给页面起名；空串恢复网页标题。改完补发摘录写事件，索引里的来源名随之刷新 */
export function renameLibraryPage(raw: unknown): WebPageSummary {
  const value = record(raw);
  const url = requirePageUrl(value.url);
  if (typeof value.title !== "string") throw new Error("title 必须是字符串");
  const title = value.title.trim().slice(0, WEB_PAGE_LIMITS.titleChars);
  const page = WebPageTable.rename(currentDatabase(), url, title || null);
  databaseModule.notifyExternalWrite(WEB_EXCERPT_SYNCED_EVENT);
  return page;
}

const text = (value: string) => ({ type: "formatted", text: value });

/** 来源行：「来源：<网页标题>」，标题是指向网页的链接 */
const sourceParagraph = (title: string, url: string) => ({
  type: "paragraph",
  children: [text("来源："), { type: "link", url, children: [text(title)] }, text("")],
});

const isBlankNode = (node: unknown): boolean => {
  const value = node as { text?: unknown; children?: unknown[] };
  if (typeof value.text === "string") return !value.text.trim();
  return Array.isArray(value.children) && value.children.every(isBlankNode);
};

const sanitizeCardTags = (raw: unknown): string[] => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim().replace(/^#+/, "").trim().slice(0, NOTE_TAG_MAX_CHARS);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    tags.push(clean);
    if (tags.length >= NOTE_MAX_TAGS) break;
  }
  return tags;
};

const parseStoredTags = (raw: unknown): string[] => {
  if (typeof raw !== "string" || !raw) return [];
  try {
    return sanitizeCardTags(JSON.parse(raw));
  } catch {
    return [];
  }
};

const plainTextOfNode = (node: unknown): string => {
  if (!node || typeof node !== "object") return "";
  const value = node as { text?: unknown; children?: unknown[] };
  if (typeof value.text === "string") return value.text;
  if (!Array.isArray(value.children)) return "";
  return value.children.map(plainTextOfNode).join("");
};

const extractCardPreview = (contentJson: unknown, aiMetaJson: unknown): string => {
  const aiTitle = parseContentAiMeta(typeof aiMetaJson === "string" ? aiMetaJson : null)?.title;
  if (aiTitle) return aiTitle;
  if (typeof contentJson !== "string" || !contentJson) return "";
  try {
    const nodes = JSON.parse(contentJson);
    if (!Array.isArray(nodes)) return "";
    const lines = nodes
      .map(node => plainTextOfNode(node).replace(/\s+/g, " ").trim())
      .filter(Boolean);
    const body =
      lines.length > 1 && lines[lines.length - 1]?.startsWith("来源：")
        ? lines.slice(0, -1)
        : lines;
    return body.join(" ").slice(0, CARD_PREVIEW_MAX_CHARS);
  } catch {
    return "";
  }
};

const toSavedCard = (row: SqliteRow, connectionId: string): NoteSavedCard => ({
  cardId: Number(row.card_id),
  preview: extractCardPreview(row.content, row.ai_meta),
  tags: parseStoredTags(row.tags),
  isTop: Number(row.is_top) === 1,
  savedAt: Number(row.create_time),
  updatedAt: Number(row.update_time),
  connectionId,
});

export async function saveNote(raw: unknown): Promise<NoteSaveResult> {
  const params = raw as Partial<NoteSaveParams>;
  const url = normalizeWebPageUrl(params?.url as string);
  if (!url) throw new Error("url 必须是 http(s) 地址");
  const content: unknown = params.content;
  assertContentNodes(content);
  if (JSON.stringify(content).length > NOTE_MAX_BYTES) throw new Error("笔记太长了");
  // 只有全是空段落才算空（分割线、代码块等没有文字也是内容）
  if (content.every(node => (node as { type?: string }).type === "paragraph" && isBlankNode(node)))
    throw new Error("笔记是空的");
  const pageTitle =
    typeof params.title === "string"
      ? params.title.trim().slice(0, WEB_PAGE_LIMITS.titleChars)
      : "";
  const tags = sanitizeCardTags(params.tags);
  const isTop = params.isTop === true;
  const db = currentDatabase();
  const title = WebPageTable.previewTouchTitle(db, url, pageTitle) || url;

  const document = (await contentExecutor.execute({
    operation: "prepare-content",
    input: { nodes: [...structuredClone(content), sourceParagraph(title, url)] as never },
  })) as Pick<IContent, "content" | "contracts">;
  if (!db.open || databaseModule.getCurrentDatabase() !== db)
    throw new Error("准备笔记期间资料库已切换，请重新保存");
  const card = db.transaction(() => {
    WebPageTable.touch(db, url, pageTitle);
    const created = CardTable.createCard(db, { ...document, count: 0, tags, isTop });
    db.prepare(
      `INSERT OR IGNORE INTO entity_lineage
        (src_kind, src_id, src_anchor, dst_kind, dst_id, relation, create_time)
       VALUES ('web-page', ?, NULL, 'card', ?, 'saved_from', ?)`
    ).run(url, String(created.id), created.create_time);
    return created;
  })();
  databaseModule.notifyExternalWrite("create-card");
  broadcastDatabaseChange("card:updated", basename(db.name), { cardId: card.id });
  return {
    cardId: card.id,
    connectionId: connectionIdOf(db),
    tags: card.tags,
    isTop: card.isTop,
    savedAt: card.create_time,
  };
}

/** 查指定网页已保存的存活笔记卡片与最近常用卡片标签（跨端回显） */
export function getNoteContext(raw: unknown): NoteContextResult {
  const params = (raw ?? {}) as Partial<NoteContextParams>;
  const url = requirePageUrl(params.url);
  const db = currentDatabase();
  const connectionId = connectionIdOf(db);
  const rows = db
    .prepare(
      `SELECT c.id AS card_id, c.tags, c.is_top, c.create_time, c.update_time,
              ct.content, m.meta AS ai_meta
         FROM entity_lineage l
         JOIN cards c ON c.id = CAST(l.dst_id AS INTEGER)
         LEFT JOIN content_snapshots ct ON ct.id = c.content_id
         LEFT JOIN content_ai_meta m ON m.content_id = c.content_id
        WHERE l.src_kind = 'web-page' AND l.src_id = ?
          AND l.dst_kind = 'card' AND l.relation = 'saved_from'
        ORDER BY c.is_top DESC, c.create_time DESC
        LIMIT 50`
    )
    .all(url) as SqliteRow[];
  return {
    connectionId,
    cards: rows.map(row => toSavedCard(row, connectionId)),
    recentTags: topRecentTags(db, "cards"),
  };
}

/** 伴读库跨端页面笔记汇总：按页面聚合所有存活的 saved_from 笔记卡片 */
export function listLibraryNotes(): LibraryNotesResult {
  const db = currentDatabase();
  const connectionId = connectionIdOf(db);
  const rows = db
    .prepare(
      `SELECT l.src_id AS url,
              COALESCE(p.host, '') AS host,
              COALESCE(p.custom_title, p.page_title, '') AS title,
              c.id AS card_id, c.tags, c.is_top, c.create_time, c.update_time,
              ct.content, m.meta AS ai_meta
         FROM entity_lineage l
         JOIN cards c ON c.id = CAST(l.dst_id AS INTEGER)
         LEFT JOIN web_page p ON p.url = l.src_id
         LEFT JOIN content_snapshots ct ON ct.id = c.content_id
         LEFT JOIN content_ai_meta m ON m.content_id = c.content_id
        WHERE l.src_kind = 'web-page' AND l.dst_kind = 'card' AND l.relation = 'saved_from'
        ORDER BY c.create_time DESC
        LIMIT 500`
    )
    .all() as SqliteRow[];

  const pages = new Map<string, LibraryNotePage>();
  for (const row of rows) {
    const url = String(row.url ?? "");
    if (!url) continue;
    const card = toSavedCard(row, connectionId);
    let page = pages.get(url);
    if (!page) {
      let host = String(row.host ?? "");
      if (!host) {
        try {
          host = new URL(url).host;
        } catch {
          host = "";
        }
      }
      page = {
        url,
        host,
        title: String(row.title ?? ""),
        updatedAt: card.savedAt,
        cards: [],
      };
      pages.set(url, page);
    }
    page.cards.push(card);
    if (card.savedAt > page.updatedAt) page.updatedAt = card.savedAt;
  }

  for (const page of pages.values()) {
    page.cards.sort((a, b) => Number(b.isTop) - Number(a.isTop) || b.savedAt - a.savedAt);
  }
  const items = [...pages.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  return { connectionId, items };
}

const paragraph = (value: string) => ({ type: "paragraph", children: [text(value)] });

/** 单条网页标注转为卡片（对齐 PDF / 微信读书：引用块原文 + 批注正文 + 可回跳出处，记 excerpt_of 谱系） */
export async function annotationToCard(raw: unknown): Promise<AnnotationToCardResult> {
  const params = (raw ?? {}) as Partial<AnnotationToCardParams>;
  const url = requirePageUrl(params.url);
  const annotationId = params.annotationId;
  if (typeof annotationId !== "string" || !annotationId.trim() || annotationId.length > 100)
    throw new Error("标注 ID 无效");
  const pageTitle =
    typeof params.title === "string"
      ? params.title.trim().slice(0, WEB_PAGE_LIMITS.titleChars)
      : "";
  const db = currentDatabase();
  const connectionId = connectionIdOf(db);
  if (params.connectionId !== undefined && params.connectionId !== connectionId)
    throw new Error("资料库已切换，请刷新标注");
  const readExcerpt = () => {
    const row = ExcerptTable.findByExternal(db, WEB_EXCERPT_SOURCE, [annotationId]);
    if (!row || row.isDeleted || row.sourceKey !== url)
      throw new Error("标注尚未同步或已删除，请刷新后重试");
    if (
      (params.text !== undefined && params.text !== row.quote) ||
      (params.note !== undefined && params.note.trim() !== row.note)
    )
      throw new Error("标注内容已变化，请刷新后重试");
    return row;
  };
  if (
    (params.text !== undefined && typeof params.text !== "string") ||
    (params.note !== undefined && typeof params.note !== "string")
  )
    throw new Error("标注文字无效");
  const excerpt = readExcerpt();
  const quote = toWebAnchor(excerpt.anchor)?.quote.exact || excerpt.quote;
  const note = excerpt.note;
  if (!quote.trim() && !note.trim()) throw new Error("这条标注没有可转的文字");

  const displayTitle = WebPageTable.previewTouchTitle(db, url, pageTitle) || url;
  const locateUrl = `${url}#${WEB_HIGHLIGHT_HASH}=${encodeURIComponent(annotationId)}`;

  const nodes: unknown[] = [];
  if (quote) {
    nodes.push({ type: "blockquote", children: quote.split(/\r?\n/).map(paragraph) });
  }
  if (note) nodes.push(...note.split(/\r?\n/).map(paragraph));
  nodes.push({
    type: "paragraph",
    children: [
      text("—— 网页 · "),
      { type: "link", url: locateUrl, children: [text(displayTitle)] },
      text(""),
    ],
  });

  assertContentNodes(nodes);
  const document = (await contentExecutor.execute({
    operation: "prepare-content",
    input: { nodes },
  })) as Pick<IContent, "content" | "contracts">;

  if (!db.open || databaseModule.getCurrentDatabase() !== db)
    throw new Error("准备卡片期间资料库已切换，请重新操作");

  const card = db.transaction(() => {
    const latest = readExcerpt();
    const latestTitle = WebPageTable.touch(db, url, pageTitle) || url;
    if (
      latest.id !== excerpt.id ||
      latest.quote !== excerpt.quote ||
      latest.note !== note ||
      (toWebAnchor(latest.anchor)?.quote.exact || latest.quote) !== quote ||
      latestTitle !== displayTitle
    )
      throw new Error("标注或网页标题已变化，请重试");
    const created = CardTable.createCard(db, { ...document, count: 0, tags: [], isTop: false });
    EntityLineageTable.record(db, {
      src: { kind: "excerpt", id: latest.id },
      dst: { kind: "card", id: created.id },
      relation: "excerpt_of",
    });
    return created;
  })();

  databaseModule.notifyExternalWrite("create-card");
  broadcastDatabaseChange("card:updated", basename(db.name), { cardId: card.id });
  return { cardId: card.id, connectionId };
}
