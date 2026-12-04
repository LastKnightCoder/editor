import { create } from "zustand";
import { produce } from "immer";
import { v4 as uuidv4 } from "uuid";
import {
  ColumnDef,
  RowData,
  CellValue,
  ColumnCellValue,
  TableSnapshot,
  CellCoord,
  TableViewConfig,
  FilterGroup,
  DatabaseQuery,
  DatabaseCommand,
  DatabaseChange,
} from "./types";
import type { DatabaseView, FooterSpec, SortRule } from "./types";
import PluginManager from "./PluginManager";
import { emptyQuery, projectDatabase, type DatabaseProjection } from "./core/projection";
import { emptyRelated, isDerivedFieldType, type RelatedTables } from "./core/relations";
import type { CellChanges } from "./core/cellChanges";
import type { FillMode, FillTarget } from "./core/fill";
import type { CellRange } from "./core/selection";
import type { ImportUndo } from "./core/importPlan";
import type { CellInput } from "./core/cells";
import { revertImportedOptions } from "./plugins/SelectPlugin/textOptions";

export interface LastFillState {
  source: CellRange;
  target: FillTarget;
  mode: FillMode;
  modes: FillMode[];
  sourceSnapshot: Map<string, CellValue>;
  historyRevision: number;
}

export interface BatchFeedback {
  kind: "duplicated" | "deleted";
  count: number;
  hiddenCount?: number;
  nonce: number;
}

export interface InsertRowAnchor {
  beforeRowId?: string;
  afterRowId?: string;
}

export interface InsertColumnAnchor {
  beforeColumnId?: string;
  afterColumnId?: string;
}

export interface ApplyCellChangesOptions {
  /** 将新增行紧贴插入此行之后（按 viewConfig.rowOrder）；缺省追加末尾 */
  insertAfterRowId?: string;
  /** 仅在历史修订仍匹配时替换当前快照，不增加撤销步数 */
  replaceHistory?: number;
}

export interface PasteResult {
  written: number;
  newRows: number;
  newColumns: number;
  invalid: number;
  skipped: number;
  nonce: number;
}

export interface PendingPaste {
  block: CellInput[][];
  start: CellCoord;
  fillTo?: { rowCount: number; columnCount: number };
  extraColumns: number;
  availableColumns: number;
}

export interface ImportResult {
  inserted: number;
  updated: number;
  skippedRows: number;
  invalid: CellCoord[];
  undo: ImportUndo;
  /** 已撤销：结果条随之收起 */
  reverted?: boolean;
}
import { applyRowChanges, diffRows } from "./core/changes";
import { reconcileDataset, revertRejectedData } from "./core/reconcile";
import { syncSelfRelationRows } from "./core/relation-write";
import { cloneViewOptions, getViewOptions, setViewOptions } from "./core/viewOptions";
import { ViewRegistry } from "./views/ViewRegistry";
import { pruneCollapsedTableGroups } from "./core/grouping";

export enum Direction {
  UP = "up",
  DOWN = "down",
  LEFT = "left",
  RIGHT = "right",
}

interface TableState {
  columns: ColumnDef[];
  rows: RowData[];
  views: DatabaseView[];
  viewConfig: TableViewConfig;
  activeViewId: number | null;

  columnWidths: Record<string, number>;

  selectedCell: CellCoord | null;
  editingCell: CellCoord | null;

  query: DatabaseQuery;
  /** 关联目标表快照：只参与投影派生，不进撤销与保存 */
  related: RelatedTables;
  /** 宿主请求打开某行详情（如从别的表跳转过来）；nonce 让同一行可以重复请求 */
  detailRequest: { rowId: string; nonce: number } | null;
  requestRowDetail(rowId: string): void;
  /** 视图处理完请求后清除，切换视图时不会重复打开 */
  clearRowDetailRequest(): void;
  /** 工具栏字段面板请求打开编辑列或新建列弹窗 */
  columnActionRequest:
    | { kind: "edit"; columnId: string; nonce: number }
    | { kind: "create"; nonce: number }
    | null;
  requestColumnAction(action: { kind: "edit"; columnId: string } | { kind: "create" }): void;
  clearColumnActionRequest(): void;
  /** 定位可见问题格；视图外的格子通过行详情查看 */
  cellRevealRequest: (CellCoord & { nonce: number }) | null;
  requestCellReveal(cell: CellCoord): void;
  projection: DatabaseProjection;
  refreshProjection(): void;
  lastChange: DatabaseChange | null;
  setQuery(query: Partial<DatabaseQuery>): void;
  /** 外部（source="external"）数据变更会清空撤销/重做栈并以当前数据重建基线 */
  dispatch(command: DatabaseCommand, source?: DatabaseChange["source"]): void;

  /** 撤销历史（含创建时的基线快照），只覆盖行与列数据 */
  history: TableSnapshot[];
  historyIndex: number;
  historyRevision: number;
  rejectChange(change: DatabaseChange, submitted: { columns: ColumnDef[]; rows: RowData[] }): void;

  updateCellValue: (rowId: string, columnId: string, value: CellValue) => void;
  /** 批量修改单元格（受控命令 API 使用）：一次 produce、一次 commitHistory */
  updateCells: (patches: readonly { rowId: string; columnId: string; value: CellValue }[]) => void;
  resizeColumn: (columnId: string, width: number) => void;
  moveColumn: (columnId: string, targetId: string) => void;
  reorderColumn: (columnId: string, targetId: string, position: "before" | "after") => void;
  setHiddenColumnIds: (hiddenColumnIds: readonly string[]) => void;
  toggleColumnHidden: (columnId: string) => void;
  moveRow: (rowId: string, targetId: string) => void;

  /** extend 为 true 时保留锚点，选中锚点到这一格的区域 */
  selectCell: (rowId: string, columnId: string, extend?: boolean) => void;
  /** 区域选区的锚点；为 null 时选区就是 selectedCell 一格 */
  selectionAnchor: CellCoord | null;
  selectRange: (anchor: CellCoord, focus: CellCoord) => void;
  /** 一次批量写入（粘贴、清空、导入、填充、复制行）：一次提交、一步撤销 */
  applyCellChanges: (changes: CellChanges, options?: ApplyCellChangesOptions) => void;
  /** 多行勾选态（与单元格选区互斥） */
  checkedRowIds: string[];
  lastCheckedRowId: string | null;
  toggleRowChecked: (rowId: string, extend?: boolean) => void;
  toggleAllRowsChecked: () => void;
  setCheckedRowIds: (rowIds: readonly string[]) => void;
  clearCheckedRows: () => void;
  /** 最近一次拖拽填充上下文，供右下角「填充选项」原地重算；任意其他编辑或选区变化时清空 */
  lastFill: LastFillState | null;
  setLastFill: (fill: LastFillState | null) => void;
  /** 批量复制/删除后的一次性提示（支持撤销与筛选隐藏提示） */
  batchFeedback: BatchFeedback | null;
  setBatchFeedback: (feedback: BatchFeedback | null) => void;
  /** 粘贴或导入后转换不了、已留空的格子，下一次编辑前标出 */
  cellMarks: CellCoord[];
  setCellMarks: (marks: CellCoord[]) => void;
  /** 撤销一次导入：删新增的行与列，还原仍等于导入值的格子与被补选项的列配置 */
  revertImport: (undo: ImportUndo) => void;
  /** 最近一次粘贴的结果，结果条读取；nonce 区分连续两次粘贴 */
  pasteResult: PasteResult | null;
  /** 剪贴板比右边的列宽、等用户选择处理方式的粘贴 */
  pendingPaste: PendingPaste | null;
  /** 最近一次导入的结果，导入结果条读取 */
  importResult: ImportResult | null;
  setClipboardState: (
    state: Partial<Pick<TableState, "pasteResult" | "pendingPaste" | "importResult">>
  ) => void;
  startEditing: (rowId: string, columnId: string) => void;
  stopEditing: () => void;
  clearCellSelection: () => void; // 清除单元格选择

