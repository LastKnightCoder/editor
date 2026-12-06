/**
 * Vibe Learning 项目索引数据库管理器
 *
 * 每个 Vibe Learning 项目有独立的索引数据库
 * 命名规则：{mainDbName}-project-{projectId}.db
 * 例如：work-project-123.db
 */

import { ipcMain, BrowserWindow } from "electron";
import Database from "better-sqlite3";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { existsSync, unlinkSync, readFileSync } from "node:fs";
import log from "electron-log";
import PathUtil from "../utils/PathUtil";
import { loadSqliteVecExtension } from "../utils/sqlite-vec-loader";
import { Module } from "../types/module";
import { ensureIndexDbDir, getIndexDbDir, normalizeMainDbBase } from "./utils/index-db-storage";
import { resolveEmbeddingConfig } from "../utils/embedding-config";
import type { MarkdownOutlineResult } from "../utils/markdown-outline";

export const CURRENT_VL_INDEX_VERSION = 2;

export interface VLStoredResourceCard {
  resourceId: number;
  summary: string;
  keywords: string[];
  model: string;
  contentHash: string;
  updatedAt: number;
}

export interface VLIndexInvalidation {
  mainDbName: string;
  projectId?: number;
  resourceId?: number;
  contentHash?: string;
}

export const computeResourceContentHash = (content: string): string =>
  createHash("sha256").update(content).digest("hex");

class VibeLearningDBManager implements Module {
  name: string;
  private databases: Map<string, Database.Database> = new Map();
  private invalidationListeners = new Set<(scope: VLIndexInvalidation) => void>();
  private currentVecDimensions: number | null = null;

  constructor() {
    this.name = "vibe-learning-db";
  }

  async init() {
    // 从配置文件读取 embedding 维度
    this.loadDimensionsFromConfig();

    // 注册 IPC 处理器
    ipcMain.handle("vl-get-index-db", async (_event, mainDbName: string, projectId: number) => {
      // 不返回数据库对象，只确保连接
      this.getDatabase(mainDbName, projectId);
      return true;
    });

    ipcMain.handle("vl-close-index-db", async (_event, mainDbName: string, projectId: number) => {
      this.closeDatabase(mainDbName, projectId);
      return true;
    });

    ipcMain.handle("vl-delete-index-db", async (_event, mainDbName: string, projectId: number) => {
      this.deleteDatabase(mainDbName, projectId);
      return true;
    });

    log.info("[VibeLearningDBManager] Module initialized");
  }

  /**
   * 获取数据库键名
   */
  private getDatabaseKey(mainDbName: string, projectId: number): string {
    const dbNameWithoutExt = normalizeMainDbBase(mainDbName);
    return `${dbNameWithoutExt}-project-${projectId}`;
  }

  /**
   * 获取数据库文件路径
   */
  private getDatabasePath(mainDbName: string, projectId: number): string {
    const appDir = getIndexDbDir(mainDbName);
    const key = this.getDatabaseKey(mainDbName, projectId);
    return join(appDir, `${key}.db`);
  }
  /**
   * 获取项目索引数据库（自动创建）
   */
  getDatabase(mainDbName: string, projectId: number): Database.Database {
    return this.openDatabase(mainDbName, projectId, true);
  }

  getExistingDatabase(mainDbName: string, projectId: number): Database.Database | undefined {
    const existing = this.databases.get(this.getDatabaseKey(mainDbName, projectId));
    if (existing) return existing;
    if (!existsSync(this.getDatabasePath(mainDbName, projectId))) return undefined;
    return this.openDatabase(mainDbName, projectId, false);
  }

  onIndexInvalidated(listener: (scope: VLIndexInvalidation) => void): () => void {
    this.invalidationListeners.add(listener);
    return () => this.invalidationListeners.delete(listener);
  }

  private invalidate(scope: VLIndexInvalidation): void {
    for (const listener of this.invalidationListeners) listener(scope);
  }

  invalidateResourceCard(
    mainDbName: string,
    projectId: number,
    resourceId: number,
    contentHash?: string
  ): void {
    const db = this.getExistingDatabase(mainDbName, projectId);
    const current = this.getResourceOutlines(mainDbName, projectId, [resourceId]).get(resourceId);
    if (contentHash && current?.outline?.contentHash === contentHash) return;
    this.invalidate({ mainDbName, projectId, resourceId });
    if (!db) return;
    db.transaction(() => {
      db.prepare("DELETE FROM vl_resource_card WHERE resource_id = ?").run(resourceId);
      db.prepare(
        "UPDATE vl_resource_outline SET outline_json = json_remove(outline_json, '$.contentHash') WHERE resource_id = ? AND json_valid(outline_json)"
      ).run(resourceId);
    })();
  }

