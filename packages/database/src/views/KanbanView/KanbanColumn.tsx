import React, { memo, useMemo, useRef } from "react";
import { useDrag, useDrop } from "react-dnd";
import { useVirtualizer } from "@tanstack/react-virtual";
import { cn, Tag } from "@tau/ui";
import { RowData, ColumnDef, CellValue } from "../../types";
import PluginManager from "../../PluginManager";
import KanbanCard, { type KanbanCardDragItem, type KanbanHoverTarget } from "./KanbanCard";
import AddCard from "./AddCard";
import SelectList from "../TableView/components/SelectList";
import { useDatabaseI18n } from "../../i18n";
import { kanbanGroupKindOf } from "./grouping";
import { formulaTagColor } from "../../core/formula";
import {
  createKanbanMultiSelectContext,
  resolveKanbanMultiSelectMembership,
} from "./cardDisplayConfig";

interface KanbanColumnProps {
  groupKey: string;
  groupValue: CellValue;
  groupLabel: string;
  subLabel?: string;
  rows: RowData[];
  columns: ColumnDef[];
  groupColumn: ColumnDef;
  pluginManager: PluginManager;
  theme: "light" | "dark";
  readonly: boolean;
  groupReadonly?: boolean;
  allowColumnReorder?: boolean;
  compactHeight?: boolean;
  swimlaneColumn?: ColumnDef;
  swimlaneValue?: CellValue;
  hoveredRowId?: string | null;
  onHoverRowChange?: (target: KanbanHoverTarget, hovered: boolean) => void;
  onCardClick: (row: RowData) => void;
  onAddCard?: (groupValue: CellValue, swimlaneValue?: CellValue) => void;
  onMoveCard?: (dragRowId: string, hoverRowId: string) => void;
  canMoveCard: (item: KanbanCardDragItem, group: CellValue, lane?: CellValue) => boolean;
  onChangeCardGroup: (item: KanbanCardDragItem, group: CellValue, lane?: CellValue) => void;
  onToggleDone: (rowId: string, checked: boolean) => void;
  onMoveColumn: (dragGroupKey: string, hoverGroupKey: string) => void;
  onDeleteCard?: (rowId: string) => void;
  doneColumnId?: string;
  visibleFieldIds: string[];
  showFieldLabels: boolean;
  index: number;
}

interface ColumnDragItem {
  type: string;
  groupKey: string;
  index: number;
}

const emptyOnCellChange = () => {
  // no-op
};