  commitHistory: () => void;
  /** 撤销只恢复行与列数据并产生 source=user 变更（触发宿主保存）；视图配置不回滚 */
  undo: () => void;
  redo: () => void;

  addRow: (row?: Partial<RowData>, anchor?: InsertRowAnchor) => string;
  deleteRow: (rowId: string) => void;
  /** 批量删除行（受控命令 API 使用）：每行触发 onRowCleanup，一次 produce、一次 commitHistory */
  deleteRows: (rowIds: readonly string[]) => void;
  addColumn: (column: Partial<ColumnDef>, anchor?: InsertColumnAnchor) => string;
  deleteColumn: (columnId: string) => void;
  /** 编辑列属性；cellValues 为随配置一起改的本列单元格值，与列修改同一步撤销 */
  editColumn: (
    columnId: string,
    updates: Partial<ColumnDef>,
    cellValues?: readonly ColumnCellValue[]
  ) => void;

  moveCellSelection: (direction: Direction | string, extend?: boolean) => void;

  setViewConfig: (config: TableViewConfig) => void;
  setGroupBy: (groupConfig: TableViewConfig["groupBy"]) => void;
  setSorts: (sorts: SortRule[]) => void;
  setFilters: (filters: FilterGroup | null) => void;
  /** 写入某视图类型的专属配置（viewOptions[type]）；options 为 undefined 时移除该子键 */
  setViewOptions: (type: string, options: unknown) => void;
  /** 设置一列的表尾汇总；传 null 取消 */
  setFooter: (columnId: string, spec: FooterSpec | null) => void;
  setActiveViewId: (viewId: number | null) => void;
}

const cloneFilters = (filters: FilterGroup | null | undefined): FilterGroup | null => {
  return filters ? JSON.parse(JSON.stringify(filters)) : null;
};

/** 撤销历史（含基线快照）的条数上限 */
const HISTORY_LIMIT = 50;

const createSnapshot = (
  state: Pick<TableState, "columns" | "rows"> & {
    viewConfig: Pick<TableViewConfig, "columnOrder" | "rowOrder">;
  },
  operation: object = {}
): TableSnapshot => ({
  operation,
  columns: JSON.parse(JSON.stringify(state.columns)),
  rows: JSON.parse(JSON.stringify(state.rows)),
  columnOrder: [...state.viewConfig.columnOrder],
  rowOrder: [...state.viewConfig.rowOrder],
});

/**
 * 恢复数据后修补视图 order：去掉已消失的 id，仍存在的 id 保持当前顺序（不抵消之后的拖动）；
 * 恢复出现的 id 插回快照中的位置——紧跟其前方最近的仍存在的邻居，没有邻居则放到最前；快照里也没有的追加末尾。
 */
const reconcileOrder = (order: string[], validIds: string[], snapshotOrder: string[]): string[] => {
  const valid = new Set(validIds);
  const result = order.filter(id => valid.has(id));
  const placed = new Set(result);
  snapshotOrder.forEach((id, index) => {
    if (!valid.has(id) || placed.has(id)) return;
    let anchor = -1;
    for (let i = index - 1; i >= 0 && anchor === -1; i--) anchor = result.indexOf(snapshotOrder[i]);
    result.splice(anchor + 1, 0, id);
    placed.add(id);
  });
  return [...result, ...validIds.filter(id => !placed.has(id))];
};

const sameOrder = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

