import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { useDrag, useDrop } from "react-dnd";
import { Trash2 } from "lucide-react";
import { cn } from "@tau/ui";
import { RowData, ColumnDef, CellValue } from "../../types";
import PluginManager from "../../PluginManager";
import SelectList from "../TableView/components/SelectList";
import { useDatabaseI18n } from "../../i18n";
import type { KanbanMultiSelectMembership } from "./cardDisplayConfig";

export interface KanbanHoverTarget {
  rowId: string;
  owner: object;
}

interface KanbanCardProps {
  row: RowData;
  columns: ColumnDef[];
  pluginManager: PluginManager;
  theme: "light" | "dark";
  readonly?: boolean;
  /** 分组列只读（如公式列）时禁止拖拽跨列改值，仍可点击详情与勾选完成 */
  groupReadonly?: boolean;
  onClick: (row: RowData) => void;
  onMove?: (dragRowId: string, hoverRowId: string) => void;
  onToggleDone: (rowId: string, checked: boolean) => void;
  onDelete?: (rowId: string) => void;
  doneColumnId?: string;
  visibleFieldIds: string[];
  showFieldLabels: boolean;
  index: number;
  groupValue: CellValue;
  swimlaneValue?: CellValue;
  multiMembership?: KanbanMultiSelectMembership;
  /** 同源分身正在被悬停时的联动高亮 */
  isTwinHighlighted?: boolean;
  onHoverRowChange?: (target: KanbanHoverTarget, hovered: boolean) => void;
}

export interface KanbanCardDragItem {
  type: string;
  rowId: string;
  index: number;
  groupValue: CellValue;
  swimlaneValue?: CellValue;
}

const emptyOnCellChange = () => {
  // no-op
};

const isEmptyFieldValue = (value: CellValue) => {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
};

