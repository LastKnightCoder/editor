import React, { memo, useContext, useRef, useState } from "react";
import { DatabaseFocusContext } from "../../../DatabaseFocusContext";
import { useMemoizedFn } from "ahooks";
import classNames from "classnames";
import { isEditableTarget } from "@tau/ui";

import {
  CellValue,
  ColumnDef,
  CellPlugin,
  RowData,
  TableHighlightColor,
  TableRowHeight,
} from "../../../types";
import type { RangeEdges } from "../../../core/selection";
import { HIGHLIGHT_BG_CLASS, HIGHLIGHT_CELL_TEXT_CLASS } from "../../../core/tableHighlight";
import { useCellEditor } from "../../../hooks";
import PrimaryColumnRenderer from "../../../plugins/TextPlugin/PrimaryColumnRenderer";

interface CellProps {
  rowId: string;
  columnId: string;
  column: ColumnDef;
  value: CellValue;
  width: number;
  isSelected: boolean;
  isEditing: boolean;
  theme: "light" | "dark";
  readonly: boolean;
  plugin: CellPlugin<unknown> | undefined; // 单元格插件
  onSelect: (rowId: string, columnId: string) => void;
  onDoubleClick: (rowId: string, columnId: string) => void;
  onStartEditing: (rowId: string, columnId: string) => void;
  onStopEditing: () => void;
  onValueChange: (rowId: string, columnId: string, value: CellValue) => void;
  onColumnChange: (column: ColumnDef) => void;
  row?: RowData;
  onOpenRowDetail?: (row: RowData) => void;
  /** 在多格选区里时它在选区外沿的边，用于描边；不在选区里为 null */
  edges?: RangeEdges | null;
  /** 粘贴或导入后没能转换、已留空 */
  marked?: boolean;
  /** 是否在右下角渲染填充柄（当前选区的右下角格子） */
  showFillHandle?: boolean;
  /** 拖拽填充预览外沿；非空时画虚线框 */
  fillPreviewEdges?: RangeEdges | null;
  /** 拖拽填充时该格即将写入的淡墨预览值 */
  hasFillPreview?: boolean;
  fillPreviewValue?: CellValue;
  /** 拖拽填充跨过只读列时该格的斜纹跳过标记 */
  fillSkipped?: boolean;
  onFillHandleMouseDown?: (event: React.MouseEvent) => void;
  onFillHandleDoubleClick?: (event: React.MouseEvent) => void;
  onPointerDown?: (rowId: string, columnId: string, extend: boolean) => void;
  onPointerEnter?: (rowId: string, columnId: string) => void;
  /** 行高档位（透传给单元格渲染器决定是否换行与顶对齐） */
  rowHeight?: TableRowHeight;
  /** 行勾选态（供冻结列在实色纸底上叠选中底色，避免透底） */
  isRowChecked?: boolean;
  /** 冻结吸左像素偏移 */
  stickyLeft?: number;
  /** 是否是最后一列冻结列 */
  isFreezeEdge?: boolean;
  /** 容器是否已水平滚动 */
  isScrolledX?: boolean;
  /** 整行条件高亮颜色 */
  rowHighlightColor?: TableHighlightColor | null;
  /** 单元格条件高亮颜色（优先级高于整行高亮） */
  cellHighlightColor?: TableHighlightColor | null;
}

const MemoizedRenderer = memo(
  ({
    plugin,
    value,
    column,
    theme,
    readonly,
    onCellValueChange,
  }: {
    plugin: CellPlugin<unknown>;
    value: CellValue;
    column: ColumnDef;
    theme: "light" | "dark";
    readonly: boolean;
    onCellValueChange: (value: CellValue) => void;
  }) => {
    const Renderer = plugin.Renderer;
    return (
      <Renderer
        value={value}
        column={column}
        theme={theme}
        readonly={readonly}
        onCellValueChange={onCellValueChange}
      />
    );
  }
);

const MemoizedEditor = memo(
  ({
    plugin,
    value,
    column,
    onCellValueChange,
    onFinishEdit,
    onColumnChange,
    theme,
    readonly,
  }: {
    plugin: CellPlugin<unknown> & {
      Editor: NonNullable<CellPlugin<unknown>["Editor"]>;
    };
    value: CellValue;
    column: ColumnDef;
    onCellValueChange: (value: CellValue) => void;
    onFinishEdit: (restoreFocus?: boolean) => void;
    onColumnChange: (column: ColumnDef) => void;
    theme: "light" | "dark";
    readonly: boolean;
  }) => {
    const Editor = plugin.Editor;
    return (
      <div className="relative h-full w-full">
        <Editor
          value={value}
          column={column}
          onCellValueChange={onCellValueChange}
          onFinishEdit={onFinishEdit}
          onColumnChange={onColumnChange}
          theme={theme}
          readonly={readonly}
          autoOpen
        />
      </div>
    );
  }
);

