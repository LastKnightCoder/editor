import React, {
  useRef,
  memo,
  useState,
  useMemo,
  useEffect,
  useLayoutEffect,
  useContext,
} from "react";
import { useClickAway, useMemoizedFn } from "ahooks";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ColumnDef,
  ColumnCellValue,
  CellValue,
  CellCoord,
  RowData,
  TableViewOptions,
} from "../../types";
import { useDatabaseStore, useRowDetail } from "../../hooks";
import { DatabaseContext } from "../../DatabaseContext";
import { DatabaseFocusContext } from "../../DatabaseFocusContext";
import { useDatabaseSlots, type RowDeleteImpact } from "../../DatabaseHostContext";
import ColumnHeader from "./components/ColumnHeader";
import ColumnEditModal from "./components/ColumnEditModal";
import RowDetailModal from "../../components/RowDetailModal";
import Row from "./components/Row";
import GroupHeaderRow from "./components/GroupHeaderRow";
import InlineColumnCreator from "./components/InlineColumnCreator";
import FooterRow from "./components/FooterRow";
import SelectionStatus from "./components/SelectionStatus";
import BatchActionBar from "./components/BatchActionBar";
import BatchEditPopover from "./components/BatchEditPopover";
import FillOptionsButton from "./components/FillOptionsPopover";
import { useFillPointer, type FillPointer } from "./useFillPointer";
import { useTableTextLayout } from "./useTableTextLayout";
import { Check, Minus, Plus } from "lucide-react";
import { Tooltip, ConfirmDialog, Button, isEditableTarget, toast, cn } from "@tau/ui";
import { builtInAggregateRegistry, createFormulaContext } from "../../core/formula";
import { RELATION_TYPE, relationColumnIssue, relationConfigOf } from "../../core/relations";
import { rangeBetween, type CellRange } from "../../core/selection";
import { acceptsCellText } from "../../core/cells";
import { emptyCellChanges } from "../../core/cellChanges";
import { getViewOptions } from "../../core/viewOptions";
import {
  TABLE_ROW_HEIGHT,
  buildTableVirtualItems,
  canAddRowInGroup,
  groupInitialCellValue,
} from "../../core/tableGroups";
import {
  MAX_FROZEN_COLUMNS,
  TABLE_ROW_HEIGHT_PX,
  createHighlightEvaluator,
  readTableViewOptions,
  type RowHighlightResult,
} from "../../core/tableHighlight";
import type { InsertColumnAnchor } from "../../DatabaseStore";
import {
  canFillColumn,
  combinedFillRange,
  planFill,
  resolveAutoFillDown,
  resolveFillTarget,
  snapshotRangeValues,
  type FillMode,
  type FillTarget,
} from "../../core/fill";
import { editableColumnsOf, planBatchEdit, type BatchEditAction } from "../../core/batchEdit";
import { cloneRowsForDuplicate } from "../../core/duplicate";
import type { DatabaseViewComponentProps, RowGroup } from "../types";
import { useDatabaseI18n } from "../../i18n";

type TableViewProps = DatabaseViewComponentProps;

type FillDragState = { source: CellRange; pointer: CellCoord | null; altKey: boolean };

const emptyStartResize = () => {
  // no-op
};

