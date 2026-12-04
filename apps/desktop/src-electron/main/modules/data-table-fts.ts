/**
 * 数据表行级全文索引与检索（data_table_rows_fts）：
 * - 覆盖未归档独立数据库、未归档项目表格与文档内嵌表（跳过查询表与 ref_count <= 0）；
 * - 索引主列标题（title）、非主列可读文本（cells，展开选项名 / 关联行标题 / 关联内容标题）与行内正文（body）；
 * - 按 data_tables.update_time 与行正文最大 update_time 增量对账；索引未就绪时自动降级为内存扫表。
 */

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
  normalizeContentLinkItems,
} from "@/features/shared/database/plugins/ContentLinkPlugin/model";
import type { ResolvedContentLink } from "@/features/shared/database/plugins/ContentLinkPlugin/types";
import type { DatabaseRowOwner, DatabaseRowSearchResult } from "@/types/search";
import { reportStoredJsonFailure } from "../utils/stored-json";
import { yieldEvery } from "../utils/event-loop-yield";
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

interface ResolvedOwner {
  title: string;
  owner: DatabaseRowOwner;
}

const MODEL_BY_TYPE = new Map(dataFieldModels.map(m => [m.type, m]));
const RECONCILE_YIELD_EVERY = 10;
const CONTENT_BATCH = 180;

function hasFtsTable(indexDb: Database.Database): boolean {
  if (!indexDb || typeof indexDb.prepare !== "function") return false;
  const row = indexDb
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'data_table_rows_fts' LIMIT 1"
    )
    .get();
  return Boolean(row);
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

/** 查询当前库中允许进入行级 FTS 的普通数据表 id 与 update_time */
function listEligibleTableMeta(mainDb: Database.Database): Map<number, number> {
  const rows = mainDb
    .prepare(
      `SELECT t.id, t.update_time FROM data_tables t
       LEFT JOIN data_table_queries q ON q.table_id = t.id
       LEFT JOIN database_item di ON di.data_table_id = t.id
       WHERE t.ref_count > 0
         AND q.table_id IS NULL
         AND (di.id IS NULL OR di.archived = 0)`
    )
    .all() as Array<{ id: number; update_time: number }>;

  // 过滤所有所属项目均已归档的项目表格
  const archivedProjectTables = new Set<number>();
  const projTableRows = mainDb
    .prepare(
      `SELECT ref_id, projects FROM project_item
       WHERE project_item_type = 'table-view' AND ref_type = 'data-table' AND ref_id > 0`
    )
    .all() as Array<{ ref_id: number; projects: string | null }>;
  if (projTableRows.length) {
    const activeProjects = new Set(
      (
        mainDb.prepare(`SELECT id FROM project WHERE archived = 0`).all() as Array<{ id: number }>
      ).map(p => p.id)
    );
    for (const item of projTableRows) {
      const pids = parseArray<number>(item.projects, "project_item.projects").map(Number);
      if (pids.length > 0 && !pids.some(pid => activeProjects.has(pid))) {
        archivedProjectTables.add(item.ref_id);
      }
    }
  }

  const map = new Map<number, number>();
  for (const row of rows) {
    if (archivedProjectTables.has(row.id)) continue;
    map.set(row.id, row.update_time);
  }
  return map;
}

/** 批量读取一张表所有行正文的 update_time 与纯文本 */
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

/** 找出主库与索引库行级 FTS 不一致的表（新增、表更新、正文更新、归档或删除） */
export function diffDataTableFtsSources(
  mainDb: Database.Database,
  indexDb: Database.Database
): number[] {
  if (!hasFtsTable(indexDb)) return [];
  const indexed = new Map(
    (
      indexDb
        .prepare(`SELECT table_id, update_time, body_max_update_time FROM data_table_fts_sources`)
        .all() as Array<{ table_id: number; update_time: number; body_max_update_time: number }>
    ).map(row => [row.table_id, row])
  );
  const eligible = listEligibleTableMeta(mainDb);
  const stale: number[] = [];

  for (const [tableId, updateTime] of eligible) {
    const prev = indexed.get(tableId);
    indexed.delete(tableId);
    if (!prev || prev.update_time !== updateTime) {
      stale.push(tableId);
      continue;
    }
    // 表本身未改，但行内正文可能改过：若表内含 detailContentId，核对正文最大 update_time
    const raw = mainDb
      .prepare(`SELECT rows FROM data_tables WHERE id = ? AND instr(rows, '"detailContentId"') > 0`)
      .get(tableId) as { rows: string | null } | undefined;
    if (raw?.rows) {
      const rows = parseArray<RowData>(raw.rows, "data_tables.rows");
      const maxBody = readMaxBodyUpdateTime(mainDb, rows);
      if (maxBody !== prev.body_max_update_time) stale.push(tableId);
    }
  }
  stale.push(...indexed.keys());
  return stale;
}

