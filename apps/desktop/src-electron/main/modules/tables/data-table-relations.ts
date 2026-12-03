import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import type { RelationColumnConfig } from "@tau/shared/database-types";
import { applyRelationDelta, syncSelfRelationRows } from "@tau/database/model";
import type { ApplyDataTableChanges, DataTable } from "@/types";
import Operation from "./operation";
import DataTableViewTable from "./data-table-view";
import DataTableQueryTable from "./data-table-query";

type Columns = DataTable["columns"];
type Rows = DataTable["rows"];
type Column = Columns[number];
export interface TableData {
  columns: Columns;
  rows: Rows;
}

const RELATION = "relation";

const configOf = (column: Column): Partial<RelationColumnConfig> =>
  (column.config as Partial<RelationColumnConfig> | undefined) ?? {};

const idsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === "string" && id !== ""))]
    : [];

const isRelation = (column: Column | undefined): column is Column =>
  column?.type === RELATION && typeof configOf(column).targetTableId === "number";

/** 已经过 isRelation 判定的列的目标表 */
const targetIdOf = (column: Column) => configOf(column).targetTableId as number;

function withoutReverse(config: Partial<RelationColumnConfig>): Partial<RelationColumnConfig> {
  const next = { ...config };
  delete next.reverseColumnId;
  return next;
}

/** 可作为关联目标的表：存在、未删除、不是查询数据库 */
function loadTarget(db: Database.Database, id: number): (TableData & { id: number }) | null {
  const row = db
    .prepare("SELECT columns, rows, ref_count FROM data_tables WHERE id = ?")
    .get(id) as { columns: string; rows: string; ref_count: number } | undefined;
  if (!row || row.ref_count <= 0 || DataTableQueryTable.get(db, id)) return null;
  return { id, columns: JSON.parse(row.columns || "[]"), rows: JSON.parse(row.rows || "[]") };
}

export function assertRelationTargets(
  db: Database.Database,
  tableId: number,
  next: TableData,
  required: ApplyDataTableChanges["requiredRelationTargets"]
): void {
  for (const target of required ?? []) {
    const table = target.tableId === tableId ? next : loadTarget(db, target.tableId);
    const valid = new Set(table?.rows.map(row => row.id));
    if (!table || target.rowIds.some(id => !valid.has(id))) {
      throw new Error(
        "DATA_TABLE_CONFLICT: 关联目标已被修改或删除，当前修改尚未保存，请重新读取后重试"
      );
    }
  }
}

function writeTable(db: Database.Database, id: number, table: TableData, columnsChanged: boolean) {
  const now = Date.now();
  db.prepare("UPDATE data_tables SET columns = ?, rows = ?, update_time = ? WHERE id = ?").run(
    JSON.stringify(table.columns),
    JSON.stringify(table.rows),
    now,
    id
  );
  if (columnsChanged) DataTableViewTable.syncViewsWithTable(db, id, table.columns, table.rows);
  Operation.insertOperation(db, "data-table", "update", id, now);
}

/**
 * 一次数据表写入的关联维护，与主表写入在同一事务内执行，直接改写 after：
 * 1. 新建的双向关联列在目标表建反向列（自关联时建在本表），两列互记 reverseColumnId；
 * 2. 删除或改型的双向关联列，对方的反向列降为单向并保留数据，不跨表删列；
 * 3. 关联格子只保留目标表现存的行，双向列把增减同步到对方反向列；反向列已不存在的列降为单向。
 * 删行后的引用清理见 removeRowReferences。返回本次改写过的其他表 id。
 */
