/**
 * 电子书元信息与状态推进：元数据补丁、批量标签/状态、跨表（pdfs + ebooks）层级标签改名与删除、
 * 内容哈希查重、以及阅读打开/进度状态机。全部写入绝不动 update_time（阅读器重载键）。
 */

import type Database from "better-sqlite3";
import type { EbookMetaPatch, EbookReadingStatus } from "@/types";
import { normalizeTags, removeTagFromList, renameTagInList, sameTags } from "@/utils/tags";
import Operation from "./operation";
import type { SqliteRow } from "../../types/table";

const READING_STATUSES: readonly EbookReadingStatus[] = ["unread", "reading", "done", "archived"];
const HIERARCHICAL = { hierarchical: true } as const;
export const EBOOK_AUTO_DONE_THRESHOLD = 0.96;

export interface EbookBatchUpdate {
  ids: number[];
  addTags?: string[];
  removeTags?: string[];
  readingStatus?: EbookReadingStatus | "unarchive";
}

const parseTags = (raw: unknown): string[] => {
  try {
    const value = JSON.parse(typeof raw === "string" && raw ? raw : "[]");
    return Array.isArray(value) ? normalizeTags(value, HIERARCHICAL) : [];
  } catch {
    return [];
  }
};

const assertStatus = (status: string): EbookReadingStatus => {
  if (!READING_STATUSES.includes(status as EbookReadingStatus))
    throw new Error(`未知的阅读状态：${status}`);
  return status as EbookReadingStatus;
};

const optionalText = (value: string | null | undefined) => {
  const text = value?.trim();
  return text ? text : null;
};

export function restoredEbookStatus(row: {
  last_open_time: number | null;
  progress: number | null;
  chapter_count: number | null;
}): EbookReadingStatus {
  if (row.last_open_time == null) return "unread";
  if (
    (row.chapter_count == null || row.chapter_count > 1) &&
    (row.progress ?? 0) >= EBOOK_AUTO_DONE_THRESHOLD
  )
    return "done";
  return "reading";
}

export function ebookStatusAfterOpen(status: EbookReadingStatus): EbookReadingStatus {
  return status === "unread" ? "reading" : status;
}

/** 进度达到 96% 且非单章书籍时自动推进已读；done / archived 不倒退 */
export function ebookStatusAfterProgress(
  status: EbookReadingStatus,
  progress: number,
  chapterCount: number | null,
  atEnd: boolean
): EbookReadingStatus {
  if (status !== "reading") return status;
  if (!atEnd || chapterCount == null || chapterCount <= 1) return status;
  return progress >= EBOOK_AUTO_DONE_THRESHOLD ? "done" : status;
}

export default class EbookMetaTable {
  static getListenEvents() {
    return {
      "ebook:batch-update": this.batchUpdate.bind(this),
      "ebook:rename-tag": this.renameTag.bind(this),
      "ebook:delete-tag": this.deleteTag.bind(this),
      "ebook:find-by-hash": this.findByHash.bind(this),
    };
  }

  static patchMeta(db: Database.Database, request: { id: number; patch: EbookMetaPatch }): void {
    const { id, patch } = request;
    const sets: string[] = [];
    const values: unknown[] = [];
    const set = (column: string, value: unknown) => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    if (patch.title !== undefined) set("title", optionalText(patch.title));
    if (patch.tags !== undefined)
      set("tags", JSON.stringify(normalizeTags(patch.tags, HIERARCHICAL)));
    if (patch.readingStatus !== undefined) set("reading_status", assertStatus(patch.readingStatus));
    if (patch.author !== undefined) set("author", optionalText(patch.author));
    if (patch.publisher !== undefined) set("publisher", optionalText(patch.publisher));
    if (patch.pubYear !== undefined) {
      const year = patch.pubYear == null ? null : Math.trunc(Number(patch.pubYear));
      if (year !== null && !(year >= 0 && year <= 9999)) throw new Error("年份需为 4 位以内的整数");
      set("pub_year", year);
    }
    if (patch.isbn !== undefined) set("isbn", optionalText(patch.isbn));
    if (patch.language !== undefined) set("language", optionalText(patch.language));
    if (patch.summary !== undefined) set("summary", optionalText(patch.summary));
    if (patch.contentHash !== undefined) set("content_hash", optionalText(patch.contentHash));
    if (sets.length) {
      db.transaction(() => {
        const { changes } = db
          .prepare(`UPDATE ebooks SET ${sets.join(", ")} WHERE id = ?`)
          .run(...values, id);
        if (changes === 0) throw new Error("电子书不存在或已被删除");
        Operation.insertOperation(db, "ebook", "update", id, Date.now());
      })();
    } else if (!db.prepare("SELECT 1 FROM ebooks WHERE id = ?").get(id)) {
      throw new Error("电子书不存在或已被删除");
    }
  }

