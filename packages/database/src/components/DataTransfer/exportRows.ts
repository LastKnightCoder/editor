import type PluginManager from "../../PluginManager";
import type { DatabaseStoreType } from "../../DatabaseContext";
import { emptyQuery, projectDatabase } from "../../core/projection";
import { exportMatrix, serializeCopiedCells } from "../../core/clipboard";

export type ExportScope = "view" | "all";

/**
 * 要导出的表头与行：当前视图按它的筛选、排序与列顺序；全部行按表的行序。
 * 关联、引用与公式取派生后的值。visibleOnly 时只取当前视图显示的列。
 */
function exportSelection(
  store: DatabaseStoreType,
  plugins: PluginManager,
  scope: ExportScope,
  visibleOnly: boolean
) {
  const state = store.getState();
  const projection =
    scope === "view"
      ? state.projection
      : projectDatabase(
          state.rows,
          state.columns,
          { ...state.viewConfig, filters: null, sorts: [], groupBy: null },
          emptyQuery,
          plugins,
          undefined,
          state.related
        );
  const ids = visibleOnly
    ? state.projection.columnIds
    : [...new Set([...state.viewConfig.columnOrder, ...state.columns.map(column => column.id)])];
  const columns = ids
    .map(id => state.columns.find(column => column.id === id))
    .filter(column => column !== undefined);
  return { rows: projection.allRows, columns };
}

export function exportData(
  store: DatabaseStoreType,
  plugins: PluginManager,
  scope: ExportScope,
  visibleOnly: boolean
) {
  const { rows, columns } = exportSelection(store, plugins, scope, visibleOnly);
  return exportMatrix(rows, columns, plugins);
}

export function copyData(
  store: DatabaseStoreType,
  plugins: PluginManager,
  scope: ExportScope,
  visibleOnly: boolean
) {
  const { rows, columns } = exportSelection(store, plugins, scope, visibleOnly);
  return { ...serializeCopiedCells(rows, columns, plugins, true), rowCount: rows.length };
}
