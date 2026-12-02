import type { CellCoord, CellValue, ColumnDef } from "../types";
import { type RawCell, acceptsCellText, createCellConverter, rawToText } from "./cells";
import {
  type CellChanges,
  type TableContext,
  convertContextOf,
  blankRow,
  emptyCellChanges,
  inferNewColumn,
  writeBlock,
} from "./cellChanges";
import { inferField } from "./infer";

export const IMPORT_ROW_LIMIT = 50_000;

/** 文件里一列的去向 */
export type ImportTarget =
  | { kind: "column"; columnId: string }
  | { kind: "new"; title: string; type: string; config?: unknown }
  | { kind: "skip" };

/** 与已有行重名时：新增一行 / 按某列匹配后更新（空值不覆盖）/ 跳过 */
export type ImportDuplicate =
  | { mode: "append" }
  | { mode: "update"; columnId: string }
  | { mode: "skip"; columnId: string };

export interface ImportSource {
  headers: string[];
  /** 数据行（不含表头） */
  records: RawCell[][];
}

/** 每个来源列导入后会发生什么，供对话框逐列说明 */
export interface ImportColumnReport {
  invalid: number;
  newOptions: string[];
  /** 这一列不接受写入（公式、引用等） */
  skipped: boolean;
}

export interface ImportPlan {
  changes: CellChanges;
  invalid: CellCoord[];
  columns: ImportColumnReport[];
  inserted: number;
  updated: number;
  skippedRows: number;
  /** 撤销这次导入所需的信息 */
  undo: ImportUndo;
}

export interface ImportUndo {
  insertedRowIds: string[];
  /** 被更新的格子：撤销时只还原仍等于导入值的格子 */
  updatedCells: { rowId: string; columnId: string; before: CellValue; after: CellValue }[];
  addedColumnIds: string[];
  /** 列类型改变后不再恢复旧配置；配置恢复保留导入后的修改 */
  columnConfigs: { columnId: string; type: string; before: unknown; after: unknown }[];
}

const optionNames = (config: unknown) =>
  new Set(
    ((config as { options?: { name: string }[] } | undefined)?.options ?? []).map(o => o.name)
  );

function assertImportSize(source: ImportSource) {
  if (source.records.length > IMPORT_ROW_LIMIT)
    throw new Error(`一次最多导入 ${IMPORT_ROW_LIMIT} 行`);
}

function importMatcher(table: TableContext, targets: readonly ImportTarget[], columnId: string) {
  const column = table.columns.find(item => item.id === columnId);
  const sourceIndex = targets.findIndex(
    target => target.kind === "column" && target.columnId === columnId
  );
  if (!column || sourceIndex < 0 || !acceptsCellText(column, table.plugins)) return () => undefined;
  const keyOf = (value: CellValue) => {
    const loaded = table.plugins.transformAfterLoad(column.type, value, column.config);
    if (loaded === null || loaded === undefined || loaded === "") return "";
    if (column.type === "date") {
      const start = (loaded as { start?: number | null }).start;
      if (start == null) return "";
      const day = new Date(start);
      return String(
        (column.config as { showTime?: boolean })?.showTime
          ? start
          : new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
      );
    }
    return typeof loaded === "string" ? loaded.trim() : JSON.stringify(loaded);
  };
  const existing = new Map<string, string>();
  for (const row of table.rows) {
    const key = keyOf(row[columnId]);
    if (key && !existing.has(key)) existing.set(key, row.id);
  }
  const convert = createCellConverter(column, convertContextOf(table));
  return (record: readonly RawCell[]) => {
    const result = convert(record[sourceIndex] ?? null);
    return result.kind === "value" ? existing.get(keyOf(result.value)) : undefined;
  };
}

/** 预览重复数只执行匹配，不构造整份导入计划 */
export function countImportMatches(
  table: TableContext,
  source: ImportSource,
  targets: readonly ImportTarget[],
  columnId: string
): number {
  const match = importMatcher(table, targets, columnId);
  return source.records.reduce((count, record) => count + (match(record) ? 1 : 0), 0);
}

/** 默认去向：同名列对上，否则新建列（类型按内容推断），全空的列不导入 */
export function defaultImportTargets(
  source: ImportSource,
  columns: readonly ColumnDef[]
): ImportTarget[] {
  return source.headers.map((header, index) => {
    const name = header.trim();
    const same = columns.find(column => column.title.trim() === name);
    if (same) return { kind: "column", columnId: same.id };
    const cells = source.records.map(row => row[index] ?? null);
    if (cells.every(cell => cell === null || rawToText(cell).trim() === ""))
      return { kind: "skip" };
    const field = inferField(cells);
    return {
      kind: "new",
      title: name || `列 ${index + 1}`,
      type: field.type,
      config: field.config,
    };
  });
}

/**
 * 导入到已有表：按每列的去向转换，新列追加到末尾，重名按 duplicate 处理。
 * 更新已有行时文件里的空值不覆盖原值。整次导入是一组 CellChanges。
 */