export function syncRelationWrite(
  db: Database.Database,
  tableId: number,
  before: TableData | null,
  after: TableData
): Set<number> {
  after.columns = [...after.columns];
  after.rows = [...after.rows];
  const others = new Map<number, { table: TableData; columnsChanged: boolean } | null>();
  const targetOf = (id: number): TableData | null => {
    if (id === tableId) return after;
    if (!others.has(id)) {
      const loaded = loadTarget(db, id);
      others.set(
        id,
        loaded
          ? { table: { columns: loaded.columns, rows: loaded.rows }, columnsChanged: false }
          : null
      );
    }
    return others.get(id)?.table ?? null;
  };
  const dirty = new Set<number>();
  const markColumns = (id: number) => {
    if (id === tableId) return;
    const entry = others.get(id);
    if (entry) entry.columnsChanged = true;
    dirty.add(id);
  };
  const setConfig = (table: TableData, columnId: string, config: Partial<RelationColumnConfig>) => {
    table.columns = table.columns.map(column =>
      column.id === columnId ? { ...column, config } : column
    );
  };
  const beforeColumns = new Map((before?.columns ?? []).map(column => [column.id, column]));

  // 1. 新建双向关联列：在目标表补反向列
  for (const column of [...after.columns]) {
    if (!isRelation(column) || isRelation(beforeColumns.get(column.id))) continue;
    const { reverseTitle, ...config } = configOf(column);
    const targetId = targetIdOf(column);
    if (reverseTitle === undefined || config.reverseColumnId) {
      if (reverseTitle !== undefined) setConfig(after, column.id, config);
      continue;
    }
    const target = targetOf(targetId);
    if (!target) throw new Error("关联的数据库不存在或不可写");
    const reverseColumnId = randomUUID();
    target.columns = [
      ...target.columns,
      {
        id: reverseColumnId,
        title: reverseTitle.trim() || "关联",
        type: RELATION,
        width: 200,
        config: { targetTableId: tableId, limit: "many", reverseColumnId: column.id },
      },
    ];
    markColumns(targetId);
    setConfig(after, column.id, { ...config, reverseColumnId });
  }

  // 2. 删除或改型的双向关联列：对方反向列降为单向
  for (const previous of beforeColumns.values()) {
    if (!isRelation(previous) || isRelation(after.columns.find(c => c.id === previous.id)))
      continue;
    const { reverseColumnId } = configOf(previous);
    const targetId = targetIdOf(previous);
    const target = reverseColumnId ? targetOf(targetId) : null;
    const reverse = target?.columns.find(column => column.id === reverseColumnId);
    if (!target || !isRelation(reverse)) continue;
    setConfig(target, reverse.id, withoutReverse(configOf(reverse)));
    markColumns(targetId);
  }

  // 3. 格子维护
  // 恢复被删列时，对方保留下来的单向列重新与本列配对。
  for (const column of after.columns) {
    if (!isRelation(column)) continue;
    const targetId = targetIdOf(column);
    const target = targetOf(targetId);
    const reverse = target?.columns.find(item => item.id === configOf(column).reverseColumnId);
    if (!target || !isRelation(reverse) || targetIdOf(reverse) !== tableId) continue;
    const reverseConfig = configOf(reverse);
    if (!reverseConfig.reverseColumnId && !isRelation(beforeColumns.get(column.id))) {
      setConfig(target, reverse.id, { ...reverseConfig, reverseColumnId: column.id });
      markColumns(targetId);
      after.rows = applyRelationDelta([], target.rows, reverse, column, after.rows);
    }
  }
  after.rows = syncSelfRelationRows(before?.rows ?? [], after.rows, after.columns, tableId, true);
  for (const column of [...after.columns]) {
    if (!isRelation(column)) continue;
    const config = configOf(column);
    const targetId = targetIdOf(column);
    const target = targetOf(targetId);
    if (!target) continue; // 目标已删除：保留原值，界面显示为失效
    const reverse = target.columns.find(item => item.id === config.reverseColumnId);
    const reverseId =
      isRelation(reverse) &&
      targetIdOf(reverse) === tableId &&
      configOf(reverse).reverseColumnId === column.id
        ? reverse.id
        : undefined;
    if (config.reverseColumnId && !reverseId) setConfig(after, column.id, withoutReverse(config));
    if (targetId === tableId) continue;
    const existed = isRelation(beforeColumns.get(column.id));
    const valid = new Set(target.rows.map(item => item.id));
    for (let index = 0; index < after.rows.length; index++) {
      const row = after.rows[index];
      const stored = row[column.id];
      const ids = idsOf(stored).filter(id => valid.has(id));
      const next = config.limit === "one" ? ids.slice(0, 1) : ids;
      if ((stored !== undefined && stored !== null) || next.length)
        if (JSON.stringify(next) !== JSON.stringify(stored))
          after.rows[index] = { ...row, [column.id]: next };
    }
    if (!reverseId || !reverse) continue;
    const rows = applyRelationDelta(
      existed ? (before?.rows ?? []) : [],
      after.rows,
      column,
      reverse,
      target.rows
    );
    if (rows !== target.rows) {
      target.rows = rows;
      dirty.add(targetId);
    }
  }

  for (const id of dirty) {
    const entry = others.get(id);
    if (entry) writeTable(db, id, entry.table, entry.columnsChanged);
  }
  return dirty;
}

/**
 * 表删去若干行后，清除所有关联列（含其他表与本表自关联）中指向这些行的 id。
 * 双向关联的对方反向列也以本表为目标，同一规则一并覆盖。返回改写过的其他表 id。
 */
export function removeRowReferences(
  db: Database.Database,
  tableId: number,
  removedRowIds: readonly string[],
  self: TableData
): Set<number> {
  const dirty = new Set<number>();
  if (!removedRowIds.length) return dirty;
  const removed = new Set(removedRowIds);
  const strip = (table: TableData) => {
    let changed = false;
    const columns = table.columns.filter(
      column => isRelation(column) && configOf(column).targetTableId === tableId
    );
    if (!columns.length) return false;
    table.rows = table.rows.map(row => {
      let next = row;
      for (const column of columns) {
        const ids = idsOf(row[column.id]);
        if (!ids.some(id => removed.has(id))) continue;
        next = { ...next, [column.id]: ids.filter(id => !removed.has(id)) };
        changed = true;
      }
      return next;
    });
    return changed;
  };
  strip(self);
  // 用 JSON 字段预筛，不依赖导入数据的空白或数字序列化方式。
  const candidates = db
    .prepare(
      "SELECT DISTINCT t.id FROM data_tables t, json_each(t.columns) c WHERE t.id != ? AND t.ref_count > 0 AND json_extract(c.value, '$.type') = 'relation' AND json_extract(c.value, '$.config.targetTableId') = ?"
    )
    .all(tableId, tableId) as Array<{ id: number }>;
  for (const { id } of candidates) {
    const target = loadTarget(db, id);
    if (!target) continue;
    const table = { columns: target.columns, rows: target.rows };
    if (strip(table)) {
      writeTable(db, id, table, false);
      dirty.add(id);
    }
  }
  return dirty;
}

