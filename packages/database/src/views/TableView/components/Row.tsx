import React, { memo, useRef } from "react";
import { useDrag, useDrop, DropTargetMonitor, DragSourceMonitor } from "react-dnd";
import classnames from "classnames";
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Check,
  Copy,
  GripVertical,
  PanelRight,
  Trash2,
} from "lucide-react";
import { ContextMenu, Menu } from "@tau/ui";

import {
  ColumnDef,
  RowData,
  CellCoord,
  CellValue,
  TableHighlightColor,
  TableRowHeight,
} from "../../../types";
import { edgesOf, type CellRange } from "../../../core/selection";
import {
  EMPTY_CELL_HIGHLIGHTS,
  HIGHLIGHT_BAR_CLASS,
  HIGHLIGHT_BG_CLASS,
} from "../../../core/tableHighlight";
import type { DatabaseCommandsRuntime } from "../../../commands";
import { visibleCommands } from "../../../commands";
import Cell from "./Cell";
import PluginManager from "../../../PluginManager";
import CommandMenuItems from "../../../components/CommandMenuItems";
import { useDatabaseI18n } from "../../../i18n";

const ROW_TYPE = "tableRow";

interface RowDragItem {
  id: string;
  type: string;
}

interface RowProps {
  row: RowData;
  rowIndex: number;
  columns: ColumnDef[];
  columnOrder: string[];
  columnWidths: Record<string, number>;
  theme: "light" | "dark";
  readonly: boolean;
  pluginManager: PluginManager;
  selectedCell: CellCoord | null;
  editingCell: CellCoord | null;
  onCellSelect: (rowId: string, columnId: string) => void;
  onCellDoubleClick: (rowId: string, columnId: string) => void;
  onStartEditing: (rowId: string, columnId: string) => void;
  onStopEditing: () => void;
  onCellChange: (rowId: string, columnId: string, value: CellValue) => void;
  onColumnChange: (column: ColumnDef) => void;
  moveRow?: (rowId: string, targetId: string) => void;
  /** 不可拖拽排序时的原因（只读 / 搜索 / 已应用排序），用于手柄悬停提示 */
  reorderDisabledReason?: string;
  deleteRow?: (rowId: string) => void;
  onDuplicateRow?: (rowId: string) => void;
  onInsertRowAbove?: (rowId: string) => void;
  onInsertRowBelow?: (rowId: string) => void;
  /** 允许增行但因排序/搜索无法指定位置时展示原因 */
  insertDisabledReason?: string;
  onOpenRowDetail?: (row: RowData) => void;
  /** 扩展命令运行时；扩展项排在「删除」之前，二者之间有分隔线 */
  commands?: DatabaseCommandsRuntime;
  /** 多格选区；只选中一格时为 null */
  range?: CellRange | null;
  /** 粘贴或导入后没能转换的格子，键为 rowId:columnId */
  marks?: ReadonlySet<string>;
  /** 多行勾选态 */
  isChecked?: boolean;
  anyRowChecked?: boolean;
  canCheckRows?: boolean;
  onToggleRowCheck?: (rowId: string, extend: boolean) => void;
  /** 填充柄落点（选区右下角格子坐标） */
  fillHandleCell?: CellCoord | null;
  fillPreviewRange?: CellRange | null;
  fillPreviewValues?: ReadonlyMap<string, CellValue> | null;
  fillPreviewConfigs?: Readonly<Record<string, unknown>>;
  onFillHandleMouseDown?: (event: React.MouseEvent) => void;
  onFillHandleDoubleClick?: (event: React.MouseEvent) => void;
  onCellPointerDown?: (rowId: string, columnId: string, extend: boolean) => void;
  onCellPointerEnter?: (rowId: string, columnId: string) => void;
  /** 行高档位 */
  rowHeight?: TableRowHeight;
  /** 冻结列吸左偏移映射（仅包含已冻结的数据列；非空时序号列 # 也吸左） */
  stickyLeftMap?: ReadonlyMap<string, number>;
  /** 最后一列冻结列 id */
  lastFrozenColId?: string | null;
  /** 容器是否已水平滚动 */
  isScrolledX?: boolean;
  /** 整行高亮颜色 */
  rowHighlightColor?: TableHighlightColor | null;
  /** 单元格高亮颜色映射（columnId -> color） */
  cellHighlightColors?: Readonly<Record<string, TableHighlightColor>>;
}

