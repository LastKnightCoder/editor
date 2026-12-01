import type { LookupColumnConfig, RelationColumnConfig } from "@tau/shared/database-types";
import type PluginManager from "../PluginManager";
import type { CellValue, ColumnDef, RowData } from "../types";
import { aggregate } from "./formula/aggregate";
import { defaultScalar } from "./formula/context";
import { FORMULA_TYPE, deriveFormulaRows } from "./formula/derive";
import type { Scalar, ValueType } from "./formula/types";

export const RELATION_TYPE = "relation";
export const LOOKUP_TYPE = "lookup";

/** 值只在投影中派生、不落存储行的字段类型 */
export const isDerivedFieldType = (type: string) => type === FORMULA_TYPE || type === LOOKUP_TYPE;

/** 关联目标表的快照：宿主按本表关联列声明的目标读取 */
export interface RelatedTable {
  id: number;
  title: string;
  columns: ColumnDef[];
  rows: RowData[];
}

export interface RelatedTables {
  /** 本实例对应的表；自关联时直接用实例内的最新行 */
  selfId?: number;
  tables: ReadonlyMap<number, RelatedTable>;
  /** 已确认不存在的目标表；尚未读到的表不在这里，按空值显示 */
  missing: ReadonlySet<number>;
}

export const emptyRelated: RelatedTables = Object.freeze({
  tables: new Map<number, RelatedTable>(),
  missing: new Set<number>(),
});

/** 引用列在派生行里的值：只存在于投影，不进存储 */
export interface LookupCellValue {
  /** 原样显示时为各关联行的目标字段值（按关联顺序），汇总时为空数组 */
  values: CellValue[];
  value: Scalar;
  error?: string;
}

export const isLookupCell = (value: unknown): value is LookupCellValue =>
  typeof value === "object" &&
  value !== null &&
  "values" in value &&
  Array.isArray((value as LookupCellValue).values);

export const relationConfigOf = (column: ColumnDef): Partial<RelationColumnConfig> =>
  (column.config as Partial<RelationColumnConfig> | undefined) ?? {};

export const lookupConfigOf = (column: ColumnDef): Partial<LookupColumnConfig> =>
  (column.config as Partial<LookupColumnConfig> | undefined) ?? {};

/** 关联格子的值：只保留字符串 id，去重并保持顺序 */
export function relationIdsOf(value: CellValue): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === "string" && id !== ""))];
}

/** 派生行里关联列目标行标题的键；只用于搜索、筛选、排序与分组，不进存储 */
export const relationTitlesKey = (columnId: string) => `__relationTitles:${columnId}`;

export function relationTitlesOf(row: RowData, columnId: string): string[] {
  const titles = row[relationTitlesKey(columnId)];
  return Array.isArray(titles) ? (titles as string[]) : [];
}

export function primaryColumnOf(columns: readonly ColumnDef[]): ColumnDef | undefined {
  return columns.find(column => column.isPrimary) ?? columns[0];
}