interface RowReferenceChange {
  sourceId: number;
  rowId: string;
  columnId: string;
  config: string;
  before: string[];
  after: string[];
}

export function collectRowReferenceChanges(
  db: Database.Database,
  owner: number,
  removedIds: readonly string[],
  includeSelf = false
): RowReferenceChange[] {
  if (!removedIds.length) return [];
  const removed = new Set(removedIds);
  const candidates = db
    .prepare(
      "SELECT DISTINCT t.id FROM data_tables t, json_each(t.columns) c WHERE t.ref_count > 0 AND json_extract(c.value, '$.type') = 'relation' AND json_extract(c.value, '$.config.targetTableId') = ?"
    )
    .all(owner) as Array<{ id: number }>;
  const changes: RowReferenceChange[] = [];
  for (const { id } of candidates) {
    if (!includeSelf && id === owner) continue;
    const source = loadTarget(db, id);
    if (!source) continue;
    for (const column of source.columns) {
      if (!isRelation(column) || targetIdOf(column) !== owner) continue;
      for (const row of source.rows) {
        const before = idsOf(row[column.id]);
        const after = before.filter(id => !removed.has(id));
        if (before.length === after.length) continue;
        changes.push({
          sourceId: id,
          rowId: row.id,
          columnId: column.id,
          config: JSON.stringify(column.config),
          before,
          after,
        });
      }
    }
  }
  return changes;
}

export function serializeRowReferenceUndo(
  db: Database.Database,
  owner: number,
  changes: RowReferenceChange[]
): string | undefined {
  if (!changes.length) return undefined;
  const sources = new Map<number, ReturnType<typeof loadTarget>>();
  return JSON.stringify({
    owner,
    changes: changes.map(change => {
      if (!sources.has(change.sourceId))
        sources.set(change.sourceId, loadTarget(db, change.sourceId));
      const row = sources.get(change.sourceId)?.rows.find(row => row.id === change.rowId);
      return { ...change, after: idsOf(row?.[change.columnId]) };
    }),
  });
}

const stringIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === "string");

function isRowReferenceChange(value: unknown): value is RowReferenceChange {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.sourceId === "number" &&
    Number.isSafeInteger(item.sourceId) &&
    item.sourceId > 0 &&
    typeof item.rowId === "string" &&
    typeof item.columnId === "string" &&
    typeof item.config === "string" &&
    stringIds(item.before) &&
    stringIds(item.after)
  );
}

export function restoreRowReferences(
  db: Database.Database,
  owner: number,
  insertedIds: readonly string[],
  receipt: string
): Set<number> {
  const parsed: unknown = JSON.parse(receipt);
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("owner" in parsed) ||
    parsed.owner !== owner ||
    !("changes" in parsed) ||
    !Array.isArray(parsed.changes)
  )
    throw new Error("DATA_TABLE_CONFLICT: 撤销关联凭据无效");
  const inserted = new Set(insertedIds);
  const dirty = new Map<number, TableData>();
  for (const raw of parsed.changes as unknown[]) {
    if (!isRowReferenceChange(raw) || raw.sourceId === owner)
      throw new Error("DATA_TABLE_CONFLICT: 撤销关联凭据无效");
    const removed = raw.before.filter((id: string) => !raw.after.includes(id));
    if (!removed.some((id: string) => inserted.has(id))) continue;
    const source = dirty.get(raw.sourceId) ?? loadTarget(db, raw.sourceId);
    const column = source?.columns.find(column => column.id === raw.columnId);
    const row = source?.rows.find(row => row.id === raw.rowId);
    if (
      !source ||
      !isRelation(column) ||
      targetIdOf(column) !== owner ||
      JSON.stringify(column.config) !== raw.config ||
      !row ||
      JSON.stringify(idsOf(row[column.id])) !== JSON.stringify(raw.after)
    )
      throw new Error("DATA_TABLE_CONFLICT: 被清理的关联已发生变化，未执行撤销");
    const restored = raw.before.filter((id: string) => raw.after.includes(id) || inserted.has(id));
    source.rows = source.rows.map(item =>
      item.id === row.id ? { ...item, [column.id]: restored } : item
    );
    dirty.set(raw.sourceId, source);
  }
  for (const [id, source] of dirty) writeTable(db, id, source, false);
  return new Set(dirty.keys());
}