  static batchUpdate(
    db: Database.Database,
    request: EbookBatchUpdate
  ): { updatedIds: number[]; skippedIds: number[] } {
    const add = normalizeTags(request.addTags ?? [], HIERARCHICAL);
    const remove = normalizeTags(request.removeTags ?? [], { hierarchical: false });
    const status = request.readingStatus;
    if (status && status !== "unarchive") assertStatus(status);
    const select = db.prepare(
      "SELECT id, tags, reading_status, last_open_time, progress, chapter_count FROM ebooks WHERE id = ?"
    );
    const update = db.prepare("UPDATE ebooks SET tags = ?, reading_status = ? WHERE id = ?");
    return db.transaction(() => {
      const updatedIds: number[] = [];
      const skippedIds: number[] = [];
      for (const id of new Set(request.ids)) {
        const row = select.get(id) as SqliteRow | undefined;
        if (!row) {
          skippedIds.push(id);
          continue;
        }
        const before = parseTags(row.tags);
        let tags = before.filter(tag => !remove.includes(tag));
        tags = [...new Set([...tags, ...add])];
        const current = row.reading_status as EbookReadingStatus;
        const next =
          status === "unarchive"
            ? current === "archived"
              ? restoredEbookStatus(row as never)
              : current
            : (status ?? current);
        if (sameTags(before, tags) && next === current) continue;
        update.run(JSON.stringify(tags), next, id);
        updatedIds.push(id);
      }
      return { updatedIds, skippedIds };
    })();
  }

  /** 单事务同步改写 pdfs 与 ebooks 两表层级标签，均不动 update_time */
  static renameTag(db: Database.Database, request: { from: string; to: string }) {
    const [from] = normalizeTags([request.from], HIERARCHICAL);
    const [to] = normalizeTags([request.to], HIERARCHICAL);
    if (!from || !to) throw new Error("标签名不能为空");
    return this.rewriteUnifiedTags(db, tags => renameTagInList(tags, from, to, HIERARCHICAL));
  }

  /** 单事务同步删除 pdfs 与 ebooks 两表层级标签，文件本身不动 */
  static deleteTag(db: Database.Database, request: { tag: string }) {
    const [tag] = normalizeTags([request.tag], HIERARCHICAL);
    if (!tag) throw new Error("标签名不能为空");
    return this.rewriteUnifiedTags(db, tags => removeTagFromList(tags, tag, HIERARCHICAL));
  }

  static findByHash(db: Database.Database, request: { hashes: string[] }) {
    const hashes = [...new Set(request.hashes.filter(Boolean))];
    if (!hashes.length) return [];
    const rows = db
      .prepare(
        `SELECT id, content_hash FROM ebooks WHERE content_hash IN (${hashes.map(() => "?").join(",")})`
      )
      .all(...hashes) as { id: number; content_hash: string }[];
    return rows.map(row => ({ hash: row.content_hash, id: row.id }));
  }

  static advanceOnOpen(db: Database.Database, id: number): EbookReadingStatus | null {
    const row = db.prepare("SELECT reading_status FROM ebooks WHERE id = ?").get(id) as
      | { reading_status: EbookReadingStatus }
      | undefined;
    if (!row) return null;
    const next = ebookStatusAfterOpen(row.reading_status);
    if (next !== row.reading_status) {
      db.prepare("UPDATE ebooks SET reading_status = ? WHERE id = ?").run(next, id);
    }
    return next;
  }

  static advanceOnProgress(
    db: Database.Database,
    id: number,
    progress: number,
    atEnd: boolean,
    linearChapterCount?: number
  ): EbookReadingStatus | null {
    const row = db
      .prepare("SELECT reading_status, chapter_count FROM ebooks WHERE id = ?")
      .get(id) as { reading_status: EbookReadingStatus; chapter_count: number | null } | undefined;
    if (!row) return null;
    const next = ebookStatusAfterProgress(
      row.reading_status,
      progress,
      linearChapterCount ?? row.chapter_count,
      atEnd
    );
    if (next !== row.reading_status) {
      db.prepare("UPDATE ebooks SET reading_status = ? WHERE id = ?").run(next, id);
    }
    return next;
  }

  private static rewriteUnifiedTags(
    db: Database.Database,
    transform: (tags: string[]) => string[]
  ): { affected: number; affectedPdfs: number; affectedEbooks: number } {
    return db.transaction(() => {
      let affectedPdfs = 0;
      let affectedEbooks = 0;
      const updatePdf = db.prepare("UPDATE pdfs SET tags = ? WHERE id = ?");
      for (const row of db.prepare("SELECT id, tags FROM pdfs").all() as SqliteRow[]) {
        const before = parseTags(row.tags);
        const after = transform(before);
        if (sameTags(before, after)) continue;
        updatePdf.run(JSON.stringify(after), row.id);
        affectedPdfs += 1;
      }
      const updateEbook = db.prepare("UPDATE ebooks SET tags = ? WHERE id = ?");
      for (const row of db.prepare("SELECT id, tags FROM ebooks").all() as SqliteRow[]) {
        const before = parseTags(row.tags);
        const after = transform(before);
        if (sameTags(before, after)) continue;
        updateEbook.run(JSON.stringify(after), row.id);
        affectedEbooks += 1;
      }
      return { affected: affectedPdfs + affectedEbooks, affectedPdfs, affectedEbooks };
    })();
  }
}
