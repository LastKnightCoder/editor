/**
 * 电子书章节全文与向量索引存储（每本书独立轻量 SQLite，路径：<资料库目录>/index/<库名>-ebook-<bookId>.db）：
 * - 存储按 spine 抽取的章节正文、分块 FTS5（Jieba 分词）与可选 sqlite-vec 语义向量，供 AI 对话与 MCP 工具检索；
 * - 未配置向量模型或 sqlite-vec 不可用时自动降级为 FTS5 + 子串检索；删除书籍或切库时清理或关闭连接。
 */

import Database from "better-sqlite3";
import { Jieba } from "@node-rs/jieba";
import { dict } from "@node-rs/jieba/dict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import log from "electron-log";
import type {
  EbookChapterContent,
  EbookIndexSearchResult,
  EbookIndexStatus,
  EbookOutlineNode,
} from "@/types";
import { loadSqliteVecExtension } from "../utils/sqlite-vec-loader";
import type { ExtractedEpubChapter } from "./epub-parser";
import { ensureIndexDbDir, getIndexDbDir, normalizeMainDbBase } from "./utils/index-db-storage";

const jieba = Jieba.withDict(dict);
const DEFAULT_VEC_DISTANCE = 1.2;
const RRF_K = 60;

export interface EbookIndexChunkRecord {
  chapterIndex: number;
  chunkIndex: number;
  chapterTitle: string;
  href: string;
  content: string;
  charStart: number;
  charEnd: number;
}

export interface PersistEbookIndexExtras {
  chunks?: EbookIndexChunkRecord[];
  embeddings?: number[][];
  vecDimensions?: number;
  embeddingFingerprint?: string | null;
}

export interface EbookHybridSearchOptions {
  limit?: number;
  queryEmbedding?: number[] | null;
  distance?: number;
}

