import type { LookupColumnConfig, RelationColumnConfig } from "@tau/shared/database-types";
import type PluginManager from "../PluginManager";
import type { CellValue, ColumnDef, RowData } from "../types";
import { aggregate } from "./formula/aggregate";
import { defaultScalar } from "./formula/context";
import { FORMULA_TYPE, formulaConfigOf } from "./formula/derive";
import { createFormulaContext } from "./formula/context";
import { validateFormula } from "./formula/validate";
import { evaluateExpr } from "./formula/evaluate";
import type { FormulaContext } from "./formula/types";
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

export type RelationIssue =
  | "target-missing"
  | "relation-missing"
  | "field-missing"
  | "lookup-target"
  | "cycle"
  | "not-numeric"
  | "dependency";

/** 引用列在派生行里的值：只存在于投影，不进存储 */
export interface LookupCellValue {
  /** 原样显示时为各关联行的目标字段值（按关联顺序），汇总时为空数组 */
  values: CellValue[];
  /** 原样引用的逐项显示文本，与非空值的目标字段格式一致。 */
  displayValues?: string[];
  value: Scalar;
  error?: RelationIssue;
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
  related: RelatedTables,
  plugins?: PluginManager
): RelationIssue | null {
  if (column.type === RELATION_TYPE) {
    const id = relationConfigOf(column).targetTableId;
    return typeof id === "number" && related.missing.has(id) ? "target-missing" : null;
  }
  if (column.type !== LOOKUP_TYPE) return null;
  const config = lookupConfigOf(column);
  const relation = columns.find(item => item.id === config.relationColumnId);
  if (!relation || relation.type !== RELATION_TYPE) return "relation-missing";
  const targetId = relationConfigOf(relation).targetTableId;
  if (typeof targetId !== "number") return "relation-missing";
  if (related.missing.has(targetId)) return "target-missing";
  const table = targetId === related.selfId ? { columns } : (related.tables.get(targetId) ?? null);
  if (!table) return null;
  const target = table.columns.find(item => item.id === config.targetColumnId);
  if (!target) return "field-missing";
  if (target.type === LOOKUP_TYPE) return "lookup-target";
  if (
    plugins &&
    config.op &&
    !["show", "countAll", "countEmpty", "countNonEmpty", "unique"].includes(config.op) &&
    plugins.getValueType(target) !== "number"
  )
    return "not-numeric";
  return null;
}

/** 引用列的结果值类型：原样显示按文本参与运算，汇总均为数字 */
export function lookupValueType(column: ColumnDef): ValueType {
  return (lookupConfigOf(column).op ?? "show") === "show" ? "text" : "number";
}

interface TableIndex {
  table: RelatedTable;
  byId: Map<string, RowData>;
  context: FormulaContext;
}

function scalarOf(value: CellValue, column: ColumnDef, plugins: PluginManager): Scalar {
  const plugin = plugins.getPlugin(column.type);
  const valueType = plugins.getValueType(column);
  if (!plugin || !valueType)
    return value == null || value === "" || (Array.isArray(value) && !value.length)
      ? null
      : JSON.stringify(value);
  const loaded = plugins.transformAfterLoad(column.type, value, column.config);
  return plugin.toScalar ? plugin.toScalar(loaded, column) : defaultScalar(loaded, valueType);
}

interface DeriveCache {
  related: RelatedTables;
  plugins: PluginManager;
  rows: RowData[] | null;
  byRow: WeakMap<RowData, RowData>;
}
const deriveCaches = new WeakMap<readonly ColumnDef[], DeriveCache>();

/** 关联与公式按实际字段依赖求值；缓存只依赖不可变的列、行与宿主快照。 */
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
    [...columns, ...[...related.tables.values()].flatMap(table => table.columns)].some(
      column =>
        column.type === RELATION_TYPE && relationConfigOf(column).targetTableId === related.selfId
    );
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
    const derive = createRelationDeriver(rows, columns, related, plugins);
    for (const row of missing) cached.byRow.set(row, derive(row));
  }
  return rows.map(row => cached.byRow.get(row) ?? row);
}