const KanbanCard: React.FC<KanbanCardProps> = memo(
  ({
    row,
    columns,
    pluginManager,
    theme,
    readonly,
    groupReadonly,
    onClick,
    onMove,
    onToggleDone,
    onDelete,
    doneColumnId,
    visibleFieldIds,
    showFieldLabels,
    index,
    groupValue,
    swimlaneValue,
    multiMembership,
    isTwinHighlighted = false,
    onHoverRowChange,
  }) => {
    const { t } = useDatabaseI18n();
    const ref = useRef<HTMLDivElement>(null);
    const [isHovered, setIsHovered] = useState(false);
    const dragDisabled = Boolean(readonly || groupReadonly);
    const multiGroupTotalCount = multiMembership?.totalCount ?? 1;
    const isMultiOccurrence = multiGroupTotalCount > 1;
    const hoverTarget = useMemo(() => ({ rowId: row.id, owner: {} }), [row.id]);

    const [{ isDragging }, drag] = useDrag({
      type: "kanban-card",
      item: () => {
        setIsHovered(false);
        return { type: "kanban-card", rowId: row.id, index, groupValue, swimlaneValue };
      },
      canDrag: () => !dragDisabled,
      end: () => onHoverRowChange?.(hoverTarget, false),
      collect: monitor => ({
        isDragging: monitor.isDragging(),
      }),
    });

    useEffect(() => {
      if (!isHovered || !isMultiOccurrence || isDragging) return;
      onHoverRowChange?.(hoverTarget, true);
      return () => onHoverRowChange?.(hoverTarget, false);
    }, [isHovered, isMultiOccurrence, isDragging, hoverTarget, onHoverRowChange]);

    const [, drop] = useDrop<KanbanCardDragItem>({
      accept: "kanban-card",
      hover: item => {
        if (!ref.current || dragDisabled) return;

        // 如果是同一张卡片，不处理
        if (item.rowId === row.id) return;

        if (item.groupValue !== groupValue || item.swimlaneValue !== swimlaneValue) return;

        if (onMove && item.index !== index) {
          onMove(item.rowId, row.id);
          item.index = index;
        }
      },
    });

    drag(drop(ref));

    const columnMap = useMemo(() => new Map(columns.map(column => [column.id, column])), [columns]);
    const primaryColumn = useMemo(() => columns.find(column => column.isPrimary), [columns]);
    const doneColumn = useMemo(() => {
      if (!doneColumnId) return undefined;
      const column = columnMap.get(doneColumnId);
      return column && pluginManager.hasCapability(column.type, "boolean") ? column : undefined;
    }, [columnMap, doneColumnId, pluginManager]);
    const fieldColumns = useMemo(
      () =>
        visibleFieldIds
          .map(columnId => columnMap.get(columnId))
          .filter((column): column is ColumnDef => !!column),
      [columnMap, visibleFieldIds]
    );

    return (
      <div
        ref={ref}
        onClick={() => onClick(row)}
        onMouseEnter={() => {
          setIsHovered(true);
          if (isMultiOccurrence && !isDragging) onHoverRowChange?.(hoverTarget, true);
        }}
        onMouseLeave={() => setIsHovered(false)}
        style={{ opacity: isDragging ? 0.5 : 1 }}
        className={cn(
          "bg-surface border-line-1 shadow-card rounded-tau-md ease-tau-out hover:shadow-lift group relative cursor-pointer border p-3 transition-shadow duration-[160ms]",
          isTwinHighlighted && "border-accent bg-surface-hover ring-accent-soft ring-1"
        )}
      >
        {!readonly && onDelete && isHovered && (
          <div
            className="text-ink-3 hover:bg-danger-soft hover:text-danger rounded-tau-sm absolute top-2 right-2 z-20 flex h-6 w-6 cursor-pointer items-center justify-center transition-colors"
            onClick={e => {
              e.stopPropagation();
              onDelete(row.id);
            }}
          >
            <Trash2 className="h-4 w-4" strokeWidth={1.75} />
          </div>
        )}
        {/* 渲染器按表格单元格设计（单行不换行），卡片内改为：标题折行、多选标签换行、超长标签截断 */}
        <div className="space-y-2 [&_.flex-nowrap]:flex-wrap [&_.flex-nowrap>*]:max-w-full [&_.whitespace-nowrap]:[overflow-wrap:anywhere] [&_.whitespace-nowrap]:whitespace-normal">
          {primaryColumn &&
            (() => {
              const plugin = pluginManager.getPlugin(primaryColumn.type);
              const Renderer = plugin?.Renderer;
              if (!Renderer) return null;
              return (
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 font-medium">
                    <Renderer
                      value={row[primaryColumn.id]}
                      column={primaryColumn}
                      theme={theme}
                      readonly
                      onCellValueChange={emptyOnCellChange}
                    />
                  </div>
                  {isMultiOccurrence && !(isHovered && !readonly && onDelete) && (
                    <span
                      title={t("kanban.multiSelect.multiTooltip", { count: multiGroupTotalCount })}
                      className="bg-accent-soft text-accent-text mt-0.5 shrink-0 rounded-[5px] px-1.5 py-0.5 font-mono text-[10.5px] leading-none"
                    >
                      ×{multiGroupTotalCount}
                    </span>
                  )}
                </div>
              );
            })()}

          {(doneColumn || fieldColumns.some(col => !isEmptyFieldValue(row[col.id]))) && (
            <div className="border-line-2 space-y-1.5 border-t pt-2">
              {doneColumn && (
                <div
                  className="flex items-center gap-2"
                  onClick={event => {
                    event.stopPropagation();
                  }}
                >
                  {showFieldLabels && (
                    <span className="text-tau-micro text-ink-2 shrink-0">{doneColumn.title}</span>
                  )}
                  {(() => {
                    const plugin = pluginManager.getPlugin(doneColumn.type);
                    const Renderer = plugin?.Renderer;
                    if (!Renderer) return null;
                    return (
                      <div className="min-h-5 min-w-0">
                        <Renderer
                          value={row[doneColumn.id]}
                          column={doneColumn}
                          theme={theme}
                          readonly={Boolean(readonly || doneColumn.readonly)}
                          onCellValueChange={newValue => onToggleDone(row.id, Boolean(newValue))}
                        />
                      </div>
                    );
                  })()}
                </div>
              )}

              {fieldColumns.map(column => {
                const value = row[column.id];
                if (isEmptyFieldValue(value)) return null;

                const plugin = pluginManager.getPlugin(column.type);
                const Renderer = plugin?.Renderer;
                if (!Renderer) return null;

                return (
                  <div key={column.id} className="flex items-start gap-2">
                    {showFieldLabels && (
                      <span className="text-tau-micro text-ink-2 shrink-0 pt-0.5">
                        {column.title}
                      </span>
                    )}
                    <div className="min-h-5 min-w-0 flex-1">
                      <Renderer
                        value={value}
                        column={column}
                        theme={theme}
                        readonly
                        onCellValueChange={emptyOnCellChange}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {multiMembership?.otherGroups.map(group => (
            <div
              key={group.columnId}
              className="border-line-2 flex flex-wrap items-center gap-1.5 border-t border-dashed pt-1.5"
            >
              <span className="text-ink-3 shrink-0 text-[11px]">
                {t("kanban.multiSelect.alsoIn")} · {group.title}
              </span>
              <SelectList options={group.options} />
            </div>
          ))}
        </div>
      </div>
    );
  }
);

KanbanCard.displayName = "KanbanCard";

export default KanbanCard;
