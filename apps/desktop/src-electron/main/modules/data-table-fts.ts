/**
 * 数据表行级全文索引与检索（data_table_rows_fts）：
 * - 统一以「存在有效且可打开的归属宿主」作为入库与检索单一事实源（独立未归档数据库 > 含未归档项目的表格 > 可打开的文档内嵌表；跳过查询表与 ref_count <= 0）；
 * - 索引主列标题（title）、非主列可读文本（cells，展开选项名 / 关联行标题 / 关联内容标题）与行内正文（body），并补齐单汉字词元保持 FTS 与降级路径召回一致；
 * - 记录表更新时间、行正文最大更新时间与外部关联依赖签名（deps_signature），增量对账异步分批让出事件循环；索引未完整就绪时自动补扫未入库表。
 */

import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import {
  isDerivedFieldType,
  primaryColumnOf,
  tableRowTitles,
  type ColumnDef,
  type RowData,
} from "@tau/database/model";
import { clampText } from "@tau/shared/rich-text-text";
import { contentBlockLines } from "@/entity/text-digest";
import {
  CONTENT_LINK_TYPE,
  collectContentLinkRefs,
  contentLinkKey,
  normalizeContentLinkItems,
} from "@/features/shared/database/plugins/ContentLinkPlugin/model";
import type { ResolvedContentLink } from "@/features/shared/database/plugins/ContentLinkPlugin/types";
import type { DatabaseRowOwner, DatabaseRowSearchResult } from "@/types/search";
import { reportStoredJsonFailure } from "../utils/stored-json";
import { yieldEvery, yieldToEventLoop } from "../utils/event-loop-yield";
import EntitySearchTable from "./tables/entity-search";
import { locateEmbeddedDataTableContentIds } from "./tables/data-table-owners";
import { dataFieldModels } from "./tables/field-models";
import FTSTable from "./tables/fts";

interface RawDataTable {
  id: number;
  update_time: number;
  columns: string | null;
  rows: string | null;
  ref_count: number;
}

interface ParsedTable {
  id: number;
  updateTime: number;
  columns: ColumnDef[];
  rows: RowData[];
}

interface IndexedRowContent {
  rowId: string;
  title: string;
  cells: string;
  body: string;
  bodyText: string;
  cellEntries: Array<{ columnTitle: string; text: string }>;
  rowUpdateTime: number;
}

interface SegmentedRowDoc {
  rowId: string;
  titleSeg: string;
  cellsSeg: string;
  bodySeg: string;
}

interface ResolvedOwner {
  title: string;
  owner: DatabaseRowOwner;
}

const MODEL_BY_TYPE = new Map(dataFieldModels.map(m => [m.type, m]));
const RECONCILE_YIELD_EVERY = 10;
const ROW_YIELD_BATCH = 200;
const CONTENT_BATCH = 180;
const SQL_IN_BATCH = 500;
const FTS_MAX_SCAN = 2000;
const DATA_TABLE_FTS_STATE_KEY = "data_table_fts_state";
const DATA_TABLE_FTS_VERSION_KEY = "data_table_fts_version";
const DATA_TABLE_FTS_VERSION = "2";
const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/u;

/** 按固定批次执行 IN (...) 查询，避免触及 SQLite 绑定变量上限 */
function queryByIds<T>(ids: readonly number[], runBatch: (batch: number[]) => T[]): T[] {
  const unique = [...new Set(ids.filter(id => Number.isSafeInteger(id) && id > 0))];
  const out: T[] = [];
  for (let start = 0; start < unique.length; start += SQL_IN_BATCH) {
    const batch = unique.slice(start, start + SQL_IN_BATCH);
    out.push(...runBatch(batch));
  }
  return out;
}

function hasFtsTable(indexDb: Database.Database): boolean {
  if (!indexDb || typeof indexDb.prepare !== "function") return false;
  const row = indexDb
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'data_table_rows_fts' LIMIT 1"
    )
    .get();
  return Boolean(row);
}

function hasIndexMetaTable(indexDb: Database.Database): boolean {
  if (!indexDb || typeof indexDb.prepare !== "function") return false;
  const row = indexDb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'index_meta' LIMIT 1")
    .get();
  return Boolean(row);
}

/** 兼容已存在但尚未包含 deps_signature 列的旧开发索引库 */
function ensureFtsSourcesSchema(indexDb: Database.Database): boolean {
  if (!hasFtsTable(indexDb)) return false;
  const cols = indexDb.prepare("PRAGMA table_info(data_table_fts_sources)").all() as Array<{
    name: string;
  }>;
  if (!cols.some(col => col.name === "deps_signature")) {
    indexDb.exec(
      "ALTER TABLE data_table_fts_sources ADD COLUMN deps_signature TEXT NOT NULL DEFAULT ''"
    );
    if (hasIndexMetaTable(indexDb)) {
      indexDb
        .prepare("DELETE FROM index_meta WHERE key IN (?, ?)")
        .run(DATA_TABLE_FTS_STATE_KEY, DATA_TABLE_FTS_VERSION_KEY);
    }
  }
  return true;
}

function getIndexMeta(indexDb: Database.Database, key: string): string | null {
  if (!hasIndexMetaTable(indexDb)) return null;
  const row = indexDb.prepare("SELECT value FROM index_meta WHERE key = ?").get(key) as
    | { value?: string }
    | undefined;
  return row?.value ?? null;
}

function setIndexMeta(indexDb: Database.Database, key: string, value: string): void {
  if (!hasIndexMetaTable(indexDb)) return;
  indexDb
    .prepare("INSERT OR REPLACE INTO index_meta (key, value, updated_at) VALUES (?, ?, ?)")
    .run(key, value, Date.now());
}

function isDataTableFtsReady(indexDb: Database.Database): boolean {
  return (
    getIndexMeta(indexDb, DATA_TABLE_FTS_STATE_KEY) === "ready" &&
    getIndexMeta(indexDb, DATA_TABLE_FTS_VERSION_KEY) === DATA_TABLE_FTS_VERSION
  );
}

function parseArray<T>(raw: string | null, field: string): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch (error) {
    reportStoredJsonFailure(field, error);
    return [];
  }
}