export function planImport(
  table: TableContext,
  source: ImportSource,
  targets: readonly ImportTarget[],
  duplicate: ImportDuplicate
): ImportPlan {
  assertImportSize(source);
  const changes = emptyCellChanges();
  const titles = new Set(table.columns.map(column => column.title));
  const byId = new Map(table.columns.map(column => [column.id, column]));
  const mapped: { sourceIndex: number; column: ColumnDef }[] = [];
  targets.forEach((target, sourceIndex) => {
    if (target.kind === "skip") return;
    if (target.kind === "column") {
      const column = byId.get(target.columnId);
      if (column) mapped.push({ sourceIndex, column });
      return;
    }
    const column = inferNewColumn([], titles, target.title);
    column.type = target.type;
    column.config = target.config;
    changes.addColumns.push(column);
    mapped.push({ sourceIndex, column });
  });

  const match =
    duplicate.mode === "append"
      ? () => undefined
      : importMatcher(table, targets, duplicate.columnId);

  const rowIds: string[] = [];
  const records: RawCell[][] = [];
  const updatedIds = new Set<string>();
  let updated = 0;
  let skippedRows = 0;
  for (const record of source.records) {
    const matchedId = match(record);
    if (matchedId && duplicate.mode === "skip") {
      skippedRows++;
      continue;
    }
    if (matchedId && duplicate.mode === "update") {
      updated++;
      rowIds.push(matchedId);
      updatedIds.add(matchedId);
    } else {
      const row = blankRow(table.columns);
      changes.insertRows.push(row);
      rowIds.push(row.id);
    }
    records.push(record);
  }

  const { invalid } = writeBlock(
    table,
    { rowIds, columns: mapped.map(item => item.column) },
    records.map(record => mapped.map(entry => record[entry.sourceIndex] ?? null)),
    changes,
    { keepOnEmpty: updatedIds }
  );
  const reports: ImportColumnReport[] = targets.map(() => ({
    invalid: 0,
    newOptions: [],
    skipped: false,
  }));
  const invalidCounts = new Map<string, number>();
  for (const cell of invalid)
    invalidCounts.set(cell.columnId, (invalidCounts.get(cell.columnId) ?? 0) + 1);
  for (const { sourceIndex, column } of mapped) {
    const report = reports[sourceIndex];
    report.invalid = invalidCounts.get(column.id) ?? 0;
    report.skipped = !acceptsCellText(column, table.plugins);
    const before = optionNames(column.config);
    const after =
      changes.columnConfigs[column.id] ?? changes.addColumns.find(c => c.id === column.id)?.config;
    report.newOptions = [...optionNames(after)].filter(name => !before.has(name));
  }

  const rowsById = new Map(table.rows.map(row => [row.id, row]));
  return {
    changes,
    invalid,
    columns: reports,
    inserted: changes.insertRows.length,
    updated,
    skippedRows,
    undo: {
      insertedRowIds: changes.insertRows.map(row => row.id),
      updatedCells: changes.patches.map(({ rowId, columnId, value }) => ({
        rowId,
        columnId,
        before: rowsById.get(rowId)?.[columnId] ?? null,
        after: value,
      })),
      addedColumnIds: changes.addColumns.map(column => column.id),
      columnConfigs: Object.entries(changes.columnConfigs).map(([columnId, after]) => ({
        columnId,
        type: byId.get(columnId)!.type,
        before: byId.get(columnId)?.config,
        after,
      })),
    },
  };
}

/** 首行像表头：都是非空文字、互不相同，且不全是数字 */
export function detectHeader(rows: readonly (readonly RawCell[])[]): boolean {
  const [first, second] = rows;
  if (!first?.length || !second) return Boolean(first?.length);
  const texts = first.map(cell => (typeof cell === "string" ? cell.trim() : ""));
  if (texts.some(text => !text)) return false;
  if (new Set(texts).size !== texts.length) return false;
  return !texts.every(text => /^[-+]?\d[\d,.]*$/.test(text));
}

/** 工作表 → 表头与数据行；没有表头时列名为「列 1、列 2…」，整行为空的跳过 */
export function sheetToSource(rows: readonly RawCell[][], hasHeader: boolean): ImportSource {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const header = hasHeader ? (rows[0] ?? []) : [];
  const headers = Array.from({ length: width }, (_, index) => {
    const text = header[index];
    return typeof text === "string" && text.trim() ? text.trim() : `列 ${index + 1}`;
  });
  const records = (hasHeader ? rows.slice(1) : rows)
    .filter(row => row.some(cell => cell !== null && rawToText(cell).trim() !== ""))
    .map(row => Array.from({ length: width }, (_, index) => row[index] ?? null));
  return { headers, records };
}

/**
 * 导入为新数据库：每列按内容推断类型（可被 overrides 覆盖），第一列为主列。
 * 返回可直接写入新表的列与行，以及每列转换不了的个数。
 */
export function buildImportedTable(
  context: Omit<TableContext, "columns" | "rows">,
  source: ImportSource,
  overrides: readonly (Partial<{ type: string; config: unknown; skip: boolean }> | undefined)[] = []
): { columns: ColumnDef[]; rows: ReturnType<typeof blankRow>[]; invalid: number[] } {
  assertImportSize(source);
  const titles = new Set<string>();
  const kept = source.headers
    .map((header, index) => ({ header, index }))
    .filter(item => !overrides[item.index]?.skip);
  const columns = kept.map(({ header, index }, order) => {
    const cells = source.records.map(row => row[index] ?? null);
    const column = inferNewColumn(cells, titles, header || `列 ${index + 1}`);
    const override = overrides[index];
    if (override?.type) {
      column.type = override.type;
      column.config = override.config;
    }
    if (order === 0) column.isPrimary = true;
    return column;
  });
  const table: TableContext = { ...context, columns: [], rows: [] };
  const changes = emptyCellChanges();
  for (const column of columns) changes.addColumns.push(column);
  const rows = source.records.map(() => blankRow([]));
  changes.insertRows.push(...rows);
  const report = writeBlock(
    table,
    { rowIds: rows.map(row => row.id), columns },
    source.records.map(record => kept.map(item => record[item.index] ?? null)),
    changes
  );
  return {
    columns,
    rows,
    invalid: columns.map(
      column => report.invalid.filter(cell => cell.columnId === column.id).length
    ),
  };
}
