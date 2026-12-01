import type { CellInput } from "./cells";
import {
  type CellChanges,
  type CellWriteReport,
  type TableContext,
  blankRow,
  emptyCellChanges,
  inferNewColumn,
  writeBlock,
} from "./cellChanges";

/** 剪贴板比右边剩下的列宽时的处理 */
export type PasteOverflow = "create" | "truncate";

export interface PasteInput {
  /** 剪贴板内容，按行 */
  block: readonly (readonly CellInput[])[];
  /** 粘贴起点：当前视图里的行序与列序及起点位置 */
  rowIds: readonly string[];
  columnIds: readonly string[];
  start: { rowIndex: number; columnIndex: number };
  /** 选中的是多格区域且剪贴板只有一格时，填满整个区域 */
  fillTo?: { rowCount: number; columnCount: number };
  overflow?: PasteOverflow;
  /** 能否新增行与新增列 */
  allowAddRows: boolean;
  allowAddColumns: boolean;
}

export type PastePlan =
  | { kind: "ask"; extraColumns: number; availableColumns: number }
  | {
      kind: "apply";
      changes: CellChanges;
      report: CellWriteReport;
      newRows: number;
      newColumns: number;
      /** 粘贴覆盖的区域，用于粘贴后选中 */
      range: { rowIds: string[]; columnIds: string[] };
    };

/**
 * 粘贴：从起点按剪贴板的行列展开。超出现有行时新增行；超出现有列时先问
 * 是新建列（类型按内容推断）还是只粘贴放得下的列。
 */
export function planPaste(table: TableContext, input: PasteInput): PastePlan {
  let block = input.block.filter(row => row.length);
  if (!block.length) return emptyPlan();
  const single = block.length === 1 && block[0].length === 1;
  if (single && input.fillTo && (input.fillTo.rowCount > 1 || input.fillTo.columnCount > 1))
    block = Array.from({ length: input.fillTo.rowCount }, () =>
      Array.from({ length: input.fillTo!.columnCount }, () => block[0][0])
    );
  const width = block.reduce((width, row) => Math.max(width, row.length), 0);
  const available = input.columnIds.length - input.start.columnIndex;
  const extraColumns = Math.max(0, width - available);
  if (extraColumns && input.allowAddColumns && !input.overflow)
    return { kind: "ask", extraColumns, availableColumns: available };
  const createColumns = extraColumns > 0 && input.allowAddColumns && input.overflow === "create";

  const changes = emptyCellChanges();
  const byId = new Map(table.columns.map(column => [column.id, column]));
  const columns = input.columnIds
    .slice(input.start.columnIndex, input.start.columnIndex + width)
    .map(id => byId.get(id)!)
    .filter(Boolean);
  if (createColumns) {
    const titles = new Set(table.columns.map(column => column.title));
    for (let index = columns.length; index < width; index++) {
      const column = inferNewColumn(
        block.map(row => row[index] ?? null),
        titles
      );
      changes.addColumns.push(column);
      columns.push(column);
    }
  }
  const usable = block.map(row => row.slice(0, columns.length));

  const rowIds: (string | null)[] = input.rowIds.slice(
    input.start.rowIndex,
    input.start.rowIndex + usable.length
  );
  while (rowIds.length < usable.length) {
    if (!input.allowAddRows) {
      rowIds.push(null);
      continue;
    }
    const row = blankRow(table.columns);
    changes.insertRows.push(row);
    rowIds.push(row.id);
  }
  const report = writeBlock(table, { rowIds, columns }, usable, changes);
  return {
    kind: "apply",
    changes,
    report,
    newRows: changes.insertRows.length,
    newColumns: changes.addColumns.length,
    range: {
      rowIds: rowIds.filter((id): id is string => Boolean(id)),
      columnIds: columns.map(column => column.id),
    },
  };
}

const emptyPlan = (): PastePlan => ({
  kind: "apply",
  changes: emptyCellChanges(),
  report: { written: 0, invalid: [], skipped: 0 },
  newRows: 0,
  newColumns: 0,
  range: { rowIds: [], columnIds: [] },
});