function parseJsonSafe(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 分词并补充去重的单汉字词元，使单字中文查询与降级路径召回一致 */
function segmentTextForDataTableFts(text: string): string {
  if (!text) return "";
  const base = FTSTable.segmentText(text);
  const baseTokens = new Set(base.split(/\s+/));
  const singles: string[] = [];
  const seen = new Set<string>();
  for (const ch of text) {
    if (CJK_CHAR_RE.test(ch) && !baseTokens.has(ch) && !seen.has(ch)) {
      seen.add(ch);
      singles.push(ch);
    }
  }
  return singles.length ? `${base} ${singles.join(" ")}` : base;
}

function loadActiveProjectIds(mainDb: Database.Database): Set<number> {
  return new Set(
    (
      mainDb.prepare(`SELECT id FROM project WHERE archived = 0`).all() as Array<{ id: number }>
    ).map(p => p.id)
  );
}

/** 解析数据表的有效且可打开归属（独立数据库 > 含活跃项目的表格 > 活跃可打开的文档内嵌表） */
function resolveTableOwners(
  mainDb: Database.Database,
  tableIds: readonly number[],
  activeProjectsInput?: Set<number>
): Map<number, ResolvedOwner> {
  const owners = new Map<number, ResolvedOwner>();
  const uniqueIds = [...new Set(tableIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (uniqueIds.length === 0) return owners;

  // 1. 未归档独立数据库
  const dbItems = queryByIds(uniqueIds, batch => {
    const marks = batch.map(() => "?").join(",");
    return mainDb
      .prepare(
        `SELECT id, title, data_table_id FROM database_item
         WHERE archived = 0 AND data_table_id IN (${marks})`
      )
      .all(...batch) as Array<{ id: number; title: string | null; data_table_id: number }>;
  });
  for (const item of dbItems) {
    if (owners.has(item.data_table_id)) continue;
    owners.set(item.data_table_id, {
      title: item.title || "未命名数据库",
      owner: { kind: "database", databaseItemId: item.id },
    });
  }

  const activeProjects = activeProjectsInput ?? loadActiveProjectIds(mainDb);

  // 2. 项目表格（同表对应多个 project_item 时，只要存在任意未归档项目归属即可打开）
  const remaining = uniqueIds.filter(id => !owners.has(id));
  if (remaining.length) {
    const pItems = queryByIds(remaining, batch => {
      const marks = batch.map(() => "?").join(",");
      return mainDb
        .prepare(
          `SELECT id, title, ref_id, projects FROM project_item
           WHERE project_item_type = 'table-view' AND ref_type = 'data-table'
             AND ref_id IN (${marks})`
        )
        .all(...batch) as Array<{
        id: number;
        title: string | null;
        ref_id: number;
        projects: string | null;
      }>;
    });
    for (const item of pItems) {
      if (owners.has(item.ref_id)) continue;
      const pids = parseArray<number>(item.projects, "project_item.projects").map(Number);
      const projectId = pids.find(pid => activeProjects.has(pid));
      if (!projectId) continue;
      owners.set(item.ref_id, {
        title: item.title || "未命名表格",
        owner: { kind: "project-table", projectId, itemId: item.id },
      });
    }
  }

  // 3. 文档内嵌表：先校验宿主存活与可打开性再截断，且项目文档宿主须归属至少一个未归档项目
  const embeddedIds = uniqueIds.filter(id => !owners.has(id));
  if (embeddedIds.length) {
    const projectItemProjectsStmt = mainDb.prepare(
      `SELECT projects FROM project_item WHERE id = ?`
    );
    for (const tableId of embeddedIds) {
      let resolvedOwner: ResolvedOwner | null = null;
      locateEmbeddedDataTableContentIds(mainDb, tableId, 1, contentId => {
        const refs = EntitySearchTable.locateAll(mainDb, [contentId]).get(contentId) ?? [];
        for (const ref of refs) {
          if (ref.kind === "project-item") {
            const pRow = projectItemProjectsStmt.get(ref.id) as
              | { projects: string | null }
              | undefined;
            if (!pRow) continue;
            const pids = parseArray<number>(pRow.projects, "project_item.projects").map(Number);
            if (!pids.some(pid => activeProjects.has(pid))) continue;
          }
          const pickerKind =
            ref.kind === "project-item"
              ? "project_item"
              : ref.kind === "card" || ref.kind === "article" || ref.kind === "diary-moment"
                ? ref.kind
                : null;
          if (!pickerKind) continue;
          const resolved = EntitySearchTable.resolve(mainDb, pickerKind, ref.id, 0);
          if (resolved) {
            resolvedOwner = {
              title: resolved.title,
              owner: { kind: "entity", ref },
            };
            return true;
          }
        }
        return false;
      });
      if (resolvedOwner) owners.set(tableId, resolvedOwner);
    }
  }

  return owners;
}

/** 查询当前库中允许进入行级 FTS 的普通数据表 id 与 update_time（与可打开归属单一事实源一致） */
function listEligibleTableMeta(mainDb: Database.Database): Map<number, number> {
  const rows = mainDb
    .prepare(
      `SELECT t.id, t.update_time FROM data_tables t
       LEFT JOIN data_table_queries q ON q.table_id = t.id
       WHERE t.ref_count > 0 AND q.table_id IS NULL`
    )
    .all() as Array<{ id: number; update_time: number }>;
  if (rows.length === 0) return new Map();

  const owners = resolveTableOwners(
    mainDb,
    rows.map(row => row.id)
  );
  const map = new Map<number, number>();
  for (const row of rows) {
    if (!owners.has(row.id)) continue;
    map.set(row.id, row.update_time);
  }
  return map;
}

/** 批量读取一批行正文的 update_time 与纯文本 */
function readTableRowBodies(
  mainDb: Database.Database,
  rows: readonly RowData[]
): { bodies: Map<number, { text: string; updateTime: number }>; maxBodyUpdateTime: number } {
  const contentIds = [
    ...new Set(
      rows
        .map(row => row.detailContentId)
        .filter((id): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0)
    ),
  ];
  const bodies = new Map<number, { text: string; updateTime: number }>();
  let maxBodyUpdateTime = 0;
  for (let start = 0; start < contentIds.length; start += CONTENT_BATCH) {
    const batch = contentIds.slice(start, start + CONTENT_BATCH);
    const marks = batch.map(() => "?").join(",");
    const snapshots = mainDb
      .prepare(`SELECT id, content, update_time FROM content_snapshots WHERE id IN (${marks})`)
      .all(...batch) as Array<{ id: number; content: string | null; update_time: number }>;
    for (const snap of snapshots) {
      if (snap.update_time > maxBodyUpdateTime) maxBodyUpdateTime = snap.update_time;
      const lines = contentBlockLines(parseJsonSafe(snap.content));
      bodies.set(snap.id, { text: lines.join(" "), updateTime: snap.update_time });
    }
  }
  return { bodies, maxBodyUpdateTime };
}

/** 批量计算单表每行正文的最新 update_time（用于轻量对账，不解析正文 JSON） */
function readMaxBodyUpdateTime(mainDb: Database.Database, rows: readonly RowData[]): number {
  const contentIds = [
    ...new Set(
      rows
        .map(row => row.detailContentId)
        .filter((id): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0)
    ),
  ];
  let maxTime = 0;
  for (let start = 0; start < contentIds.length; start += CONTENT_BATCH) {
    const batch = contentIds.slice(start, start + CONTENT_BATCH);
    const marks = batch.map(() => "?").join(",");
    const row = mainDb
      .prepare(`SELECT MAX(update_time) AS t FROM content_snapshots WHERE id IN (${marks})`)
      .get(...batch) as { t: number | null } | undefined;
    if (row?.t && row.t > maxTime) maxTime = row.t;
  }
  return maxTime;
}

/**
 * 计算单表展开文本依赖的外部版本签名（relation 目标表 update_time + content-link 目标标题/存活态）。
 * 无外部引用列时返回空串，避免无谓查询。
 */
function computeTableDepsSignature(
  mainDb: Database.Database,
  columns: readonly ColumnDef[],
  rows: readonly RowData[],
  relationMetaCache: Map<number, number | null>,
  contentLinkCache: Map<string, ResolvedContentLink>
): string {
  const relationTargets: number[] = [];
  for (const col of columns) {
    if (col.type !== "relation") continue;
    const targetId = (col.config as { targetTableId?: unknown } | undefined)?.targetTableId;
    if (typeof targetId === "number" && Number.isSafeInteger(targetId) && targetId > 0) {
      relationTargets.push(targetId);
    }
  }
  const uniqueRelationTargets = [...new Set(relationTargets)].sort((a, b) => a - b);
  const contentLinkRefs = collectContentLinkRefs(columns, rows);
  if (uniqueRelationTargets.length === 0 && contentLinkRefs.length === 0) return "";

  const parts: string[] = [];

  if (uniqueRelationTargets.length > 0) {
    const missingRelIds = uniqueRelationTargets.filter(id => !relationMetaCache.has(id));
    if (missingRelIds.length > 0) {
      const found = queryByIds(missingRelIds, batch => {
        const marks = batch.map(() => "?").join(",");
        return mainDb
          .prepare(
            `SELECT id, update_time FROM data_tables WHERE ref_count > 0 AND id IN (${marks})`
          )
          .all(...batch) as Array<{ id: number; update_time: number }>;
      });
      const foundMap = new Map(found.map(row => [row.id, row.update_time]));
      for (const id of missingRelIds) {
        relationMetaCache.set(id, foundMap.get(id) ?? null);
      }
    }
    for (const id of uniqueRelationTargets) {
      const t = relationMetaCache.get(id);
      parts.push(`r:${id}:${t ?? "!"}`);
    }
  }

  if (contentLinkRefs.length > 0) {
    const missingRefs = contentLinkRefs.filter(ref => !contentLinkCache.has(contentLinkKey(ref)));
    if (missingRefs.length > 0) {
      const batchResolved = EntitySearchTable.resolveBatch(mainDb, { refs: missingRefs });
      for (const ref of missingRefs) {
        const key = contentLinkKey(ref);
        const resolved = batchResolved[key];
        contentLinkCache.set(
          key,
          resolved
            ? {
                kind: ref.kind,
                id: ref.id,
                title: resolved.title,
                meta: resolved.meta,
                missing: false,
              }
            : { kind: ref.kind, id: ref.id, title: "", meta: "", missing: true }
        );
      }
    }
    const sortedKeys = contentLinkRefs.map(contentLinkKey).sort();
    for (const key of sortedKeys) {
      const entry = contentLinkCache.get(key);
      parts.push(`c:${key}:${entry && !entry.missing ? entry.title : "!"}`);
    }
  }

  return createHash("sha1").update(parts.join("\n")).digest("hex").slice(0, 16);
}

/** 预热一张表涉及的全部 content-link 缓存，避免逐格 SQL */
function primeContentLinkCache(
  mainDb: Database.Database,
  columns: readonly ColumnDef[],
  rows: readonly RowData[],
  contentLinkCache: Map<string, ResolvedContentLink>
): void {
  const refs = collectContentLinkRefs(columns, rows);
  if (refs.length === 0) return;
  const missing = refs.filter(ref => !contentLinkCache.has(contentLinkKey(ref)));
  if (missing.length === 0) return;
  const resolved = EntitySearchTable.resolveBatch(mainDb, { refs: missing });
  for (const ref of missing) {
    const key = contentLinkKey(ref);
    const entry = resolved[key];
    contentLinkCache.set(
      key,
      entry
        ? { kind: ref.kind, id: ref.id, title: entry.title, meta: entry.meta, missing: false }
        : { kind: ref.kind, id: ref.id, title: "", meta: "", missing: true }
    );
  }
}

/** 提取单格用于搜索与摘要的可读文本 */
function formatCellForSearch(
  mainDb: Database.Database,
  column: ColumnDef,
  value: unknown,
  relationCache: Map<number, Map<string, string>>,
  contentLinkCache: Map<string, ResolvedContentLink>
): string {
  if (value === null || value === undefined || value === "") return "";
  if (isDerivedFieldType(column.type)) return "";

  if (column.type === "checkbox") {
    return value === true ? column.title : "";
  }

  if (column.type === "relation") {
    const targetId = (column.config as { targetTableId?: unknown } | undefined)?.targetTableId;
    if (typeof targetId !== "number" || !Array.isArray(value)) return "";
    let titles = relationCache.get(targetId);
    if (!titles) {
      const target = mainDb
        .prepare(`SELECT columns, rows FROM data_tables WHERE id = ? AND ref_count > 0`)
        .get(targetId) as { columns: string | null; rows: string | null } | undefined;
      titles = target
        ? tableRowTitles(
            {
              columns: parseArray<ColumnDef>(target.columns, "data_tables.columns"),
              rows: parseArray<RowData>(target.rows, "data_tables.rows"),
            },
            dataFieldModels
          )
        : new Map();
      relationCache.set(targetId, titles);
    }
    return value
      .flatMap(id => {
        const title = typeof id === "string" ? titles?.get(id) : undefined;
        return title ? [title] : [];
      })
      .join("、");
  }

  if (column.type === CONTENT_LINK_TYPE) {
    return EntitySearchTable.resolveContentLinkTitles(
      mainDb,
      normalizeContentLinkItems(value),
      contentLinkCache
    ).join("、");
  }

  const model = MODEL_BY_TYPE.get(column.type);
  if (model) {
    return model.toText(value, column).trim();
  }
  return typeof value === "string" ? value.trim() : "";
}

function buildIndexedRows(
  mainDb: Database.Database,
  table: ParsedTable,
  relationCache: Map<number, Map<string, string>>,
  contentLinkCache: Map<string, ResolvedContentLink>
): { indexedRows: IndexedRowContent[]; maxBodyUpdateTime: number } {
  primeContentLinkCache(mainDb, table.columns, table.rows, contentLinkCache);
  const { bodies, maxBodyUpdateTime } = readTableRowBodies(mainDb, table.rows);
  const primary = primaryColumnOf(table.columns);
  const indexedRows: IndexedRowContent[] = [];

  for (const row of table.rows) {
    if (!row?.id) continue;
    const title = primary
      ? formatCellForSearch(mainDb, primary, row[primary.id], relationCache, contentLinkCache)
      : "";
    const cellEntries: Array<{ columnTitle: string; text: string }> = [];
    for (const column of table.columns) {
      if (column === primary) continue;
      const text = formatCellForSearch(
        mainDb,
        column,
        row[column.id],
        relationCache,
        contentLinkCache
      );
      if (text) cellEntries.push({ columnTitle: column.title, text });
    }
    const bodyEntry =
      typeof row.detailContentId === "number" ? bodies.get(row.detailContentId) : undefined;
    const bodyText = bodyEntry?.text ?? "";
    const rowUpdateTime = Math.max(table.updateTime, bodyEntry?.updateTime ?? 0);
    indexedRows.push({
      rowId: row.id,
      title,
      cells: cellEntries.map(entry => `${entry.columnTitle} ${entry.text}`).join(" "),
      body: bodyText,
      bodyText,
      cellEntries,
      rowUpdateTime,
    });
  }
  return { indexedRows, maxBodyUpdateTime };
}

/** 找出主库与索引库行级 FTS 不一致的表（新增、表更新、正文更新、外部关联更新、版本升级、归档或失主） */
export function diffDataTableFtsSources(
  mainDb: Database.Database,
  indexDb: Database.Database
): number[] {
  if (!ensureFtsSourcesSchema(indexDb)) return [];
  const versionCurrent =
    getIndexMeta(indexDb, DATA_TABLE_FTS_VERSION_KEY) === DATA_TABLE_FTS_VERSION;
  const indexed = new Map(
    (
      indexDb
        .prepare(
          `SELECT table_id, update_time, body_max_update_time, deps_signature
           FROM data_table_fts_sources`
        )
        .all() as Array<{
        table_id: number;
        update_time: number;
        body_max_update_time: number;
        deps_signature: string;
      }>
    ).map(row => [row.table_id, row])
  );
  const eligible = listEligibleTableMeta(mainDb);
  const stale: number[] = [];
  const relationMetaCache = new Map<number, number | null>();
  const contentLinkCache = new Map<string, ResolvedContentLink>();

  const detailOrDepStmt = mainDb.prepare(
    `SELECT columns, rows FROM data_tables
     WHERE id = ?
       AND (
         instr(rows, '"detailContentId"') > 0
         OR instr(columns, '"relation"') > 0
         OR instr(columns, '"content-link"') > 0
       )`
  );

  for (const [tableId, updateTime] of eligible) {
    const prev = indexed.get(tableId);
    indexed.delete(tableId);
    if (!versionCurrent || !prev || prev.update_time !== updateTime) {
      stale.push(tableId);
      continue;
    }
    const raw = detailOrDepStmt.get(tableId) as
      | { columns: string | null; rows: string | null }
      | undefined;
    if (!raw) {
      if (prev.body_max_update_time !== 0 || prev.deps_signature !== "") {
        stale.push(tableId);
      }
      continue;
    }
    const columns = parseArray<ColumnDef>(raw.columns, "data_tables.columns");
    const rows = parseArray<RowData>(raw.rows, "data_tables.rows");
    const maxBody = readMaxBodyUpdateTime(mainDb, rows);
    if (maxBody !== prev.body_max_update_time) {
      stale.push(tableId);
      continue;
    }
    const depsSig = computeTableDepsSignature(
      mainDb,
      columns,
      rows,
      relationMetaCache,
      contentLinkCache
    );
    if (depsSig !== prev.deps_signature) {
      stale.push(tableId);
    }
  }
  stale.push(...indexed.keys());
  return stale;
}

function loadRawTablesByIds(
  mainDb: Database.Database,
  ids: readonly number[]
): Map<number, RawDataTable> {
  const rawTables = new Map<number, RawDataTable>();
  const rows = queryByIds(ids, batch => {
    const marks = batch.map(() => "?").join(",");
    return mainDb
      .prepare(
        `SELECT id, update_time, columns, rows, ref_count FROM data_tables WHERE id IN (${marks})`
      )
      .all(...batch) as RawDataTable[];
  });
  for (const row of rows) rawTables.set(row.id, row);
  return rawTables;
}

function commitTableFtsDocs(
  indexDb: Database.Database,
  tableId: number,
  docs: readonly SegmentedRowDoc[] | null,
  meta?: { updateTime: number; maxBodyUpdateTime: number; depsSignature: string }
): number {
  const deleteRows = indexDb.prepare(`DELETE FROM data_table_rows_fts WHERE table_id = ?`);
  const insertRow = indexDb.prepare(
    `INSERT INTO data_table_rows_fts (table_id, row_id, title, cells, body) VALUES (?, ?, ?, ?, ?)`
  );
  const deleteSource = indexDb.prepare(`DELETE FROM data_table_fts_sources WHERE table_id = ?`);
  const upsertSource = indexDb.prepare(
    `INSERT INTO data_table_fts_sources (table_id, update_time, body_max_update_time, deps_signature)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(table_id) DO UPDATE SET
       update_time = excluded.update_time,
       body_max_update_time = excluded.body_max_update_time,
       deps_signature = excluded.deps_signature`
  );

  let count = 0;
  indexDb.transaction(() => {
    deleteRows.run(tableId);
    if (!docs || !meta) {
      deleteSource.run(tableId);
      return;
    }
    for (const doc of docs) {
      insertRow.run(tableId, doc.rowId, doc.titleSeg, doc.cellsSeg, doc.bodySeg);
      count += 1;
    }
    upsertSource.run(tableId, meta.updateTime, meta.maxBodyUpdateTime, meta.depsSignature);
  })();
  return count;
}

/** 同步重建指定数据表的行级 FTS 索引（不再符合条件则清除；按批次加载表避免 SQL 变量上限） */
export function reindexDataTableRowsFts(
  mainDb: Database.Database,
  indexDb: Database.Database,
  tableIds: number[]
): { processed: number; indexedRows: number } {
  if (!ensureFtsSourcesSchema(indexDb)) return { processed: 0, indexedRows: 0 };
  const ids = [...new Set(tableIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (ids.length === 0) return { processed: 0, indexedRows: 0 };

  const eligible = listEligibleTableMeta(mainDb);
  const activeIds = ids.filter(id => eligible.has(id));
  const rawTables = loadRawTablesByIds(mainDb, activeIds);

  const relationCache = new Map<number, Map<string, string>>();
  const relationMetaCache = new Map<number, number | null>();
  const contentLinkCache = new Map<string, ResolvedContentLink>();

  const deleteRows = indexDb.prepare(`DELETE FROM data_table_rows_fts WHERE table_id = ?`);
  const insertRow = indexDb.prepare(
    `INSERT INTO data_table_rows_fts (table_id, row_id, title, cells, body) VALUES (?, ?, ?, ?, ?)`
  );
  const deleteSource = indexDb.prepare(`DELETE FROM data_table_fts_sources WHERE table_id = ?`);
  const upsertSource = indexDb.prepare(
    `INSERT INTO data_table_fts_sources (table_id, update_time, body_max_update_time, deps_signature)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(table_id) DO UPDATE SET
       update_time = excluded.update_time,
       body_max_update_time = excluded.body_max_update_time,
       deps_signature = excluded.deps_signature`
  );

  let indexedCount = 0;
  indexDb.transaction(() => {
    for (const id of ids) {
      deleteRows.run(id);
      const raw = rawTables.get(id);
      if (!raw) {
        deleteSource.run(id);
        continue;
      }
      const columns = parseArray<ColumnDef>(raw.columns, "data_tables.columns");
      const rows = parseArray<RowData>(raw.rows, "data_tables.rows");
      const parsed: ParsedTable = { id: raw.id, updateTime: raw.update_time, columns, rows };
      const { indexedRows, maxBodyUpdateTime } = buildIndexedRows(
        mainDb,
        parsed,
        relationCache,
        contentLinkCache
      );
      const depsSignature = computeTableDepsSignature(
        mainDb,
        columns,
        rows,
        relationMetaCache,
        contentLinkCache
      );
      for (const item of indexedRows) {
        if (!item.title && !item.cells && !item.body) continue;
        insertRow.run(
          id,
          item.rowId,
          segmentTextForDataTableFts(item.title),
          segmentTextForDataTableFts(item.cells),
          segmentTextForDataTableFts(item.body)
        );
        indexedCount += 1;
      }
      upsertSource.run(id, raw.update_time, maxBodyUpdateTime, depsSignature);
    }
  })();

  return { processed: ids.length, indexedRows: indexedCount };
}

/** 异步分批重建单张表的行级 FTS：大表按行分片让出事件循环并检查取消，提交前复核版本 */
async function reindexSingleTableRowsFtsAsync(
  mainDb: Database.Database,
  indexDb: Database.Database,
  tableId: number,
  eligible: ReadonlyMap<number, number>,
  isAborted: () => boolean
): Promise<{ processed: number; indexedRows: number; aborted: boolean }> {
  if (isAborted()) return { processed: 0, indexedRows: 0, aborted: true };
  if (!eligible.has(tableId)) {
    commitTableFtsDocs(indexDb, tableId, null);
    return { processed: 1, indexedRows: 0, aborted: false };
  }

  const raw = mainDb
    .prepare(`SELECT id, update_time, columns, rows, ref_count FROM data_tables WHERE id = ?`)
    .get(tableId) as RawDataTable | undefined;
  if (!raw || raw.ref_count <= 0) {
    commitTableFtsDocs(indexDb, tableId, null);
    return { processed: 1, indexedRows: 0, aborted: false };
  }

  const columns = parseArray<ColumnDef>(raw.columns, "data_tables.columns");
  const rows = parseArray<RowData>(raw.rows, "data_tables.rows");
  const primary = primaryColumnOf(columns);
  const relationCache = new Map<number, Map<string, string>>();
  const relationMetaCache = new Map<number, number | null>();
  const contentLinkCache = new Map<string, ResolvedContentLink>();

  primeContentLinkCache(mainDb, columns, rows, contentLinkCache);
  const depsSignature = computeTableDepsSignature(
    mainDb,
    columns,
    rows,
    relationMetaCache,
    contentLinkCache
  );

  const docs: SegmentedRowDoc[] = [];
  let maxBodyUpdateTime = 0;

  for (let start = 0; start < rows.length; start += ROW_YIELD_BATCH) {
    if (isAborted()) return { processed: 0, indexedRows: 0, aborted: true };
    const slice = rows.slice(start, start + ROW_YIELD_BATCH);
    const { bodies, maxBodyUpdateTime: sliceMaxBody } = readTableRowBodies(mainDb, slice);
    if (sliceMaxBody > maxBodyUpdateTime) maxBodyUpdateTime = sliceMaxBody;

    for (const row of slice) {
      if (!row?.id) continue;
      const title = primary
        ? formatCellForSearch(mainDb, primary, row[primary.id], relationCache, contentLinkCache)
        : "";
      const cellEntries: Array<{ columnTitle: string; text: string }> = [];
      for (const column of columns) {
        if (column === primary) continue;
        const text = formatCellForSearch(
          mainDb,
          column,
          row[column.id],
          relationCache,
          contentLinkCache
        );
        if (text) cellEntries.push({ columnTitle: column.title, text });
      }
      const bodyText =
        typeof row.detailContentId === "number"
          ? (bodies.get(row.detailContentId)?.text ?? "")
          : "";
      const cells = cellEntries.map(entry => `${entry.columnTitle} ${entry.text}`).join(" ");
      if (!title && !cells && !bodyText) continue;
      docs.push({
        rowId: row.id,
        titleSeg: segmentTextForDataTableFts(title),
        cellsSeg: segmentTextForDataTableFts(cells),
        bodySeg: segmentTextForDataTableFts(bodyText),
      });
    }

    if (start + ROW_YIELD_BATCH < rows.length) {
      await yieldToEventLoop();
    }
  }

  if (isAborted()) return { processed: 0, indexedRows: 0, aborted: true };

  // 提交前复核主库表版本，防止让出期间表已被改写或回收导致写入陈旧快照
  const latest = mainDb
    .prepare(`SELECT update_time, ref_count FROM data_tables WHERE id = ?`)
    .get(tableId) as { update_time: number; ref_count: number } | undefined;
  if (!latest || latest.ref_count <= 0) {
    commitTableFtsDocs(indexDb, tableId, null);
    return { processed: 1, indexedRows: 0, aborted: false };
  }
  if (latest.update_time !== raw.update_time) {
    return { processed: 0, indexedRows: 0, aborted: true };
  }

  const indexedRows = commitTableFtsDocs(indexDb, tableId, docs, {
    updateTime: raw.update_time,
    maxBodyUpdateTime,
    depsSignature,
  });
  return { processed: 1, indexedRows, aborted: false };
}

/** 异步重建指定数据表列表（行正文更新等增量路径复用，可中断并让出事件循环） */
export async function reindexDataTableRowsFtsAsync(
  mainDb: Database.Database,
  indexDb: Database.Database,
  tableIds: number[],
  isAborted: () => boolean
): Promise<{ processed: number; indexedRows: number; aborted: boolean }> {
  if (!ensureFtsSourcesSchema(indexDb)) return { processed: 0, indexedRows: 0, aborted: false };
  const ids = [...new Set(tableIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (ids.length === 0) return { processed: 0, indexedRows: 0, aborted: false };
  const eligible = listEligibleTableMeta(mainDb);
  let processed = 0;
  let indexedRows = 0;
  for (let i = 0; i < ids.length; i++) {
    const res = await reindexSingleTableRowsFtsAsync(mainDb, indexDb, ids[i], eligible, isAborted);
    processed += res.processed;
    indexedRows += res.indexedRows;
    if (res.aborted) return { processed, indexedRows, aborted: true };
    await yieldEvery(i + 1, RECONCILE_YIELD_EVERY);
  }
  return { processed, indexedRows, aborted: false };
}

/** 分批全量对账数据表行级 FTS，大表与多表均让出事件循环，切库立即中止；全部完成后落盘 ready 标记 */
export async function reconcileDataTableRowsFts(
  mainDb: Database.Database,
  indexDb: Database.Database,
  isAborted: () => boolean
): Promise<{ processed: number; indexedRows: number; aborted: boolean }> {
  if (!ensureFtsSourcesSchema(indexDb)) return { processed: 0, indexedRows: 0, aborted: false };
  const stale = diffDataTableFtsSources(mainDb, indexDb);
  const eligible = listEligibleTableMeta(mainDb);
  let processed = 0;
  let indexedRows = 0;
  for (let i = 0; i < stale.length; i++) {
    if (isAborted()) return { processed, indexedRows, aborted: true };
    const result = await reindexSingleTableRowsFtsAsync(
      mainDb,
      indexDb,
      stale[i],
      eligible,
      isAborted
    );
    processed += result.processed;
    indexedRows += result.indexedRows;
    if (result.aborted) return { processed, indexedRows, aborted: true };
    await yieldEvery(i + 1, RECONCILE_YIELD_EVERY);
  }
  if (isAborted()) return { processed, indexedRows, aborted: true };
  setIndexMeta(indexDb, DATA_TABLE_FTS_VERSION_KEY, DATA_TABLE_FTS_VERSION);
  setIndexMeta(indexDb, DATA_TABLE_FTS_STATE_KEY, "ready");
  return { processed, indexedRows, aborted: false };
}

/** 根据被修改的正文 contentId 找出所属数据表 id（行详情正文更新时增量刷新用） */
export function findDataTablesByDetailContentIds(
  mainDb: Database.Database,
  contentIds: readonly number[]
): number[] {
  const target = new Set(contentIds.filter(id => Number.isSafeInteger(id) && id > 0));
  if (target.size === 0) return [];
  const rows = mainDb
    .prepare(
      `SELECT id, rows FROM data_tables
       WHERE ref_count > 0 AND instr(rows, '"detailContentId"') > 0`
    )
    .all() as Array<{ id: number; rows: string | null }>;
  const matched: number[] = [];
  for (const table of rows) {
    const tableRows = parseArray<RowData>(table.rows, "data_tables.rows");
    if (
      tableRows.some(r => typeof r.detailContentId === "number" && target.has(r.detailContentId))
    ) {
      matched.push(table.id);
    }
  }
  return matched;
}

/** 构造安全 FTS5 MATCH 查询串：优先 AND 精确命中全部词元，无结果时再退回 OR */
function buildFtsMatchQuery(keyword: string): {
  strictQuery: string;
  looseQuery: string;
  terms: string[];
  tokenCount: number;
} {
  const segmented = FTSTable.segmentText(keyword);
  const rawTokens = segmented
    .split(/\s+/)
    .map(token => token.trim())
    .filter(token => Boolean(token) && /[\p{L}\p{N}]/u.test(token));
  const uniqueTokens = [...new Set(rawTokens)];
  const trimmed = keyword.trim();
  const terms = [trimmed.toLowerCase(), ...uniqueTokens.map(t => t.toLowerCase())].filter(Boolean);
  if (uniqueTokens.length === 0) return { strictQuery: "", looseQuery: "", terms, tokenCount: 0 };
  const quoted = uniqueTokens.map(t => `"${t.replace(/"/g, '""')}"`);
  return {
    strictQuery: quoted.join(" AND "),
    looseQuery: quoted.join(" OR "),
    terms: [...new Set(terms)],
    tokenCount: uniqueTokens.length,
  };
}

function buildRowSnippet(item: IndexedRowContent, terms: readonly string[]): string {
  const matchesTerm = (text: string) => {
    const lower = text.toLowerCase();
    return terms.some(term => term && lower.includes(term));
  };

  // 1. 优先展示命中的非主列单元格（列名: 值）
  const matchedCells = item.cellEntries.filter(
    entry => matchesTerm(entry.text) || matchesTerm(entry.columnTitle)
  );
  if (matchedCells.length > 0) {
    return clampText(
      matchedCells
        .slice(0, 2)
        .map(entry => `${entry.columnTitle}: ${entry.text}`)
        .join(" · "),
      140
    );
  }

  // 2. 次选行内正文命中片段（围绕命中词截取上下文）
  if (item.bodyText && matchesTerm(item.bodyText)) {
    const lower = item.bodyText.toLowerCase();
    const firstPos = terms.reduce((best, term) => {
      if (!term) return best;
      const idx = lower.indexOf(term);
      if (idx === -1) return best;
      return best === -1 ? idx : Math.min(best, idx);
    }, -1);
    if (firstPos >= 0) {
      const start = Math.max(0, firstPos - 28);
      const end = Math.min(item.bodyText.length, start + 130);
      const excerpt = item.bodyText.slice(start, end).trim();
      return `${start > 0 ? "…" : ""}${excerpt}${end < item.bodyText.length ? "…" : ""}`;
    }
  }

  // 3. 主列标题本身命中时，用前两个属性或正文开头做辅助辨认
  if (item.cellEntries.length > 0) {
    return clampText(
      item.cellEntries
        .slice(0, 2)
        .map(entry => `${entry.columnTitle}: ${entry.text}`)
        .join(" · "),
      140
    );
  }
  return item.bodyText ? clampText(item.bodyText, 120) : "";
}

/** 索引未就绪或部分未入库时的内存兜底扫表（按批次加载表，支持指定未入库表子集） */
function searchDataTableRowsFallbackForTables(
  mainDb: Database.Database,
  tableIds: readonly number[],
  keyword: string,
  terms: readonly string[],
  limit: number,
  ownersHint?: ReadonlyMap<number, ResolvedOwner>
): DatabaseRowSearchResult[] {
  if (tableIds.length === 0) return [];
  const rawTables = queryByIds(tableIds, batch => {
    const marks = batch.map(() => "?").join(",");
    return mainDb
      .prepare(
        `SELECT id, update_time, columns, rows, ref_count FROM data_tables
         WHERE ref_count > 0 AND id IN (${marks})`
      )
      .all(...batch) as RawDataTable[];
  });
  rawTables.sort((a, b) => b.update_time - a.update_time);

  const relationCache = new Map<number, Map<string, string>>();
  const contentLinkCache = new Map<string, ResolvedContentLink>();
  const lowerQuery = keyword.trim().toLowerCase();
  const tokenTerms = terms.filter(t => t !== lowerQuery);
  const strictHits: Array<{ tableId: number; item: IndexedRowContent; score: number }> = [];
  const looseHits: Array<{ tableId: number; item: IndexedRowContent; score: number }> = [];

  for (const raw of rawTables) {
    const parsed: ParsedTable = {
      id: raw.id,
      updateTime: raw.update_time,
      columns: parseArray<ColumnDef>(raw.columns, "data_tables.columns"),
      rows: parseArray<RowData>(raw.rows, "data_tables.rows"),
    };
    const { indexedRows } = buildIndexedRows(mainDb, parsed, relationCache, contentLinkCache);
    for (const item of indexedRows) {
      const titleLower = item.title.toLowerCase();
      const cellsLower = item.cells.toLowerCase();
      const bodyLower = item.bodyText.toLowerCase();
      const combined = `${titleLower}\n${cellsLower}\n${bodyLower}`;
      const isStrict =
        combined.includes(lowerQuery) ||
        (tokenTerms.length > 0 && tokenTerms.every(t => combined.includes(t)));
      let score = 0;
      if (titleLower.includes(lowerQuery)) score += 100;
      else if (terms.some(t => titleLower.includes(t))) score += 40;
      if (cellsLower.includes(lowerQuery)) score += 30;
      else if (terms.some(t => cellsLower.includes(t))) score += 12;
      if (bodyLower.includes(lowerQuery)) score += 10;
      else if (terms.some(t => bodyLower.includes(t))) score += 4;
      if (score > 0) {
        if (isStrict) strictHits.push({ tableId: raw.id, item, score });
        else looseHits.push({ tableId: raw.id, item, score });
      }
    }
  }

  const hits = strictHits.length > 0 ? strictHits : looseHits;
  hits.sort((a, b) => b.score - a.score || b.item.rowUpdateTime - a.item.rowUpdateTime);

  const owners =
    ownersHint ??
    resolveTableOwners(
      mainDb,
      hits.map(h => h.tableId)
    );
  const results: DatabaseRowSearchResult[] = [];
  for (const hit of hits) {
    const resolvedOwner = owners.get(hit.tableId);
    if (!resolvedOwner) continue;
    results.push({
      type: "database-row",
      id: `${hit.tableId}:${hit.item.rowId}`,
      tableId: hit.tableId,
      rowId: hit.item.rowId,
      title: clampText(hit.item.title, 80) || "未命名记录",
      snippet: buildRowSnippet(hit.item, terms),
      meta: resolvedOwner.title,
      updateTime: hit.item.rowUpdateTime,
      owner: resolvedOwner.owner,
    });
    if (results.length >= limit) break;
  }
  return results;
}

function searchDataTableRowsFallback(
  mainDb: Database.Database,
  keyword: string,
  terms: readonly string[],
  limit: number
): DatabaseRowSearchResult[] {
  const rows = mainDb
    .prepare(
      `SELECT t.id FROM data_tables t
       LEFT JOIN data_table_queries q ON q.table_id = t.id
       WHERE t.ref_count > 0 AND q.table_id IS NULL`
    )
    .all() as Array<{ id: number }>;
  if (rows.length === 0) return [];
  const owners = resolveTableOwners(
    mainDb,
    rows.map(r => r.id)
  );
  return searchDataTableRowsFallbackForTables(
    mainDb,
    [...owners.keys()],
    keyword,
    terms,
    limit,
    owners
  );
}

/** 分页拉取 FTS 命中并在过滤失主/幽灵行后持续补足候选，直到凑齐 limit 或扫描耗尽 */
function collectValidFtsResults(
  mainDb: Database.Database,
  indexDb: Database.Database,
  queryStr: string,
  limit: number,
  terms: readonly string[],
  ownersCache: Map<number, ResolvedOwner | null>,
  activeProjects: Set<number>
): DatabaseRowSearchResult[] {
  const stmt = indexDb.prepare(
    `SELECT table_id, row_id, bm25(data_table_rows_fts, 0, 0, 10.0, 4.0, 1.0) AS score
     FROM data_table_rows_fts
     WHERE data_table_rows_fts MATCH ?
     ORDER BY score
     LIMIT ? OFFSET ?`
  );
  const pageSize = Math.max(limit * 2, 48);
  const results: DatabaseRowSearchResult[] = [];
  const seen = new Set<string>();
  const relationCache = new Map<number, Map<string, string>>();
  const contentLinkCache = new Map<string, ResolvedContentLink>();
  const rawTableCache = new Map<
    number,
    { columns: ColumnDef[]; rowsById: Map<string, RowData>; updateTime: number } | null
  >();

  let offset = 0;
  while (results.length < limit && offset < FTS_MAX_SCAN) {
    const ftsHits = stmt.all(queryStr, pageSize, offset) as Array<{
      table_id: number;
      row_id: string;
      score: number;
    }>;
    if (ftsHits.length === 0) break;
    offset += ftsHits.length;

    const unknownTableIds = [...new Set(ftsHits.map(h => h.table_id))].filter(
      id => !ownersCache.has(id)
    );
    if (unknownTableIds.length > 0) {
      const resolved = resolveTableOwners(mainDb, unknownTableIds, activeProjects);
      for (const id of unknownTableIds) {
        ownersCache.set(id, resolved.get(id) ?? null);
      }
    }

    const neededRawIds = [...new Set(ftsHits.map(h => h.table_id))].filter(
      id => ownersCache.get(id) !== null && !rawTableCache.has(id)
    );
    if (neededRawIds.length > 0) {
      const loaded = queryByIds(neededRawIds, batch => {
        const marks = batch.map(() => "?").join(",");
        return mainDb
          .prepare(
            `SELECT id, update_time, columns, rows, ref_count FROM data_tables
             WHERE ref_count > 0 AND id IN (${marks})`
          )
          .all(...batch) as RawDataTable[];
      });
      const loadedMap = new Map(loaded.map(r => [r.id, r]));
      for (const id of neededRawIds) {
        const raw = loadedMap.get(id);
        if (!raw) {
          rawTableCache.set(id, null);
          continue;
        }
        const columns = parseArray<ColumnDef>(raw.columns, "data_tables.columns");
        const rows = parseArray<RowData>(raw.rows, "data_tables.rows");
        rawTableCache.set(id, {
          columns,
          rowsById: new Map(rows.map(row => [row.id, row])),
          updateTime: raw.update_time,
        });
      }
    }

    // 按本页命中的真实行批量提取展示内容与摘要
    const matchedByTable = new Map<number, RowData[]>();
    for (const hit of ftsHits) {
      const key = `${hit.table_id}:${hit.row_id}`;
      if (seen.has(key)) continue;
      if (!ownersCache.get(hit.table_id)) continue;
      const table = rawTableCache.get(hit.table_id);
      const row = table?.rowsById.get(hit.row_id);
      if (!row) continue;
      const list = matchedByTable.get(hit.table_id) ?? [];
      list.push(row);
      matchedByTable.set(hit.table_id, list);
    }

    const indexedByTable = new Map<number, Map<string, IndexedRowContent>>();
    for (const [tableId, rows] of matchedByTable) {
      const table = rawTableCache.get(tableId);
      if (!table) continue;
      const { indexedRows } = buildIndexedRows(
        mainDb,
        { id: tableId, updateTime: table.updateTime, columns: table.columns, rows },
        relationCache,
        contentLinkCache
      );
      indexedByTable.set(tableId, new Map(indexedRows.map(item => [item.rowId, item])));
    }

    for (const hit of ftsHits) {
      const key = `${hit.table_id}:${hit.row_id}`;
      if (seen.has(key)) continue;
      const owner = ownersCache.get(hit.table_id);
      const item = indexedByTable.get(hit.table_id)?.get(hit.row_id);
      if (!owner || !item) continue;
      seen.add(key);
      results.push({
        type: "database-row",
        id: key,
        tableId: hit.table_id,
        rowId: hit.row_id,
        title: clampText(item.title, 80) || "未命名记录",
        snippet: buildRowSnippet(item, terms),
        meta: owner.title,
        updateTime: item.rowUpdateTime,
        owner: owner.owner,
      });
      if (results.length >= limit) break;
    }

    if (ftsHits.length < pageSize) break;
  }

  return results;
}

/** 全局搜索：检索数据库行（主列标题 > 单元格属性 > 行内正文） */
export function searchDataTableRows(
  mainDb: Database.Database,
  indexDb: Database.Database,
  params: { keyword: string; limit?: number }
): DatabaseRowSearchResult[] {
  const keyword = params.keyword?.trim() ?? "";
  if (!keyword) return [];
  const limit = Math.min(Math.max(params.limit ?? 24, 1), 100);
  const { strictQuery, looseQuery, terms, tokenCount } = buildFtsMatchQuery(keyword);
  if (!strictQuery) return [];

  if (!ensureFtsSourcesSchema(indexDb)) {
    return searchDataTableRowsFallback(mainDb, keyword, terms, limit);
  }

  const ready = isDataTableFtsReady(indexDb);
  const indexedIds = new Set(
    (
      indexDb.prepare(`SELECT table_id FROM data_table_fts_sources`).all() as Array<{
        table_id: number;
      }>
    ).map(row => row.table_id)
  );

  // 对账尚未入库任何表时直接走内存兜底
  if (!ready && indexedIds.size === 0) {
    return searchDataTableRowsFallback(mainDb, keyword, terms, limit);
  }

  const activeProjects = loadActiveProjectIds(mainDb);
  const ownersCache = new Map<number, ResolvedOwner | null>();
  let ftsResults: DatabaseRowSearchResult[];
  try {
    ftsResults = collectValidFtsResults(
      mainDb,
      indexDb,
      strictQuery,
      limit,
      terms,
      ownersCache,
      activeProjects
    );
    if (ftsResults.length === 0 && tokenCount > 1) {
      ftsResults = collectValidFtsResults(
        mainDb,
        indexDb,
        looseQuery,
        limit,
        terms,
        ownersCache,
        activeProjects
      );
    }
  } catch {
    return searchDataTableRowsFallback(mainDb, keyword, terms, limit);
  }

  // 全量对账已完成且版本匹配：直接返回 FTS 结果
  if (ready) return ftsResults;

  // 部分建成期间：补扫尚未入 data_table_fts_sources 的合法表并与 FTS 合并，避免静默漏搜
  const eligibleRows = mainDb
    .prepare(
      `SELECT t.id FROM data_tables t
       LEFT JOIN data_table_queries q ON q.table_id = t.id
       WHERE t.ref_count > 0 AND q.table_id IS NULL`
    )
    .all() as Array<{ id: number }>;
  const unindexedCandidateIds = eligibleRows.map(r => r.id).filter(id => !indexedIds.has(id));
  if (unindexedCandidateIds.length === 0) return ftsResults;

  const unindexedOwners = resolveTableOwners(mainDb, unindexedCandidateIds, activeProjects);
  const unindexedResults = searchDataTableRowsFallbackForTables(
    mainDb,
    [...unindexedOwners.keys()],
    keyword,
    terms,
    limit,
    unindexedOwners
  );
  if (unindexedResults.length === 0) return ftsResults;

  const merged: DatabaseRowSearchResult[] = [];
  const seen = new Set<string>();
  for (const item of [...ftsResults, ...unindexedResults]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
    if (merged.length >= limit) break;
  }
  return merged;
}