export function relationTargetIds(columns: readonly ColumnDef[]): number[] {
  const ids = columns
    .filter(column => column.type === RELATION_TYPE)
    .map(column => relationConfigOf(column).targetTableId)
    .filter((id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0);
  return [...new Set(ids)];
}

/** 关联 / 引用列整列失效的原因（表头提示用）；正常或目标尚未读到时返回 null */
export function relationColumnIssue(
  column: ColumnDef,
  columns: readonly ColumnDef[],
  related: RelatedTables
): string | null {
  if (column.type === RELATION_TYPE) {
    const id = relationConfigOf(column).targetTableId;
    return typeof id === "number" && related.missing.has(id) ? "关联的数据库已删除" : null;
  }
  if (column.type !== LOOKUP_TYPE) return null;
  const config = lookupConfigOf(column);
  const relation = columns.find(item => item.id === config.relationColumnId);
  if (!relation || relation.type !== RELATION_TYPE) return "关联列已不存在";
  const targetId = relationConfigOf(relation).targetTableId;
  if (typeof targetId !== "number") return "关联列已不存在";
  if (related.missing.has(targetId)) return "关联的数据库已删除";
  const table = targetId === related.selfId ? { columns } : (related.tables.get(targetId) ?? null);
  if (!table) return null;
  const target = table.columns.find(item => item.id === config.targetColumnId);
  if (!target) return "引用的字段已不存在";
  if (target.type === LOOKUP_TYPE) return "不能引用另一个引用列";
  return null;
}

/** 引用列的结果值类型：原样显示按文本参与运算，汇总均为数字 */
export function lookupValueType(column: ColumnDef): ValueType {
  return (lookupConfigOf(column).op ?? "show") === "show" ? "text" : "number";
}

interface TableIndex {
  table: RelatedTable;
  byId: Map<string, RowData>;
}

/** 按当前列定义解析关联目标；自关联取实例内的行 */
function resolveTarget(
  targetId: number | undefined,
  related: RelatedTables,
  self: { columns: readonly ColumnDef[]; rows: readonly RowData[] },
  plugins: PluginManager,
  cache: Map<number, TableIndex | null>
): TableIndex | null {
  if (typeof targetId !== "number") return null;
  if (cache.has(targetId)) return cache.get(targetId) ?? null;
  const table =
    targetId === related.selfId
      ? {
          id: targetId,
          title: related.tables.get(targetId)?.title ?? "",
          columns: [...self.columns],
          rows: [...self.rows],
        }
      : related.tables.get(targetId);
  if (!table) {
    cache.set(targetId, null);
    return null;
  }
  // 目标表的公式列先派生，引用公式列时取到结果
  const rows = deriveFormulaRows(table.rows, table.columns, plugins);
  const index = { table: { ...table, rows }, byId: new Map(rows.map(row => [row.id, row])) };
  cache.set(targetId, index);
  return index;
}

function scalarOf(value: CellValue, column: ColumnDef, plugins: PluginManager): Scalar {
  const plugin = plugins.getPlugin(column.type);
  const valueType = plugins.getValueType(column);
  // 不参与运算的字段只用于计数类汇总：非空记 1，界面不对它开放数值汇总
  if (!plugin || !valueType)
    return value === null || value === undefined || value === "" ? null : 1;
  const loaded = plugins.transformAfterLoad(column.type, value, column.config);
  return plugin.toScalar ? plugin.toScalar(loaded, column) : defaultScalar(loaded, valueType);
}

interface DeriveCache {
  related: RelatedTables;
  plugins: PluginManager;
  /** 自关联时派生结果还依赖本表全部行 */
  rows: RowData[] | null;
  byRow: WeakMap<RowData, RowData>;
}

const deriveCaches = new WeakMap<readonly ColumnDef[], DeriveCache>();

/**
 * 给行补上关联标题与引用列的值，供展示、筛选、排序、公式与表尾汇总使用。
 * 派生结果只在投影中存在；本表没有关联列时原样返回。列、关联快照与（自关联时）
 * 全部行不变时，同一源行复用同一派生对象，下游公式缓存随之命中。
 */
export function deriveRelatedRows(
  rows: RowData[],
  columns: readonly ColumnDef[],
  related: RelatedTables,
  plugins: PluginManager
): RowData[] {
  const relations = columns.filter(column => column.type === RELATION_TYPE);
  const lookups = columns.filter(column => column.type === LOOKUP_TYPE);
  if (!relations.length && !lookups.length) return rows;
  const selfRelated =
    related.selfId !== undefined &&
    relations.some(column => relationConfigOf(column).targetTableId === related.selfId);
  const previous = deriveCaches.get(columns);
  const reusable =
    previous &&
    previous.related === related &&
    previous.plugins === plugins &&
    (!selfRelated || previous.rows === rows);
  const cached: DeriveCache = reusable
    ? previous
    : { related, plugins, rows: selfRelated ? rows : null, byRow: new WeakMap() };
  if (!reusable) deriveCaches.set(columns, cached);
  const missing = rows.filter(row => !cached.byRow.has(row));
  if (missing.length) {
    const derived = deriveUncached(missing, columns, relations, lookups, related, plugins, rows);
    missing.forEach((row, index) => cached.byRow.set(row, derived[index]));
  }
  return rows.map(row => cached.byRow.get(row) ?? row);
}

function deriveUncached(
  rows: RowData[],
  columns: readonly ColumnDef[],
  relations: ColumnDef[],
  lookups: ColumnDef[],
  related: RelatedTables,
  plugins: PluginManager,
  allRows: RowData[]
): RowData[] {
  const cache = new Map<number, TableIndex | null>();
  const self = { columns, rows: allRows };
  const targetOf = (column: ColumnDef) =>
    resolveTarget(relationConfigOf(column).targetTableId, related, self, plugins, cache);
  const columnById = new Map(columns.map(column => [column.id, column]));

  type LookupPlan =
    | { id: string; error: string }
    | {
        id: string;
        relationId: string;
        index: TableIndex;
        target: ColumnDef;
        op: NonNullable<LookupColumnConfig["op"]>;
      }
    | { id: string; pending: true };
  const plans: LookupPlan[] = lookups.map(column => {
    const issue = relationColumnIssue(column, columns, related);
    if (issue) return { id: column.id, error: issue };
    const config = lookupConfigOf(column);
    const relation = columnById.get(config.relationColumnId ?? "");
    const index = relation ? targetOf(relation) : null;
    const target = index?.table.columns.find(item => item.id === config.targetColumnId);
    if (!relation || !index || !target) return { id: column.id, pending: true };
    return { id: column.id, relationId: relation.id, index, target, op: config.op ?? "show" };
  });

  return rows.map(row => {
    const derived: RowData = { ...row };
    for (const column of relations) {
      const index = targetOf(column);
      const primary = index ? primaryColumnOf(index.table.columns) : undefined;
      derived[relationTitlesKey(column.id)] = relationIdsOf(row[column.id]).flatMap(id => {
        const target = index?.byId.get(id);
        if (!target) return [];
        return [primary ? plugins.getCellText(target[primary.id], primary) : ""];
      });
    }
    for (const plan of plans) {
      if ("error" in plan) {
        derived[plan.id] = { values: [], value: null, error: plan.error } satisfies LookupCellValue;
        continue;
      }
      if ("pending" in plan) {
        derived[plan.id] = { values: [], value: null } satisfies LookupCellValue;
        continue;
      }
      const targets = relationIdsOf(row[plan.relationId]).flatMap(id => {
        const target = plan.index.byId.get(id);
        return target ? [target] : [];
      });
      if (plan.op === "show") {
        const values = targets.map(target => target[plan.target.id]);
        const text = values
          .map(value => plugins.getCellText(value, plan.target))
          .filter(Boolean)
          .join("、");
        derived[plan.id] = { values, value: text || null } satisfies LookupCellValue;
        continue;
      }
      const scalars = targets.map(target => scalarOf(target[plan.target.id], plan.target, plugins));
      const result = aggregate(plan.op, scalars);
      derived[plan.id] = result.ok
        ? ({ values: [], value: result.value.value } satisfies LookupCellValue)
        : ({ values: [], value: null, error: result.error.message } satisfies LookupCellValue);
    }
    return derived;
  });
}