  private openDatabase(mainDbName: string, projectId: number, create: boolean): Database.Database {
    if (create) ensureIndexDbDir(mainDbName);

    const key = this.getDatabaseKey(mainDbName, projectId);

    const existing = this.databases.get(key);
    if (existing) {
      return existing;
    }

    const dbPath = this.getDatabasePath(mainDbName, projectId);
    log.info(`[VibeLearningDBManager] Opening database: ${dbPath}`);

    const db = new Database(dbPath, { fileMustExist: !create });
    try {
      loadSqliteVecExtension(db);
      db.pragma("journal_mode = WAL");
      this.initTables(db);
    } catch (error) {
      db.close();
      throw error;
    }

    this.databases.set(key, db);
    return db;
  }

  /**
   * 初始化表结构（FTS 和 Vec）
   */
  private initTables(db: Database.Database, dimensions?: number) {
    // FTS 全文搜索表
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS vl_content_fts USING fts5(
        resource_id,
        chunk_index,
        content,
        tokenize='porter unicode61'
      )
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS vl_chunk_metadata (
        resource_id INTEGER NOT NULL,
        chunk_index INTEGER NOT NULL,
        search_content TEXT NOT NULL,
        display_content TEXT NOT NULL,
        chunk_start_line INTEGER,
        chunk_end_line INTEGER,
        start_offset INTEGER,
        end_offset INTEGER,
        char_count INTEGER,
        heading_path TEXT,
        PRIMARY KEY (resource_id, chunk_index)
      )
    `);

    const metadataColumns = db.prepare("PRAGMA table_info(vl_chunk_metadata)").all() as Array<{
      name: string;
    }>;
    if (!metadataColumns.some(col => col.name === "heading_path")) {
      db.exec("ALTER TABLE vl_chunk_metadata ADD COLUMN heading_path TEXT");
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS vl_resource_outline (
        resource_id INTEGER PRIMARY KEY,
        total_lines INTEGER NOT NULL,
        total_chars INTEGER NOT NULL,
        outline_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS vl_resource_card (
        resource_id INTEGER PRIMARY KEY,
        summary TEXT NOT NULL,
        keywords_json TEXT NOT NULL,
        model TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS vl_resource_index_meta (
        resource_id INTEGER PRIMARY KEY,
        index_version INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);

    // 已持久化且与大纲对应的章节路径，能够证明存量索引已采用标题感知分块。
    db.prepare(`
      INSERT OR IGNORE INTO vl_resource_index_meta (resource_id, index_version, updated_at)
      SELECT c.resource_id, ?, MAX(o.updated_at)
      FROM vl_chunk_metadata c JOIN vl_resource_outline o USING (resource_id)
      WHERE c.heading_path IS NOT NULL AND trim(c.heading_path) <> ''
        AND EXISTS (
          SELECT 1 FROM json_each(
            CASE WHEN json_valid(o.outline_json) THEN o.outline_json ELSE '{}' END,
            '$.sections'
          ) section
          WHERE CASE WHEN section.type = 'object'
            THEN json_extract(section.value, '$.headingPath') END = c.heading_path
        )
      GROUP BY c.resource_id
    `).run(CURRENT_VL_INDEX_VERSION);

    // 获取 vec_version 来确认 sqlite-vec 已加载
    const { vec_version } = db.prepare("SELECT vec_version() as vec_version").get() as {
      vec_version: string;
    };
    log.info(`[VibeLearningDBManager] sqlite-vec version: ${vec_version}`);

    // 初始化向量表
    this.initVecTable(db, dimensions);

    log.info("[VibeLearningDBManager] Tables initialized");
  }

  /**
   * 初始化向量索引表（支持动态维度）
   */
  private initVecTable(db: Database.Database, dimensions?: number) {
    const table = db
      .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='vl_vec_documents'")
      .get() as { sql: string } | undefined;
    const matched = table?.sql.match(/\bvec_embedding\s+FLOAT\s*\[\s*(\d+)\s*\]/i);
    const currentDimensions = matched ? Number(matched[1]) : null;
    const vecDimensions = dimensions ?? this.currentVecDimensions ?? currentDimensions ?? 1024;
    if (currentDimensions === vecDimensions) return;

    this.replaceVecTable(db, vecDimensions);
    if (table) {
      log.warn(
        `[VibeLearningDBManager] Rebuilt vec table after dimension mismatch: db=${db.name}, old=${currentDimensions ?? "unknown"}, new=${vecDimensions}`
      );
    } else {
      log.info(`[VibeLearningDBManager] Created vec table with ${vecDimensions} dimensions`);
    }
  }

  private replaceVecTable(db: Database.Database, dimensions: number): void {
    db.transaction(() => {
      db.exec("DROP TABLE IF EXISTS vl_vec_documents");
      db.exec(`
        CREATE VIRTUAL TABLE vl_vec_documents USING vec0(
          resource_id INTEGER,
          chunk_index INTEGER,
          content TEXT,
          vec_embedding FLOAT[${dimensions}] distance_metric=cosine
        )
      `);
    })();
  }

  /**
   * 重建向量索引表（维度变化时调用）
   */
  reinitVecTable(mainDbName: string, projectId: number, dimensions: number): boolean {
    try {
      const db = this.getDatabase(mainDbName, projectId);
      this.replaceVecTable(db, dimensions);

      log.info(
        `[VibeLearningDBManager] Reinit vec table for project ${projectId} with ${dimensions} dimensions`
      );
      return true;
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error reinit vec table: ${error}`);
      return false;
    }
  }

  /**
   * 更新当前向量维度配置
   */
  setVecDimensions(dimensions: number): void {
    this.currentVecDimensions = dimensions;
    log.info(`[VibeLearningDBManager] Set vec dimensions to ${dimensions}`);
  }

  /**
   * 从配置文件读取 embedding 维度
   */
  private loadDimensionsFromConfig(): void {
    this.currentVecDimensions = null;
    try {
      const settingPath = join(PathUtil.getAppDir(), "setting.json");
      if (!existsSync(settingPath)) {
        log.info("[VibeLearningDBManager] No setting.json found, no configured dimensions");
        return;
      }

      const settingContent = readFileSync(settingPath, "utf-8");
      const setting = JSON.parse(settingContent);
      const dimensions = resolveEmbeddingConfig(setting)?.dimensions;

      if (dimensions && dimensions > 0) {
        this.currentVecDimensions = dimensions;
        log.info(
          `[VibeLearningDBManager] Loaded dimensions from config: ${this.currentVecDimensions}`
        );
      }
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error loading dimensions from config: ${error}`);
    }
  }

  /**
   * 获取当前向量维度
   */
  getVecDimensions(): number {
    return this.currentVecDimensions ?? 1024;
  }

  /**
   * 关闭项目索引数据库
   */
  closeDatabase(mainDbName: string, projectId: number): void {
    this.invalidate({ mainDbName, projectId });
    const key = this.getDatabaseKey(mainDbName, projectId);

    const db = this.databases.get(key);
    if (db) {
      try {
        db.close();
        log.info(`[VibeLearningDBManager] Closed database: ${key}`);
      } catch (error) {
        log.error(`[VibeLearningDBManager] Error closing database: ${error}`);
      }
      this.databases.delete(key);
    }
  }

  /**
   * 关闭某主数据库下所有项目索引数据库
   */
  closeAllForMainDB(mainDbName: string): void {
    this.invalidate({ mainDbName });
    const prefix = mainDbName.replace(/\.db$/, "") + "-project-";

    for (const [key, db] of this.databases.entries()) {
      if (key.startsWith(prefix)) {
        try {
          db.close();
          log.info(`[VibeLearningDBManager] Closed database: ${key}`);
        } catch (error) {
          log.error(`[VibeLearningDBManager] Error closing database: ${error}`);
        }
        this.databases.delete(key);
      }
    }
  }

  /**
   * 删除项目索引数据库（项目删除时调用）
   */
  deleteDatabase(mainDbName: string, projectId: number): void {
    // 先关闭连接
    this.closeDatabase(mainDbName, projectId);

    const dbPaths = [this.getDatabasePath(mainDbName, projectId)];

    for (const dbPath of dbPaths) {
      try {
        if (existsSync(dbPath)) {
          unlinkSync(dbPath);
          log.info(`[VibeLearningDBManager] Deleted database file: ${dbPath}`);
        }
        if (existsSync(dbPath + "-wal")) {
          unlinkSync(dbPath + "-wal");
        }
        if (existsSync(dbPath + "-shm")) {
          unlinkSync(dbPath + "-shm");
        }
      } catch (error) {
        log.error(`[VibeLearningDBManager] Error deleting database: path=${dbPath}, ${error}`);
      }
    }
  }

  /**
   * 检查资源 FTS 索引是否存在
   */
  checkIndexExists(mainDbName: string, projectId: number, resourceId: number): boolean {
    try {
      const db = this.getDatabase(mainDbName, projectId);

      // 检查 FTS 表中是否有记录
      const ftsStmt = db.prepare(
        "SELECT COUNT(*) as count FROM vl_content_fts WHERE resource_id = ?"
      );
      const ftsResult = ftsStmt.get(String(resourceId)) as { count: number };

      return ftsResult.count > 0;
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error checking index: ${error}`);
      return false;
    }
  }

  /**
   * 检查资源向量索引是否存在
   */
  checkVecIndexExists(
    mainDbName: string,
    projectId: number,
    resourceId: number,
    dimensions?: number
  ): boolean {
    try {
      const db = this.getDatabase(mainDbName, projectId);
      if (dimensions !== undefined) this.initVecTable(db, dimensions);

      // 检查向量表是否存在
      const tableExists = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='vl_vec_documents'")
        .get();

      if (!tableExists) {
        return false;
      }

      // 检查 Vec 表中是否有记录
      // 使用 BigInt 确保 sqlite-vec 接收到真正的整数类型
      const vecStmt = db.prepare(
        "SELECT COUNT(*) as count FROM vl_vec_documents WHERE resource_id = ?"
      );
      const vecResult = vecStmt.get(BigInt(Math.floor(resourceId))) as {
        count: number;
      };

      return vecResult.count > 0;
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error checking vec index: ${error}`);
      return false;
    }
  }

  /**
   * 读取持久化块与原编号，补向量和引用补读不重新切分原文。
   */
  getIndexedChunks(mainDbName: string, projectId: number, resourceId: number) {
    const db = this.getDatabase(mainDbName, projectId);
    const rows = db
      .prepare(`
      SELECT CAST(f.chunk_index AS INTEGER) AS chunk_index,
        f.content AS search_content, m.display_content, m.heading_path,
        m.chunk_start_line, m.chunk_end_line, m.start_offset, m.end_offset
      FROM vl_content_fts f
      LEFT JOIN vl_chunk_metadata m
        ON m.resource_id = CAST(f.resource_id AS INTEGER)
        AND m.chunk_index = CAST(f.chunk_index AS INTEGER)
      WHERE f.resource_id = ? ORDER BY CAST(f.chunk_index AS INTEGER)
    `)
      .all(String(resourceId)) as Array<{
      chunk_index: number;
      search_content: string;
      display_content: string | null;
      heading_path: string | null;
      chunk_start_line: number | null;
      chunk_end_line: number | null;
      start_offset: number | null;
      end_offset: number | null;
    }>;
    return rows.map(row => ({
      chunkIndex: row.chunk_index,
      text: row.display_content ?? row.search_content,
      headingPath: row.heading_path ?? undefined,
      startLine: row.chunk_start_line ?? undefined,
      endLine: row.chunk_end_line ?? undefined,
      startOffset: row.start_offset ?? undefined,
      endOffset: row.end_offset ?? undefined,
    }));
  }

  addEmbeddingsOnly(
    mainDbName: string,
    projectId: number,
    resourceId: number,
    chunks: Array<{ chunkIndex: number; text: string; embedding: number[] }>
  ): boolean {
    try {
      const db = this.getDatabase(mainDbName, projectId);

      // 确保 resourceId 是整数（避免 FLOAT 类型错误）
      const intResourceId = Math.floor(resourceId);
      // 使用 BigInt 确保 sqlite-vec 接收到真正的整数类型
      const bigIntResourceId = BigInt(intResourceId);

      db.transaction(() => {
        db.prepare("DELETE FROM vl_vec_documents WHERE resource_id = ?").run(bigIntResourceId);
        const vecStmt = db.prepare(`
        INSERT INTO vl_vec_documents (resource_id, chunk_index, content, vec_embedding)
        VALUES (?, ?, ?, vec_f32(?))
      `);

        for (const chunk of chunks) {
          if (chunk.embedding && chunk.embedding.length > 0) {
            vecStmt.run(
              bigIntResourceId,
              BigInt(chunk.chunkIndex),
              chunk.text,
              JSON.stringify(chunk.embedding)
            );
          }
        }
      })();

      log.info(
        `[VibeLearningDBManager] Added embeddings for resource ${intResourceId}: ${chunks.length} chunks`
      );
      return true;
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error adding embeddings: ${error}`);
      return false;
    }
  }

  /**
   * 为资源创建索引
   * 使用事务确保原子性：先删除旧索引再插入新索引，如果失败则回滚保持旧索引不变
   */
  createIndex(
    mainDbName: string,
    projectId: number,
    resourceId: number,
    content: string,
    chunks: Array<{
      text: string;
      embedding?: number[] | undefined;
      displayText?: string;
      searchText?: string;
      chunkStartLine?: number;
      chunkEndLine?: number;
      startOffset?: number;
      endOffset?: number;
      charCount?: number;
      headingPath?: string;
    }>,
    chunkIndexOffset?: number,
    outline?: MarkdownOutlineResult
  ): boolean {
    try {
      const db = this.getDatabase(mainDbName, projectId);

      // 先验证数据有效性
      if (!chunks || chunks.length === 0) {
        log.error(
          `[VibeLearningDBManager] createIndex: chunks is empty for resource ${resourceId}`
        );
        return false;
      }

      const bigIntResourceId = BigInt(resourceId);
      const offset = chunkIndexOffset || 0;
      const contentHash = computeResourceContentHash(content);

      // 使用事务确保原子性：删除旧索引和插入新索引要么全部成功，要么全部失败
      const transaction = db.transaction(() => {
        // 只在 offset=0 时删除旧索引（普通整文索引入口）
        if (offset === 0) {
          // 1. 删除旧 FTS 索引
          db.prepare("DELETE FROM vl_content_fts WHERE resource_id = ?").run(String(resourceId));

          // 2. 删除旧向量索引
          db.prepare("DELETE FROM vl_vec_documents WHERE resource_id = ?").run(bigIntResourceId);

          db.prepare("DELETE FROM vl_chunk_metadata WHERE resource_id = ?").run(resourceId);
          db.prepare("DELETE FROM vl_resource_outline WHERE resource_id = ?").run(resourceId);
        }

        // 3. 准备插入语句
        const ftsStmt = db.prepare(`
          INSERT INTO vl_content_fts (resource_id, chunk_index, content)
          VALUES (?, ?, ?)
        `);

        const vecStmt = db.prepare(`
          INSERT INTO vl_vec_documents (resource_id, chunk_index, content, vec_embedding)
          VALUES (?, ?, ?, vec_f32(?))
        `);
        const metadataStmt = db.prepare(`
          INSERT INTO vl_chunk_metadata (
            resource_id,
            chunk_index,
            search_content,
            display_content,
            chunk_start_line,
            chunk_end_line,
            start_offset,
            end_offset,
            char_count,
            heading_path
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        // 4. 插入新索引
        for (let i = 0; i < chunks.length; i++) {
          const chunk = chunks[i];
          const chunkIndex = offset + i;
          const searchContent = chunk.searchText || chunk.text;
          const displayContent = chunk.displayText || chunk.text;
          ftsStmt.run(String(resourceId), chunkIndex, searchContent);
          metadataStmt.run(
            resourceId,
            chunkIndex,
            searchContent,
            displayContent,
            chunk.chunkStartLine ?? null,
            chunk.chunkEndLine ?? null,
            chunk.startOffset ?? null,
            chunk.endOffset ?? null,
            chunk.charCount ?? null,
            chunk.headingPath ?? null
          );

          if (chunk.embedding && chunk.embedding.length > 0) {
            vecStmt.run(
              bigIntResourceId,
              BigInt(chunkIndex),
              searchContent,
              JSON.stringify(chunk.embedding)
            );
          }
        }

        if (offset === 0) {
          db.prepare(
            `INSERT OR REPLACE INTO vl_resource_index_meta
              (resource_id, index_version, updated_at)
             VALUES (?, ?, ?)`
          ).run(resourceId, CURRENT_VL_INDEX_VERSION, Date.now());
        }

        if (offset === 0 && outline) {
          db.prepare(
            `INSERT OR REPLACE INTO vl_resource_outline
              (resource_id, total_lines, total_chars, outline_json, updated_at)
             VALUES (?, ?, ?, ?, ?)`
          ).run(
            resourceId,
            outline.totalLines,
            outline.totalChars,
            JSON.stringify({ ...outline, contentHash }),
            Date.now()
          );
        }
      });

      // 执行事务
      transaction();
      if (offset === 0) {
        this.invalidate({
          mainDbName,
          projectId,
          resourceId,
          contentHash,
        });
      }

      log.info(
        `[VibeLearningDBManager] Created index for resource ${resourceId}: ${chunks.length} chunks`
      );
      return true;
    } catch (error) {
      // 事务失败自动回滚，旧索引保持不变
      log.error(`[VibeLearningDBManager] Error creating index: ${error}`);
      return false;
    }
  }

  /**
   * 删除资源索引
   */
  removeIndex(mainDbName: string, projectId: number, resourceId: number): boolean {
    this.invalidate({ mainDbName, projectId, resourceId });
    try {
      const db = this.getExistingDatabase(mainDbName, projectId);
      if (!db) return true;

      // 确保 resourceId 是整数
      const intResourceId = Math.floor(resourceId);
      // 使用 BigInt 确保 sqlite-vec 接收到真正的整数类型
      const bigIntResourceId = BigInt(intResourceId);

      db.prepare("DELETE FROM vl_content_fts WHERE resource_id = ?").run(String(intResourceId));
      db.prepare("DELETE FROM vl_chunk_metadata WHERE resource_id = ?").run(intResourceId);
      db.prepare("DELETE FROM vl_vec_documents WHERE resource_id = ?").run(bigIntResourceId);
      db.prepare("DELETE FROM vl_resource_outline WHERE resource_id = ?").run(intResourceId);
      db.prepare("DELETE FROM vl_resource_card WHERE resource_id = ?").run(intResourceId);
      db.prepare("DELETE FROM vl_resource_index_meta WHERE resource_id = ?").run(intResourceId);

      log.info(`[VibeLearningDBManager] Removed index for resource ${intResourceId}`);
      return true;
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error removing index: ${error}`);
      return false;
    }
  }

  /**
   * 全文搜索
   */
  searchFTS(
    mainDbName: string,
    projectId: number,
    query: string,
    limit = 10,
    resourceIds?: number[]
  ): Array<{
    resourceId: number;
    chunkIndex: number;
    content: string;
    rank?: number;
  }> {
    try {
      if (resourceIds && resourceIds.length === 0) {
        return [];
      }
      const db = this.getDatabase(mainDbName, projectId);

      const scopedIds = resourceIds
        ? Array.from(new Set(resourceIds.filter(id => Number.isInteger(id) && id > 0)))
        : null;
      if (scopedIds && scopedIds.length === 0) {
        return [];
      }

      const whereResource = scopedIds
        ? ` AND resource_id IN (${scopedIds.map(() => "?").join(", ")})`
        : "";
      const stmt = db.prepare(`
        SELECT resource_id, chunk_index, content, rank
        FROM vl_content_fts
        WHERE vl_content_fts MATCH ?${whereResource}
        ORDER BY rank
        LIMIT ?
      `);

      const results = (
        scopedIds ? stmt.all(query, ...scopedIds.map(String), limit) : stmt.all(query, limit)
      ) as Array<{
        resource_id: string;
        chunk_index: number;
        content: string;
        rank?: number;
      }>;

      return results.map(r => ({
        resourceId: parseInt(r.resource_id, 10),
        chunkIndex: r.chunk_index,
        content: r.content,
        rank: r.rank,
      }));
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error in FTS search: ${error}`);
      return [];
    }
  }

  upsertResourceOutline(
    mainDbName: string,
    projectId: number,
    resourceId: number,
    outline: MarkdownOutlineResult,
    expectedSerialized: string | null
  ): boolean {
    try {
      const db = this.getDatabase(mainDbName, projectId);
      const values = [outline.totalLines, outline.totalChars, JSON.stringify(outline), Date.now()];
      const statement = db.prepare(
        expectedSerialized === null
          ? `INSERT INTO vl_resource_outline
             (resource_id, total_lines, total_chars, outline_json, updated_at)
           VALUES (?, ?, ?, ?, ?) ON CONFLICT(resource_id) DO NOTHING`
          : `UPDATE vl_resource_outline SET
             total_lines = ?, total_chars = ?, outline_json = ?, updated_at = ?
           WHERE resource_id = ? AND outline_json = ?`
      );
      const result =
        expectedSerialized === null
          ? statement.run(Math.floor(resourceId), ...values)
          : statement.run(...values, Math.floor(resourceId), expectedSerialized);
      if (result.changes > 0)
        this.invalidate({ mainDbName, projectId, resourceId, contentHash: outline.contentHash });
      return result.changes > 0;
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error upserting resource outline: ${error}`);
      return false;
    }
  }

  getResourceOutlines(
    mainDbName: string,
    projectId: number,
    resourceIds?: number[]
  ): Map<number, { outline: MarkdownOutlineResult | null; serialized: string }> {
    const map = new Map<number, { outline: MarkdownOutlineResult | null; serialized: string }>();
    try {
      if (resourceIds && resourceIds.length === 0) return map;
      const db = this.getExistingDatabase(mainDbName, projectId);
      if (!db) return map;
      const scopedIds = resourceIds
        ? Array.from(new Set(resourceIds.filter(id => Number.isInteger(id) && id > 0)))
        : null;
      if (scopedIds && scopedIds.length === 0) return map;

      const rows = (
        scopedIds
          ? db
              .prepare(
                `SELECT resource_id, outline_json FROM vl_resource_outline WHERE resource_id IN (${scopedIds
                  .map(() => "?")
                  .join(", ")})`
              )
              .all(...scopedIds)
          : db.prepare("SELECT resource_id, outline_json FROM vl_resource_outline").all()
      ) as Array<{ resource_id: number; outline_json: string }>;

      for (const row of rows) {
        try {
          const parsed = JSON.parse(row.outline_json) as MarkdownOutlineResult;
          if (parsed && Array.isArray(parsed.sections)) {
            map.set(row.resource_id, { outline: parsed, serialized: row.outline_json });
          } else {
            map.set(row.resource_id, { outline: null, serialized: row.outline_json });
          }
        } catch {
          map.set(row.resource_id, { outline: null, serialized: row.outline_json });
          log.warn(`[VibeLearningDBManager] Invalid outline cache for resource ${row.resource_id}`);
        }
      }
      return map;
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error getting resource outlines: ${error}`);
      return map;
    }
  }

  upsertResourceCard(
    mainDbName: string,
    projectId: number,
    resourceId: number,
    card: Omit<VLStoredResourceCard, "resourceId" | "updatedAt"> & { updatedAt?: number }
  ): boolean {
    try {
      if (!Number.isSafeInteger(resourceId) || resourceId <= 0) return false;
      const db = this.getExistingDatabase(mainDbName, projectId);
      if (!db) return false;
      return (
        db
          .prepare(
            `INSERT OR REPLACE INTO vl_resource_card
          (resource_id, summary, keywords_json, model, content_hash, updated_at)
         SELECT ?, ?, ?, ?, ?, ? FROM vl_resource_outline
         WHERE resource_id = ? AND json_valid(outline_json)
           AND json_extract(outline_json, '$.contentHash') = ?`
          )
          .run(
            resourceId,
            card.summary,
            JSON.stringify(card.keywords),
            card.model,
            card.contentHash,
            card.updatedAt ?? Date.now(),
            resourceId,
            card.contentHash
          ).changes > 0
      );
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error upserting resource card: ${error}`);
      return false;
    }
  }

  getResourceIndexVersions(
    mainDbName: string,
    projectId: number,
    resourceIds?: number[]
  ): Map<number, number> {
    const map = new Map<number, number>();
    try {
      if (resourceIds && resourceIds.length === 0) return map;
      const scopedIds = resourceIds
        ? Array.from(new Set(resourceIds.filter(id => Number.isSafeInteger(id) && id > 0)))
        : null;
      if (scopedIds && scopedIds.length === 0) return map;
      const db = this.getExistingDatabase(mainDbName, projectId);
      if (!db) return map;

      const rows = (
        scopedIds
          ? db
              .prepare(
                `SELECT resource_id, index_version
                 FROM vl_resource_index_meta
                 WHERE resource_id IN (${scopedIds.map(() => "?").join(", ")})`
              )
              .all(...scopedIds)
          : db.prepare("SELECT resource_id, index_version FROM vl_resource_index_meta").all()
      ) as Array<{ resource_id: number; index_version: number }>;

      for (const row of rows) {
        map.set(row.resource_id, row.index_version);
      }
      return map;
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error getting resource index versions: ${error}`);
      return map;
    }
  }

  getResourceCards(
    mainDbName: string,
    projectId: number,
    resourceIds?: number[]
  ): Map<number, VLStoredResourceCard> {
    const map = new Map<number, VLStoredResourceCard>();
    try {
      if (resourceIds && resourceIds.length === 0) return map;
      const scopedIds = resourceIds
        ? Array.from(new Set(resourceIds.filter(id => Number.isSafeInteger(id) && id > 0)))
        : null;
      if (scopedIds && scopedIds.length === 0) return map;
      const db = this.getExistingDatabase(mainDbName, projectId);
      if (!db) return map;

      const rows = (
        scopedIds
          ? db
              .prepare(
                `SELECT c.* FROM vl_resource_card c JOIN vl_resource_outline o USING (resource_id)
                 WHERE json_valid(o.outline_json)
                   AND c.content_hash = json_extract(o.outline_json, '$.contentHash')
                   AND resource_id IN (${scopedIds.map(() => "?").join(", ")})`
              )
              .all(...scopedIds)
          : db
              .prepare(
                `SELECT c.* FROM vl_resource_card c JOIN vl_resource_outline o USING (resource_id)
                 WHERE json_valid(o.outline_json)
                   AND c.content_hash = json_extract(o.outline_json, '$.contentHash')`
              )
              .all()
      ) as Array<{
        resource_id: number;
        summary: string;
        keywords_json: string;
        model: string;
        content_hash: string;
        updated_at: number;
      }>;

      for (const row of rows) {
        let keywords: string[] = [];
        try {
          const parsed = JSON.parse(row.keywords_json);
          if (Array.isArray(parsed)) {
            keywords = parsed.filter((item): item is string => typeof item === "string");
          }
        } catch {
          keywords = [];
        }
        map.set(row.resource_id, {
          resourceId: row.resource_id,
          summary: row.summary,
          keywords,
          model: row.model,
          contentHash: row.content_hash,
          updatedAt: row.updated_at,
        });
      }
      return map;
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error getting resource cards: ${error}`);
      throw error;
    }
  }

  getChunkMetadata(
    mainDbName: string,
    projectId: number,
    resourceId: number,
    chunkIndex: number
  ): {
    searchContent: string;
    displayContent: string;
    chunkStartLine?: number;
    chunkEndLine?: number;
    startOffset?: number;
    endOffset?: number;
    charCount?: number;
    headingPath?: string;
  } | null {
    try {
      const db = this.getDatabase(mainDbName, projectId);
      const row = this.getChunkMetadataRow(db, resourceId, chunkIndex);

      if (!row) {
        return null;
      }

      return {
        searchContent: row.search_content,
        displayContent: row.display_content,
        chunkStartLine: row.chunk_start_line ?? undefined,
        chunkEndLine: row.chunk_end_line ?? undefined,
        startOffset: row.start_offset ?? undefined,
        endOffset: row.end_offset ?? undefined,
        charCount: row.char_count ?? undefined,
        headingPath: row.heading_path ?? undefined,
      };
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error getting chunk metadata: ${error}`);
      return null;
    }
  }
  private getChunkMetadataRow(
    db: Database.Database,
    resourceId: number,
    chunkIndex: number
  ):
    | {
        search_content: string;
        display_content: string;
        chunk_start_line?: number | null;
        chunk_end_line?: number | null;
        start_offset?: number | null;
        end_offset?: number | null;
        char_count?: number | null;
        heading_path?: string | null;
      }
    | undefined {
    return db
      .prepare(
        `SELECT search_content, display_content, chunk_start_line, chunk_end_line, start_offset, end_offset, char_count, heading_path
         FROM vl_chunk_metadata
         WHERE resource_id = ? AND chunk_index = ?`
      )
      .get(resourceId, chunkIndex) as
      | {
          search_content: string;
          display_content: string;
          chunk_start_line: number | null;
          chunk_end_line: number | null;
          start_offset: number | null;
          end_offset: number | null;
          char_count: number | null;
          heading_path: string | null;
        }
      | undefined;
  }
  /**
   * 向量搜索
   */
  searchVec(
    mainDbName: string,
    projectId: number,
    queryEmbedding: number[],
    limit = 10,
    maxDistance = 0.6,
    resourceIds?: number[]
  ): Array<{
    resourceId: number;
    chunkIndex: number;
    content: string;
    distance: number;
  }> {
    try {
      const allowedSet = resourceIds
        ? new Set(resourceIds.filter(id => Number.isInteger(id) && id > 0))
        : null;
      if (allowedSet && allowedSet.size === 0) {
        return [];
      }

      const db = this.getDatabase(mainDbName, projectId);

      // sqlite-vec 虚拟表 KNN 查询不支持普通 IN 预过滤，按范围过滤时先放大 k，命中不足再逐级扩窗至全表
      const stmt = db.prepare(`
        SELECT resource_id, chunk_index, content, distance
        FROM vl_vec_documents
        WHERE distance < ? AND vec_embedding MATCH ? AND k = ?
        ORDER BY distance
      `);
      const serializedEmbedding = JSON.stringify(queryEmbedding);
      const runKnn = (k: number) =>
        stmt.all(maxDistance, serializedEmbedding, BigInt(k)) as Array<{
          resource_id: number;
          chunk_index: number;
          content: string;
          distance: number;
        }>;

      let fetchLimit = allowedSet ? Math.min(Math.max(limit * 5, 50), 400) : limit;
      let results = runKnn(fetchLimit);
      let filtered = allowedSet
        ? results.filter(r => allowedSet.has(r.resource_id)).slice(0, limit)
        : results;

      if (allowedSet && filtered.length < limit && results.length === fetchLimit) {
        const totalRows = (
          db.prepare("SELECT COUNT(*) as count FROM vl_vec_documents").get() as { count: number }
        ).count;
        while (filtered.length < limit && results.length === fetchLimit && fetchLimit < totalRows) {
          fetchLimit = Math.min(totalRows, fetchLimit * 4);
          results = runKnn(fetchLimit);
          filtered = results.filter(r => allowedSet.has(r.resource_id)).slice(0, limit);
        }
      }

      return filtered.map(r => ({
        resourceId: r.resource_id,
        chunkIndex: r.chunk_index,
        content: r.content,
        distance: r.distance,
      }));
    } catch (error) {
      log.error(`[VibeLearningDBManager] Error in Vec search: ${error}`);
      return [];
    }
  }

  /**
   * 通知所有窗口数据库状态变更
   */
  notifyStatusChange(resourceId: number, status: string, error?: string): void {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send("vibe-learning-status-change", {
          resourceId,
          status,
          error,
        });
      }
    });
  }
}

const vibeLearningDBManager = new VibeLearningDBManager();
export default vibeLearningDBManager;
