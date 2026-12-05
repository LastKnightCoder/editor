/**
 * PDF 资料整理的写入：元数据补丁、批量标签 / 状态、标签树改名与删除、内容哈希查重，以及阅读器打开 / 翻页时的阅读状态推进。
 * 这些都不是文件身份变化，一律不动 update_time（阅读器与索引以 updateTime 作为文件重载键与 sourceVersion）。
 */

import type Database from "better-sqlite3";
import type { PdfMetaPatch, PdfReadingStatus } from "@/types";
import { normalizeTags, removeTagFromList, renameTagInList, sameTags } from "@/utils/tags";
import Operation from "./operation";
import type { SqliteRow } from "../../types/table";

const READING_STATUSES: readonly PdfReadingStatus[] = ["unread", "reading", "done", "archived"];
const HIERARCHICAL = { hierarchical: true } as const;

export interface PdfBatchUpdate {
  ids: number[];
  addTags?: string[];
  removeTags?: string[];
  readingStatus?: PdfReadingStatus | "unarchive";
}

const parseTags = (raw: unknown): string[] => {
  try {
    const value = JSON.parse(typeof raw === "string" && raw ? raw : "[]");
    return Array.isArray(value) ? normalizeTags(value, HIERARCHICAL) : [];
  } catch {
    return [];
  }
};

const assertStatus = (status: string): PdfReadingStatus => {
  if (!READING_STATUSES.includes(status as PdfReadingStatus))
    throw new Error(`未知的阅读状态：${status}`);
  return status as PdfReadingStatus;
};

const optionalText = (value: string | null | undefined) => {
  const text = value?.trim();
  return text ? text : null;
};

/** 取消归档时回到的状态：按打开记录与读到的页推断 */
export function restoredStatus(row: {
  last_open_time: number | null;
  last_page: number | null;
  page_count: number | null;
}): PdfReadingStatus {
  if (row.last_open_time == null) return "unread";
  if (row.page_count != null && row.page_count > 1 && (row.last_page ?? 0) >= row.page_count)
    return "done";
  return "reading";
}

/** 打开：从未读过的自动进入在读；已读 / 归档重新打开不倒退 */
export function statusAfterOpen(status: PdfReadingStatus): PdfReadingStatus {
  return status === "unread" ? "reading" : status;
}

/** 翻页：在读时翻到末页才推进已读；单页文件打开即在末页，不自动标 */
export function statusAfterPage(
  status: PdfReadingStatus,
  page: number,
  pageCount: number | null
): PdfReadingStatus {
  if (status !== "reading" || pageCount == null || pageCount <= 1) return status;
  return page >= pageCount ? "done" : status;
}

export default class PdfMetaTable {
  static getListenEvents() {
    return {
      "pdf:batch-update": this.batchUpdate.bind(this),
      "pdf:rename-tag": this.renameTag.bind(this),
      "pdf:delete-tag": this.deleteTag.bind(this),
      "pdf:find-by-hash": this.findByHash.bind(this),
    };
  }

  /** 合并补丁：未出现的字段保持原值，显式 null / 空串清空 */
  static patchMeta(db: Database.Database, request: { id: number; patch: PdfMetaPatch }): void {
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
    if (patch.pubYear !== undefined) {
      const year = patch.pubYear == null ? null : Math.trunc(Number(patch.pubYear));
      if (year !== null && !(year >= 0 && year <= 9999)) throw new Error("年份需为 4 位以内的整数");
      set("pub_year", year);
    }
    if (patch.venue !== undefined) set("venue", optionalText(patch.venue));
    if (patch.summary !== undefined) set("summary", optionalText(patch.summary));
    if (patch.doi !== undefined) set("doi", optionalText(patch.doi));
    if (patch.contentHash !== undefined) set("content_hash", optionalText(patch.contentHash));
    if (sets.length) {
      db.transaction(() => {
        const { changes } = db
          .prepare(`UPDATE pdfs SET ${sets.join(", ")} WHERE id = ?`)
          .run(...values, id);
        if (changes === 0) throw new Error("PDF 不存在或已被删除");
        Operation.insertOperation(db, "pdf", "update", id, Date.now());
      })();
    } else if (!db.prepare("SELECT 1 FROM pdfs WHERE id = ?").get(id)) {
      throw new Error("PDF 不存在或已被删除");
    }
  }