const Cell: React.FC<CellProps> = memo(
  ({
    column,
    value,
    width,
    isSelected,
    isEditing,
    plugin,
    onSelect,
    onDoubleClick,
    onStartEditing,
    onStopEditing,
    onValueChange,
    rowId,
    columnId,
    onColumnChange,
    theme,
    readonly,
    row,
    onOpenRowDetail,
    edges,
    marked,
    showFillHandle,
    fillPreviewEdges,
    hasFillPreview,
    fillPreviewValue,
    fillSkipped,
    onFillHandleMouseDown,
    onFillHandleDoubleClick,
    onPointerDown,
    onPointerEnter,
    rowHeight = "compact",
    isRowChecked = false,
    stickyLeft,
    isFreezeEdge = false,
    isScrolledX = false,
    rowHighlightColor = null,
    cellHighlightColor = null,
  }) => {
    const restoreFocus = useContext(DatabaseFocusContext);
    const finishing = useRef(false);
    // 按下时它是否已是唯一选中的格子：只有再点一次已选中的格子才进入编辑
    const wasSelected = useRef(false);
    const isColumnReadonly = Boolean(readonly || column.readonly);

    const handleDoubleClick = useMemoizedFn(() => {
      const editable = plugin?.editable;
      if (isColumnReadonly || !editable) return;
      onDoubleClick(rowId, columnId);
    });

    const handleValueChange = useMemoizedFn((value: CellValue) => {
      if (isColumnReadonly) return;
      onValueChange(rowId, columnId, value);
    });

    const { draftValue, startEditing, handleChange, finishEdit } = useCellEditor(
      value,
      handleValueChange,
      column.validation
    );

    // 编辑态由外部驱动：每次进入编辑都以当前值重置草稿（渲染期同步，编辑器首帧即拿到新值）
    const [editingSession, setEditingSession] = useState(isEditing);
    if (isEditing !== editingSession) {
      setEditingSession(isEditing);
      if (isEditing) {
        finishing.current = false;
        startEditing();
      }
    }

    const handleFinishEdit = useMemoizedFn((restore = false) => {
      if (isColumnReadonly) return;
      if (!finishing.current) {
        finishing.current = true;
        finishEdit();
        onStopEditing();
      }
      if (restore) queueMicrotask(() => restoreFocus?.());
    });

    const handleMouseDown = useMemoizedFn((event: React.MouseEvent) => {
      if (
        event.button !== 0 ||
        !onPointerDown ||
        !(event.target instanceof Node) ||
        !event.currentTarget.contains(event.target) ||
        isEditableTarget(event.target)
      ) {
        return;
      }
      wasSelected.current = isSelected && !edges && !event.shiftKey;
      // 拖选和 Shift 扩展选区时阻止浏览器原生文本选中，避免波及虚拟列表上下行及外部正文
      event.preventDefault();
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) selection.removeAllRanges();
      onPointerDown(rowId, columnId, event.shiftKey);
    });

    const handleMouseEnter = useMemoizedFn((event: React.MouseEvent) => {
      if (event.buttons === 1) onPointerEnter?.(rowId, columnId);
    });

    const handleClick = useMemoizedFn(() => {
      const editable = plugin?.editable;
      if (onPointerDown) {
        if (!isColumnReadonly && editable && wasSelected.current) onStartEditing(rowId, columnId);
        return;
      }
      if (isColumnReadonly) return;
      if (isSelected && editable) {
        // 如果已经被选中，点击则进入编辑模式
        onStartEditing(rowId, columnId);
      } else {
        // 如果未被选中，点击则选中
        onSelect(rowId, columnId);
      }
    });

    const isFrozen = stickyLeft !== undefined;
    const stickyBgClass = cellHighlightColor
      ? HIGHLIGHT_BG_CLASS[cellHighlightColor]
      : isRowChecked
        ? "bg-surface bg-[linear-gradient(var(--tau-bg-selected),var(--tau-bg-selected))]"
        : rowHighlightColor
          ? HIGHLIGHT_BG_CLASS[rowHighlightColor]
          : "bg-surface group-hover/row:bg-surface-hover";
    const freezeEdgeClass =
      isFrozen && isFreezeEdge && isScrolledX
        ? "shadow-[4px_0_12px_-2px_rgba(24,22,19,0.09)]"
        : undefined;

    // 单元格样式
    const cellStyle: React.CSSProperties = {
      width: `${width}px`,
      minWidth: `${width}px`,
      maxWidth: `${width}px`,
      ...(isFrozen ? { left: `${stickyLeft}px` } : {}),
    };

    // 根据模式渲染
    if (isEditing) {
      return (
        <div
          className={classNames(
            "ring-accent h-full overflow-hidden p-0 ring-2",
            isFrozen ? "sticky z-[9] bg-surface" : "relative z-[3]",
            freezeEdgeClass
          )}
          style={cellStyle}
          data-table-cell
          data-row-height={rowHeight}
        >
          {plugin?.Editor ? (
            <MemoizedEditor
              plugin={
                plugin as CellPlugin<unknown> & {
                  Editor: NonNullable<CellPlugin<unknown>["Editor"]>;
                }
              }
              value={draftValue}
              column={column}
              onCellValueChange={handleChange}
              onFinishEdit={handleFinishEdit}
              onColumnChange={onColumnChange}
              theme={theme}
              readonly={isColumnReadonly}
            />
          ) : null}
        </div>
      );
    }

    const displayValue = hasFillPreview ? fillPreviewValue : value;

    return (
      <div
        className={classNames(
          "h-full p-0 select-none",
          isFrozen
            ? classNames(
                "sticky",
                showFillHandle ? "z-[8] overflow-visible" : "z-[6] overflow-hidden",
                stickyBgClass
              )
            : classNames(
                "relative",
                showFillHandle ? "z-[4] overflow-visible" : "overflow-hidden",
                cellHighlightColor && HIGHLIGHT_BG_CLASS[cellHighlightColor]
              ),
          freezeEdgeClass,
          cellHighlightColor && HIGHLIGHT_CELL_TEXT_CLASS[cellHighlightColor],
          !cellHighlightColor && rowHighlightColor === "muted" && "text-ink-3"
        )}
        style={cellStyle}
        // 表格格子标记：字段渲染器据此只在表格里调整对齐（如数字右对齐），行详情与卡片不受影响
        data-table-cell
        data-row-height={rowHeight}
        data-cell-highlight={cellHighlightColor ?? undefined}
        data-frozen-col={isFrozen ? "true" : undefined}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onMouseDown={handleMouseDown}
        onMouseEnter={handleMouseEnter}
        data-cell={`${rowId}:${columnId}`}
        tabIndex={-1}
      >
        {edges && (
          <div
            className={classNames(
              "bg-accent-soft border-accent pointer-events-none absolute inset-0 z-[1] box-border",
              edges.top && "border-t-2",
              edges.bottom && "border-b-2",
              edges.left && "border-l-2",
              edges.right && "border-r-2"
            )}
          />
        )}
        {fillPreviewEdges && (
          <div
            className={classNames(
              "border-accent pointer-events-none absolute inset-0 z-[2] box-border border-dashed",
              fillSkipped
                ? "bg-[repeating-linear-gradient(135deg,transparent_0_6px,var(--tau-bg-hover)_6px_8px)]"
                : "bg-accent-soft/50",
              fillPreviewEdges.top && "border-t-[1.5px]",
              fillPreviewEdges.bottom && "border-b-[1.5px]",
              fillPreviewEdges.left && "border-l-[1.5px]",
              fillPreviewEdges.right && "border-r-[1.5px]"
            )}
          />
        )}
        {isSelected && !edges ? (
          <div className="border-accent pointer-events-none absolute top-0 left-0 z-[2] box-border h-full w-full border-2" />
        ) : (
          <div
            className={classNames(
              "pointer-events-none absolute top-0 right-0 h-full border-r",
              isFrozen && isFreezeEdge && isScrolledX ? "border-line-1" : "border-line-2"
            )}
          />
        )}
        {marked && (
          <div className="bg-warn pointer-events-none absolute right-1 bottom-0 left-1 h-0.5 rounded-full" />
        )}
        <div
          className={classNames("h-full w-full overflow-hidden", hasFillPreview && "opacity-60")}
        >
          {column.isPrimary && row && plugin && plugin.type !== "unsupported" ? (
            <PrimaryColumnRenderer
              value={displayValue}
              plugin={plugin}
              column={column}
              theme={theme}
              readonly={isColumnReadonly}
              onCellValueChange={handleValueChange}
              row={row}
              onOpenDetail={onOpenRowDetail}
            />
          ) : plugin ? (
            <MemoizedRenderer
              plugin={plugin}
              value={displayValue}
              column={column}
              theme={theme}
              readonly={isColumnReadonly}
              onCellValueChange={handleValueChange}
            />
          ) : null}
        </div>
        {showFillHandle && (
          <button
            type="button"
            tabIndex={-1}
            aria-label="fill-handle"
            onMouseDown={event => {
              event.stopPropagation();
              event.preventDefault();
              onFillHandleMouseDown?.(event);
            }}
            onDoubleClick={event => {
              event.stopPropagation();
              event.preventDefault();
              onFillHandleDoubleClick?.(event);
            }}
            className="bg-accent border-surface absolute right-[-4px] bottom-[-4px] z-[6] size-2 cursor-crosshair rounded-[1.5px] border-[1.5px] p-0"
          />
        )}
      </div>
    );
  }
);

export default Cell;