/** 重建指定数据表的行级 FTS 索引（不再符合条件则清除） */
export function reindexDataTableRowsFts(
  mainDb: Database.Database,
  indexDb: Database.Database,
  tableIds: number[]
): { processed: number; indexedRows: number } {
  if (!hasFtsTable(indexDb)) return { processed: 0, indexedRows: 0 };
  const ids = [...new Set(tableIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (ids.length === 0) return { processed: 0, indexedRows: 0 };

  const eligible = listEligibleTableMeta(mainDb);
  const activeIds = ids.filter(id => eligible.has(id));
  const rawTables = new Map<number, RawDataTable>();
  if (activeIds.length) {
    const marks = activeIds.map(() => "?").join(",");
    const rows = mainDb
      .prepare(
        `SELECT id, update_time, columns, rows, ref_count FROM data_tables WHERE id IN (${marks})`
      )
      .all(...activeIds) as RawDataTable[];
    for (const row of rows) rawTables.set(row.id, row);
  }

  const relationCache = new Map<number, Map<string, string>>();
  const contentLinkCache = new Map<string, ResolvedContentLink>();

  const deleteRows = indexDb.prepare(`DELETE FROM data_table_rows_fts WHERE table_id = ?`);
  const insertRow = indexDb.prepare(
    `INSERT INTO data_table_rows_fts (table_id, row_id, title, cells, body) VALUES (?, ?, ?, ?, ?)`
  );
  const deleteSource = indexDb.prepare(`DELETE FROM data_table_fts_sources WHERE table_id = ?`);
  const upsertSource = indexDb.prepare(
    `INSERT INTO data_table_fts_sources (table_id, update_time, body_max_update_time)
     VALUES (?, ?, ?)
     ON CONFLICT(table_id) DO UPDATE SET
       update_time = excluded.update_time,
       body_max_update_time = excluded.body_max_update_time`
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
      const parsed: ParsedTable = {
        id: raw.id,
        updateTime: raw.update_time,
        columns: parseArray<ColumnDef>(raw.columns, "data_tables.columns"),
        rows: parseArray<RowData>(raw.rows, "data_tables.rows"),
      };
      const { indexedRows, maxBodyUpdateTime } = buildIndexedRows(
        mainDb,
        parsed,
        relationCache,
        contentLinkCache
      );
      for (const item of indexedRows) {
        if (!item.title && !item.cells && !item.body) continue;
        insertRow.run(
          id,
          item.rowId,
          FTSTable.segmentText(item.title),
          FTSTable.segmentText(item.cells),
          FTSTable.segmentText(item.body)
        );
        indexedCount += 1;
      }
      upsertSource.run(id, raw.update_time, maxBodyUpdateTime);
    }
  })();

  return { processed: ids.length, indexedRows: indexedCount };
}

