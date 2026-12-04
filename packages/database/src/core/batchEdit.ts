import type PluginManager from "../PluginManager";
import type { CellValue, ColumnDef, RowData } from "../types";
import { acceptsCellText } from "./cells";
import { emptyCellChanges, type CellChanges } from "./cellChanges";
import { cloneCellValue } from "./fill";
import { RELATION_TYPE, relationConfigOf } from "./relations";

export type BatchEditAction =
  | { kind: "set"; value: CellValue }
  | { kind: "clear" }
  | { kind: "append"; ids: readonly string[]; value?: CellValue }
  | { kind: "remove"; ids: readonly string[]; value?: CellValue };

const isBatchEditable = (column: ColumnDef, plugins: PluginManager): boolean => {
  if (acceptsCellText(column, plugins)) return true;
  if (column.readonly) return false;
  return Boolean(plugins.getPlugin(column.type)?.batchEdit);
};

/** 允许批量改值的列：过滤只读、公式/引用、未知插件以及未声明批量编辑的媒体列 */
export function editableColumnsOf(
  columns: readonly ColumnDef[],
  plugins: PluginManager
): ColumnDef[] {
  return columns.filter(column => isBatchEditable(column, plugins));
}

/** 该列是否支持「追加 / 移除」多值操作（多选列、多行关联列，或声明了 supportsAppendRemove 的扩展列） */
export function supportsMultiValueBatchMode(column: ColumnDef, plugins?: PluginManager): boolean {
  if (column.type === "multiSelect") return true;
  if (column.type === RELATION_TYPE) return relationConfigOf(column).limit !== "one";
  return Boolean(plugins?.getPlugin(column.type)?.batchEdit?.supportsAppendRemove?.(column.config));
}

const toIdArray = (value: CellValue): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** 为多行或单列多格规划批量改值补丁（一次提交、一步撤销） */
export function planBatchEdit(
  table: { rows: readonly RowData[]; plugins: PluginManager },
  rowIds: readonly string[],
  column: ColumnDef,
  action: BatchEditAction
): CellChanges {
  const changes = emptyCellChanges();
  if (!rowIds.length || !isBatchEditable(column, table.plugins)) return changes;

  const rowMap = new Map(table.rows.map(row => [row.id, row]));

  for (const rowId of rowIds) {
    const row = rowMap.get(rowId);
    if (!row) continue;

    if (action.kind === "clear") {
      changes.patches.push({ rowId, columnId: column.id, value: null });
      continue;
    }

    if (action.kind === "set") {
      let next = table.plugins.transformBeforeSave(
        column.type,
        cloneCellValue(action.value),
        column.config
      );
      if (column.type === RELATION_TYPE && Array.isArray(next)) {
        const ids = [...new Set(toIdArray(next))];
        next = relationConfigOf(column).limit === "one" ? ids.slice(0, 1) : ids;
      } else if (column.type === "multiSelect" && Array.isArray(next)) {
        next = [...new Set(toIdArray(next))];
      }
      changes.patches.push({ rowId, columnId: column.id, value: next });
      continue;
    }

    if (!supportsMultiValueBatchMode(column, table.plugins)) continue;
    const customMerge = table.plugins.getPlugin(column.type)?.batchEdit?.merge;
    if (customMerge) {
      const merged = customMerge(
        row[column.id],
        cloneCellValue(action.value),
        action.kind,
        column.config
      );
      changes.patches.push({ rowId, columnId: column.id, value: merged });
      continue;
    }
    const current = toIdArray(row[column.id]);
    if (action.kind === "append") {
      const merged = [...current];
      for (const id of action.ids) {
        if (!merged.includes(id)) merged.push(id);
      }
      changes.patches.push({ rowId, columnId: column.id, value: merged });
    } else if (action.kind === "remove") {
      const toRemove = new Set(action.ids);
      const next = current.filter(id => !toRemove.has(id));
      changes.patches.push({ rowId, columnId: column.id, value: next });
    }
  }

  return changes;
}
