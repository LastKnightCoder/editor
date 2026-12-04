/**
 * 数据表实体引用索引：把主库 data_tables 中「关联内容」列的引用解析进索引库 data_table_entity_refs。
 *
 * 与 whiteboard-indexer 同模式：比较主库 data_tables.update_time 与 data_table_ref_sources，
 * 只重解析变化的普通表（跳过查询表与 ref_count <= 0）；连库时全量对账，数据表写事件后防抖对账。
 */

import type Database from "better-sqlite3";
import type { ColumnDef, RowData } from "@tau/database/model";
import { extractDataTableEntityRefs } from "@/features/shared/database/plugins/ContentLinkPlugin/model";
import { reportStoredJsonFailure } from "../../utils/stored-json";
import { RECONCILE_BATCH, type RefIndexResult } from "./ref-indexer";

interface DataTableRow {
  id: number;
  update_time: number;
  columns: string | null;
  rows: string | null;
  ref_count: number;
  is_query: number;
}

const refsSignature = (
  rows: Array<{ row_id: string; column_id: string; dst_kind: string; dst_id: number }>
) =>
  rows
    .map(row => `${row.row_id}:${row.column_id}:${row.dst_kind}:${row.dst_id}`)
    .sort()
    .join("|");

function parseTableJson<T>(raw: string | null, field: string): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch (error) {
    reportStoredJsonFailure(field, error);
    return [];
  }
}

export interface DataTableRefIndexResult extends RefIndexResult {
  /** 引用集合未变，但存在引用的表本身已更新（如行主列标题或列名变化），需刷新脉络展示 */
  displayChanged: number;
}

/** 重建一批数据表的实体引用（已删除、待回收或查询表则清除），在索引库的一个事务里完成 */
export function reindexDataTables(
  mainDb: Database.Database,
  indexDb: Database.Database,
  tableIds: number[]
): DataTableRefIndexResult {
  const ids = [...new Set(tableIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (ids.length === 0) return { processed: 0, changed: 0, displayChanged: 0 };
  const marks = ids.map(() => "?").join(",");
  const tables = new Map(
    (
      mainDb
        .prepare(
          `SELECT t.id, t.update_time, t.columns, t.rows, t.ref_count,
                  CASE WHEN q.table_id IS NOT NULL THEN 1 ELSE 0 END AS is_query
           FROM data_tables t
           LEFT JOIN data_table_queries q ON q.table_id = t.id
           WHERE t.id IN (${marks})`
        )
        .all(...ids) as DataTableRow[]
    ).map(row => [row.id, row])
  );

  const refsOf = indexDb.prepare(
    `SELECT row_id, column_id, dst_kind, dst_id FROM data_table_entity_refs WHERE table_id = ?`
  );
  const deleteRefs = indexDb.prepare(`DELETE FROM data_table_entity_refs WHERE table_id = ?`);
  const insertRef = indexDb.prepare(
    `INSERT OR IGNORE INTO data_table_entity_refs (table_id, row_id, column_id, dst_kind, dst_id)
     VALUES (?, ?, ?, ?, ?)`
  );
  const deleteSource = indexDb.prepare(`DELETE FROM data_table_ref_sources WHERE table_id = ?`);
  const upsertSource = indexDb.prepare(
    `INSERT INTO data_table_ref_sources (table_id, update_time) VALUES (?, ?)
     ON CONFLICT(table_id) DO UPDATE SET update_time = excluded.update_time`
  );

  let changed = 0;
  let displayChanged = 0;
  indexDb.transaction(() => {
    for (const id of ids) {
      const before = refsSignature(
        refsOf.all(id) as Array<{
          row_id: string;
          column_id: string;
          dst_kind: string;
          dst_id: number;
        }>
      );
      deleteRefs.run(id);
      const table = tables.get(id);
      if (!table || table.ref_count <= 0 || table.is_query) {
        deleteSource.run(id);
        if (before) changed++;
        continue;
      }
      const columns = parseTableJson<ColumnDef>(table.columns, "data_tables.columns");
      const rows = parseTableJson<RowData>(table.rows, "data_tables.rows");
      const refs = extractDataTableEntityRefs(columns, rows);
      for (const ref of refs) {
        insertRef.run(id, ref.rowId, ref.columnId, ref.dstKind, ref.dstId);
      }
      upsertSource.run(id, table.update_time);
      const after = refsSignature(
        refs.map(ref => ({
          row_id: ref.rowId,
          column_id: ref.columnId,
          dst_kind: ref.dstKind,
          dst_id: ref.dstId,
        }))
      );
      if (before !== after) changed++;
      else if (after) displayChanged++;
    }
  })();
  return { processed: ids.length, changed, displayChanged };
}

/** 主库与索引库不一致的数据表：新增或更新过的普通表，以及主库已删除/退出的表 */
export function diffDataTableSources(
  mainDb: Database.Database,
  indexDb: Database.Database
): number[] {
  const indexed = new Map(
    (
      indexDb.prepare(`SELECT table_id, update_time FROM data_table_ref_sources`).all() as Array<{
        table_id: number;
        update_time: number;
      }>
    ).map(row => [row.table_id, row.update_time])
  );
  const stale: number[] = [];
  const tables = mainDb
    .prepare(
      `SELECT t.id, t.update_time FROM data_tables t
       LEFT JOIN data_table_queries q ON q.table_id = t.id
       WHERE t.ref_count > 0 AND q.table_id IS NULL`
    )
    .all() as Array<{ id: number; update_time: number }>;
  for (const { id, update_time } of tables) {
    if (indexed.get(id) !== update_time) stale.push(id);
    indexed.delete(id);
  }
  stale.push(...indexed.keys());
  return stale;
}

/** 分批对账全部不一致的数据表，每批间让出事件循环，切库立即中止 */
export async function reconcileDataTableRefs(
  mainDb: Database.Database,
  indexDb: Database.Database,
  isAborted: () => boolean
): Promise<DataTableRefIndexResult & { aborted: boolean }> {
  const stale = diffDataTableSources(mainDb, indexDb);
  let processed = 0;
  let changed = 0;
  let displayChanged = 0;
  for (let start = 0; start < stale.length; start += RECONCILE_BATCH) {
    if (isAborted()) return { processed, changed, displayChanged, aborted: true };
    const result = reindexDataTables(mainDb, indexDb, stale.slice(start, start + RECONCILE_BATCH));
    processed += result.processed;
    changed += result.changed;
    displayChanged += result.displayChanged;
    if (start + RECONCILE_BATCH < stale.length) await new Promise(r => setImmediate(r));
  }
  return { processed, changed, displayChanged, aborted: false };
}
