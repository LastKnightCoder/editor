import { v4 as uuid } from "uuid";
import type PluginManager from "../PluginManager";
import type { CellCoord, CellValue, ColumnDef, RowData } from "../types";
import {
  type ConvertContext,
  type CellInput,
  createCellConverter,
  prepareColumnForCells,
} from "./cells";
import { inferField } from "./infer";
import { isDerivedFieldType, type RelatedTables } from "./relations";

/** 一次批量写入：粘贴、清空与导入共用，store 一次提交、一步撤销 */
export interface CellChanges {
  /** 追加到末尾的新列 */
  addColumns: ColumnDef[];
  /** 已有列的新配置（如单选新增的选项） */
  columnConfigs: Record<string, unknown>;
  patches: { rowId: string; columnId: string; value: CellValue }[];
  /** 追加到末尾的新行 */
  insertRows: RowData[];
}

export const emptyCellChanges = (): CellChanges => ({
  addColumns: [],
  columnConfigs: {},
  patches: [],
  insertRows: [],
});

export interface CellWriteReport {
  /** 写入了值（含写空）的格子数 */
  written: number;
  /** 转换不了、已留空的格子 */
  invalid: CellCoord[];
  /** 落在不可写列上、未写入的格子数 */
  skipped: number;
}

export interface TableContext {
  columns: readonly ColumnDef[];
  rows: readonly RowData[];
  plugins: PluginManager;
  related: RelatedTables;
}

export const convertContextOf = (table: TableContext): ConvertContext => ({
  plugins: table.plugins,
  related: table.related,
  self: { columns: table.columns, rows: table.rows },
});

/** 新列：类型按将写入的值推断，标题为「列 N」并避开已有标题 */
export function inferNewColumn(
  cells: readonly CellInput[],
  existingTitles: Set<string>,
  title?: string
): ColumnDef {
  const field = inferField(cells);
  let name = title?.trim() || "";
  if (!name || existingTitles.has(name)) {
    let index = existingTitles.size + 1;
    while (existingTitles.has(`列 ${index}`)) index++;
    name = title?.trim() ? `${title.trim()} ${index}` : `列 ${index}`;
  }
  existingTitles.add(name);
  return { id: uuid(), title: name, type: field.type, width: 200, config: field.config };
}

/**
 * 把一块值写到给定的行与列：列配置先按全部值补齐（单选选项），再逐格转换。
 * 空格写空；转换不了的格子写空并记入 invalid；不可写的列跳过。
 */
export function writeBlock(
  table: TableContext,
  targets: { rowIds: (string | null)[]; columns: ColumnDef[] },
  block: readonly (readonly CellInput[])[],
  changes: CellChanges,
  options: { keepOnEmpty?: ReadonlySet<string> } = {}
): CellWriteReport {
  const report: CellWriteReport = { written: 0, invalid: [], skipped: 0 };
  const newRows = new Map(changes.insertRows.map(row => [row.id, row]));
  const ctx = convertContextOf(table);
  targets.columns.forEach((column, columnIndex) => {
    const cells = block.map(row => row[columnIndex] ?? null);
    const current = Object.hasOwn(changes.columnConfigs, column.id)
      ? { ...column, config: changes.columnConfigs[column.id] }
      : column;
    const prepared = prepareColumnForCells(current, cells, table.plugins);
    if (prepared !== current) {
      const added = changes.addColumns.find(item => item.id === column.id);
      if (added) added.config = prepared.config;
      else changes.columnConfigs[column.id] = prepared.config;
    }
    const convert = createCellConverter(prepared, ctx);
    cells.forEach((raw, rowIndex) => {
      const rowId = targets.rowIds[rowIndex];
      if (!rowId) return;
      const result = convert(raw);
      if (result.kind === "skip") {
        if (raw !== null && raw !== "") report.skipped++;
        return;
      }
      if (result.kind === "empty" && options.keepOnEmpty?.has(rowId)) return;
      const value = result.kind === "value" ? result.value : null;
      if (result.kind === "invalid") report.invalid.push({ rowId, columnId: column.id });
      const inserted = newRows.get(rowId);
      if (inserted) inserted[column.id] = value;
      else changes.patches.push({ rowId, columnId: column.id, value });
      report.written++;
    });
  });
  return report;
}

/** 新行：所有列占位为空，派生列不落值 */
export function blankRow(columns: readonly ColumnDef[], id = uuid()): RowData {
  const row: RowData = { id };
  for (const column of columns) if (!isDerivedFieldType(column.type)) row[column.id] = null;
  return row;
}