export const createDatabaseStore = (
  initialColumns: ColumnDef[] = [],
  initialRows: RowData[] = [],
  initialViewConfig?: TableViewConfig,
  initialViews?: DatabaseView[],
  activeViewId?: number,
  plugins = new PluginManager(),
  viewRegistry: ViewRegistry = new ViewRegistry(),
  onRowCleanup?: (row: RowData) => void | Promise<void>
) => {
  const baseColumnOrder = initialColumns.map(col => col.id);

  // 从 viewConfig 读取已保存的列宽，或使用列定义的默认宽度
  const savedColumnWidths = initialViewConfig?.columnWidths || {};
  const mergedColumnWidths = initialColumns.reduce(
    (acc, col) => ({
      ...acc,
      [col.id]: savedColumnWidths[col.id] || col.width || 200,
    }),
    {} as Record<string, number>
  );

  const viewConfig: TableViewConfig = {
    columnOrder: initialViewConfig?.columnOrder?.length
      ? initialViewConfig.columnOrder
      : baseColumnOrder,
    rowOrder: initialViewConfig?.rowOrder?.length
      ? initialViewConfig.rowOrder
      : initialRows.map(row => row.id),
    columnWidths: mergedColumnWidths,
    hiddenColumnIds: initialViewConfig?.hiddenColumnIds
      ? [...initialViewConfig.hiddenColumnIds]
      : undefined,
    groupBy: initialViewConfig?.groupBy ?? null,
    sorts: initialViewConfig?.sorts?.length ? [...initialViewConfig.sorts] : [],
    filters: initialViewConfig?.filters ? cloneFilters(initialViewConfig.filters) : null,
    // 各视图专属配置按视图类型收在 viewOptions（浅拷贝各子对象）
    viewOptions: cloneViewOptions(initialViewConfig?.viewOptions),
    footer: initialViewConfig?.footer ? { ...initialViewConfig.footer } : undefined,
  };

  let confirmedRows = initialRows;
  let confirmedColumns = initialColumns;
  // 基线快照保证第一次数据修改即可撤销
  const baselineSnapshot = createSnapshot({
    columns: initialColumns,
    rows: initialRows,
    viewConfig,
  });
  return create<TableState>((setState, get) => {
    const navigations = new WeakMap<
      object,
      { history: TableSnapshot[]; from: number; to: number }
    >();
    const commit = (
      update: Parameters<typeof setState>[0],
      source: DatabaseChange["source"] = "user",
      preserveHistory = false,
      historyChange?: DatabaseChange["history"]
    ) => {
      const before = get();
      let patch = typeof update === "function" ? update(before) : update;
      if (source === "user" && (patch.rows || patch.columns))
        patch = {
          ...patch,
          rows: syncSelfRelationRows(
            before.rows,
            patch.rows ?? before.rows,
            patch.columns ?? before.columns,
            before.related.selfId
          ),
        };
      const next = { ...before, ...patch };
      const dataChanged = next.rows !== before.rows || next.columns !== before.columns;
      let viewChanged = next.viewConfig !== before.viewConfig;
      const viewType = next.views.find(view => view.id === next.activeViewId)?.type;
      const previousViewType = before.views.find(view => view.id === before.activeViewId)?.type;
      const switchedView =
        next.activeViewId !== before.activeViewId || viewType !== previousViewType;
      const projection =
        dataChanged ||
        viewChanged ||
        next.query !== before.query ||
        next.related !== before.related ||
        switchedView
          ? projectDatabase(
              next.rows,
              next.columns,
              next.viewConfig,
              next.query,
              plugins,
              viewRegistry.get(viewType ?? ""),
              next.related
            )
          : before.projection;
      if (dataChanged || viewChanged || switchedView || next.related !== before.related) {
        if (!viewType || viewType === "table") {
          const normalized = pruneCollapsedTableGroups(next.viewConfig, projection.groupKeys);
          if (normalized !== next.viewConfig) {
            next.viewConfig = normalized;
            patch = { ...patch, viewConfig: normalized };
            viewChanged = true;
          }
        }
      }
      if (viewChanged)
        next.views = next.views.map(view =>
          view.id === next.activeViewId ? { ...view, config: next.viewConfig } : view
        );
      const cellRevealRequest =
        switchedView ||
        viewChanged ||
        (dataChanged && source === "user") ||
        next.query !== before.query
          ? null
          : next.cellRevealRequest;
      const validCell = (cell: CellCoord | null) =>
        cell &&
        projection.rowIds.includes(cell.rowId) &&
        projection.columnIds.includes(cell.columnId)
          ? cell
          : null;
      // 外部数据变更以新数据重建撤销基线，撤销不回滚外部更新
      const externalReset =
        dataChanged && source === "external" && !preserveHistory
          ? { history: [createSnapshot(next)], historyIndex: 0 }
          : undefined;
      const visibleRowIds = new Set(projection.rowIds);
      const checkedRowIds =
        switchedView || (dataChanged && source === "external")
          ? []
          : next.checkedRowIds.filter(id => visibleRowIds.has(id));
      const lastCheckedRowId =
        checkedRowIds.length && next.lastCheckedRowId && visibleRowIds.has(next.lastCheckedRowId)
          ? next.lastCheckedRowId
          : null;
      const contextChanged =
        switchedView || dataChanged || viewChanged || next.query !== before.query;
      const lastFill = contextChanged ? null : next.lastFill;
      setState({
        ...patch,
        ...(externalReset ?? {}),
        views: next.views,
        projection,
        cellRevealRequest,
        checkedRowIds,
        lastCheckedRowId,
        lastFill,
        batchFeedback: contextChanged ? null : next.batchFeedback,
        historyRevision:
          dataChanged && source === "external" ? before.historyRevision + 1 : next.historyRevision,
        selectedCell: switchedView ? null : validCell(next.selectedCell),
        editingCell: switchedView ? null : validCell(next.editingCell),
        selectionAnchor: switchedView ? null : validCell(next.selectionAnchor),
        ...(switchedView ? { columnActionRequest: null } : {}),
        // 粘贴或导入的问题标记只保留到下一次编辑
        ...(dataChanged && source === "user" && before.cellMarks.length ? { cellMarks: [] } : {}),
        lastChange:
          dataChanged || viewChanged
            ? {
                source,
                ...(source === "user" && dataChanged
                  ? {
                      history: historyChange ?? { entry: {}, direction: "forward" as const },
                      before: { columns: before.columns, rows: before.rows },
                    }
                  : {}),
                dataChanged,
                viewChanged,
                columnsChanged: next.columns !== before.columns,
                ...(next.columns !== before.columns ? { expectedColumns: before.columns } : {}),
                rows: diffRows(before.rows, next.rows),
              }
            : before.lastChange,
      });
    };
    const set = (update: Parameters<typeof setState>[0]) => commit(update);
    const restoreSnapshot = (
      snapshot: TableSnapshot,
      historyIndex: number,
      historyChange?: DatabaseChange["history"]
    ) => {
      commit(
        produce<TableState>(state => {
          // 列宽属视图配置：恢复的列保留当前列宽，缺 width 记录的按快照值补齐
          const currentWidthOf = new Map(
            state.columns.map(column => [column.id, column.width] as const)
          );
          state.columns = snapshot.columns.map(column => ({
            ...column,
            width: currentWidthOf.get(column.id) ?? column.width,
          }));
          state.rows = snapshot.rows;
          const columnWidths = { ...state.columnWidths };
          for (const column of state.columns)
            if (!(column.id in columnWidths)) columnWidths[column.id] = column.width || 200;
          state.columnWidths = columnWidths;
          // 视图 order 只做一致性修补，恢复的行列回到删除前的位置；无变化时不动 viewConfig
          const columnOrder = reconcileOrder(
            state.viewConfig.columnOrder,
            state.columns.map(column => column.id),
            snapshot.columnOrder
          );
          const rowOrder = reconcileOrder(
            state.viewConfig.rowOrder,
            state.rows.map(row => row.id),
            snapshot.rowOrder
          );
          if (
            !sameOrder(columnOrder, state.viewConfig.columnOrder) ||
            !sameOrder(rowOrder, state.viewConfig.rowOrder)
          )
            state.viewConfig = { ...state.viewConfig, columnOrder, rowOrder };
          state.historyIndex = historyIndex;
        }),
        "user",
        false,
        historyChange
      );
    };
    return {
      columns: initialColumns,
      rows: initialRows,
      viewConfig,
      views: initialViews || [],
      activeViewId: activeViewId || null,
      columnWidths: mergedColumnWidths,

      selectedCell: null,
      editingCell: null,

      query: emptyQuery,
      related: emptyRelated,
      detailRequest: null,
      requestRowDetail: rowId =>
        setState(state => ({
          detailRequest: { rowId, nonce: (state.detailRequest?.nonce ?? 0) + 1 },
        })),
      clearRowDetailRequest: () => setState({ detailRequest: null }),
      columnActionRequest: null,
      requestColumnAction: action =>
        setState(state => ({
          columnActionRequest: {
            ...action,
            nonce: (state.columnActionRequest?.nonce ?? 0) + 1,
          },
        })),
      clearColumnActionRequest: () => setState({ columnActionRequest: null }),
      projection: projectDatabase(
        initialRows,
        initialColumns,
        viewConfig,
        emptyQuery,
        plugins,
        viewRegistry.get(initialViews?.find(view => view.id === activeViewId)?.type ?? "")
      ),
      refreshProjection: () => {
        const current = get();
        const viewType = current.views.find(view => view.id === current.activeViewId)?.type;
        const projection = projectDatabase(
          current.rows,
          current.columns,
          current.viewConfig,
          current.query,
          plugins,
          viewRegistry.get(viewType ?? ""),
          current.related
        );
        const validCell = (cell: CellCoord | null) =>
          cell &&
          projection.rowIds.includes(cell.rowId) &&
          projection.columnIds.includes(cell.columnId)
            ? cell
            : null;
        const visibleRowIds = new Set(projection.rowIds);
        const checkedRowIds = current.checkedRowIds.filter(id => visibleRowIds.has(id));
        const lastCheckedRowId =
          checkedRowIds.length &&
          current.lastCheckedRowId &&
          visibleRowIds.has(current.lastCheckedRowId)
            ? current.lastCheckedRowId
            : null;
        setState({
          projection,
          checkedRowIds,
          lastCheckedRowId,
          lastFill: null,
          batchFeedback: null,
          cellRevealRequest: null,
          selectedCell: validCell(current.selectedCell),
          editingCell: validCell(current.editingCell),
          selectionAnchor: validCell(current.selectionAnchor),
        });
      },
      lastChange: null,
      setQuery: query => set(state => ({ query: { ...state.query, ...query } })),
      /** 外部（source="external"）数据变更不进撤销历史：到达时清空撤销/重做栈，以当前数据重建基线。 */
      dispatch: (command, source = "user") => {
        if (command.type === "dataset.receive") {
          confirmedRows = command.rows;
          confirmedColumns = command.columns;
          commit(
            state => ({
              columns: command.columns,
              rows: command.rows,
              columnWidths: Object.fromEntries(
                command.columns.map(column => [
                  column.id,
                  state.columnWidths[column.id] ?? column.width ?? 200,
                ])
              ),
            }),
            "external"
          );
          return;
        }
        if (command.type === "dataset.reconcile") {
          const state = get();
          const incoming = { columns: command.columns, rows: command.rows };
          const base = command.submitted ?? { columns: confirmedColumns, rows: confirmedRows };
          const next = reconcileDataset(base, state, incoming);
          confirmedColumns = command.columns;
          confirmedRows = command.rows;
          const history = command.submitted
            ? state.history.map(snapshot => ({
                ...snapshot,
                ...reconcileDataset(base, snapshot, incoming),
              }))
            : state.history;
          if (
            next.columns !== state.columns ||
            next.rows !== state.rows ||
            history !== state.history
          )
            commit(
              {
                ...next,
                history,
                columnWidths: Object.fromEntries(
                  next.columns.map(column => [
                    column.id,
                    state.columnWidths[column.id] ?? column.width ?? 200,
                  ])
                ),
              },
              "external",
              Boolean(command.submitted)
            );
          return;
        }
        if (command.type === "view.receive") {
          commit(state => {
            const views = state.views.some(view => view.id === command.view.id)
              ? state.views.map(view => (view.id === command.view.id ? command.view : view))
              : [...state.views, command.view];
            const activeViewId = command.activate ? command.view.id : state.activeViewId;
            return {
              views,
              activeViewId,
              viewConfig: activeViewId === command.view.id ? command.view.config : state.viewConfig,
            };
          }, source);
          return;
        }
        if (command.type === "view.remove") {
          commit(state => {
            const views = state.views.filter(view => view.id !== command.id);
            const activeViewId =
              state.activeViewId === command.id ? (views[0]?.id ?? null) : state.activeViewId;
            return {
              views,
              activeViewId,
              viewConfig: views.find(view => view.id === activeViewId)?.config ?? state.viewConfig,
            };
          }, source);
          return;
        }
        if (command.type === "views.reorder") {
          commit(
            state => ({
              views: [...new Set([...command.ids, ...state.views.map(view => view.id)])]
                .map(id => state.views.find(view => view.id === id))
                .filter((view): view is DatabaseView => Boolean(view))
                .map((view, order) => ({ ...view, order })),
            }),
            source
          );
          return;
        }
        if (command.type === "related.receive") {
          if (get().related !== command.related) commit({ related: command.related }, source);
          return;
        }
        if (command.type === "projection.refresh") {
          const state = get();
          const viewType = state.views.find(view => view.id === state.activeViewId)?.type;
          const projection = projectDatabase(
            state.rows,
            state.columns,
            state.viewConfig,
            state.query,
            plugins,
            viewRegistry.get(viewType ?? ""),
            state.related
          );
          const validCell = (cell: CellCoord | null) =>
            cell &&
            projection.rowIds.includes(cell.rowId) &&
            projection.columnIds.includes(cell.columnId)
              ? cell
              : null;
          const visibleRowIds = new Set(projection.rowIds);
          const checkedRowIds = state.checkedRowIds.filter(id => visibleRowIds.has(id));
          setState({
            projection,
            checkedRowIds,
            lastCheckedRowId:
              checkedRowIds.length &&
              state.lastCheckedRowId &&
              visibleRowIds.has(state.lastCheckedRowId)
                ? state.lastCheckedRowId
                : null,
            selectedCell: validCell(state.selectedCell),
            editingCell: validCell(state.editingCell),
            selectionAnchor: validCell(state.selectionAnchor),
          });
          return;
        }
        if (command.type === "column.configure") {
          const target = get().columns.find(column => column.id === command.id);
          if (!target) return;
          // 与当前配置一致时不提交，避免外部刷新清空撤销栈
          if (JSON.stringify(target.config) === JSON.stringify(command.config)) return;
          commit(
            state => ({
              columns: state.columns.map(column =>
                column.id === command.id ? { ...column, config: command.config } : column
              ),
            }),
            source
          );
          return;
        }
        if (command.type === "column.resize") {
          if (
            !Number.isFinite(command.width) ||
            !get().columns.some(column => column.id === command.id)
          )
            return;
          const width = Math.max(50, command.width);
          if (get().columnWidths[command.id] === width) return;
          commit(
            state => ({
              columns: state.columns.map(column =>
                column.id === command.id ? { ...column, width } : column
              ),
              columnWidths: { ...state.columnWidths, [command.id]: width },
              viewConfig: {
                ...state.viewConfig,
                columnWidths: { ...state.viewConfig.columnWidths, [command.id]: width },
              },
            }),
            source
          );
          return;
        }
        const changes =
          command.type === "rows.receive" ? diffRows(confirmedRows, command.rows) : command.changes;
        if (command.type === "rows.receive") confirmedRows = command.rows;
        else if (source === "external") confirmedRows = applyRowChanges(confirmedRows, changes);
        if (!changes.upsert.length && !changes.remove.length) return;
        const current = get().rows;
        const next = applyRowChanges(current, changes);
        // 宿主保存后的回写与当前数据一致时不提交，否则每次保存都会把外部变更当真、清空撤销栈
        const effective = diffRows(current, next);
        if (effective.upsert.length || effective.remove.length) commit({ rows: next }, source);
      },

      history: [baselineSnapshot],
      historyIndex: 0,
      historyRevision: 0,

      updateCellValue: (rowId, columnId, value) => {
        set(
          produce<TableState>(state => {
            const rowIndex = state.rows.findIndex(r => r.id === rowId);
            if (rowIndex !== -1) {
              state.rows[rowIndex][columnId] = value;
            }
          })
        );
        get().commitHistory();
      },

      updateCells: patches => {
        if (!patches.length) return;
        set(
          produce<TableState>(state => {
            for (const { rowId, columnId, value } of patches) {
              const rowIndex = state.rows.findIndex(r => r.id === rowId);
              if (rowIndex !== -1) {
                state.rows[rowIndex][columnId] = value;
              }
            }
          })
        );
        get().commitHistory();
      },

      resizeColumn: (columnId, width) => {
        const { columns } = get();
        set(
          produce<TableState>((state: TableState) => {
            const newWidth = Math.max(50, width);
            state.columnWidths[columnId] = newWidth;
            // 同时更新 viewConfig.columnWidths 以便持久化
            if (!state.viewConfig.columnWidths) {
              state.viewConfig.columnWidths = {};
            }
            state.viewConfig.columnWidths[columnId] = newWidth;
            const columnIndex = columns.findIndex(c => c.id === columnId);
            if (columnIndex !== -1) {
              state.columns[columnIndex].width = newWidth;
            }
          })
        );
      },

      moveColumn: (columnId, targetId) => {
        const { viewConfig, columns } = get();
        const order = [
          ...new Set([...viewConfig.columnOrder, ...columns.map(column => column.id)]),
        ];
        const fromIndex = order.indexOf(columnId);
        const toIndex = order.indexOf(targetId);
        if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;

        set(
          produce<TableState>(state => {
            const nextOrder = [...order];
            const [movedColumn] = nextOrder.splice(fromIndex, 1);
            nextOrder.splice(toIndex, 0, movedColumn);
            state.viewConfig.columnOrder = nextOrder;
          })
        );
      },

      reorderColumn: (columnId, targetId, position) => {
        if (columnId === targetId) return;
        const { viewConfig, columns } = get();
        const validIds = new Set(columns.map(column => column.id));
        const order = [
          ...new Set([...viewConfig.columnOrder, ...columns.map(column => column.id)]),
        ].filter(id => validIds.has(id));
        if (!order.includes(columnId) || !order.includes(targetId)) return;
        const nextOrder = order.filter(id => id !== columnId);
        const targetIndex = nextOrder.indexOf(targetId);
        if (targetIndex < 0) return;
        nextOrder.splice(position === "after" ? targetIndex + 1 : targetIndex, 0, columnId);
        if (
          nextOrder.length === order.length &&
          nextOrder.every((id, index) => id === order[index])
        ) {
          return;
        }
        set(
          produce<TableState>(state => {
            state.viewConfig.columnOrder = nextOrder;
          })
        );
      },

      setHiddenColumnIds: hiddenColumnIds => {
        const { columns, viewConfig } = get();
        const columnMap = new Map(columns.map(column => [column.id, column]));
        const current = viewConfig.hiddenColumnIds ?? [];
        // 暂缺列保留显隐偏好，删列撤销或实时刷新恢复该列时继续生效。
        const normalized = [
          ...new Set([
            ...hiddenColumnIds.filter(id => {
              const column = columnMap.get(id);
              return column !== undefined && !column.isPrimary;
            }),
            ...current.filter(id => !columnMap.has(id)),
          ]),
        ];
        if (
          normalized.length === current.length &&
          normalized.every((id, index) => id === current[index])
        ) {
          return;
        }
        set(
          produce<TableState>(state => {
            state.viewConfig.hiddenColumnIds = normalized.length ? normalized : undefined;
          })
        );
      },

      toggleColumnHidden: columnId => {
        const { columns, viewConfig } = get();
        const target = columns.find(column => column.id === columnId);
        if (!target || target.isPrimary) return;
        const current = viewConfig.hiddenColumnIds ?? [];
        const next = current.includes(columnId)
          ? current.filter(id => id !== columnId)
          : [...current, columnId];
        get().setHiddenColumnIds(next);
      },

      cellRevealRequest: null,
      requestCellReveal: cell => {
        let state = get();
        const group = state.projection.columnIds.includes(cell.columnId)
          ? state.projection.groups.find(
              item =>
                state.projection.collapsedGroups.has(item.key) &&
                item.rows.some(row => row.id === cell.rowId)
            )
          : undefined;
        if (group) {
          state.setViewOptions("table", {
            ...getViewOptions<Record<string, unknown>>(state.viewConfig, "table"),
            collapsedGroups: [...state.projection.collapsedGroups].filter(key => key !== group.key),
          });
          state = get();
        }
        if (
          !state.projection.rowIds.includes(cell.rowId) ||
          !state.projection.columnIds.includes(cell.columnId)
        ) {
          state.requestRowDetail(cell.rowId);
          return;
        }
        set({
          cellRevealRequest: { ...cell, nonce: (state.cellRevealRequest?.nonce ?? 0) + 1 },
          selectedCell: cell,
          selectionAnchor: null,
          editingCell: null,
        });
      },
      selectionAnchor: null,
      checkedRowIds: [],
      lastCheckedRowId: null,
      lastFill: null,
      batchFeedback: null,
      cellMarks: [],
      pasteResult: null,
      pendingPaste: null,
      importResult: null,
      setClipboardState: patch => setState(patch),
      setCellMarks: marks => setState({ cellMarks: marks }),
      setLastFill: fill => setState({ lastFill: fill }),
      setBatchFeedback: feedback => setState({ batchFeedback: feedback }),
      toggleRowChecked: (rowId, extend = false) => {
        const { projection, checkedRowIds, lastCheckedRowId } = get();
        if (!projection.rowIds.includes(rowId)) return;
        let next: string[];
        if (extend && lastCheckedRowId && projection.rowIds.includes(lastCheckedRowId)) {
          const from = projection.rowIds.indexOf(lastCheckedRowId);
          const to = projection.rowIds.indexOf(rowId);
          const [start, end] = from <= to ? [from, to] : [to, from];
          const merged = new Set(checkedRowIds);
          for (let i = start; i <= end; i++) merged.add(projection.rowIds[i]);
          next = projection.rowIds.filter(id => merged.has(id));
        } else {
          const exists = checkedRowIds.includes(rowId);
          next = exists
            ? checkedRowIds.filter(id => id !== rowId)
            : projection.rowIds.filter(id => id === rowId || checkedRowIds.includes(id));
        }
        setState({
          checkedRowIds: next,
          lastCheckedRowId: next.length ? rowId : null,
          ...(next.length
            ? {
                selectedCell: null,
                selectionAnchor: null,
                editingCell: null,
                lastFill: null,
              }
            : {}),
        });
      },
      toggleAllRowsChecked: () => {
        const { projection, checkedRowIds } = get();
        const allChecked =
          projection.rowIds.length > 0 && checkedRowIds.length === projection.rowIds.length;
        const next = allChecked ? [] : [...projection.rowIds];
        setState({
          checkedRowIds: next,
          lastCheckedRowId: next.length ? next[next.length - 1] : null,
          ...(next.length
            ? {
                selectedCell: null,
                selectionAnchor: null,
                editingCell: null,
                lastFill: null,
              }
            : {}),
        });
      },
      setCheckedRowIds: rowIds => {
        const visible = new Set(get().projection.rowIds);
        const setIds = new Set(rowIds.filter(id => visible.has(id)));
        const next = get().projection.rowIds.filter(id => setIds.has(id));
        setState({
          checkedRowIds: next,
          lastCheckedRowId: next.length ? next[next.length - 1] : null,
          ...(next.length
            ? {
                selectedCell: null,
                selectionAnchor: null,
                editingCell: null,
                lastFill: null,
              }
            : {}),
        });
      },
      clearCheckedRows: () => {
        setState({ checkedRowIds: [], lastCheckedRowId: null });
      },
      selectCell: (rowId, columnId, extend = false) => {
        const { selectedCell, selectionAnchor } = get();
        set({
          selectedCell: { rowId, columnId },
          selectionAnchor: extend ? (selectionAnchor ?? selectedCell) : null,
          checkedRowIds: [],
          lastCheckedRowId: null,
          lastFill: null,
          cellRevealRequest: null,
          editingCell: null,
        });
      },
      selectRange: (anchor, focus) => {
        set({
          selectionAnchor: anchor,
          selectedCell: focus,
          checkedRowIds: [],
          lastCheckedRowId: null,
          lastFill: null,
          editingCell: null,
          cellRevealRequest: null,
        });
      },
      applyCellChanges: (changes, options) => {
        if (
          options?.replaceHistory !== undefined &&
          options.replaceHistory !== get().historyRevision
        )
          return;
        if (
          !changes.addColumns.length &&
          !changes.insertRows.length &&
          !changes.patches.length &&
          !Object.keys(changes.columnConfigs).length
        )
          return;
        const operation =
          options?.replaceHistory !== undefined
            ? get().history[get().historyIndex]?.operation
            : undefined;
        commit(
          produce<TableState>(state => {
            for (const [columnId, config] of Object.entries(changes.columnConfigs)) {
              const column = state.columns.find(item => item.id === columnId);
              if (column) column.config = config;
            }
            for (const column of changes.addColumns) {
              state.columns.push(column);
              state.viewConfig.columnOrder.push(column.id);
              state.columnWidths[column.id] = column.width || 200;
            }
            const index = new Map(state.rows.map((row, position) => [row.id, position]));
            for (const { rowId, columnId, value } of changes.patches) {
              const position = index.get(rowId);
              if (position !== undefined) state.rows[position][columnId] = value;
            }
            if (changes.insertRows.length) {
              const newIds = changes.insertRows.map(row => row.id);
              const existingIds = new Set(state.rows.map(row => row.id));
              const normalizedOrder = [
                ...new Set([...state.viewConfig.rowOrder, ...state.rows.map(row => row.id)]),
              ].filter(id => existingIds.has(id));
              for (const row of changes.insertRows) state.rows.push(row);
              const anchorIdx = options?.insertAfterRowId
                ? normalizedOrder.indexOf(options.insertAfterRowId)
                : -1;
              if (anchorIdx >= 0) {
                normalizedOrder.splice(anchorIdx + 1, 0, ...newIds);
              } else {
                normalizedOrder.push(...newIds);
              }
              state.viewConfig.rowOrder = normalizedOrder;
            }
          }),
          "user",
          false,
          operation ? { entry: operation, direction: "forward", replace: true } : undefined
        );
        if (options?.replaceHistory !== undefined) {
          const snapshot = createSnapshot(get(), operation);
          setState(state => {
            const next = [...state.history];
            if (state.historyIndex >= 0 && state.historyIndex < next.length) {
              next[state.historyIndex] = snapshot;
            }
            return { history: next };
          });
        } else {
          get().commitHistory();
        }
      },
      revertImport: undo => {
        const inserted = new Set(undo.insertedRowIds);
        const added = new Set(undo.addedColumnIds);
        set(
          produce<TableState>(state => {
            state.rows = state.rows.filter(row => !inserted.has(row.id));
            state.viewConfig.rowOrder = state.viewConfig.rowOrder.filter(id => !inserted.has(id));
            const index = new Map(state.rows.map((row, position) => [row.id, position]));
            for (const cell of undo.updatedCells) {
              const position = index.get(cell.rowId);
              if (position === undefined) continue;
              const row = state.rows[position];
              // 导入之后又改过的格子保留改动
              if (JSON.stringify(row[cell.columnId] ?? null) === JSON.stringify(cell.after ?? null))
                row[cell.columnId] = cell.before;
            }
            state.columns = state.columns.filter(column => !added.has(column.id));
            state.viewConfig.columnOrder = state.viewConfig.columnOrder.filter(
              id => !added.has(id)
            );
            for (const row of state.rows) for (const id of added) delete row[id];
            for (const saved of undo.columnConfigs) {
              const column = state.columns.find(item => item.id === saved.columnId);
              if (!column || column.type !== saved.type) continue;
              if (column.type === "select" || column.type === "multiSelect") {
                const used = new Set<string>();
                for (const row of state.rows) {
                  const value = row[column.id];
                  if (typeof value === "string") used.add(value);
                  else if (Array.isArray(value))
                    for (const id of value) if (typeof id === "string") used.add(id);
                }
                column.config = revertImportedOptions(
                  column.config,
                  saved.before,
                  saved.after,
                  used
                );
              } else if (JSON.stringify(column.config) === JSON.stringify(saved.after)) {
                column.config = saved.before;
              }
            }
          })
        );
        get().commitHistory();
      },

      startEditing: (rowId, columnId) => {
        set({
          selectedCell: { rowId, columnId },
          editingCell: { rowId, columnId },
          checkedRowIds: [],
          lastCheckedRowId: null,
          lastFill: null,
        });
      },

      stopEditing: () => {
        set({ editingCell: null });
      },

      clearCellSelection: () => {
        set({
          selectedCell: null,
          selectionAnchor: null,
          editingCell: null,
          lastFill: null,
          cellRevealRequest: null,
        });
      },

      rejectChange: (change, submitted) => {
        if (!change.before) return;
        const state = get();
        const before = change.before;
        const rebase = (data: { columns: ColumnDef[]; rows: RowData[] }) => {
          const reverted = revertRejectedData(submitted, data, before);
          return {
            ...reverted,
            rows: syncSelfRelationRows(
              data.rows,
              reverted.rows,
              reverted.columns,
              state.related.selfId
            ),
          };
        };
        const failed = state.history.findIndex(
          snapshot => snapshot.operation === change.history?.entry
        );
        const navigation = change.history ? navigations.get(change.history) : undefined;
        const next = rebase(state);
        let history = navigation
          ? state.history
          : state.history.map(snapshot => ({ ...snapshot, ...rebase(snapshot) }));
        let historyIndex = state.historyIndex;
        if (navigation) {
          if (
            state.history.length === navigation.history.length &&
            state.history.every(
              (snapshot, index) => snapshot.operation === navigation.history[index].operation
            ) &&
            state.historyIndex === navigation.to
          ) {
            historyIndex = navigation.from;
          } else {
            const original = new Set(navigation.history.map(snapshot => snapshot.operation));
            const branch = state.history.findIndex(snapshot => !original.has(snapshot.operation));
            if (
              branch > 0 &&
              state.history[branch - 1].operation === navigation.history[navigation.to].operation
            ) {
              const prefix = state.history.slice(0, branch);
              const tail = state.history
                .slice(branch)
                .map(snapshot => ({ ...snapshot, ...rebase(snapshot) }));
              if (navigation.from > navigation.to) {
                const position = Math.min(state.historyIndex + 1, prefix.length);
                const restored = {
                  ...navigation.history[navigation.from],
                  ...rebase(prefix[position - 1]),
                };
                history = [
                  ...prefix.slice(0, position),
                  restored,
                  ...prefix.slice(position).map(snapshot => ({ ...snapshot, ...rebase(snapshot) })),
                  ...tail,
                ];
                historyIndex =
                  state.historyIndex < branch
                    ? position
                    : prefix.length + 1 + state.historyIndex - branch;
              } else {
                prefix.pop();
                if (!prefix.length)
                  prefix.push({
                    ...navigation.history[navigation.from],
                    columns: before.columns,
                    rows: before.rows,
                  });
                history = [...prefix, ...tail];
                historyIndex =
                  state.historyIndex < branch
                    ? Math.min(state.historyIndex, prefix.length - 1)
                    : prefix.length + state.historyIndex - branch;
              }
              const overflow = Math.max(0, history.length - HISTORY_LIMIT);
              history = history.slice(overflow);
              historyIndex = Math.max(0, historyIndex - overflow);
            } else {
              history = state.history.map(snapshot => ({ ...snapshot, ...rebase(snapshot) }));
            }
          }
        } else if (failed > 0 && !change.history?.replace) {
          history.splice(failed, 1);
          if (historyIndex >= failed) historyIndex--;
        }
        const position = history[historyIndex];
        commit(
          {
            ...next,
            history,
            historyIndex,
            viewConfig: {
              ...state.viewConfig,
              rowOrder: reconcileOrder(
                state.viewConfig.rowOrder,
                next.rows.map(row => row.id),
                position?.rowOrder ?? before.rows.map(row => row.id)
              ),
              columnOrder: reconcileOrder(
                state.viewConfig.columnOrder,
                next.columns.map(column => column.id),
                position?.columnOrder ?? before.columns.map(column => column.id)
              ),
            },
            lastFill: null,
            batchFeedback: null,
          },
          "external",
          true
        );
      },

      commitHistory: () => {
        const snapshot = createSnapshot(get(), get().lastChange?.history?.entry);
        setState(state => {
          const history =
            state.historyIndex < state.history.length - 1
              ? state.history.slice(0, state.historyIndex + 1)
              : state.history;
          let next = [...history, snapshot];
          if (next.length > HISTORY_LIMIT) next = next.slice(next.length - HISTORY_LIMIT);
          return {
            history: next,
            historyIndex: next.length - 1,
            historyRevision: state.historyRevision + 1,
            lastFill: null,
            batchFeedback: null,
          };
        });
      },

      undo: () => {
        const { history, historyIndex } = get();
        if (historyIndex <= 0) return;
        setState(state => ({
          lastFill: null,
          batchFeedback: null,
          historyRevision: state.historyRevision + 1,
        }));
        const navigation = {
          entry: history[historyIndex].operation ?? {},
          direction: "backward" as const,
        };
        navigations.set(navigation, { history, from: historyIndex, to: historyIndex - 1 });
        restoreSnapshot(history[historyIndex - 1], historyIndex - 1, navigation);
      },

      redo: () => {
        const { history, historyIndex } = get();
        if (historyIndex >= history.length - 1) return;
        setState(state => ({
          lastFill: null,
          batchFeedback: null,
          historyRevision: state.historyRevision + 1,
        }));
        const navigation = {
          entry: history[historyIndex + 1].operation ?? {},
          direction: "forward" as const,
        };
        navigations.set(navigation, { history, from: historyIndex, to: historyIndex + 1 });
        restoreSnapshot(history[historyIndex + 1], historyIndex + 1, navigation);
      },

      addRow: (rowData = {}, anchor) => {
        const newId = rowData.id || uuidv4();

        set(
          produce<TableState>(state => {
            const newRow: RowData = {
              id: newId,
              ...rowData,
            };

            state.columns.forEach((column: ColumnDef) => {
              if (!isDerivedFieldType(column.type) && !(column.id in newRow)) {
                newRow[column.id] = null;
              }
            });

            const existingIds = new Set(state.rows.map(r => r.id));
            const normalizedOrder = [
              ...new Set([...state.viewConfig.rowOrder, ...state.rows.map(r => r.id)]),
            ].filter(id => existingIds.has(id));

            state.rows.push(newRow);
            if (anchor?.beforeRowId) {
              const idx = normalizedOrder.indexOf(anchor.beforeRowId);
              if (idx >= 0) normalizedOrder.splice(idx, 0, newRow.id);
              else normalizedOrder.push(newRow.id);
            } else if (anchor?.afterRowId) {
              const idx = normalizedOrder.indexOf(anchor.afterRowId);
              if (idx >= 0) normalizedOrder.splice(idx + 1, 0, newRow.id);
              else normalizedOrder.push(newRow.id);
            } else {
              normalizedOrder.push(newRow.id);
            }
            state.viewConfig.rowOrder = normalizedOrder;
          })
        );

        get().commitHistory();
        return newId;
      },

      deleteRow: rowId => {
        const { rows } = get();
        const rowToDelete = rows.find(row => row.id === rowId);

        if (!rowToDelete) return;
        if (onRowCleanup) {
          try {
            Promise.resolve(onRowCleanup(rowToDelete)).catch(error => {
              console.error("清理行关联资源失败:", error);
            });
          } catch (error) {
            console.error("清理行关联资源失败:", error);
          }
        }

        set(
          produce<TableState>(state => {
            state.rows = state.rows.filter((row: RowData) => row.id !== rowId);
            state.viewConfig.rowOrder = state.viewConfig.rowOrder.filter(id => id !== rowId);
          })
        );
        get().commitHistory();
      },

      deleteRows: rowIds => {
        const ids = new Set(rowIds);
        const targets = get().rows.filter(row => ids.has(row.id));
        if (!targets.length) return;
        if (onRowCleanup) {
          for (const row of targets) {
            try {
              Promise.resolve(onRowCleanup(row)).catch(error => {
                console.error("清理行关联资源失败:", error);
              });
            } catch (error) {
              console.error("清理行关联资源失败:", error);
            }
          }
        }
        set(
          produce<TableState>(state => {
            state.rows = state.rows.filter((row: RowData) => !ids.has(row.id));
            state.viewConfig.rowOrder = state.viewConfig.rowOrder.filter(id => !ids.has(id));
          })
        );
        get().commitHistory();
      },

      addColumn: (columnData, anchor) => {
        const columnId = columnData.id || uuidv4();

        set(
          produce<TableState>(state => {
            const newColumn: ColumnDef = {
              id: columnId,
              title: columnData.title || "新列",
              type: columnData.type || "text",
              ...columnData,
            };
            const existingIds = new Set(state.columns.map(col => col.id));
            const normalizedOrder = [
              ...new Set([...state.viewConfig.columnOrder, ...state.columns.map(col => col.id)]),
            ].filter(id => existingIds.has(id));

            state.columns.push(newColumn);
            if (anchor?.beforeColumnId) {
              const idx = normalizedOrder.indexOf(anchor.beforeColumnId);
              if (idx >= 0) normalizedOrder.splice(idx, 0, columnId);
              else normalizedOrder.push(columnId);
            } else if (anchor?.afterColumnId) {
              const idx = normalizedOrder.indexOf(anchor.afterColumnId);
              if (idx >= 0) normalizedOrder.splice(idx + 1, 0, columnId);
              else normalizedOrder.push(columnId);
            } else {
              normalizedOrder.push(columnId);
            }
            state.viewConfig.columnOrder = normalizedOrder;
            state.columnWidths[columnId] = columnData.width || 200;

            // 公式与引用列的值只在投影里派生，存储行不留该列
            if (!isDerivedFieldType(newColumn.type))
              state.rows.forEach((row: RowData) => {
                row[columnId] = null;
              });
          })
        );
        get().commitHistory();
        return columnId;
      },

      deleteColumn: columnId => {
        set(
          produce<TableState>(state => {
            state.columns = state.columns.filter((col: ColumnDef) => col.id !== columnId);
            state.viewConfig.columnOrder = state.viewConfig.columnOrder.filter(
              (id: string) => id !== columnId
            );
            delete state.columnWidths[columnId];
            if (state.viewConfig.footer?.[columnId]) {
              delete state.viewConfig.footer[columnId];
              if (!Object.keys(state.viewConfig.footer).length) state.viewConfig.footer = undefined;
            }

            // 从所有行中移除此列
            state.rows.forEach((row: RowData) => {
              delete row[columnId];
            });
          })
        );
        get().commitHistory();
      },

      moveRow: (rowId, targetId) => {
        const { projection, rows, viewConfig } = get();
        if (!projection.canReorder || rowId === targetId) return;
        if (!projection.rowIds.includes(rowId) || !projection.rowIds.includes(targetId)) return;
        if (
          projection.grouped &&
          !projection.groups.some(
            group =>
              group.rows.some(row => row.id === rowId) &&
              group.rows.some(row => row.id === targetId)
          )
        )
          return;
        const ids = new Set(rows.map(row => row.id));
        const order = [...new Set([...viewConfig.rowOrder, ...rows.map(row => row.id)])].filter(
          id => ids.has(id)
        );
        const from = order.indexOf(rowId);
        const to = order.indexOf(targetId);
        order.splice(from, 1);
        order.splice(to, 0, rowId);
        set(state => ({ viewConfig: { ...state.viewConfig, rowOrder: order } }));
      },

      editColumn: (columnId, updates, cellValues) => {
        set(
          produce<TableState>(state => {
            const columnIndex = state.columns.findIndex(c => c.id === columnId);
            if (columnIndex !== -1) {
              state.columns[columnIndex] = {
                ...state.columns[columnIndex],
                ...updates,
              };
              if (typeof updates.width === "number") {
                const nextWidth = Math.max(50, updates.width);
                state.columnWidths[columnId] = nextWidth;
                state.columns[columnIndex].width = nextWidth;
                // 列宽已持久化进视图配置，三处必须同步写，避免加载时旧值覆盖列定义
                state.viewConfig.columnWidths = {
                  ...state.viewConfig.columnWidths,
                  [columnId]: nextWidth,
                };
              }
              if (updates.type && isDerivedFieldType(updates.type))
                state.rows.forEach((row: RowData) => {
                  delete row[columnId];
                });
              else if (cellValues?.length) {
                const byId = new Map(cellValues.map(item => [item.rowId, item.value]));
                state.rows.forEach((row: RowData) => {
                  if (byId.has(row.id)) row[columnId] = byId.get(row.id) as CellValue;
                });
              }
            }
          })
        );
        get().commitHistory();
      },

      moveCellSelection: (direction, extend = false) => {
        const { selectedCell, projection, editingCell, selectionAnchor } = get();

        if (!selectedCell || editingCell) return;

        const { rowId, columnId } = selectedCell;

        const rowIndex = projection.rowIds.indexOf(rowId);
        const colIndex = projection.columnIds.indexOf(columnId);

        if (rowIndex === -1 || colIndex === -1) return;

        let newRowIndex = rowIndex;
        let newColIndex = colIndex;

        switch (direction) {
          case Direction.UP:
            newRowIndex = Math.max(0, rowIndex - 1);
            break;
          case Direction.DOWN:
            newRowIndex = Math.min(projection.rowIds.length - 1, rowIndex + 1);
            break;
          case Direction.LEFT:
            newColIndex = Math.max(0, colIndex - 1);
            break;
          case Direction.RIGHT:
            newColIndex = Math.min(projection.columnIds.length - 1, colIndex + 1);
            break;
        }

        if (newRowIndex === rowIndex && newColIndex === colIndex) return;

        const newRowId = projection.rowIds[newRowIndex];
        const newColumnId = projection.columnIds[newColIndex];

        set({
          selectedCell: { rowId: newRowId, columnId: newColumnId },
          selectionAnchor: extend ? (selectionAnchor ?? selectedCell) : null,
          lastFill: null,
          cellRevealRequest: null,
        });
      },

      setViewConfig: config => {
        set(
          produce<TableState>((state: TableState) => {
            state.viewConfig = {
              columnOrder: [...config.columnOrder],
              rowOrder: [...config.rowOrder],
              hiddenColumnIds: config.hiddenColumnIds ? [...config.hiddenColumnIds] : undefined,
              groupBy: config.groupBy ?? null,
              sorts: [...config.sorts],
              filters: cloneFilters(config.filters ?? null),
              viewOptions: cloneViewOptions(config.viewOptions),
              footer: config.footer ? { ...config.footer } : undefined,
            };
          })
        );
      },
      setGroupBy: groupConfig => {
        set(
          produce<TableState>((state: TableState) => {
            state.viewConfig.groupBy = groupConfig ?? null;
          })
        );
      },
      setSorts: sorts => {
        set(
          produce<TableState>((state: TableState) => {
            state.viewConfig.sorts = [...sorts];
          })
        );
      },
      setFilters: filters => {
        set(
          produce<TableState>((state: TableState) => {
            state.viewConfig.filters = cloneFilters(filters);
          })
        );
      },
      setViewOptions: (type, options) => {
        set(
          produce<TableState>((state: TableState) => {
            state.viewConfig = setViewOptions(state.viewConfig, type, options);
          })
        );
      },
      setFooter: (columnId, spec) => {
        set(
          produce<TableState>((state: TableState) => {
            const footer = { ...state.viewConfig.footer };
            if (spec) footer[columnId] = { ...spec };
            else delete footer[columnId];
            state.viewConfig.footer = Object.keys(footer).length ? footer : undefined;
          })
        );
      },
      setActiveViewId: viewId => {
        const view = get().views.find(view => view.id === viewId);
        if (viewId !== null && !view) return;
        commit({ activeViewId: viewId, viewConfig: view?.config ?? get().viewConfig }, "external");
      },
    };
  });
};