const KanbanColumn: React.FC<KanbanColumnProps> = memo(
  ({
    groupKey,
    groupValue,
    groupLabel,
    subLabel,
    rows,
    columns,
    groupColumn,
    pluginManager,
    theme,
    readonly,
    groupReadonly = false,
    allowColumnReorder = false,
    compactHeight = false,
    swimlaneColumn,
    swimlaneValue,
    hoveredRowId,
    onHoverRowChange,
    onCardClick,
    onAddCard,
    onMoveCard,
    canMoveCard,
    onChangeCardGroup,
    onToggleDone,
    onMoveColumn,
    onDeleteCard,
    doneColumnId,
    visibleFieldIds,
    showFieldLabels,
    index,
  }) => {
    const ref = useRef<HTMLDivElement>(null);
    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const { t } = useDatabaseI18n();
    const kind = kanbanGroupKindOf(groupColumn, pluginManager);

    const [{ isDragging }, drag] = useDrag({
      type: "kanban-column",
      item: { type: "kanban-column", groupKey, index },
      canDrag: () => !readonly && allowColumnReorder && groupKey !== "__uncategorized__",
      collect: monitor => ({
        isDragging: monitor.isDragging(),
      }),
    });

    const [, dropColumn] = useDrop<ColumnDragItem>({
      accept: "kanban-column",
      hover: item => {
        if (!ref.current || readonly || !allowColumnReorder) return;
        if (item.groupKey === groupKey || groupKey === "__uncategorized__") return;

        onMoveColumn(item.groupKey, groupKey);
        item.index = index;
      },
    });

    // 允许把卡片直接拖放到空列或列底空白区域
    const [{ isCardOver }, dropCard] = useDrop<KanbanCardDragItem, void, { isCardOver: boolean }>({
      accept: "kanban-card",
      canDrop: item => !readonly && canMoveCard(item, groupValue, swimlaneValue),
      drop: item => {
        onChangeCardGroup(item, groupValue, swimlaneValue);
      },
      collect: monitor => ({
        isCardOver: monitor.isOver({ shallow: true }) && monitor.canDrop(),
      }),
    });

    drag(dropColumn(ref));

    const virtualizer = useVirtualizer({
      count: compactHeight ? 0 : rows.length,
      getScrollElement: () => scrollContainerRef.current,
      estimateSize: () => 120,
      overscan: 5,
      measureElement: el => {
        const card = el.firstElementChild;
        if (!card) return 120;
        return card.getBoundingClientRect().height + 8;
      },
      getItemKey: i => `${groupKey}:${rows[i]?.id ?? i}`,
    });

    const multiContexts = useMemo(() => {
      const groupings = [{ column: groupColumn, value: groupValue }];
      if (swimlaneColumn) groupings.push({ column: swimlaneColumn, value: swimlaneValue });
      return groupings
        .filter(group => kanbanGroupKindOf(group.column, pluginManager) === "multiSelect")
        .map(group => createKanbanMultiSelectContext(group.column, group.value));
    }, [groupColumn, groupValue, swimlaneColumn, swimlaneValue, pluginManager]);
    const multiMemberships = useMemo(
      () =>
        new Map(
          multiContexts.length
            ? rows.map(row => [row.id, resolveKanbanMultiSelectMembership(row, multiContexts)])
            : []
        ),
      [rows, multiContexts]
    );

    const renderHeader = () => {
      if (kind === "select") {
        if (groupValue === null || groupValue === undefined || groupValue === "") {
          return <span className="text-ink-2">{t("kanban.uncategorized")}</span>;
        }
        const Renderer = pluginManager.getPlugin(groupColumn.type)?.Renderer;
        if (Renderer) {
          return (
            <Renderer
              value={groupValue}
              column={groupColumn}
              theme={theme}
              readonly
              onCellValueChange={emptyOnCellChange}
            />
          );
        }
        return <span>{groupLabel}</span>;
      }

      if (kind === "multiSelect") {
        if (groupValue === null || groupValue === undefined || groupValue === "") {
          return <span className="text-ink-2">{t("kanban.uncategorized")}</span>;
        }
        const option = multiContexts[0]?.optionMap.get(String(groupValue));
        if (option?.color) {
          return <SelectList options={[option]} />;
        }
        return <span>{groupLabel}</span>;
      }

      if (kind === "boolean") {
        return (
          <Tag color={groupValue === true ? "green" : "yellow"}>
            {groupValue === true ? t("kanban.bucket.done") : t("kanban.bucket.todo")}
          </Tag>
        );
      }

      if (kind === "date") {
        if (groupKey === "overdue") return <Tag color="red">{t("kanban.bucket.overdue")}</Tag>;
        if (groupKey === "week") return <Tag color="blue">{t("kanban.bucket.thisWeek")}</Tag>;
        if (groupKey === "next") return <Tag color="purple">{t("kanban.bucket.next")}</Tag>;
        if (groupKey === "none") return <Tag color="gray">{t("kanban.bucket.noDate")}</Tag>;
        return <Tag color="blue">{groupLabel}</Tag>;
      }

      if (kind === "relation") {
        if (groupValue === null || groupValue === undefined || groupValue === "") {
          return <Tag color="gray">{t("kanban.bucket.unlinked")}</Tag>;
        }
        return <Tag color="blue">↗ {groupLabel}</Tag>;
      }

      if (kind === "formula") {
        if (groupValue === null || groupValue === undefined || groupValue === "") {
          return <Tag color="gray">{t("kanban.uncategorized")}</Tag>;
        }
        if (typeof groupValue === "boolean") {
          return <Tag color={groupValue ? "green" : "gray"}>{groupLabel}</Tag>;
        }
        const color = formulaTagColor(groupColumn, String(groupValue));
        return <Tag color={color ?? "gray"}>{groupLabel}</Tag>;
      }

      return <span>{groupLabel}</span>;
    };

    const cardVisibleFieldIds = useMemo(
      () =>
        multiContexts.length
          ? visibleFieldIds.filter(id => !multiContexts.some(context => context.column.id === id))
          : visibleFieldIds,
      [visibleFieldIds, multiContexts]
    );

    const renderCard = (row: RowData, cardIndex: number) => {
      const multiMembership = multiMemberships.get(row.id);
      return (
        <KanbanCard
          row={row}
          columns={columns}
          pluginManager={pluginManager}
          theme={theme}
          readonly={readonly}
          groupReadonly={groupReadonly}
          onClick={onCardClick}
          onMove={onMoveCard}
          onToggleDone={onToggleDone}
          onDelete={onDeleteCard}
          doneColumnId={doneColumnId}
          visibleFieldIds={cardVisibleFieldIds}
          showFieldLabels={showFieldLabels}
          index={cardIndex}
          groupValue={groupValue}
          swimlaneValue={swimlaneValue}
          multiMembership={multiMembership}
          isTwinHighlighted={Boolean(
            hoveredRowId === row.id && multiMembership && multiMembership.totalCount > 1
          )}
          onHoverRowChange={onHoverRowChange}
        />
      );
    };

    return (
      <div
        ref={ref}
        style={{
          width: compactHeight ? "264px" : "308px",
          opacity: isDragging ? 0.5 : 1,
        }}
        className={cn(
          "flex shrink-0 flex-col px-2",
          compactHeight ? "rounded-tau-md border-line-1 bg-surface border py-2" : "h-full"
        )}
      >
        {/* 列头 */}
        <div className="mb-1 flex items-center justify-between gap-2 px-2 py-1.5">
          <div className="text-ink-1 flex min-w-0 items-center gap-2 font-medium">
            {renderHeader()}
            <span className="text-ink-3 text-tau-sm shrink-0 tabular-nums">{rows.length}</span>
          </div>
          {subLabel && (
            <span className="text-ink-3 shrink-0 font-mono text-[11px]">{subLabel}</span>
          )}
        </div>

        {/* 卡片列表（支持直接拖入空列） */}
        <div
          ref={node => {
            scrollContainerRef.current = node;
            dropCard(node);
          }}
          className={cn(
            "rounded-tau-md px-1 transition-colors",
            compactHeight ? "min-h-[48px] space-y-2 py-1" : "flex-1 overflow-y-auto",
            isCardOver && "bg-accent-soft/40 ring-accent ring-1 ring-inset"
          )}
        >
          {compactHeight ? (
            rows.map((row, idx) => <div key={`${groupKey}:${row.id}`}>{renderCard(row, idx)}</div>)
          ) : (
            <div
              style={{
                height: `${Math.max(virtualizer.getTotalSize(), 48)}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {virtualizer.getVirtualItems().map(virtualItem => {
                const row = rows[virtualItem.index];
                return (
                  <div
                    key={virtualItem.key}
                    data-index={virtualItem.index}
                    ref={virtualizer.measureElement}
                    className="pt-2"
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${virtualItem.start}px)`,
                    }}
                  >
                    {renderCard(row, virtualItem.index)}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 添加按钮（公式等只读分组不显示） */}
        {!readonly && !groupReadonly && onAddCard && (
          <div className={compactHeight ? "pt-1.5" : "p-2"}>
            <AddCard onClick={() => onAddCard(groupValue, swimlaneValue)} theme={theme} />
          </div>
        )}
      </div>
    );
  }
);

KanbanColumn.displayName = "KanbanColumn";

export default KanbanColumn;
