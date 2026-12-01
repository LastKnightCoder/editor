import type { CellCoord } from "../types";

export interface CellRange {
  rowIds: string[];
  columnIds: string[];
}

/** 锚点与当前格围出的矩形，按视图里的行序与列序；任一端不在视图里时为 null */
export function rangeBetween(
  order: { rowIds: readonly string[]; columnIds: readonly string[] },
  anchor: CellCoord | null,
  focus: CellCoord | null
): CellRange | null {
  if (!focus) return null;
  const from = anchor ?? focus;
  const rows = [order.rowIds.indexOf(from.rowId), order.rowIds.indexOf(focus.rowId)];
  const columns = [order.columnIds.indexOf(from.columnId), order.columnIds.indexOf(focus.columnId)];
  if (rows.includes(-1) || columns.includes(-1)) return null;
  const [r1, r2] = rows.sort((a, b) => a - b);
  const [c1, c2] = columns.sort((a, b) => a - b);
  return {
    rowIds: order.rowIds.slice(r1, r2 + 1),
    columnIds: order.columnIds.slice(c1, c2 + 1),
  };
}

/** 选区里一格的四条边是否在选区外沿，用于画描边 */
export interface RangeEdges {
  top: boolean;
  bottom: boolean;
  left: boolean;
  right: boolean;
}

export function edgesOf(range: CellRange, rowId: string, columnId: string): RangeEdges | null {
  if (!range.rowIds.includes(rowId) || !range.columnIds.includes(columnId)) return null;
  return {
    top: range.rowIds[0] === rowId,
    bottom: range.rowIds[range.rowIds.length - 1] === rowId,
    left: range.columnIds[0] === columnId,
    right: range.columnIds[range.columnIds.length - 1] === columnId,
  };
}