const INDEX_SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS index_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chapters (
  chapter_index INTEGER PRIMARY KEY NOT NULL,
  chapter_title TEXT NOT NULL,
  href TEXT NOT NULL,
  content TEXT NOT NULL,
  char_count INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS chapters_fts USING fts5(
  chapter_title,
  content,
  content='chapters',
  content_rowid='chapter_index',
  tokenize='unicode61'
);

CREATE VIRTUAL TABLE IF NOT EXISTS ebook_chunks_fts USING fts5(
  chapter_index UNINDEXED,
  chunk_index UNINDEXED,
  chapter_title UNINDEXED,
  href UNINDEXED,
  char_start UNINDEXED,
  char_end UNINDEXED,
  content,
  search_content,
  tokenize='unicode61'
);
`;

function clampSnippet(text: string, query: string, maxLen = 260): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  const lowerQuery = query.trim().toLowerCase();
  const hitIdx = lowerQuery ? normalized.toLowerCase().indexOf(lowerQuery) : -1;
  if (hitIdx >= 0) {
    const start = Math.max(0, hitIdx - 70);
    const end = Math.min(normalized.length, start + maxLen);
    return `${start > 0 ? "…" : ""}${normalized.slice(start, end)}${end < normalized.length ? "…" : ""}`;
  }
  return `${normalized.slice(0, maxLen)}…`;
}

function buildFtsMatchQuery(segmented: string): string {
  const tokens = segmented
    .split(/\s+/)
    .map(t => t.replace(/["'*():^]/g, "").trim())
    .filter(Boolean);
  if (tokens.length === 0) return "";
  return tokens.map(t => `"${t}"`).join(" ");
}

class EbookIndexDBManager {
  private connections = new Map<string, Database.Database>();
  private connectionOwners = new WeakMap<Database.Database, string>();
  private vecEnabled = new WeakSet<Database.Database>();

  private key(mainDbName: string, bookId: number): string {
    return `${normalizeMainDbBase(mainDbName)}-ebook-${bookId}`;
  }

  private resolveDbPath(mainDbName: string, bookId: number): string {
    return join(getIndexDbDir(mainDbName), `${this.key(mainDbName, bookId)}.db`);
  }

  hasDatabase(mainDbName: string, bookId: number): boolean {
    return existsSync(this.resolveDbPath(mainDbName, bookId));
  }

  getDatabase(mainDbName: string, bookId: number): Database.Database {
    const k = this.resolveDbPath(mainDbName, bookId);
    const cached = this.connections.get(k);
    if (cached && cached.open) return cached;
    ensureIndexDbDir(mainDbName);
    const dbPath = this.resolveDbPath(mainDbName, bookId);
    const db = new Database(dbPath);
    try {
      loadSqliteVecExtension(db);
      this.vecEnabled.add(db);
    } catch (error) {
      log.warn(`[ebook-index] sqlite-vec 不可用，降级为纯全文检索: ${k}`, error);
    }
    try {
      db.exec(INDEX_SCHEMA);
    } catch (error) {
      db.close();
      throw error;
    }
    this.connectionOwners.set(db, normalizeMainDbBase(mainDbName));
    this.connections.set(k, db);
    return db;
  }

  segmentText(text: string): string {
    if (!text.trim()) return "";
    return jieba.cutForSearch(text, true).join(" ");
  }

  closeAllForMainDB(mainDbName: string): void {
    const owner = normalizeMainDbBase(mainDbName);
    for (const [k, db] of this.connections.entries()) {
      if (this.connectionOwners.get(db) !== owner) continue;
      try {
        if (db.open) db.close();
      } catch (error) {
        log.warn(`[ebook-index] 关闭索引库失败: ${k}`, error);
      }
      this.connections.delete(k);
    }
  }

  deleteDatabase(mainDbName: string, bookId: number): void {
    const k = this.resolveDbPath(mainDbName, bookId);
    const db = this.connections.get(k);
    if (db) {
      try {
        if (db.open) db.close();
      } catch {
        // ignore
      }
      this.connections.delete(k);
    }
    const dbPath = this.resolveDbPath(mainDbName, bookId);
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        rmSync(`${dbPath}${suffix}`, { force: true });
      } catch {
        // ignore
      }
    }
  }

  getIndexStatus(mainDbName: string, bookId: number): EbookIndexStatus {
    if (!this.hasDatabase(mainDbName, bookId)) {
      return { bookId, state: "pending", chapterCount: 0, updatedAt: null };
    }
    try {
      const db = this.getDatabase(mainDbName, bookId);
      const rows = db.prepare("SELECT key, value FROM index_meta").all() as Array<{
        key: string;
        value: string;
      }>;
      const meta = new Map(rows.map(r => [r.key, r.value]));
      const storedState = (meta.get("state") as EbookIndexStatus["state"]) || "pending";
      const state =
        storedState === "ready" && meta.get("content_version") !== "2" ? "pending" : storedState;
      const chapterCount = Number(meta.get("chapter_count") || 0);
      const updatedAt = meta.get("updated_at") ? Number(meta.get("updated_at")) : null;
      const error = meta.get("error") || undefined;
      return { bookId, state, chapterCount, updatedAt, ...(error ? { error } : {}) };
    } catch (error) {
      return {
        bookId,
        state: "failed",
        chapterCount: 0,
        updatedAt: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  setIndexState(
    mainDbName: string,
    bookId: number,
    state: EbookIndexStatus["state"],
    extra?: { error?: string; chapterCount?: number; sourceVersion?: number }
  ): EbookIndexStatus {
    const db = this.getDatabase(mainDbName, bookId);
    const now = Date.now();
    const upsert = db.prepare(
      "INSERT INTO index_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    );
    db.transaction(() => {
      upsert.run("state", state);
      upsert.run("updated_at", String(now));
      if (extra?.chapterCount !== undefined)
        upsert.run("chapter_count", String(extra.chapterCount));
      if (extra?.sourceVersion !== undefined)
        upsert.run("source_version", String(extra.sourceVersion));
      if (extra?.error) upsert.run("error", extra.error);
      else db.prepare("DELETE FROM index_meta WHERE key = 'error'").run();
    })();
    return this.getIndexStatus(mainDbName, bookId);
  }

  private getMetaValue(mainDbName: string, bookId: number, key: string): string | null {
    if (!this.hasDatabase(mainDbName, bookId)) return null;
    try {
      const db = this.getDatabase(mainDbName, bookId);
      const row = db.prepare("SELECT value FROM index_meta WHERE key = ?").get(key) as
        | { value: string }
        | undefined;
      return row?.value ?? null;
    } catch {
      return null;
    }
  }

  getSourceVersion(mainDbName: string, bookId: number): number | null {
    const raw = this.getMetaValue(mainDbName, bookId, "source_version");
    if (raw === null) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }

  getEmbeddingFingerprint(mainDbName: string, bookId: number): string | null {
    const raw = this.getMetaValue(mainDbName, bookId, "embedding_fingerprint");
    return raw?.trim() ? raw : null;
  }

  getVectorDimensions(mainDbName: string, bookId: number): number | null {
    const raw = this.getMetaValue(mainDbName, bookId, "vec_dimensions");
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  persistChapters(
    mainDbName: string,
    bookId: number,
    chapters: ExtractedEpubChapter[],
    sourceVersion: number,
    extras?: PersistEbookIndexExtras
  ): EbookIndexStatus {
    const db = this.getDatabase(mainDbName, bookId);
    const now = Date.now();
    const insertChapter = db.prepare(
      "INSERT INTO chapters(chapter_index, chapter_title, href, content, char_count) VALUES (?, ?, ?, ?, ?)"
    );
    const insertChunkFts = db.prepare(
      `INSERT INTO ebook_chunks_fts(
        chapter_index, chunk_index, chapter_title, href, char_start, char_end, content, search_content
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const upsertMeta = db.prepare(
      "INSERT INTO index_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    );
    const chunks = extras?.chunks ?? [];
    const hasEmbeddings =
      this.vecEnabled.has(db) &&
      chunks.length > 0 &&
      Boolean(extras?.embeddings?.length) &&
      extras?.embeddings?.length === chunks.length &&
      Boolean(extras?.vecDimensions && extras.vecDimensions > 0);

    db.transaction(() => {
      db.prepare("DELETE FROM chapters").run();
      for (const ch of chapters) {
        insertChapter.run(ch.chapterIndex, ch.chapterTitle, ch.href, ch.text, ch.charCount);
      }
      db.prepare("INSERT INTO chapters_fts(chapters_fts) VALUES ('rebuild')").run();

      db.prepare("DELETE FROM ebook_chunks_fts").run();
      for (const chunk of chunks) {
        insertChunkFts.run(
          chunk.chapterIndex,
          chunk.chunkIndex,
          chunk.chapterTitle,
          chunk.href,
          chunk.charStart,
          chunk.charEnd,
          chunk.content,
          this.segmentText(`${chunk.chapterTitle} ${chunk.content}`)
        );
      }

      db.exec("DROP TABLE IF EXISTS ebook_chunks_vec");
      if (hasEmbeddings && extras?.embeddings && extras.vecDimensions) {
        const dims = Math.floor(extras.vecDimensions);
        db.exec(`
          CREATE VIRTUAL TABLE ebook_chunks_vec USING vec0(
            chapter_index INTEGER,
            chunk_index INTEGER,
            char_start INTEGER,
            char_end INTEGER,
            content TEXT,
            vec_embedding FLOAT[${dims}] distance_metric=cosine
          )
        `);
        const insertVec = db.prepare(
          `INSERT INTO ebook_chunks_vec(chapter_index, chunk_index, char_start, char_end, content, vec_embedding)
           VALUES (?, ?, ?, ?, ?, vec_f32(?))`
        );
        chunks.forEach((chunk, index) => {
          insertVec.run(
            BigInt(Math.floor(chunk.chapterIndex)),
            BigInt(Math.floor(chunk.chunkIndex)),
            BigInt(Math.floor(chunk.charStart)),
            BigInt(Math.floor(chunk.charEnd)),
            chunk.content,
            JSON.stringify(extras.embeddings?.[index] || [])
          );
        });
        if (extras.embeddingFingerprint) {
          upsertMeta.run("embedding_fingerprint", extras.embeddingFingerprint);
        }
        upsertMeta.run("vec_dimensions", String(dims));
      } else {
        db.prepare(
          "DELETE FROM index_meta WHERE key IN ('embedding_fingerprint', 'vec_dimensions')"
        ).run();
      }

      upsertMeta.run("state", "ready");
      upsertMeta.run("chapter_count", String(chapters.length));
      upsertMeta.run("source_version", String(sourceVersion));
      upsertMeta.run("content_version", "2");
      upsertMeta.run("updated_at", String(now));
      db.prepare("DELETE FROM index_meta WHERE key = 'error'").run();
    })();
    return this.getIndexStatus(mainDbName, bookId);
  }

  getOutline(mainDbName: string, bookId: number): EbookOutlineNode[] {
    if (!this.hasDatabase(mainDbName, bookId)) return [];
    const db = this.getDatabase(mainDbName, bookId);
    const rows = db
      .prepare(
        "SELECT chapter_index, chapter_title, href, char_count FROM chapters ORDER BY chapter_index ASC"
      )
      .all() as Array<{
      chapter_index: number;
      chapter_title: string;
      href: string;
      char_count: number;
    }>;
    return rows.map(row => ({
      index: row.chapter_index,
      title: row.chapter_title,
      href: row.href,
      depth: 0,
      charCount: row.char_count,
    }));
  }

  readChapters(
    mainDbName: string,
    bookId: number,
    startChapter: number,
    endChapter: number,
    charOffset = 0,
    maxChars = 8000
  ): EbookChapterContent[] {
    if (!this.hasDatabase(mainDbName, bookId)) return [];
    const db = this.getDatabase(mainDbName, bookId);
    const rows = db
      .prepare(
        `SELECT chapter_index, chapter_title, href, content, char_count
         FROM chapters
         WHERE chapter_index >= ? AND chapter_index <= ?
         ORDER BY chapter_index ASC`
      )
      .all(startChapter, endChapter) as Array<{
      chapter_index: number;
      chapter_title: string;
      href: string;
      content: string;
      char_count: number;
    }>;
    let remaining = Math.max(500, Math.min(20_000, maxChars));
    const results: EbookChapterContent[] = [];
    for (let i = 0; i < rows.length && remaining > 0; i += 1) {
      const row = rows[i];
      const offset = i === 0 ? Math.max(0, charOffset) : 0;
      const slice = row.content.slice(offset, offset + remaining);
      const truncated = offset + slice.length < row.content.length;
      results.push({
        chapterIndex: row.chapter_index,
        chapterTitle: row.chapter_title,
        href: row.href,
        content: slice,
        totalChars: row.char_count,
        charOffset: offset,
        truncated,
      });
      remaining -= slice.length;
    }
    return results;
  }

  search(mainDbName: string, bookId: number, query: string, limit = 6): EbookIndexSearchResult[] {
    return this.searchHybrid(mainDbName, bookId, query, { limit });
  }

  searchHybrid(
    mainDbName: string,
    bookId: number,
    query: string,
    options?: EbookHybridSearchOptions
  ): EbookIndexSearchResult[] {
    const clean = query.trim();
    const limit = Math.max(1, options?.limit ?? 6);
    if (!clean || !this.hasDatabase(mainDbName, bookId)) return [];
    const db = this.getDatabase(mainDbName, bookId);

    const chapterRows = db
      .prepare(
        "SELECT chapter_index, chapter_title, href, char_count FROM chapters ORDER BY chapter_index ASC"
      )
      .all() as Array<{
      chapter_index: number;
      chapter_title: string;
      href: string;
      char_count: number;
    }>;
    if (chapterRows.length === 0) return [];

    const totalChapters = chapterRows.length;
    const chapterMeta = new Map(chapterRows.map(row => [row.chapter_index, row]));
    const candidateLimit = Math.max(limit * 3, 12);

    interface FusedCandidate {
      key: string;
      chapterIndex: number;
      chapterTitle: string;
      href: string;
      charStart: number;
      snippet: string;
      score: number;
    }

    const candidates = new Map<string, FusedCandidate>();
    const lowerQuery = clean.toLowerCase();

    const addHit = (
      key: string,
      hit: Omit<FusedCandidate, "key" | "score">,
      rank: number,
      weight = 1
    ) => {
      const rrf = weight / (RRF_K + rank + 1);
      const exactBonus = hit.snippet.toLowerCase().includes(lowerQuery) ? 0.004 : 0;
      const existing = candidates.get(key);
      if (existing) {
        existing.score += rrf + exactBonus;
        if (
          !existing.snippet.toLowerCase().includes(lowerQuery) &&
          hit.snippet.toLowerCase().includes(lowerQuery)
        ) {
          existing.snippet = hit.snippet;
          existing.charStart = hit.charStart;
        }
      } else {
        candidates.set(key, {
          key,
          ...hit,
          score: rrf + exactBonus,
        });
      }
    };

    // 1. 分块 Jieba FTS5 检索（命中精准段落；老索引库无分块时回退 chapters_fts）
    const segmented = this.segmentText(clean);
    const ftsQuery = buildFtsMatchQuery(segmented);
    if (ftsQuery) {
      let chunkFtsHit = 0;
      try {
        const chunkRows = db
          .prepare(
            `SELECT chapter_index, chunk_index, chapter_title, href, char_start, content,
                    bm25(ebook_chunks_fts) AS rank
             FROM ebook_chunks_fts
             WHERE search_content MATCH ?
             ORDER BY rank ASC
             LIMIT ?`
          )
          .all(ftsQuery, candidateLimit) as Array<{
          chapter_index: number;
          chunk_index: number;
          chapter_title: string;
          href: string;
          char_start: number;
          content: string;
          rank: number;
        }>;
        chunkRows.forEach((row, idx) => {
          chunkFtsHit += 1;
          addHit(
            `${row.chapter_index}:${row.chunk_index}`,
            {
              chapterIndex: row.chapter_index,
              chapterTitle: row.chapter_title,
              href: row.href,
              charStart: row.char_start,
              snippet: clampSnippet(row.content, clean),
            },
            idx,
            1.0
          );
        });
      } catch {
        // 忽略语法异常，继续后续通道
      }

      if (chunkFtsHit === 0) {
        const fallbackTokens = clean
          .split(/\s+/)
          .map(t => t.replace(/["'*():^]/g, "").trim())
          .filter(Boolean);
        if (fallbackTokens.length > 0) {
          try {
            const expr = fallbackTokens.map(t => `"${t}"`).join(" AND ");
            const rows = db
              .prepare(
                `SELECT c.chapter_index, c.chapter_title, c.href,
                        snippet(chapters_fts, 1, '', '', '…', 24) AS snippet,
                        bm25(chapters_fts) AS rank
                 FROM chapters_fts
                 JOIN chapters c ON c.chapter_index = chapters_fts.rowid
                 WHERE chapters_fts MATCH ?
                 ORDER BY rank ASC
                 LIMIT ?`
              )
              .all(expr, candidateLimit) as Array<{
              chapter_index: number;
              chapter_title: string;
              href: string;
              snippet: string;
              rank: number;
            }>;
            rows.forEach((row, idx) => {
              addHit(
                `chapter:${row.chapter_index}`,
                {
                  chapterIndex: row.chapter_index,
                  chapterTitle: row.chapter_title,
                  href: row.href,
                  charStart: Math.floor((chapterMeta.get(row.chapter_index)?.char_count ?? 0) / 2),
                  snippet: row.snippet.replace(/\s+/g, " ").trim(),
                },
                idx,
                0.9
              );
            });
          } catch {
            // 退回向量与子串通道
          }
        }
      }
    }

    // 2. 语义向量检索（sqlite-vec cosine distance）
    if (options?.queryEmbedding?.length && this.vecEnabled.has(db)) {
      const hasVecTable = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ebook_chunks_vec'")
        .get();
      if (hasVecTable) {
        try {
          const maxDistance =
            typeof options.distance === "number" && Number.isFinite(options.distance)
              ? options.distance
              : DEFAULT_VEC_DISTANCE;
          const vecRows = db
            .prepare(
              `SELECT chapter_index, chunk_index, char_start, content, distance
               FROM ebook_chunks_vec
               WHERE distance < ? AND vec_embedding MATCH ? AND k = ?
               ORDER BY distance ASC`
            )
            .all(
              maxDistance,
              JSON.stringify(options.queryEmbedding),
              BigInt(candidateLimit)
            ) as Array<{
            chapter_index: number;
            chunk_index: number;
            char_start: number;
            content: string;
            distance: number;
          }>;
          vecRows.forEach((row, idx) => {
            const meta = chapterMeta.get(row.chapter_index);
            if (!meta) return;
            addHit(
              `${row.chapter_index}:${row.chunk_index}`,
              {
                chapterIndex: row.chapter_index,
                chapterTitle: meta.chapter_title,
                href: meta.href,
                charStart: row.char_start,
                snippet: clampSnippet(row.content, clean),
              },
              idx,
              1.05
            );
          });
        } catch (error) {
          log.warn(`[ebook-index] 向量检索失败，回退全文检索: bookId=${bookId}`, error);
        }
      }
    }

    // 3. 精确子串补漏（确保任意中英文短语、符号串都能稳定命中）
    if (candidates.size < limit) {
      const contentRows = db
        .prepare(
          "SELECT chapter_index, chapter_title, href, content FROM chapters ORDER BY chapter_index ASC"
        )
        .all() as Array<{
        chapter_index: number;
        chapter_title: string;
        href: string;
        content: string;
      }>;
      let substrRank = 0;
      for (const row of contentRows) {
        if (substrRank >= candidateLimit) break;
        const idx = row.content.toLowerCase().indexOf(lowerQuery);
        if (idx < 0) continue;
        const start = Math.max(0, idx - 80);
        const end = Math.min(row.content.length, idx + clean.length + 140);
        const snippet = `${start > 0 ? "…" : ""}${row.content.slice(start, end).replace(/\s+/g, " ").trim()}${end < row.content.length ? "…" : ""}`;
        addHit(
          `substr:${row.chapter_index}`,
          {
            chapterIndex: row.chapter_index,
            chapterTitle: row.chapter_title,
            href: row.href,
            charStart: idx,
            snippet,
          },
          substrRank,
          0.85
        );
        substrRank += 1;
      }
    }

    const sorted = Array.from(candidates.values()).sort((a, b) => b.score - a.score);
    const maxScore = sorted[0]?.score || 1;
    const perChapterCount = new Map<number, number>();
    const results: EbookIndexSearchResult[] = [];

    for (const item of sorted) {
      if (results.length >= limit) break;
      const chapterHits = perChapterCount.get(item.chapterIndex) ?? 0;
      // 同一长章最多取 2 条，避免单章垄断全部返回名额
      if (chapterHits >= 2 && sorted.length > limit) continue;
      perChapterCount.set(item.chapterIndex, chapterHits + 1);
      const meta = chapterMeta.get(item.chapterIndex);
      const chapterLen = Math.max(1, meta?.char_count ?? 1);
      const intra = Math.max(0.05, Math.min(0.95, item.charStart / chapterLen));
      results.push({
        bookId,
        chapterIndex: item.chapterIndex,
        chapterTitle: item.chapterTitle,
        href: item.href,
        progress: Number(((item.chapterIndex + intra) / totalChapters).toFixed(3)),
        snippet: item.snippet,
        score: Number(Math.max(0.1, Math.min(1, item.score / maxScore)).toFixed(4)),
      });
    }

    return results;
  }
}

export default new EbookIndexDBManager();
