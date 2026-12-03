import React, { memo, useMemo, useRef, useState } from "react";
import { useDrag, useDrop } from "react-dnd";
import { Trash2 } from "lucide-react";
import { RowData, ColumnDef, CellValue } from "../../types";
import PluginManager from "../../PluginManager";

interface KanbanCardProps {
  row: RowData;
  columns: ColumnDef[];
  pluginManager: PluginManager;
  theme: "light" | "dark";
  readonly?: boolean;
  /** 分组列只读（如公式列）时禁止拖拽跨列改值，仍可点击详情与勾选完成 */
  groupReadonly?: boolean;
  onClick: () => void;
  onMove?: (dragRowId: string, hoverRowId: string) => void;
  onToggleDone: (rowId: string, checked: boolean) => void;
  onDelete?: () => void;
  doneColumnId?: string;
  visibleFieldIds: string[];
  showFieldLabels: boolean;
  index: number;
  groupValue: CellValue;
  swimlaneValue?: CellValue;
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
  }) => {
    const ref = useRef<HTMLDivElement>(null);
    const [isHovered, setIsHovered] = useState(false);
    const dragDisabled = Boolean(readonly || groupReadonly);

    const [{ isDragging }, drag] = useDrag({
      type: "kanban-card",
      item: { type: "kanban-card", rowId: row.id, index, groupValue, swimlaneValue },
      canDrag: () => !dragDisabled,
      collect: monitor => ({
        isDragging: monitor.isDragging(),
      }),
    });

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
        onClick={onClick}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        style={{ opacity: isDragging ? 0.5 : 1 }}
        className="bg-surface border-line-1 shadow-card rounded-tau-md ease-tau-out hover:shadow-lift group relative cursor-pointer border p-3 transition-shadow duration-[160ms]"
      >
        {!readonly && onDelete && isHovered && (
          <div
            className="text-ink-3 hover:bg-danger-soft hover:text-danger rounded-tau-sm absolute top-2 right-2 z-20 flex h-6 w-6 cursor-pointer items-center justify-center transition-colors"
            onClick={e => {
              e.stopPropagation();
              onDelete();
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
                <div className="font-medium">
                  <Renderer
                    value={row[primaryColumn.id]}
                    column={primaryColumn}
                    theme={theme}
                    readonly
                    onCellValueChange={emptyOnCellChange}
                  />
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
        </div>
      </div>
    );
  }
);

KanbanCard.displayName = "KanbanCard";

export default KanbanCard;
