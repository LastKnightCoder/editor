import { useEffect, type RefObject } from "react";
import { useMemoizedFn } from "ahooks";
import { isEditableTarget } from "@tau/ui";
import type { DatabaseStoreType } from "../DatabaseContext";
import type PluginManager from "../PluginManager";
import type { DatabaseConfig } from "../types";
import { rangeBetween, type CellRange } from "../core/selection";
import { readClipboard, serializeCopiedCells } from "../core/clipboard";
import { emptyCellChanges } from "../core/cellChanges";
import { planPaste, type PasteOverflow } from "../core/paste";
import { canClearCell, type CellInput } from "../core/cells";
import type { PendingPaste } from "../DatabaseStore";

interface ClipboardOptions {
  store: DatabaseStoreType;
  plugins: PluginManager;
  rootRef: RefObject<HTMLElement | null>;
  readonly: boolean;
  config?: DatabaseConfig;
}

/** 选区的行列；只选中一格时就是这一格 */
function currentRange(store: DatabaseStoreType): CellRange | null {
  const state = store.getState();
  if (state.editingCell) return null;
  return rangeBetween(state.projection, state.selectionAnchor, state.selectedCell);
}

/**
 * 表格的复制、剪切、清空与粘贴：只在焦点位于本实例、不在输入框里且没有正在编辑的格子时生效。
 * 复制写制表符文本与 HTML 表格；粘贴读 HTML 表格或制表符文本，按列类型转换，一次提交一步撤销。
 */
export function useCellClipboard({ store, plugins, rootRef, readonly, config }: ClipboardOptions) {
  const owns = (event: Event) => {
    const root = rootRef.current;
    const active = document.activeElement;
    if (!root || !active || !root.contains(active)) return false;
    return !isEditableTarget(event.target) && !isEditableTarget(active);
  };

  const copyRange = useMemoizedFn((event: ClipboardEvent, range: CellRange) => {
    const state = store.getState();
    const ids = new Set(range.rowIds);
    const rows = state.projection.rows.filter(row => ids.has(row.id));
    const columns = range.columnIds
      .map(id => state.columns.find(column => column.id === id))
      .filter(column => column !== undefined);
    const { text, html } = serializeCopiedCells(rows, columns, plugins);
    event.clipboardData?.setData("text/plain", text);
    event.clipboardData?.setData("text/html", html);
    event.preventDefault();
  });

  const clearRange = useMemoizedFn((range: CellRange) => {
    if (readonly) return;
    const state = store.getState();
    const changes = emptyCellChanges();
    for (const columnId of range.columnIds) {
      const column = state.columns.find(item => item.id === columnId);
      if (!column || !canClearCell(column, plugins)) continue;
      for (const rowId of range.rowIds) changes.patches.push({ rowId, columnId, value: null });
    }
    state.applyCellChanges(changes);
  });

  const runPaste = useMemoizedFn(
    (
      pending: Omit<PendingPaste, "extraColumns" | "availableColumns">,
      overflow?: PasteOverflow
    ) => {
      if (readonly) return;
      const state = store.getState();
      const { rowIds, columnIds } = state.projection;
      const start = {
        rowIndex: rowIds.indexOf(pending.start.rowId),
        columnIndex: columnIds.indexOf(pending.start.columnId),
      };
      if (start.rowIndex < 0 || start.columnIndex < 0) return;
      const plan = planPaste(
        { columns: state.columns, rows: state.rows, plugins, related: state.related },
        {
          block: pending.block,
          rowIds,
          columnIds,
          start,
          fillTo: pending.fillTo,
          overflow,
          allowAddRows: config?.allowAddRow !== false,
          allowAddColumns: config?.allowAddColumn ?? true,
        }
      );
      if (plan.kind === "ask") {
        state.setClipboardState({ pendingPaste: { ...pending, ...plan } });
        return;
      }
      state.applyCellChanges(plan.changes);
      state.setCellMarks(plan.report.invalid);
      const { rowIds: pastedRows, columnIds: pastedColumns } = plan.range;
      if (pastedRows.length && pastedColumns.length)
        store.getState().selectRange(
          { rowId: pastedRows[0], columnId: pastedColumns[0] },
          {
            rowId: pastedRows[pastedRows.length - 1],
            columnId: pastedColumns[pastedColumns.length - 1],
          }
        );
      store.getState().setClipboardState({
        pendingPaste: null,
        pasteResult: {
          written: plan.report.written,
          newRows: plan.newRows,
          newColumns: plan.newColumns,
          invalid: plan.report.invalid.length,
          skipped: plan.report.skipped,
          nonce: (state.pasteResult?.nonce ?? 0) + 1,
        },
      });
    }
  );

  const handleCopy = useMemoizedFn((event: ClipboardEvent) => {
    if (!owns(event)) return;
    const range = currentRange(store);
    if (range) copyRange(event, range);
  });
  const handleCut = useMemoizedFn((event: ClipboardEvent) => {
    if (!owns(event)) return;
    const range = currentRange(store);
    if (!range) return;
    copyRange(event, range);
    clearRange(range);
  });
  const handlePaste = useMemoizedFn((event: ClipboardEvent) => {
    if (readonly || !owns(event)) return;
    const range = currentRange(store);
    if (!range) return;
    const block: CellInput[][] = readClipboard({
      html: event.clipboardData?.getData("text/html"),
      text: event.clipboardData?.getData("text/plain"),
    });
    if (!block.length) return;
    event.preventDefault();
    runPaste({
      block,
      start: { rowId: range.rowIds[0], columnId: range.columnIds[0] },
      fillTo: { rowCount: range.rowIds.length, columnCount: range.columnIds.length },
    });
  });

  useEffect(() => {
    document.addEventListener("copy", handleCopy);
    document.addEventListener("cut", handleCut);
    document.addEventListener("paste", handlePaste);
    return () => {
      document.removeEventListener("copy", handleCopy);
      document.removeEventListener("cut", handleCut);
      document.removeEventListener("paste", handlePaste);
    };
  }, [handleCopy, handleCut, handlePaste]);

  return {
    /** ⌫ / Delete：清空选区里可写的格子 */
    clearSelection: () => {
      const range = currentRange(store);
      if (range) clearRange(range);
    },
    /** 用户对超出列数的粘贴做出选择 */
    resolvePendingPaste: (overflow: PasteOverflow | null) => {
      const pending = store.getState().pendingPaste;
      store.getState().setClipboardState({ pendingPaste: null });
      if (pending && overflow) runPaste(pending, overflow);
    },
    /** ⌘A：选中当前视图的全部格子 */
    selectAll: () => {
      const { projection, selectRange } = store.getState();
      if (!projection.rowIds.length || !projection.columnIds.length) return;
      selectRange(
        { rowId: projection.rowIds[0], columnId: projection.columnIds[0] },
        {
          rowId: projection.rowIds[projection.rowIds.length - 1],
          columnId: projection.columnIds[projection.columnIds.length - 1],
        }
      );
    },
  };
}