const TableView: React.FC<TableViewProps> = memo(
  ({
    pluginManager,
    aggregateRegistry,
    commands,
    startResize = emptyStartResize,
    theme,
    readonly,
    onRowDetailOpen,
    onRowAdd,
    onRowDelete,
    config,
  }) => {
    const { t } = useDatabaseI18n();
    const storeApi = useContext(DatabaseContext);
    const restoreFocus = useContext(DatabaseFocusContext);
    const slots = useDatabaseSlots();
    const {
      selectedCell,
      editingCell,
      columns: storeColumns,
      rows: storeRows,
      columnWidths,
      selectCell,
      startEditing,
      stopEditing,
      addRow,
      deleteRows,
      addColumn,
      editColumn,
      updateCellValue,
      deleteColumn,
      moveColumn,
      moveRow,
      clearCellSelection,
      applyCellChanges,
      undo,
      historyRevision,
      checkedRowIds,
      toggleRowChecked,
      toggleAllRowsChecked,
      setCheckedRowIds,
      clearCheckedRows,
      lastFill,
      setLastFill,
      batchFeedback,
      setBatchFeedback,
      footer,
      setFooter,
      viewConfig,
      setViewOptions,
      requestCellReveal,
      toggleColumnHidden,
      columnActionRequest,
      clearColumnActionRequest,
    } = useDatabaseStore(state => ({
      selectedCell: state.selectedCell,
      editingCell: state.editingCell,
      columns: state.columns,
      rows: state.rows,
      columnWidths: state.columnWidths,
      selectCell: state.selectCell,
      startEditing: state.startEditing,
      stopEditing: state.stopEditing,
      addRow: state.addRow,
      deleteRows: state.deleteRows,
      addColumn: state.addColumn,
      editColumn: state.editColumn,
      updateCellValue: state.updateCellValue,
      deleteColumn: state.deleteColumn,
      moveColumn: state.moveColumn,
      moveRow: state.moveRow,
      clearCellSelection: state.clearCellSelection,
      applyCellChanges: state.applyCellChanges,
      undo: state.undo,
      historyRevision: state.historyRevision,
      checkedRowIds: state.checkedRowIds,
      toggleRowChecked: state.toggleRowChecked,
      toggleAllRowsChecked: state.toggleAllRowsChecked,
      setCheckedRowIds: state.setCheckedRowIds,
      clearCheckedRows: state.clearCheckedRows,
      lastFill: state.lastFill,
      setLastFill: state.setLastFill,
      batchFeedback: state.batchFeedback,
      setBatchFeedback: state.setBatchFeedback,
      footer: state.viewConfig.footer,
      setFooter: state.setFooter,
      viewConfig: state.viewConfig,
      setViewOptions: state.setViewOptions,
      requestCellReveal: state.requestCellReveal,
      toggleColumnHidden: state.toggleColumnHidden,
      columnActionRequest: state.columnActionRequest,
      clearColumnActionRequest: state.clearColumnActionRequest,
    }));

    const [confirmDeleteRowIds, setConfirmDeleteRowIds] = useState<string[] | null>(null);
    const [duplicating, setDuplicating] = useState(false);
    const duplicateBusy = useRef(false);
    const lifetime = useRef(0);
    useEffect(
      () => () => {
        lifetime.current++;
      },
      []
    );
    const [batchEditState, setBatchEditState] = useState<{
      mode: "rows" | "cells";
      anchor: HTMLElement | null;
      fixedColumn?: ColumnDef;
    } | null>(null);
    const [fillDrag, renderFillDrag] = useState<FillDragState | null>(null);
    const fillDragRef = useRef<FillDragState | null>(null);
    const setFillDrag = useMemoizedFn((update: React.SetStateAction<FillDragState | null>) => {
      const next = typeof update === "function" ? update(fillDragRef.current) : update;
      fillDragRef.current = next;
      if (!next) fillPointer.current = null;
      renderFillDrag(next);
    });

    const viewRootRef = useRef<HTMLDivElement>(null);
    const scrollParentRef = useRef<HTMLDivElement>(null);
    const tableAreaRef = useRef<HTMLDivElement>(null);
    const tableBodyRef = useRef<HTMLDivElement>(null);
    const fillPointer = useRef<FillPointer | null>(null);
    const previousBatchEdit = useRef(batchEditState);

    useLayoutEffect(() => {
      const closed = previousBatchEdit.current;
      previousBatchEdit.current = batchEditState;
      if (batchEditState || !closed) return;
      const active = document.activeElement;
      if (active !== document.body && active?.isConnected) return;
      const fallback =
        viewRootRef.current?.closest<HTMLElement>("[tabindex]") ?? viewRootRef.current;
      (closed.anchor?.isConnected ? closed.anchor : fallback)?.focus({ preventScroll: true });
    }, [batchEditState]);

    useLayoutEffect(
      () => () => {
        if (previousBatchEdit.current) queueMicrotask(() => restoreFocus?.());
      },
      [restoreFocus]
    );

    useClickAway(event => {
      if (editingCell || batchEditState || fillDrag) return;
      const target = event.target as HTMLElement | null;
      // 点击浮层 / 菜单 / 对话框时不清除选区
      if (target?.closest('[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]'))
        return;
      clearCellSelection();
    }, tableAreaRef);

    const onColumnChange = useMemoizedFn((column: ColumnDef) => {
      editColumn(column.id, column);
    });

    const [columnEditOpen, setColumnEditOpen] = useState(false);
    const [editingColumnId, setEditingColumnId] = useState<string | null>(null);
    const [columnModalInitial, setColumnModalInitial] = useState<{
      title?: string;
      type?: string;
      titleTouched?: boolean;
      insert?: InsertColumnAnchor;
    } | null>(null);
    const [inlineColumnState, setInlineColumnState] = useState<{
      anchor: HTMLElement | null;
      insert?: InsertColumnAnchor;
    } | null>(null);
    const addColumnBtnRef = useRef<HTMLButtonElement>(null);
    const { detailRowId, openRowDetail, closeRowDetail } = useRowDetail(onRowDetailOpen);

    const handleMoveColumn = useMemoizedFn((columnId: string, targetId: string) => {
      moveColumn(columnId, targetId);
    });

    const handleMoveRow = useMemoizedFn((rowId: string, targetId: string) => {
      moveRow(rowId, targetId);
    });

    const allowAddColumn = config?.allowAddColumn ?? true;
    const allowDeleteColumn = config?.allowDeleteColumn ?? true;
    const allowAddRow = !readonly && config?.allowAddRow !== false;
    const allowDeleteRow = !readonly && config?.allowDeleteRow !== false;
    const deleteAllowed = useRef(allowDeleteRow);
    deleteAllowed.current = allowDeleteRow;
    const canDuplicateRows = allowAddRow && !onRowAdd;
    const duplicateAllowed = useRef(canDuplicateRows);
    duplicateAllowed.current = canDuplicateRows;
    const canCheckRows = !readonly;
    const hasEditableColumns = useMemo(
      () => editableColumnsOf(storeColumns, pluginManager).length > 0,
      [storeColumns, pluginManager]
    );

    const handleAddRow = useMemoizedFn(() => {
      if (onRowAdd) {
        onRowAdd();
      } else {
        addRow();
      }
    });

    const handleDeleteRow = useMemoizedFn((rowId: string) => {
      if (allowDeleteRow) setConfirmDeleteRowIds([rowId]);
    });

    const handleAddColumn = useMemoizedFn(() => {
      if (!allowAddColumn || readonly) return;
      setEditingColumnId(null);
      setColumnModalInitial(null);
      setColumnEditOpen(true);
    });

    const handleOpenInlineColumn = useMemoizedFn(
      (anchor: HTMLElement | null, insert?: InsertColumnAnchor) => {
        if (!allowAddColumn || readonly) return;
        setInlineColumnState({ anchor, insert });
      }
    );

    const handleQuickCreateColumn = useMemoizedFn((payload: { title: string; type: string }) => {
      if (!allowAddColumn || readonly) return;
      addColumn({ title: payload.title, type: payload.type }, inlineColumnState?.insert);
    });

    const handleInsertColumnLeft = useMemoizedFn((columnId: string, anchor: HTMLElement | null) => {
      handleOpenInlineColumn(anchor, { beforeColumnId: columnId });
    });
    const handleInsertColumnRight = useMemoizedFn(
      (columnId: string, anchor: HTMLElement | null) => {
        handleOpenInlineColumn(anchor, { afterColumnId: columnId });
      }
    );

    const handleEditColumn = useMemoizedFn((columnId: string) => {
      setEditingColumnId(columnId);
      setColumnModalInitial(null);
      setColumnEditOpen(true);
    });

    useEffect(() => {
      if (!columnActionRequest) return;
      clearColumnActionRequest();
      if (readonly) return;
      if (columnActionRequest.kind === "edit") {
        handleEditColumn(columnActionRequest.columnId);
      } else if (columnActionRequest.kind === "create" && allowAddColumn) {
        handleAddColumn();
      }
    }, [
      columnActionRequest,
      clearColumnActionRequest,
      readonly,
      allowAddColumn,
      handleEditColumn,
      handleAddColumn,
    ]);

    const handleSaveColumn = useMemoizedFn(
      (columnData: Partial<ColumnDef>, cellValues?: ColumnCellValue[]) => {
        if (editingColumnId) {
          editColumn(editingColumnId, columnData, cellValues);
        } else {
          if (!allowAddColumn) return;
          addColumn(
            {
              title: columnData.title || `列 ${storeColumns.length + 1}`,
              type: columnData.type || "text",
              ...columnData,
            },
            columnModalInitial?.insert
          );
        }
        setColumnEditOpen(false);
      }
    );

    const handleCellChange = useMemoizedFn((rowId: string, columnId: string, value: CellValue) => {
      const column = storeColumns.find(c => c.id === columnId);
      const type = column?.type || "text";
      const transformed = pluginManager
        ? pluginManager.transformBeforeSave(type, value, column?.config)
        : value;
      updateCellValue(rowId, columnId, transformed);
    });

    const handleDeleteColumn = useMemoizedFn((columnId: string) => {
      if (!allowDeleteColumn) return;
      deleteColumn(columnId);
    });

    const handleCellDoubleClick = useMemoizedFn((rowId: string, columnId: string) => {
      selectCell(rowId, columnId);
      startEditing(rowId, columnId);
    });

    const projection = useDatabaseStore(state => state.projection);
    const selectionAnchor = useDatabaseStore(state => state.selectionAnchor);
    const selectRange = useDatabaseStore(state => state.selectRange);
    const cellMarks = useDatabaseStore(state => state.cellMarks);
    const related = useDatabaseStore(state => state.related);

    const range = useMemo(
      () => rangeBetween(projection, selectionAnchor, selectedCell),
      [projection, selectionAnchor, selectedCell]
    );
    // 只选中一格时沿用单格描边，不画区域
    const multiRange =
      range && (range.rowIds.length > 1 || range.columnIds.length > 1) ? range : null;
    const markKeys = useMemo(
      () => new Set(cellMarks.map(mark => `${mark.rowId}:${mark.columnId}`)),
      [cellMarks]
    );
    const checkedRowSet = useMemo(() => new Set(checkedRowIds), [checkedRowIds]);

    const dragAnchor = useRef<CellCoord | null>(null);
    const previousProjection = useRef(projection);
    useLayoutEffect(() => {
      if (previousProjection.current === projection) return;
      previousProjection.current = projection;
      dragAnchor.current = null;
      if (fillDragRef.current) setFillDrag(null);
    }, [projection, setFillDrag]);
    const handleCellPointerDown = useMemoizedFn(
      (rowId: string, columnId: string, extend: boolean) => {
        if (extend) {
          selectCell(rowId, columnId, true);
          dragAnchor.current = null;
          return;
        }
        dragAnchor.current = { rowId, columnId };
        selectCell(rowId, columnId);
      }
    );
    const handleCellPointerEnter = useMemoizedFn((rowId: string, columnId: string) => {
      if (fillDrag) {
        setFillDrag(prev => (prev ? { ...prev, pointer: { rowId, columnId } } : null));
        return;
      }
      if (dragAnchor.current) selectRange(dragAnchor.current, { rowId, columnId });
    });
    useEffect(() => {
      const release = () => {
        dragAnchor.current = null;
      };
      window.addEventListener("mouseup", release);
      window.addEventListener("blur", release);
      return () => {
        window.removeEventListener("mouseup", release);
        window.removeEventListener("blur", release);
      };
    }, []);

    const handleSelectColumn = useMemoizedFn((columnId: string) => {
      const ids = projection.rowIds;
      if (!ids.length) return;
      selectRange({ rowId: ids[0], columnId }, { rowId: ids[ids.length - 1], columnId });
    });

    /* ---------- 填充柄计算与提交 ---------- */
    const fillHandleCell = useMemo<CellCoord | null>(() => {
      if (readonly || editingCell || !range || checkedRowIds.length > 0) return null;
      const hasFillable = range.columnIds.some(columnId => {
        const col = storeColumns.find(c => c.id === columnId);
        return col ? canFillColumn(col, pluginManager) : false;
      });
      if (!hasFillable) return null;
      return {
        rowId: range.rowIds[range.rowIds.length - 1],
        columnId: range.columnIds[range.columnIds.length - 1],
      };
    }, [readonly, editingCell, range, checkedRowIds.length, storeColumns, pluginManager]);

    const activeFillPlan = useMemo(() => {
      if (!fillDrag || !fillDrag.pointer) return null;
      const target = resolveFillTarget(projection, fillDrag.source, fillDrag.pointer);
      if (!target) return null;
      return planFill(
        { columns: storeColumns, rows: storeRows, plugins: pluginManager, related },
        fillDrag.source,
        target,
        { altSeries: fillDrag.altKey }
      );
    }, [fillDrag, projection, storeColumns, storeRows, pluginManager, related]);

    const commitFill = useMemoizedFn((source: CellRange, target: FillTarget, altSeries = false) => {
      if (readonly) return;
      const sourceSnapshot = snapshotRangeValues(storeRows, source);
      const plan = planFill(
        { columns: storeColumns, rows: storeRows, plugins: pluginManager, related },
        source,
        target,
        { altSeries, sourceSnapshot }
      );
      if (!plan.changes.patches.length) return;
      applyCellChanges(plan.changes);
      const expanded = combinedFillRange(projection, source, target);
      if (expanded.rowIds.length && expanded.columnIds.length) {
        selectRange(
          { rowId: expanded.rowIds[0], columnId: expanded.columnIds[0] },
          {
            rowId: expanded.rowIds[expanded.rowIds.length - 1],
            columnId: expanded.columnIds[expanded.columnIds.length - 1],
          }
        );
      }
      if (plan.modes.length > 1) {
        const nextHistoryRevision = storeApi?.getState().historyRevision ?? historyRevision + 1;
        setLastFill({
          source,
          target,
          mode: plan.mode,
          modes: plan.modes,
          sourceSnapshot,
          historyRevision: nextHistoryRevision,
        });
      }
    });

    const handleFillHandleMouseDown = useMemoizedFn((event: React.MouseEvent) => {
      if (readonly || !range) return;
      setLastFill(null);
      fillPointer.current = { x: event.clientX, y: event.clientY, altKey: event.altKey };
      setFillDrag({ source: range, pointer: null, altKey: event.altKey });
    });

    const handleFillHandleDoubleClick = useMemoizedFn(() => {
      if (readonly || !range) return;
      const target = resolveAutoFillDown(projection, range, projection.groups);
      if (!target) return;
      commitFill(range, target, false);
    });

    useEffect(() => {
      if (!fillDrag) return;
      const onMouseUp = () => {
        const current = fillDragRef.current;
        setFillDrag(null);
        if (current?.pointer) {
          const target = resolveFillTarget(projection, current.source, current.pointer);
          if (target) commitFill(current.source, target, current.altKey);
        }
      };
      const onKey = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          setFillDrag(null);
          return;
        }
        if (event.key === "Alt") {
          if (fillPointer.current) fillPointer.current.altKey = event.altKey;
          setFillDrag(prev => (prev ? { ...prev, altKey: event.altKey } : null));
        }
      };
      const cancel = () => setFillDrag(null);
      window.addEventListener("mouseup", onMouseUp);
      window.addEventListener("blur", cancel);
      window.addEventListener("keydown", onKey);
      window.addEventListener("keyup", onKey);
      return () => {
        window.removeEventListener("mouseup", onMouseUp);
        window.removeEventListener("blur", cancel);
        window.removeEventListener("keydown", onKey);
        window.removeEventListener("keyup", onKey);
      };
    }, [fillDrag, projection, commitFill, setFillDrag]);

    const handleSelectFillMode = useMemoizedFn((nextMode: FillMode) => {
      if (readonly || !lastFill || lastFill.historyRevision !== historyRevision) {
        setLastFill(null);
        return;
      }
      const plan = planFill(
        { columns: storeColumns, rows: storeRows, plugins: pluginManager, related },
        lastFill.source,
        lastFill.target,
        { mode: nextMode, sourceSnapshot: lastFill.sourceSnapshot }
      );
      if (!plan.changes.patches.length) return;
      applyCellChanges(plan.changes, { replaceHistory: lastFill.historyRevision });
      setLastFill({ ...lastFill, mode: nextMode });
    });

    /* ---------- 批量改值 / 复制行 / 批量删除 ---------- */
    const handleApplyBatchEdit = useMemoizedFn((column: ColumnDef, action: BatchEditAction) => {
      if (readonly) return;
      const currentColumn = storeColumns.find(item => item.id === column.id);
      if (!currentColumn || currentColumn !== column) return;
      const targetRowIds =
        batchEditState?.mode === "cells" ? (multiRange?.rowIds ?? []) : checkedRowIds;
      if (!targetRowIds.length) return;
      const changes = planBatchEdit(
        { rows: storeRows, plugins: pluginManager },
        targetRowIds,
        column,
        action
      );
      if (!changes.patches.length) return;
      applyCellChanges(changes);
    });

    const handleDuplicateRows = useMemoizedFn(async (sourceRowIds: readonly string[]) => {
      if (!canDuplicateRows || duplicateBusy.current || !sourceRowIds.length || !storeApi) return;
      const epoch = lifetime.current;
      const viewId = storeApi.getState().activeViewId;
      const viewConfig = storeApi.getState().viewConfig;
      const query = storeApi.getState().query;
      const wanted = new Set(sourceRowIds);
      const orderedIds = projection.rowIds.filter(id => wanted.has(id));
      const rowMap = new Map(storeRows.map(row => [row.id, row]));
      const sourceRows = orderedIds
        .map(id => rowMap.get(id))
        .filter((row): row is RowData => Boolean(row));
      if (!sourceRows.length) return;

      let hostPatches: (Partial<RowData> | undefined)[] | undefined;

      const isCurrent = () => {
        const current = storeApi.getState();
        return (
          lifetime.current === epoch &&
          duplicateAllowed.current &&
          current.activeViewId === viewId &&
          current.viewConfig === viewConfig &&
          current.query === query &&
          current.columns === storeColumns &&
          sourceRows.every(row => current.rows.find(item => item.id === row.id) === row)
        );
      };
      const canCommit = () => {
        if (isCurrent()) return true;
        if (lifetime.current === epoch) toast.error(t("batch.duplicateFailed"));
        return false;
      };
      duplicateBusy.current = true;
      setDuplicating(true);
      try {
        if (slots.prepareDuplicateRow) {
          hostPatches = [];
          for (const row of sourceRows) {
            const patch = await slots.prepareDuplicateRow(row, storeColumns);
            if (patch === null) {
              if (lifetime.current === epoch) toast.error(t("batch.duplicateFailed"));
              return;
            }
            hostPatches.push(patch);
            if (!canCommit()) return;
          }
        }
        if (!canCommit()) return;
        const newRows = cloneRowsForDuplicate(sourceRows, storeColumns, pluginManager, hostPatches);
        const changes = emptyCellChanges();
        changes.insertRows.push(...newRows);
        const anchorId = orderedIds[orderedIds.length - 1];
        applyCellChanges(changes, { insertAfterRowId: anchorId });

        const nextRowIds = storeApi?.getState().projection.rowIds ?? [];
        const visibleSet = new Set(nextRowIds);
        const visibleNewIds = newRows.map(row => row.id).filter(id => visibleSet.has(id));
        const hiddenCount = newRows.length - visibleNewIds.length;
        if (visibleNewIds.length) {
          setCheckedRowIds(visibleNewIds);
        } else {
          clearCheckedRows();
        }
        setBatchFeedback({
          kind: "duplicated",
          count: newRows.length,
          hiddenCount: hiddenCount > 0 ? hiddenCount : undefined,
          nonce: Date.now(),
        });
      } catch (error) {
        console.error("复制行克隆宿主数据失败:", error);
        if (lifetime.current === epoch) toast.error(t("batch.duplicateFailed"));
      } finally {
        duplicateBusy.current = false;
        if (lifetime.current === epoch) setDuplicating(false);
      }
    });

    const handleDuplicateRow = useMemoizedFn((rowId: string) => {
      void handleDuplicateRows([rowId]);
    });

    const localDeleteImpact = useMemo(() => {
      if (!confirmDeleteRowIds?.length) return null;
      const targetSet = new Set(confirmDeleteRowIds);
      const targets = storeRows.filter(row => targetSet.has(row.id));
      const bodyCount = slots.hasRowBody ? targets.filter(slots.hasRowBody).length : 0;
      const bidirectionalCols = storeColumns.filter(
        col => col.type === RELATION_TYPE && Boolean(relationConfigOf(col).reverseColumnId)
      );
      const relatedRowIds = new Set<string>();
      const tableTitles = new Set<string>();
      for (const col of bidirectionalCols) {
        const targetId = relationConfigOf(col).targetTableId;
        const targetTitle =
          typeof targetId === "number" ? related.tables.get(targetId)?.title : undefined;
        for (const row of targets) {
          const val = row[col.id];
          if (Array.isArray(val) && val.length > 0) {
            relatedRowIds.add(row.id);
            if (targetTitle) tableTitles.add(targetTitle);
          }
        }
      }
      return {
        count: confirmDeleteRowIds.length,
        bodyCount,
        relationRowCount: relatedRowIds.size,
        relationTables: [...tableTitles],
      };
    }, [confirmDeleteRowIds, storeRows, storeColumns, related, slots.hasRowBody]);

    const [impactRequest, setImpactRequest] = useState(0);
    const [hostDeleteImpact, setHostDeleteImpact] = useState<{
      ids: string[];
      result: RowDeleteImpact | null;
      failed: boolean;
    } | null>(null);
    const readDeleteImpact = slots.getRowDeleteImpact;
    useEffect(() => {
      if (!confirmDeleteRowIds || !readDeleteImpact) return;
      let active = true;
      const ids = confirmDeleteRowIds;
      setHostDeleteImpact({ ids, result: null, failed: false });
      void readDeleteImpact(ids).then(
        result => {
          if (active) setHostDeleteImpact({ ids, result, failed: false });
        },
        error => {
          console.error("读取删除影响失败:", error);
          if (active) setHostDeleteImpact({ ids, result: null, failed: true });
        }
      );
      return () => {
        active = false;
      };
    }, [confirmDeleteRowIds, readDeleteImpact, storeRows, storeColumns, impactRequest]);
    const deleteImpact: (RowDeleteImpact & { count: number }) | null = slots.getRowDeleteImpact
      ? hostDeleteImpact?.ids === confirmDeleteRowIds && hostDeleteImpact.result
        ? { ...hostDeleteImpact.result, count: confirmDeleteRowIds?.length ?? 0 }
        : null
      : localDeleteImpact;

    const handleConfirmDelete = useMemoizedFn(async () => {
      const ids = confirmDeleteRowIds;
      if (!ids?.length || !allowDeleteRow || (slots.getRowDeleteImpact && !deleteImpact)) return;
      const epoch = lifetime.current;
      if (onRowDelete) {
        for (const [index, id] of ids.entries()) {
          try {
            if (lifetime.current !== epoch) return;
            if (!deleteAllowed.current) {
              const remaining = ids.slice(index);
              setConfirmDeleteRowIds(remaining);
              setCheckedRowIds(remaining);
              return;
            }
            await onRowDelete(id);
            if (lifetime.current !== epoch) return;
          } catch (error) {
            const remaining = ids.slice(index);
            setConfirmDeleteRowIds(remaining);
            setCheckedRowIds(remaining);
            console.error("批量删除行失败:", error);
            toast.error(t("batch.delete.failed", { count: remaining.length }));
            throw error;
          }
        }
        clearCheckedRows();
        setConfirmDeleteRowIds(null);
        return;
      }
      deleteRows(ids);
      clearCheckedRows();
      setConfirmDeleteRowIds(null);
      setBatchFeedback({ kind: "deleted", count: ids.length, nonce: Date.now() });
    });

    /* ---------- 快捷键：⌘D 复制行 / 勾选态 ⌫ 删除 / Esc / 单列多格 Enter ---------- */
    useEffect(() => {
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing) return;
        const root = viewRootRef.current?.closest("[tabindex]") ?? viewRootRef.current;
        const active = document.activeElement;
        if (!root || !active || !root.contains(active)) return;
        if (isEditableTarget(event.target) || isEditableTarget(active)) return;
        if (editingCell) return;

        // ⌘D / Ctrl+D 复制行
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "d") {
          if (!canDuplicateRows) return;
          const targetIds = checkedRowIds.length
            ? checkedRowIds
            : range?.rowIds.length
              ? range.rowIds
              : [];
          if (!targetIds.length) return;
          event.preventDefault();
          void handleDuplicateRows(targetIds);
          return;
        }

        // 勾选态 ⌫ / Delete 批量删除
        if (
          (event.key === "Backspace" || event.key === "Delete") &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          checkedRowIds.length > 0 &&
          allowDeleteRow
        ) {
          event.preventDefault();
          setConfirmDeleteRowIds([...checkedRowIds]);
          return;
        }

        // Esc 取消勾选
        if (event.key === "Escape" && checkedRowIds.length > 0 && !batchEditState) {
          event.preventDefault();
          clearCheckedRows();
          return;
        }

        // 单列多格选区按 Enter 打开快捷改值
        if (
          event.key === "Enter" &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !readonly &&
          multiRange &&
          multiRange.columnIds.length === 1 &&
          multiRange.rowIds.length > 1
        ) {
          const col = storeColumns.find(c => c.id === multiRange.columnIds[0]);
          if (!col || !acceptsCellText(col, pluginManager)) return;
          const lastRowId = multiRange.rowIds[multiRange.rowIds.length - 1];
          const anchorEl = tableBodyRef.current?.querySelector<HTMLElement>(
            `[data-cell="${CSS.escape(`${lastRowId}:${col.id}`)}"]`
          );
          event.preventDefault();
          setBatchEditState({
            mode: "cells",
            anchor: anchorEl ?? tableBodyRef.current,
            fixedColumn: col,
          });
        }
      };

      document.addEventListener("keydown", handleKeyDown);
      return () => document.removeEventListener("keydown", handleKeyDown);
    }, [
      editingCell,
      canDuplicateRows,
      checkedRowIds,
      range,
      allowDeleteRow,
      batchEditState,
      readonly,
      multiRange,
      storeColumns,
      pluginManager,
      handleDuplicateRows,
      clearCheckedRows,
    ]);

    const { groups: groupedRows, grouped: isGrouped, columnIds: visibleColumnOrder } = projection;

    /* ---------- 表格专属配置（分组折叠 / 行高 / 冻结列 / 条件高亮，持久化在 viewOptions.table） ---------- */
    const rawTableOptions = useMemo(
      () => getViewOptions<TableViewOptions>(viewConfig, "table") ?? {},
      [viewConfig]
    );
    const normalizedTableOptions = useMemo(() => readTableViewOptions(viewConfig), [viewConfig]);
    const rowHeight = normalizedTableOptions.rowHeight;
    const rowHeightPx = TABLE_ROW_HEIGHT_PX[rowHeight];
    const textLayout = useTableTextLayout(rowHeight);
    const frozenColumnCount = Math.min(
      normalizedTableOptions.frozenColumnCount,
      visibleColumnOrder.length
    );
    const highlightRules = normalizedTableOptions.highlightRules;

    const collapsedGroupSet = projection.collapsedGroups;
    const collapsedGroups = useMemo(() => [...collapsedGroupSet], [collapsedGroupSet]);

    const setCollapsedGroups = useMemoizedFn((next: string[]) => {
      setViewOptions("table", { ...rawTableOptions, collapsedGroups: next });
    });

    const setFrozenColumnCount = useMemoizedFn((count: number) => {
      setViewOptions("table", { ...rawTableOptions, frozenColumnCount: count });
    });

    const { stickyLeftMap, lastFrozenColId, frozenWidth } = useMemo(() => {
      const map = new Map<string, number>();
      let left = 52;
      let lastId: string | null = null;
      for (let i = 0; i < frozenColumnCount && i < visibleColumnOrder.length; i++) {
        const id = visibleColumnOrder[i];
        map.set(id, left);
        left += columnWidths[id] || 200;
        lastId = id;
      }
      return {
        stickyLeftMap: map,
        lastFrozenColId: lastId,
        frozenWidth: map.size > 0 ? left : 0,
      };
    }, [frozenColumnCount, visibleColumnOrder, columnWidths]);

    const [isScrolledX, setIsScrolledX] = useState(false);
    useEffect(() => {
      const scrollElement = scrollParentRef.current;
      if (!scrollElement) return;
      const syncScrollX = () => setIsScrolledX(scrollElement.scrollLeft > 1);
      syncScrollX();
      scrollElement.addEventListener("scroll", syncScrollX, { passive: true });
      return () => scrollElement.removeEventListener("scroll", syncScrollX);
    }, []);

    const evaluateHighlight = useMemo(
      () => createHighlightEvaluator(highlightRules, storeColumns, pluginManager, related),
      [highlightRules, storeColumns, pluginManager, related]
    );
    const highlightCache = useMemo(
      () => new WeakMap<RowData, RowHighlightResult>(),
      [evaluateHighlight, projection]
    );
    const getRowHighlight = (row: RowData): RowHighlightResult => {
      const cached = highlightCache.get(row);
      if (cached) return cached;
      const result = evaluateHighlight(row);
      highlightCache.set(row, result);
      return result;
    };

    const handleToggleGroupCollapse = useMemoizedFn((groupKey: string) => {
      const next = collapsedGroupSet.has(groupKey)
        ? collapsedGroups.filter(key => key !== groupKey)
        : [...collapsedGroups, groupKey];
      setCollapsedGroups(next);
    });

    const handleCollapseAllGroups = useMemoizedFn(() => {
      const allKeys = groupedRows
        .filter(group => group.key !== "__all__" && group.column)
        .map(group => group.key);
      setCollapsedGroups(allKeys);
    });

    const handleExpandAllGroups = useMemoizedFn(() => {
      setCollapsedGroups([]);
    });

    const handleAddRowInGroup = useMemoizedFn((group: RowGroup) => {
      if (
        !allowAddRow ||
        config?.allowAddRowInGroup === false ||
        !group.column ||
        !canAddRowInGroup(group.column, pluginManager)
      )
        return;
      const initialVal = groupInitialCellValue(
        group.column,
        group,
        viewConfig.groupBy?.granularity ?? "month",
        pluginManager
      );
      if (initialVal === undefined) return;
      if (collapsedGroupSet.has(group.key)) {
        setCollapsedGroups(collapsedGroups.filter(key => key !== group.key));
      }
      const rowData: Partial<RowData> = { [group.column.id]: initialVal };
      if (onRowAdd) {
        onRowAdd(rowData);
        return;
      }
      const lastRow = group.rows[group.rows.length - 1];
      const newId = addRow(rowData, lastRow ? { afterRowId: lastRow.id } : undefined);
      const primaryColId = storeColumns.find(col => col.isPrimary)?.id ?? visibleColumnOrder[0];
      if (primaryColId) {
        if (!storeApi?.getState().projection.rowIds.includes(newId))
          toast.info(t("table.row.addedOutsideView"));
        requestCellReveal({ rowId: newId, columnId: primaryColId });
      }
    });

    const groupingAllowsInsert =
      !isGrouped ||
      (config?.allowAddRowInGroup !== false &&
        groupedRows.every(group => !group.column || canAddRowInGroup(group.column, pluginManager)));
    const canInsertPositionalRow =
      allowAddRow && !onRowAdd && projection.canReorder && groupingAllowsInsert;
    const positionalRowData = (rowId: string): Partial<RowData> => {
      const group = groupedRows.find(item => item.rows.some(row => row.id === rowId));
      if (!isGrouped || !group?.column) return {};
      return {
        [group.column.id]:
          groupInitialCellValue(
            group.column,
            group,
            viewConfig.groupBy?.granularity,
            pluginManager
          ) ?? null,
      };
    };
    const revealInsertedRow = (rowId: string) => {
      const primaryColId = storeColumns.find(col => col.isPrimary)?.id ?? visibleColumnOrder[0];
      if (!primaryColId) return;
      if (!storeApi?.getState().projection.rowIds.includes(rowId))
        toast.info(t("table.row.addedOutsideView"));
      requestCellReveal({ rowId, columnId: primaryColId });
    };
    const handleInsertRowAbove = useMemoizedFn((rowId: string) => {
      if (!canInsertPositionalRow) return;
      const newId = addRow(positionalRowData(rowId), { beforeRowId: rowId });
      revealInsertedRow(newId);
    });
    const handleInsertRowBelow = useMemoizedFn((rowId: string) => {
      if (!canInsertPositionalRow) return;
      const newId = addRow(positionalRowData(rowId), { afterRowId: rowId });
      revealInsertedRow(newId);
    });

    const searchActive = useDatabaseStore(
      state => state.query.searchResults !== null || Boolean(state.query.text.trim())
    );
    const sortCount = useDatabaseStore(state => state.viewConfig.sorts.length);
    // 排序/搜索/只读时投影禁用手动排序（canReorder），手柄需给出原因而非假装可拖
    const reorderDisabledReason = readonly
      ? t("table.reorderDisabled.readonly")
      : searchActive
        ? t("table.reorderDisabled.search")
        : sortCount > 0
          ? t("table.reorderDisabled.sorted")
          : undefined;

    const flatItems = useMemo(
      () => buildTableVirtualItems(groupedRows, isGrouped, collapsedGroupSet, rowHeightPx),
      [groupedRows, isGrouped, collapsedGroupSet, rowHeightPx]
    );

    const formulaContext = useMemo(
      () => createFormulaContext(storeColumns, pluginManager),
      [storeColumns, pluginManager]
    );

    const totalMinWidth = useMemo(() => {
      const colsWidth = visibleColumnOrder.reduce((sum, id) => sum + (columnWidths[id] || 200), 0);
      return 52 + colsWidth + 40;
    }, [visibleColumnOrder, columnWidths]);

    const getVirtualItemKey = useMemo(
      () => (index: number) => flatItems[index]?.key ?? index,
      [flatItems]
    );
    const rowVirtualizer = useVirtualizer({
      count: flatItems.length,
      getScrollElement: () => scrollParentRef.current,
      estimateSize: index => flatItems[index]?.height ?? rowHeightPx ?? TABLE_ROW_HEIGHT,
      getItemKey: getVirtualItemKey,
      overscan: 10,
    });

    // 分组折叠态或分组结构变化时重算异构项偏移，保持零 DOM 测量开销
    useLayoutEffect(() => {
      rowVirtualizer.measure();
    }, [flatItems, rowVirtualizer]);

    useFillPointer(Boolean(fillDrag), scrollParentRef, fillPointer, pointer => {
      const body = tableBodyRef.current;
      const scroll = scrollParentRef.current;
      if (!body || !scroll || !fillDrag || !visibleColumnOrder.length) return;
      const rect = body.getBoundingClientRect();
      const offset = Math.max(0, Math.min(rowVirtualizer.getTotalSize() - 1, pointer.y - rect.top));
      const virtualRow = rowVirtualizer.getVirtualItemForOffset(offset);
      if (!virtualRow) return;
      let index = virtualRow.index;
      if (flatItems[index]?.type === "group-header") {
        const step = offset >= virtualRow.start + virtualRow.size / 2 ? 1 : -1;
        while (flatItems[index]?.type === "group-header") index += step;
      }
      const item = flatItems[index];
      if (!item || item.type !== "row") return;
      const viewportX = pointer.x - scroll.getBoundingClientRect().left - scroll.clientLeft;
      // 冻结区不随内容横向滚动，命中坐标必须与实际显示位置一致。
      let x = (frozenWidth > 0 && viewportX < frozenWidth ? viewportX : pointer.x - rect.left) - 52;
      let columnId = visibleColumnOrder[visibleColumnOrder.length - 1];
      for (const id of visibleColumnOrder) {
        if (x < (columnWidths[id] || 200)) {
          columnId = id;
          break;
        }
        x -= columnWidths[id] || 200;
      }
      setFillDrag(previous => {
        if (
          !previous ||
          (previous.pointer?.rowId === item.row.id &&
            previous.pointer.columnId === columnId &&
            previous.altKey === pointer.altKey)
        )
          return previous;
        return { ...previous, pointer: { rowId: item.row.id, columnId }, altKey: pointer.altKey };
      });
    });

    useEffect(() => {
      if ((readonly || !range) && fillDragRef.current) setFillDrag(null);
      if (readonly) setLastFill(null);
    }, [readonly, range, setFillDrag, setLastFill]);

    const reveal = useDatabaseStore(state => state.cellRevealRequest);
    const located = useRef<typeof reveal>(null);
    const virtualItems = rowVirtualizer.getVirtualItems();
    useEffect(() => {
      if (!batchEditState) return;
      if (
        readonly ||
        (batchEditState.mode === "cells" ? !multiRange : !checkedRowIds.length) ||
        (batchEditState.anchor && !batchEditState.anchor.isConnected) ||
        (batchEditState.fixedColumn && !storeColumns.includes(batchEditState.fixedColumn))
      )
        setBatchEditState(null);
    }, [batchEditState, readonly, multiRange, checkedRowIds.length, storeColumns, virtualItems]);

    useLayoutEffect(() => {
      if (!reveal) {
        located.current = null;
        return;
      }
      const index = flatItems.findIndex(
        item => item.type === "row" && item.row.id === reveal.rowId
      );
      if (index >= 0) rowVirtualizer.scrollToIndex(index, { align: "auto" });
    }, [reveal, flatItems, rowVirtualizer]);
    useLayoutEffect(() => {
      if (!reveal || located.current === reveal) return;
      const scroll = scrollParentRef.current;
      const cell = scroll?.querySelector<HTMLElement>(
        `[data-cell="${CSS.escape(`${reveal.rowId}:${reveal.columnId}`)}"]`
      );
      if (cell && scroll) {
        const previousScrollLeft = scroll.scrollLeft;
        cell.scrollIntoView({ block: "nearest", inline: "nearest" });
        if (stickyLeftMap.has(reveal.columnId)) {
          scroll.scrollLeft = previousScrollLeft;
        } else if (frozenWidth > 0) {
          const viewportLeft = scroll.getBoundingClientRect().left + scroll.clientLeft;
          const cellLeft = cell.getBoundingClientRect().left;
          if (cellLeft < viewportLeft + frozenWidth) {
            scroll.scrollLeft = Math.max(
              0,
              scroll.scrollLeft + cellLeft - viewportLeft - frozenWidth
            );
          }
        }
        located.current = reveal;
      }
    }, [reveal, virtualItems, stickyLeftMap, frozenWidth]);

    useEffect(() => {
      const scrollElement = scrollParentRef.current;
      if (!scrollElement) return;

      const handleWheel = (event: WheelEvent) => {
        if (!event.ctrlKey) return;
        event.preventDefault();
        scrollElement.scrollLeft += event.deltaY;
      };

      scrollElement.addEventListener("wheel", handleWheel, { passive: false });
      return () => {
        scrollElement.removeEventListener("wheel", handleWheel);
      };
    }, []);

    /* ---------- 定位填充光标提示与「填充选项」按钮 ---------- */
    const cellRectInBody = useMemoizedFn((rowId: string, columnId: string) => {
      const body = tableBodyRef.current;
      if (!body) return null;
      const cell = body.querySelector<HTMLElement>(
        `[data-cell="${CSS.escape(`${rowId}:${columnId}`)}"]`
      );
      if (!cell) return null;
      const br = body.getBoundingClientRect();
      const cr = cell.getBoundingClientRect();
      return {
        left: cr.left - br.left,
        right: cr.right - br.left,
        top: cr.top - br.top,
        bottom: cr.bottom - br.top,
      };
    });

    const fillTipPos = useMemo(() => {
      if (!activeFillPlan) return null;
      const { rowIds, columnIds } = activeFillPlan.target.range;
      if (!rowIds.length || !columnIds.length) return null;
      const rect = cellRectInBody(rowIds[rowIds.length - 1], columnIds[columnIds.length - 1]);
      if (!rect) return null;
      return { left: rect.right + 8, top: Math.max(4, rect.bottom - 28) };
    }, [activeFillPlan, cellRectInBody, virtualItems]);

    const fillOptionsPos = useMemo(() => {
      if (!lastFill || lastFill.modes.length <= 1 || lastFill.historyRevision !== historyRevision)
        return null;
      const expanded = combinedFillRange(projection, lastFill.source, lastFill.target);
      const lastRowId = expanded.rowIds[expanded.rowIds.length - 1];
      const lastColId = expanded.columnIds[expanded.columnIds.length - 1];
      if (!lastRowId || !lastColId) return null;
      const rect = cellRectInBody(lastRowId, lastColId);
      if (!rect) return null;
      return { left: rect.right + 8, top: Math.max(4, rect.bottom - 24) };
    }, [lastFill, historyRevision, projection, cellRectInBody, virtualItems]);

    const anyRowChecked = checkedRowIds.length > 0;
    const allRowsChecked =
      projection.rowIds.length > 0 && checkedRowIds.length === projection.rowIds.length;
    const someRowsChecked = anyRowChecked && !allRowsChecked;

    const canEditViewLayout = !readonly || Boolean(config?.allowViewEditing);

    const renderHeader = useMemoizedFn(() => (
      <div className="border-line-1 bg-surface sticky top-0 z-20 box-border flex w-full flex-col border-b">
        <div className="flex w-full min-w-max flex-row">
          <div
            className={cn(
              "group/hdr-idx border-line-2 box-border flex h-10 w-[52px] min-w-[52px] items-center justify-center border-r px-1 select-none",
              frozenColumnCount > 0 && "bg-surface sticky left-0 z-[22]"
            )}
          >
            <div className="text-ink-3 text-tau-sm flex items-center gap-0.5 tabular-nums">
              {/* 与数据行手柄槽位等宽，保证表头全选框与每行复选框垂直对齐 */}
              <span className="size-[18px] shrink-0" aria-hidden="true" />
              {canCheckRows ? (
                <button
                  type="button"
                  aria-label={t("table.selectAllRows")}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => toggleAllRowsChecked()}
                  className="relative grid size-5 cursor-pointer place-items-center"
                >
                  <span
                    className={cn(
                      "transition-opacity",
                      anyRowChecked ? "opacity-0" : "group-hover/hdr-idx:opacity-0"
                    )}
                  >
                    #
                  </span>
                  <span
                    className={cn(
                      "absolute grid size-[15px] place-items-center rounded-[4px] transition-opacity",
                      anyRowChecked
                        ? "opacity-100"
                        : "opacity-0 group-hover/hdr-idx:opacity-100 focus-visible:opacity-100",
                      allRowsChecked || someRowsChecked
                        ? "bg-accent text-ink-inverse"
                        : "bg-surface ring-line-1 hover:ring-ink-3 ring-[1.5px] ring-inset"
                    )}
                  >
                    {allRowsChecked && <Check className="size-2.5" strokeWidth={2.8} />}
                    {someRowsChecked && <Minus className="size-2.5" strokeWidth={2.8} />}
                  </span>
                </button>
              ) : (
                <span className="grid size-5 place-items-center">#</span>
              )}
            </div>
          </div>
          {visibleColumnOrder.map((columnId, colIndex) => {
            const column = storeColumns.find(col => col.id === columnId);
            if (!column) return null;
            return (
              <ColumnHeader
                key={columnId}
                column={column}
                width={columnWidths[columnId] || 200}
                onResizeStart={startResize}
                moveColumn={handleMoveColumn}
                onEdit={readonly ? undefined : handleEditColumn}
                onDelete={readonly ? undefined : handleDeleteColumn}
                onHide={canEditViewLayout ? toggleColumnHidden : undefined}
                pluginManager={pluginManager}
                theme={theme}
                readonly={!canEditViewLayout}
                allowEditColumn={!readonly}
                allowAddColumn={!readonly && allowAddColumn}
                allowDeleteColumn={!readonly && allowDeleteColumn}
                onInsertLeft={!readonly && allowAddColumn ? handleInsertColumnLeft : undefined}
                onInsertRight={!readonly && allowAddColumn ? handleInsertColumnRight : undefined}
                commands={commands}
                issue={(() => {
                  const issue = relationColumnIssue(column, storeColumns, related, pluginManager);
                  return issue ? t(`relation.issue.${issue}`) : null;
                })()}
                onSelect={handleSelectColumn}
                inRange={Boolean(multiRange?.columnIds.includes(columnId))}
                stickyLeft={stickyLeftMap.get(columnId)}
                isFreezeEdge={columnId === lastFrozenColId}
                isScrolledX={isScrolledX}
                onFreezeUpTo={
                  canEditViewLayout &&
                  colIndex < MAX_FROZEN_COLUMNS &&
                  frozenColumnCount !== colIndex + 1
                    ? () => setFrozenColumnCount(colIndex + 1)
                    : undefined
                }
                onUnfreeze={
                  canEditViewLayout && colIndex < frozenColumnCount
                    ? () => setFrozenColumnCount(0)
                    : undefined
                }
              />
            );
          })}
          {!readonly && allowAddColumn && (
            <div className="flex w-[40px] min-w-[40px] items-center justify-center">
              <Tooltip content={t("table.newColumn")}>
                <button
                  ref={addColumnBtnRef}
                  className={cn(
                    "grid h-6 w-6 cursor-pointer place-items-center rounded-full border-0 transition-colors",
                    inlineColumnState && !inlineColumnState.insert
                      ? "bg-accent-soft text-accent-text"
                      : "text-ink-3 hover:bg-hover hover:text-ink-1"
                  )}
                  onClick={() => handleOpenInlineColumn(addColumnBtnRef.current)}
                  type="button"
                >
                  <Plus className="size-4" strokeWidth={1.75} />
                </button>
              </Tooltip>
            </div>
          )}
        </div>
      </div>
    ));

    const resolvedAggregateRegistry = aggregateRegistry ?? builtInAggregateRegistry;

    const singleEditableColumn = useMemo(() => {
      if (readonly || !multiRange || multiRange.columnIds.length !== 1) return null;
      const col = storeColumns.find(c => c.id === multiRange.columnIds[0]);
      return col && acceptsCellText(col, pluginManager) ? col : null;
    }, [readonly, multiRange, storeColumns, pluginManager]);

    return (
      <div
        ref={viewRootRef}
        className="relative flex h-full min-h-0 w-full flex-1 flex-col"
        style={textLayout.style}
      >
        <span
          ref={textLayout.metricsRef}
          aria-hidden="true"
          className="text-tau-body pointer-events-none invisible absolute w-px leading-[1.45] whitespace-nowrap"
        >
          M
        </span>
        {/* 滚动条内缩同 FadeScroll：4px 细条 + 右侧 6px 透明边；不接 edge fade，免得渐隐吸顶表头 */}
        <div
          className="min-h-0 w-full flex-1 overflow-auto border-r-[6px] border-r-transparent [&::-webkit-scrollbar]:h-1 [&::-webkit-scrollbar]:w-1 [&::-webkit-scrollbar-thumb]:rounded-[2px] [&::-webkit-scrollbar-track:horizontal]:mx-2.5 [&::-webkit-scrollbar-track:vertical]:my-2.5"
          ref={scrollParentRef}
          data-table-scroll
        >
          <div
            ref={tableAreaRef}
            className="flex w-full flex-col pb-16"
            style={{ minWidth: `${totalMinWidth}px` }}
          >
            {renderHeader()}

            <div
              className="w-full"
              style={{
                position: "relative",
                height: `${rowVirtualizer.getTotalSize()}px`,
              }}
              ref={tableBodyRef}
              data-table-body
              tabIndex={-1}
            >
              {virtualItems.map(virtualRow => {
                const item = flatItems[virtualRow.index];
                if (!item) return null;
                if (item.type === "group-header") {
                  return (
                    <div
                      key={virtualRow.key}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                    >
                      <GroupHeaderRow
                        group={item.group}
                        column={item.column}
                        columnValue={item.columnValue}
                        collapsed={item.collapsed}
                        spaced={item.spaced}
                        columns={storeColumns}
                        columnOrder={visibleColumnOrder}
                        columnWidths={columnWidths}
                        footer={footer}
                        formulaContext={formulaContext}
                        aggregateRegistry={resolvedAggregateRegistry}
                        pluginManager={pluginManager}
                        theme={theme}
                        canAddRow={
                          allowAddRow &&
                          config?.allowAddRowInGroup !== false &&
                          canAddRowInGroup(item.column, pluginManager)
                        }
                        onToggleCollapse={handleToggleGroupCollapse}
                        onCollapseAll={handleCollapseAllGroups}
                        onExpandAll={handleExpandAllGroups}
                        onAddRowInGroup={handleAddRowInGroup}
                      />
                    </div>
                  );
                }

                const actualRow = item.row;
                const rowHighlight = getRowHighlight(actualRow);
                const isActiveRow =
                  fillHandleCell?.rowId === actualRow.id || editingCell?.rowId === actualRow.id;
                return (
                  <div
                    key={virtualRow.key}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${virtualRow.size}px`,
                      transform: `translateY(${virtualRow.start}px)`,
                      zIndex: isActiveRow ? 1 : undefined,
                    }}
                  >
                    <Row
                      row={actualRow}
                      rowIndex={item.rowIndex}
                      columns={storeColumns}
                      columnOrder={visibleColumnOrder}
                      columnWidths={columnWidths}
                      pluginManager={pluginManager}
                      selectedCell={selectedCell}
                      editingCell={editingCell}
                      onCellSelect={selectCell}
                      onCellDoubleClick={handleCellDoubleClick}
                      onStartEditing={startEditing}
                      onStopEditing={stopEditing}
                      onCellChange={handleCellChange}
                      onColumnChange={onColumnChange}
                      deleteRow={allowDeleteRow ? handleDeleteRow : undefined}
                      onDuplicateRow={canDuplicateRows ? handleDuplicateRow : undefined}
                      onInsertRowAbove={canInsertPositionalRow ? handleInsertRowAbove : undefined}
                      onInsertRowBelow={canInsertPositionalRow ? handleInsertRowBelow : undefined}
                      insertDisabledReason={
                        allowAddRow && !onRowAdd
                          ? !projection.canReorder
                            ? t("table.row.insertDisabledSorted")
                            : !groupingAllowsInsert
                              ? t("table.row.insertDisabledGrouped")
                              : undefined
                          : undefined
                      }
                      moveRow={projection.canReorder ? handleMoveRow : undefined}
                      reorderDisabledReason={reorderDisabledReason}
                      theme={theme}
                      readonly={readonly}
                      onOpenRowDetail={openRowDetail}
                      commands={commands}
                      range={multiRange}
                      marks={markKeys}
                      isChecked={checkedRowSet.has(actualRow.id)}
                      anyRowChecked={anyRowChecked}
                      canCheckRows={canCheckRows}
                      onToggleRowCheck={toggleRowChecked}
                      fillHandleCell={fillHandleCell}
                      fillPreviewRange={activeFillPlan?.target.range ?? null}
                      fillPreviewValues={activeFillPlan?.preview ?? null}
                      fillPreviewConfigs={activeFillPlan?.changes.columnConfigs}
                      onFillHandleMouseDown={handleFillHandleMouseDown}
                      onFillHandleDoubleClick={handleFillHandleDoubleClick}
                      onCellPointerDown={handleCellPointerDown}
                      onCellPointerEnter={handleCellPointerEnter}
                      rowHeight={rowHeight}
                      stickyLeftMap={stickyLeftMap}
                      lastFrozenColId={lastFrozenColId}
                      isScrolledX={isScrolledX}
                      rowHighlightColor={rowHighlight.rowColor}
                      cellHighlightColors={rowHighlight.cellColors}
                    />
                  </div>
                );
              })}

              {activeFillPlan && fillTipPos && (
                <div
                  style={{ left: `${fillTipPos.left}px`, top: `${fillTipPos.top}px` }}
                  className="bg-ink-1 text-ink-inverse pointer-events-none absolute z-30 inline-flex items-center gap-1.5 rounded-[7px] px-2.5 py-1 text-[11.5px] whitespace-nowrap shadow-[var(--tau-shadow-float)]"
                >
                  {activeFillPlan.mode !== "copy" && (
                    <span className="opacity-75">{t(`fill.mode.${activeFillPlan.mode}`)} ·</span>
                  )}
                  <span>
                    {t("fill.tip.count", { count: activeFillPlan.changes.patches.length })}
                  </span>
                  {activeFillPlan.skipped > 0 && (
                    <span className="opacity-75">
                      · {t("fill.tip.skipped", { count: activeFillPlan.skipped })}
                    </span>
                  )}
                </div>
              )}

              {!readonly &&
                lastFill &&
                lastFill.historyRevision === historyRevision &&
                !fillDrag && (
                  <FillOptionsButton
                    position={fillOptionsPos}
                    mode={lastFill.mode}
                    modes={lastFill.modes}
                    onSelectMode={handleSelectFillMode}
                  />
                )}
            </div>

            <FooterRow
              columns={storeColumns}
              columnOrder={visibleColumnOrder}
              columnWidths={columnWidths}
              rows={projection.allRows}
              formulaContext={formulaContext}
              footer={footer}
              pluginManager={pluginManager}
              aggregateRegistry={aggregateRegistry ?? builtInAggregateRegistry}
              readonly={!canEditViewLayout}
              onChange={setFooter}
              stickyLeftMap={stickyLeftMap}
              lastFrozenColId={lastFrozenColId}
              isScrolledX={isScrolledX}
            />
            <SelectionStatus
              range={multiRange}
              pluginManager={pluginManager}
              readonly={readonly}
              onQuickBatchEdit={
                singleEditableColumn
                  ? anchorEl =>
                      setBatchEditState({
                        mode: "cells",
                        anchor: anchorEl,
                        fixedColumn: singleEditableColumn,
                      })
                  : undefined
              }
            />
          </div>
        </div>

        {!readonly && config?.allowAddRow !== false && (
          <div className="sticky bottom-0 z-10">
            <div className="relative box-border flex h-12 items-center gap-[10px]">
              <button
                className="text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm text-tau-sm flex cursor-pointer items-center gap-1.5 p-2 transition-colors"
                onClick={handleAddRow}
                type="button"
              >
                <Plus className="size-[14px]" strokeWidth={1.75} />
                {t("table.addRow")}
              </button>
            </div>
          </div>
        )}

        {!readonly && (
          <BatchActionBar
            checkedCount={checkedRowIds.length}
            feedback={batchFeedback}
            editOpen={batchEditState?.mode === "rows"}
            canEdit={hasEditableColumns}
            canDuplicate={canDuplicateRows}
            canDelete={allowDeleteRow}
            duplicating={duplicating}
            onToggleEdit={anchorEl =>
              setBatchEditState(prev =>
                prev?.mode === "rows" ? null : { mode: "rows", anchor: anchorEl }
              )
            }
            onDuplicate={() => void handleDuplicateRows(checkedRowIds)}
            onDelete={() => setConfirmDeleteRowIds([...checkedRowIds])}
            onClearSelection={() => {
              setBatchEditState(null);
              clearCheckedRows();
            }}
            onUndo={undo}
            onDismissFeedback={() => setBatchFeedback(null)}
          />
        )}

        <BatchEditPopover
          open={batchEditState !== null}
          onOpenChange={open => {
            if (!open) setBatchEditState(null);
          }}
          anchor={batchEditState?.anchor ?? null}
          placement={batchEditState?.mode === "cells" ? "top-start" : "top"}
          columns={storeColumns}
          pluginManager={pluginManager}
          theme={theme}
          fixedColumn={batchEditState?.fixedColumn ?? null}
          targetCount={
            batchEditState?.mode === "cells"
              ? (multiRange?.rowIds.length ?? 0)
              : checkedRowIds.length
          }
          targetKind={batchEditState?.mode === "cells" ? "cells" : "rows"}
          onApply={handleApplyBatchEdit}
        />

        <InlineColumnCreator
          open={inlineColumnState !== null}
          onOpenChange={open => {
            if (!open) setInlineColumnState(null);
          }}
          anchor={inlineColumnState?.anchor ?? null}
          columns={storeColumns}
          pluginManager={pluginManager}
          onQuickCreate={handleQuickCreateColumn}
          onOpenFullModal={({ title, type, titleTouched }) => {
            const insert = inlineColumnState?.insert;
            setInlineColumnState(null);
            setEditingColumnId(null);
            setColumnModalInitial({ title, type, titleTouched, insert });
            setColumnEditOpen(true);
          }}
        />

        <ColumnEditModal
          open={columnEditOpen}
          column={
            editingColumnId
              ? (() => {
                  const found = storeColumns.find(c => c.id === editingColumnId);
                  if (!found) return null;
                  const width = columnWidths[editingColumnId] || found.width || 200;
                  return { ...found, width } as ColumnDef;
                })()
              : null
          }
          initialTitle={columnModalInitial?.title}
          initialType={columnModalInitial?.type}
          initialTitleTouched={columnModalInitial?.titleTouched}
          onCancel={() => setColumnEditOpen(false)}
          onAfterClose={() => {
            setEditingColumnId(null);
            setColumnModalInitial(null);
            restoreFocus?.();
          }}
          onSave={handleSaveColumn}
          theme={theme}
          pluginManager={pluginManager}
        />

        <ConfirmDialog
          open={confirmDeleteRowIds !== null && confirmDeleteRowIds.length > 0}
          onOpenChange={open => {
            if (!open) setConfirmDeleteRowIds(null);
          }}
          title={
            deleteImpact && deleteImpact.count > 1
              ? t("batch.delete.title", { count: deleteImpact.count })
              : t("table.deleteRowTitle")
          }
          description={
            slots.getRowDeleteImpact && !deleteImpact ? (
              hostDeleteImpact?.ids === confirmDeleteRowIds && hostDeleteImpact.failed ? (
                <span>
                  {t("batch.delete.checkFailed")}{" "}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setImpactRequest(value => value + 1)}
                  >
                    {t("batch.delete.retry")}
                  </Button>
                </span>
              ) : (
                t("batch.delete.checking")
              )
            ) : undefined
          }
          impact={
            deleteImpact
              ? [
                  onRowDelete
                    ? t("batch.delete.descriptionExternal", { count: deleteImpact.count })
                    : t("batch.delete.description", { count: deleteImpact.count }),
                  deleteImpact.bodyCount > 0
                    ? t("batch.delete.impactBody", { count: deleteImpact.bodyCount })
                    : "",
                  deleteImpact.relationRowCount > 0 && deleteImpact.relationTables.length > 0
                    ? t("batch.delete.impactRelation", {
                        count: deleteImpact.relationRowCount,
                        tables: deleteImpact.relationTables
                          .map(title => title || t("relation.targetFallback"))
                          .join("、"),
                      })
                    : "",
                  ...(deleteImpact.details ?? []),
                ]
                  .filter(Boolean)
                  .join("\n")
              : t("table.deleteRowImpact")
          }
          danger
          confirmText={
            deleteImpact && deleteImpact.count > 1
              ? t("batch.delete.confirm", { count: deleteImpact.count })
              : t("common.delete")
          }
          onConfirm={handleConfirmDelete}
          confirmDisabled={!allowDeleteRow || Boolean(slots.getRowDeleteImpact && !deleteImpact)}
        />

        {detailRowId && (
          <RowDetailModal
            rowId={detailRowId}
            columns={storeColumns}
            pluginManager={pluginManager}
            theme={theme}
            onClose={closeRowDetail}
            onDeleteRow={allowDeleteRow ? handleDeleteRow : undefined}
            onAddColumn={handleAddColumn}
            readonly={readonly}
            allowDeleteColumn={allowDeleteColumn}
          />
        )}
      </div>
    );
  }
);

TableView.displayName = "TableView";

export default TableView;