  /** 单事务批量加减标签 / 设状态；已删除的 id 计入 skipped */
  static batchUpdate(
    db: Database.Database,
    request: PdfBatchUpdate
  ): { updatedIds: number[]; skippedIds: number[] } {
    const add = normalizeTags(request.addTags ?? [], HIERARCHICAL);
    const remove = normalizeTags(request.removeTags ?? [], { hierarchical: false });
    const status = request.readingStatus;
    if (status && status !== "unarchive") assertStatus(status);
    const select = db.prepare(
      "SELECT id, tags, reading_status, last_open_time, last_page, page_count FROM pdfs WHERE id = ?"
    );
    const update = db.prepare("UPDATE pdfs SET tags = ?, reading_status = ? WHERE id = ?");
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
        // 批量移除按整串摘：三态勾选里取消的是具体那一枚标签，不连带子标签
        let tags = before.filter(tag => !remove.includes(tag));
        tags = [...new Set([...tags, ...add])];
        const current = row.reading_status as PdfReadingStatus;
        const next =
          status === "unarchive"
            ? current === "archived"
              ? restoredStatus(row as never)
              : current
            : (status ?? current);
        if (sameTags(before, tags) && next === current) continue;
        update.run(JSON.stringify(tags), next, id);
        updatedIds.push(id);
      }
      return { updatedIds, skippedIds };
    })();
  }

  /** 层级改名：命中 from 及其子标签的路径换成 to，撞上已有标签合并去重 */
  static renameTag(db: Database.Database, request: { from: string; to: string }) {
    const [from] = normalizeTags([request.from], HIERARCHICAL);
    const [to] = normalizeTags([request.to], HIERARCHICAL);
    if (!from || !to) throw new Error("标签名不能为空");
    return this.rewriteTags(db, tags => renameTagInList(tags, from, to, HIERARCHICAL));
  }

  /** 层级删除：摘掉 tag 及其子标签，文件本身不动 */
  static deleteTag(db: Database.Database, request: { tag: string }) {
    const [tag] = normalizeTags([request.tag], HIERARCHICAL);
    if (!tag) throw new Error("标签名不能为空");
    return this.rewriteTags(db, tags => removeTagFromList(tags, tag, HIERARCHICAL));
  }

  static findByHash(db: Database.Database, request: { hashes: string[] }) {
    const hashes = [...new Set(request.hashes.filter(Boolean))];
    if (!hashes.length) return [];
    const rows = db
      .prepare(
        `SELECT id, content_hash FROM pdfs WHERE content_hash IN (${hashes.map(() => "?").join(",")})`
      )
      .all(...hashes) as { id: number; content_hash: string }[];
    return rows.map(row => ({ hash: row.content_hash, id: row.id }));
  }

  /** 打开时推进状态；返回是否变化（调用方据此刷新列表） */
  static advanceOnOpen(db: Database.Database, id: number): PdfReadingStatus | null {
    const row = db.prepare("SELECT reading_status FROM pdfs WHERE id = ?").get(id) as
      | { reading_status: PdfReadingStatus }
      | undefined;
    if (!row) return null;
    const next = statusAfterOpen(row.reading_status);
    if (next !== row.reading_status)
      db.prepare("UPDATE pdfs SET reading_status = ? WHERE id = ?").run(next, id);
    return next;
  }

  static advanceOnPage(db: Database.Database, id: number, page: number): PdfReadingStatus | null {
    const row = db.prepare("SELECT reading_status, page_count FROM pdfs WHERE id = ?").get(id) as
      | { reading_status: PdfReadingStatus; page_count: number | null }
      | undefined;
    if (!row) return null;
    const next = statusAfterPage(row.reading_status, page, row.page_count);
    if (next !== row.reading_status)
      db.prepare("UPDATE pdfs SET reading_status = ? WHERE id = ?").run(next, id);
    return next;
  }

  private static rewriteTags(db: Database.Database, rewrite: (tags: string[]) => string[]) {
    const rows = db.prepare("SELECT id, tags FROM pdfs").all() as { id: number; tags: string }[];
    const update = db.prepare("UPDATE pdfs SET tags = ? WHERE id = ?");
    const affected = db.transaction(() => {
      let count = 0;
      for (const row of rows) {
        const before = parseTags(row.tags);
        const after = rewrite(before);
        if (sameTags(before, after)) continue;
        update.run(JSON.stringify(after), row.id);
        count += 1;
      }
      return count;
    })();
    return { affected };
  }
}