function createRelationDeriver(
  rows: RowData[],
  columns: readonly ColumnDef[],
  related: RelatedTables,
  plugins: PluginManager
): (row: RowData) => RowData {
  const selfId = related.selfId ?? -1;
  const self: RelatedTable = {
    id: selfId,
    title: related.tables.get(selfId)?.title ?? "",
    columns: [...columns],
    rows,
  };
  const tables = new Map(related.tables);
  tables.set(selfId, self);
  const indices = new Map<number, TableIndex>();
  for (const table of tables.values())
    indices.set(table.id, {
      table,
      byId: new Map(table.rows.map(row => [row.id, row])),
      context: createFormulaContext(table.columns, plugins),
    });
  const root = indices.get(selfId);
  if (!root) throw new Error("关联派生缺少本表索引");
  const cache = new WeakMap<RowData, Map<string, CellValue>>();
  const visiting = new WeakMap<RowData, Set<string>>();
  const failure = (error: RelationIssue): LookupCellValue => ({ values: [], value: null, error });
  const read = (index: TableIndex, row: RowData, column: ColumnDef): CellValue => {
    if (column.type !== LOOKUP_TYPE && column.type !== FORMULA_TYPE) return row[column.id];
    const values = cache.get(row) ?? new Map<string, CellValue>();
    cache.set(row, values);
    if (values.has(column.id)) return values.get(column.id);
    const active = visiting.get(row) ?? new Set<string>();
    visiting.set(row, active);
    if (active.has(column.id))
      return column.type === LOOKUP_TYPE ? failure("cycle") : { value: null, error: "cycle" };
    active.add(column.id);
    const result =
      column.type === LOOKUP_TYPE ? lookup(index, row, column) : formula(index, row, column);
    active.delete(column.id);
    values.set(column.id, result);
    return result;
  };
  const formula = (index: TableIndex, row: RowData, column: ColumnDef): CellValue => {
    const { expr } = formulaConfigOf(column);
    let dependency: string | undefined;
    const context: FormulaContext = {
      resolveColumn: id => {
        const ref = index.context.resolveColumn(id);
        const field = index.table.columns.find(item => item.id === id);
        if (!ref || !field) return ref;
        return {
          ...ref,
          read: () => {
            const value = read(index, row, field);
            if (
              value &&
              typeof value === "object" &&
              "error" in value &&
              typeof value.error === "string"
            )
              dependency = value.error;
            return ref.read({ ...row, [id]: value });
          },
        };
      },
    };
    const valid = validateFormula(expr, context);
    if (!valid.ok || !expr)
      return { value: null, error: valid.ok ? "还有没填完的地方" : valid.error.message };
    const result = evaluateExpr(expr, row, context);
    if (dependency) return { value: null, error: dependency };
    return result.ok ? { value: result.value } : { value: null, error: result.error.message };
  };
  const lookup = (index: TableIndex, row: RowData, column: ColumnDef): LookupCellValue => {
    const issue = relationColumnIssue(
      column,
      index.table.columns,
      { ...related, tables, selfId: index.table.id },
      plugins
    );
    if (issue) return failure(issue);
    const config = lookupConfigOf(column);
    const relation = index.table.columns.find(item => item.id === config.relationColumnId);
    const targetIndex = relation
      ? indices.get(relationConfigOf(relation).targetTableId ?? -2)
      : undefined;
    const field = targetIndex?.table.columns.find(item => item.id === config.targetColumnId);
    if (!relation || !targetIndex || !field) return { values: [], value: null };
    const cells = relationIdsOf(row[relation.id]).flatMap(id => {
      const target = targetIndex.byId.get(id);
      return target ? [read(targetIndex, target, field)] : [];
    });
    for (const cell of cells)
      if (cell && typeof cell === "object" && "error" in cell && cell.error)
        return failure(cell.error === "cycle" ? "cycle" : "dependency");
    const op = config.op ?? "show";
    if (op === "show") {
      const displayValues = cells.map(cell => plugins.getCellText(cell, field)).filter(Boolean);
      return { values: cells, displayValues, value: displayValues.join("、") || null };
    }
    const result = aggregate(
      op,
      cells.map(value => scalarOf(value, field, plugins))
    );
    return result.ok ? { values: [], value: result.value.value } : failure("not-numeric");
  };
  return row => {
    const derived: RowData = { ...row };
    for (const column of columns) {
      if (column.type === LOOKUP_TYPE) derived[column.id] = read(root, row, column);
      if (column.type !== RELATION_TYPE) continue;
      const index = indices.get(relationConfigOf(column).targetTableId ?? -2);
      const primary = index ? primaryColumnOf(index.table.columns) : undefined;
      derived[relationTitlesKey(column.id)] = relationIdsOf(row[column.id]).flatMap(id => {
        const target = index?.byId.get(id);
        return target && index
          ? [primary ? plugins.getCellText(read(index, target, primary), primary) : ""]
          : [];
      });
    }
    return derived;
  };
}