const Row: React.FC<RowProps> = memo(
  ({
    row,
    rowIndex,
    columns,
    columnOrder,
    columnWidths,
    readonly,
    pluginManager,
    selectedCell,
    editingCell,
    onCellSelect,
    onCellDoubleClick,
    onStartEditing,
    onStopEditing,
    onCellChange,
    onColumnChange,
    moveRow,
    reorderDisabledReason,
    theme,
    deleteRow,
    onDuplicateRow,
    onInsertRowAbove,
    onInsertRowBelow,
    insertDisabledReason,
    onOpenRowDetail,
    commands,
    range,
    marks,
    isChecked = false,
    anyRowChecked = false,
    canCheckRows = true,
    onToggleRowCheck,
    fillHandleCell,
    fillPreviewRange,
    fillPreviewValues,
    fillPreviewConfigs,
    onFillHandleMouseDown,
    onFillHandleDoubleClick,
    onCellPointerDown,
    onCellPointerEnter,
    rowHeight = "compact",
    stickyLeftMap,
    lastFrozenColId = null,
    isScrolledX = false,
    rowHighlightColor = null,
    cellHighlightColors = EMPTY_CELL_HIGHLIGHTS,
  }) => {
    const ref = useRef<HTMLDivElement>(null);
    const handleRef = useRef<HTMLDivElement>(null);
    const { t } = useDatabaseI18n();

    const [, drag, preview] = useDrag(
      () => ({
        type: ROW_TYPE,
        item: { id: row.id, type: ROW_TYPE },
        canDrag: () => Boolean(moveRow) && !readonly,
        collect: (monitor: DragSourceMonitor) => ({
          isDragging: monitor.isDragging(),
        }),
      }),
      [row.id, moveRow, readonly]
    );

    const [, drop] = useDrop(
      () => ({
        accept: ROW_TYPE,
        collect: (monitor: DropTargetMonitor) => ({
          isOver: monitor.isOver(),
          canDrop: !readonly && monitor.canDrop(),
        }),
        hover: (item: RowDragItem) => {
          if (!ref.current || !moveRow || readonly) {
            return;
          }

          if (item.id === row.id) {
            return;
          }

          moveRow(item.id, row.id);
        },
      }),
      [row.id, moveRow, readonly]
    );

    // 拖拽源只挂在手柄上：行其余区域保持文本可选；拖动手柄时预览仍是整行
    const canDragRow = Boolean(moveRow) && !readonly;
    if (moveRow) {
      drop(ref);
    }
    if (canDragRow) {
      drag(handleRef);
      preview(ref);
    }

    const rowCommands = commands
      ? visibleCommands(commands.definitions, "row", { api: commands.api, rowId: row.id })
      : [];

    const inCellRange = Boolean(range?.rowIds.includes(row.id));
    const isRowEditing = editingCell?.rowId === row.id;
    const hasInsertActions = Boolean(onInsertRowAbove || onInsertRowBelow || insertDisabledReason);
    const hasWriteActions = Boolean(
      hasInsertActions || onDuplicateRow || rowCommands.length > 0 || (!readonly && deleteRow)
    );
    const hasAnyMenuAction = Boolean(onOpenRowDetail || hasWriteActions);

    const rowMenuContent = hasAnyMenuAction ? (
      <>
        {onOpenRowDetail && (
          <Menu.Item onSelect={() => onOpenRowDetail(row)}>
            <span className="flex w-full items-center gap-2">
              <PanelRight className="text-ink-2 size-3.5" strokeWidth={1.75} />
              <span>{t("table.row.openDetail")}</span>
            </span>
          </Menu.Item>
        )}
        {onOpenRowDetail && hasWriteActions && <Menu.Separator />}
        {hasInsertActions && (
          <>
            <Menu.Item
              disabled={!onInsertRowAbove}
              onSelect={() => {
                if (onInsertRowAbove) onInsertRowAbove(row.id);
              }}
            >
              <span className="flex w-full items-center gap-2">
                <ArrowUpToLine className="text-ink-2 size-3.5" strokeWidth={1.75} />
                <span>{t("table.row.insertAbove")}</span>
              </span>
            </Menu.Item>
            <Menu.Item
              disabled={!onInsertRowBelow}
              onSelect={() => {
                if (onInsertRowBelow) onInsertRowBelow(row.id);
              }}
            >
              <span className="flex w-full items-center gap-2">
                <ArrowDownToLine className="text-ink-2 size-3.5" strokeWidth={1.75} />
                <span>{t("table.row.insertBelow")}</span>
              </span>
            </Menu.Item>
            {insertDisabledReason && !onInsertRowAbove && !onInsertRowBelow && (
              <div className="text-ink-3 px-2.5 py-1 text-[11.5px] leading-snug">
                {insertDisabledReason}
              </div>
            )}
          </>
        )}
        {onDuplicateRow && (
          <Menu.Item onSelect={() => onDuplicateRow(row.id)}>
            <span className="flex w-full items-center gap-2">
              <Copy className="text-ink-2 size-3.5" strokeWidth={1.75} />
              <span>{t("table.duplicateRow")}</span>
              <span className="text-ink-3 ml-auto font-mono text-[11px]">⌘D</span>
            </span>
          </Menu.Item>
        )}
        {rowCommands.length > 0 && commands && (
          <>
            {(hasInsertActions || onDuplicateRow) && <Menu.Separator />}
            <CommandMenuItems items={rowCommands} api={commands.api} rowId={row.id} />
          </>
        )}
        {!readonly && deleteRow && (
          <>
            {(hasInsertActions || onDuplicateRow || rowCommands.length > 0) && <Menu.Separator />}
            <Menu.Item danger onSelect={() => deleteRow(row.id)}>
              <span className="flex w-full items-center gap-2">
                <Trash2 className="size-3.5" strokeWidth={1.75} />
                <span>{t("common.delete")}</span>
              </span>
            </Menu.Item>
          </>
        )}
      </>
    ) : null;

    const hasFrozenColumns = Boolean(stickyLeftMap && stickyLeftMap.size > 0);
    const indexStickyBg = isChecked
      ? "bg-surface bg-[linear-gradient(var(--tau-bg-selected),var(--tau-bg-selected))]"
      : inCellRange
        ? "bg-surface bg-[linear-gradient(var(--tau-accent-soft),var(--tau-accent-soft))]"
        : rowHighlightColor
          ? HIGHLIGHT_BG_CLASS[rowHighlightColor]
          : "bg-surface group-hover/row:bg-surface-hover";

    const rowNode = (
      <div
        ref={ref}
        data-row-highlight={rowHighlightColor ?? undefined}
        className={classnames(
          "group/row border-line-2 flex h-full w-full min-w-max flex-row border-b",
          "ease-tau-out transition-colors duration-[160ms]",
          isChecked
            ? "bg-selected"
            : rowHighlightColor
              ? HIGHLIGHT_BG_CLASS[rowHighlightColor]
              : "hover:bg-hover"
        )}
      >
        <div
          ref={handleRef}
          title={canDragRow ? t("table.dragToReorder") : reorderDisabledReason}
          className={classnames(
            "border-line-2 box-border flex w-[52px] min-w-[52px] select-none justify-center border-r px-1",
            rowHeight === "compact" ? "items-center" : "items-start pt-2.5",
            hasFrozenColumns ? classnames("sticky left-0 z-[7]", indexStickyBg) : "relative",
            canDragRow ? "cursor-grab" : "cursor-default",
            !hasFrozenColumns && inCellRange && !isChecked && "bg-accent-soft"
          )}
        >
          {rowHighlightColor && (
            <span
              aria-hidden="true"
              className={classnames(
                "pointer-events-none absolute inset-y-0 left-0 w-[3px]",
                HIGHLIGHT_BAR_CLASS[rowHighlightColor]
              )}
            />
          )}
          <div className="text-ink-3 text-tau-sm flex items-center gap-0.5 tabular-nums">
            {rowMenuContent ? (
              <Menu
                align="start"
                trigger={
                  <button
                    type="button"
                    title={
                      canDragRow
                        ? t("table.dragToReorderMenu")
                        : (reorderDisabledReason ?? t("table.rowActions"))
                    }
                    className="text-ink-3 hover:text-ink-1 grid size-[18px] cursor-pointer place-items-center rounded-[5px] opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100"
                  >
                    <GripVertical className="size-3.5" strokeWidth={1.75} />
                  </button>
                }
              >
                {rowMenuContent}
              </Menu>
            ) : (
              <span className="size-[18px]" aria-hidden="true" />
            )}

            {canCheckRows ? (
              <button
                type="button"
                aria-label={t("table.selectRow", { index: rowIndex })}
                aria-pressed={isChecked}
                onMouseDown={event => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onClick={event => {
                  event.stopPropagation();
                  onToggleRowCheck?.(row.id, event.shiftKey);
                }}
                className="relative grid size-5 cursor-pointer place-items-center"
              >
                <span
                  className={classnames(
                    "transition-opacity",
                    anyRowChecked ? "opacity-0" : "group-hover/row:opacity-0",
                    inCellRange && "text-accent-text"
                  )}
                >
                  {rowIndex}
                </span>
                <span
                  className={classnames(
                    "absolute grid size-[15px] place-items-center rounded-[4px] transition-opacity",
                    anyRowChecked
                      ? "opacity-100"
                      : "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100",
                    isChecked
                      ? "bg-accent text-ink-inverse"
                      : "bg-surface ring-line-1 hover:ring-ink-3 ring-[1.5px] ring-inset"
                  )}
                >
                  {isChecked && <Check className="size-2.5" strokeWidth={2.8} />}
                </span>
              </button>
            ) : (
              <span
                className={classnames(
                  "grid size-5 place-items-center",
                  inCellRange && "text-accent-text"
                )}
              >
                {rowIndex}
              </span>
            )}
          </div>
        </div>

        {columnOrder.map(columnId => {
          const column = columns.find(col => col.id === columnId);
          if (!column) return null;

          const isSelected = selectedCell?.rowId === row.id && selectedCell?.columnId === columnId;
          const isEditing = editingCell?.rowId === row.id && editingCell?.columnId === columnId;
          const plugin = pluginManager.getPlugin(column.type);
          const renderedValue = plugin
            ? pluginManager.transformAfterLoad(column.type, row[columnId], column.config)
            : row[columnId];

          const cellKey = `${row.id}:${columnId}`;
          const previewEdges = fillPreviewRange
            ? edgesOf(fillPreviewRange, row.id, columnId)
            : null;
          const hasPreview = Boolean(previewEdges && fillPreviewValues?.has(cellKey));
          const previewRaw = hasPreview ? fillPreviewValues?.get(cellKey) : undefined;
          const previewColumn =
            hasPreview && fillPreviewConfigs && columnId in fillPreviewConfigs
              ? { ...column, config: fillPreviewConfigs[columnId] }
              : column;
          const previewValue =
            hasPreview && plugin
              ? pluginManager.transformAfterLoad(column.type, previewRaw, previewColumn.config)
              : previewRaw;
          const fillSkipped = Boolean(previewEdges && !hasPreview);

          return (
            <Cell
              key={`${row.id}-${columnId}`}
              rowId={row.id}
              columnId={columnId}
              column={previewColumn}
              value={renderedValue}
              width={columnWidths[columnId] || 200}
              isSelected={isSelected}
              isEditing={isEditing}
              plugin={plugin}
              onSelect={onCellSelect}
              onDoubleClick={onCellDoubleClick}
              onStartEditing={onStartEditing}
              onStopEditing={onStopEditing}
              onValueChange={onCellChange}
              onColumnChange={onColumnChange}
              theme={theme}
              readonly={readonly}
              row={row}
              onOpenRowDetail={onOpenRowDetail}
              edges={range ? edgesOf(range, row.id, columnId) : null}
              marked={marks?.has(cellKey) ?? false}
              showFillHandle={Boolean(
                fillHandleCell &&
                fillHandleCell.rowId === row.id &&
                fillHandleCell.columnId === columnId &&
                !isEditing
              )}
              fillPreviewEdges={previewEdges}
              hasFillPreview={hasPreview}
              fillPreviewValue={previewValue}
              fillSkipped={fillSkipped}
              onFillHandleMouseDown={onFillHandleMouseDown}
              onFillHandleDoubleClick={onFillHandleDoubleClick}
              onPointerDown={onCellPointerDown}
              onPointerEnter={onCellPointerEnter}
              rowHeight={rowHeight}
              isRowChecked={isChecked}
              stickyLeft={stickyLeftMap?.get(columnId)}
              isFreezeEdge={columnId === lastFrozenColId}
              isScrolledX={isScrolledX}
              rowHighlightColor={rowHighlightColor}
              cellHighlightColor={cellHighlightColors[columnId] ?? null}
            />
          );
        })}
      </div>
    );

    if (rowMenuContent && !isRowEditing) {
      return <ContextMenu content={rowMenuContent}>{rowNode}</ContextMenu>;
    }
    return rowNode;
  }
);

export default Row;