/** 分批全量对账数据表行级 FTS，每批让出事件循环，切库立即中止 */
export async function reconcileDataTableRowsFts(
  mainDb: Database.Database,
  indexDb: Database.Database,
  isAborted: () => boolean
): Promise<{ processed: number; indexedRows: number; aborted: boolean }> {
  const stale = diffDataTableFtsSources(mainDb, indexDb);
  let processed = 0;
  let indexedRows = 0;
  for (let i = 0; i < stale.length; i++) {
    if (isAborted()) return { processed, indexedRows, aborted: true };
    const result = reindexDataTableRowsFts(mainDb, indexDb, [stale[i]]);
    processed += result.processed;
    indexedRows += result.indexedRows;
    await yieldEvery(i + 1, RECONCILE_YIELD_EVERY);
  }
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

/** 解析数据表的展示归属（独立数据库 > 项目表格 > 文档内嵌表），用于结果展示与跳转 */
function resolveTableOwners(
  mainDb: Database.Database,
  tableIds: readonly number[]
): Map<number, ResolvedOwner> {
  const owners = new Map<number, ResolvedOwner>();
  const uniqueIds = [...new Set(tableIds)];
  if (uniqueIds.length === 0) return owners;
  const marks = uniqueIds.map(() => "?").join(",");

  const dbItems = mainDb
    .prepare(
      `SELECT id, title, data_table_id FROM database_item
       WHERE archived = 0 AND data_table_id IN (${marks})`
    )
    .all(...uniqueIds) as Array<{ id: number; title: string | null; data_table_id: number }>;
  for (const item of dbItems) {
    owners.set(item.data_table_id, {
      title: item.title || "未命名数据库",
      owner: { kind: "database", databaseItemId: item.id },
    });
  }

  const remaining = uniqueIds.filter(id => !owners.has(id));
  if (remaining.length) {
    const rMarks = remaining.map(() => "?").join(",");
    const pItems = mainDb
      .prepare(
        `SELECT id, title, ref_id, projects FROM project_item
         WHERE project_item_type = 'table-view' AND ref_type = 'data-table'
           AND ref_id IN (${rMarks})`
      )
      .all(...remaining) as Array<{
      id: number;
      title: string | null;
      ref_id: number;
      projects: string | null;
    }>;
    const activeProjects = new Set(
      (
        mainDb.prepare(`SELECT id FROM project WHERE archived = 0`).all() as Array<{ id: number }>
      ).map(p => p.id)
    );
    for (const item of pItems) {
      const pids = parseArray<number>(item.projects, "project_item.projects").map(Number);
      const projectId = pids.find(pid => activeProjects.has(pid));
      if (!projectId) continue;
      owners.set(item.ref_id, {
        title: item.title || "未命名表格",
        owner: { kind: "project-table", projectId, itemId: item.id },
      });
    }
  }

  const embeddedIds = uniqueIds.filter(id => !owners.has(id));
  for (const tableId of embeddedIds) {
    const verifiedIds = locateEmbeddedDataTableContentIds(mainDb, tableId, 10);
    if (verifiedIds.length === 0) continue;
    const located = EntitySearchTable.locateAll(mainDb, verifiedIds);
    for (const contentId of verifiedIds) {
      const ref = located.get(contentId)?.[0];
      if (!ref) continue;
      const pickerKind =
        ref.kind === "project-item" ? "project_item" : (ref.kind as "card" | "article");
      const resolved = EntitySearchTable.resolve(mainDb, pickerKind, ref.id, 0);
      if (resolved) {
        owners.set(tableId, {
          title: resolved.title,
          owner: { kind: "entity", ref },
        });
        break;
      }
    }
  }

  return owners;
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

/** 索引未就绪时的内存兜底扫表 */
function searchDataTableRowsFallback(
  mainDb: Database.Database,
  keyword: string,
  terms: readonly string[],
  limit: number
): DatabaseRowSearchResult[] {
  const eligible = listEligibleTableMeta(mainDb);
  if (eligible.size === 0) return [];
  const ids = [...eligible.keys()];
  const marks = ids.map(() => "?").join(",");
  const rawTables = mainDb
    .prepare(
      `SELECT id, update_time, columns, rows, ref_count FROM data_tables
       WHERE id IN (${marks}) ORDER BY update_time DESC`
    )
    .all(...ids) as RawDataTable[];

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
  const top = hits.slice(0, limit);
  const owners = resolveTableOwners(
    mainDb,
    top.map(h => h.tableId)
  );
  const results: DatabaseRowSearchResult[] = [];
  for (const hit of top) {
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

  if (!hasFtsTable(indexDb)) {
    return searchDataTableRowsFallback(mainDb, keyword, terms, limit);
  }
  const sourceCount = (
    indexDb.prepare(`SELECT COUNT(*) AS n FROM data_table_fts_sources`).get() as { n: number }
  ).n;
  if (sourceCount === 0) {
    return searchDataTableRowsFallback(mainDb, keyword, terms, limit);
  }

  let ftsHits: Array<{ table_id: number; row_id: string; score: number }> = [];
  const runFts = (queryStr: string) =>
    indexDb
      .prepare(
        `SELECT table_id, row_id, bm25(data_table_rows_fts, 0, 0, 10.0, 4.0, 1.0) AS score
         FROM data_table_rows_fts
         WHERE data_table_rows_fts MATCH ?
         ORDER BY score
         LIMIT ?`
      )
      .all(queryStr, limit * 2) as Array<{ table_id: number; row_id: string; score: number }>;
  try {
    ftsHits = runFts(strictQuery);
    if (ftsHits.length === 0 && tokenCount > 1) {
      ftsHits = runFts(looseQuery);
    }
  } catch {
    return searchDataTableRowsFallback(mainDb, keyword, terms, limit);
  }
  if (ftsHits.length === 0) return [];

  const hitTableIds = [...new Set(ftsHits.map(h => h.table_id))];
  const owners = resolveTableOwners(mainDb, hitTableIds);
  const activeHitTableIds = hitTableIds.filter(id => owners.has(id));
  if (activeHitTableIds.length === 0) return [];

  const marks = activeHitTableIds.map(() => "?").join(",");
  const rawTables = mainDb
    .prepare(
      `SELECT id, update_time, columns, rows, ref_count FROM data_tables
       WHERE ref_count > 0 AND id IN (${marks})`
    )
    .all(...activeHitTableIds) as RawDataTable[];
  const relationCache = new Map<number, Map<string, string>>();
  const contentLinkCache = new Map<string, ResolvedContentLink>();
  const rowsByTable = new Map<number, Map<string, IndexedRowContent>>();

  for (const raw of rawTables) {
    const targetRowIds = new Set(ftsHits.filter(h => h.table_id === raw.id).map(h => h.row_id));
    const allRows = parseArray<RowData>(raw.rows, "data_tables.rows");
    const matchedRows = allRows.filter(row => targetRowIds.has(row.id));
    if (matchedRows.length === 0) continue;
    const { indexedRows } = buildIndexedRows(
      mainDb,
      {
        id: raw.id,
        updateTime: raw.update_time,
        columns: parseArray<ColumnDef>(raw.columns, "data_tables.columns"),
        rows: matchedRows,
      },
      relationCache,
      contentLinkCache
    );
    rowsByTable.set(raw.id, new Map(indexedRows.map(item => [item.rowId, item])));
  }

  const results: DatabaseRowSearchResult[] = [];
  const seen = new Set<string>();
  for (const hit of ftsHits) {
    const key = `${hit.table_id}:${hit.row_id}`;
    if (seen.has(key)) continue;
    const owner = owners.get(hit.table_id);
    const item = rowsByTable.get(hit.table_id)?.get(hit.row_id);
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
  return results;
}
