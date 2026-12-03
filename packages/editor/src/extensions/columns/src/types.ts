import type { Descendant } from "slate";
import type { BlockElement, IBlockPanelListItem } from "@tau/editor/api";

export const MAX_COLUMNS = 4;
export const MIN_COLUMN_RATIO = 0.16;
export const COLUMN_SNAP_POINTS = [0.25, 1 / 3, 0.5, 2 / 3, 0.75] as const;
export const COLUMN_SNAP_TOLERANCE = 0.025;

export interface ColumnElement {
  type: "column";
  /** 相对列宽权重；省略时按 1 处理。 */
  weight?: number;
  children: Descendant[];
}

export interface ColumnsElement {
  type: "columns";
  children: ColumnElement[];
}

export type ColumnsBlockChild = BlockElement;
export type { IBlockPanelListItem };

export function normalizeColumnWeight(weight: unknown): number {
  if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0) return 1;
  return weight;
}

export function roundColumnWeight(weight: number): number {
  return Math.round(weight * 100) / 100;
}
