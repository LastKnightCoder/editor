import React, { memo, useState, useMemo, useEffect, useRef } from "react";
import { useMemoizedFn } from "ahooks";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useDatabaseStore, useRowDetail } from "../../hooks";
import {
  RowData,
  ColumnDef,
  ColumnCellValue,
  CellValue,
  KanbanViewConfig,
  SelectOption,
} from "../../types";
import { getViewOptions } from "../../core/viewOptions";
import type { KanbanCardDragItem, KanbanHoverTarget } from "./KanbanCard";
import KanbanColumn from "./KanbanColumn";
import RowDetailModal from "../../components/RowDetailModal";
import ColumnEditModal from "../TableView/components/ColumnEditModal";
import { cn, ConfirmDialog, Tag } from "@tau/ui";
import { v4 as uuidv4 } from "uuid";
import { resolveKanbanCardDisplay, createCardFieldPredicate } from "./cardDisplayConfig";
import {
  buildKanbanSwimlanes,
  isKanbanGroupableColumn,
  isKanbanGroupReadonly,
  kanbanGroupKindOf,
  resolveKanbanDropValue,
} from "./grouping";
import type { DatabaseViewComponentProps } from "../types";
import { useDatabaseI18n } from "../../i18n";

type KanbanViewProps = DatabaseViewComponentProps;

const KanbanView: React.FC<KanbanViewProps> = memo(
  ({ pluginManager, theme, readonly, onRowDetailOpen, onRowAdd, onRowDelete, config }) => {
    const { t } = useDatabaseI18n();
    const [confirmDeleteRowId, setConfirmDeleteRowId] = useState<string | null>(null);
    const [collapsedSwimlanes, setCollapsedSwimlanes] = useState<Set<string>>(() => new Set());
    const [hoveredMultiCard, setHoveredMultiCard] = useState<KanbanHoverTarget | null>(null);

    const {
      columns,
      rows,
      related,
      viewConfig,
      addRow,
      updateCellValue,
      updateCells,
      addColumn,
      editColumn,
      columnWidths,
      moveRow,
      setViewOptions,
      deleteRow,
    } = useDatabaseStore(state => ({
      columns: state.columns,
      rows: state.rows,
      related: state.related,
      viewConfig: state.viewConfig,
      addRow: state.addRow,
      updateCellValue: state.updateCellValue,
      updateCells: state.updateCells,
      addColumn: state.addColumn,
      editColumn: state.editColumn,
      columnWidths: state.columnWidths,
      moveRow: state.moveRow,
      setViewOptions: state.setViewOptions,
      deleteRow: state.deleteRow,
    }));

    const { detailRowId, openRowDetail, showRowDetail, closeRowDetail } =
      useRowDetail(onRowDetailOpen);
    const [columnEditOpen, setColumnEditOpen] = useState(false);
    const [editingColumnId, setEditingColumnId] = useState<string | null>(null);
    const scrollParentRef = useRef<HTMLDivElement>(null);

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

    const kanban = getViewOptions<KanbanViewConfig>(viewConfig, "kanban");
    const groupColumnId = kanban?.groupColumnId;
    const swimlaneColumnId = kanban?.swimlaneColumnId;

    const groupColumn = useMemo(
      () => columns.find(col => col.id === groupColumnId),
      [columns, groupColumnId]
    );
    const swimlaneColumn = useMemo(() => {
      if (!swimlaneColumnId || swimlaneColumnId === groupColumnId) return undefined;
      const found = columns.find(col => col.id === swimlaneColumnId);
      return found && isKanbanGroupableColumn(found, pluginManager) ? found : undefined;
    }, [columns, swimlaneColumnId, groupColumnId, pluginManager]);

    const primaryColumn = useMemo(() => columns.find(column => column.isPrimary), [columns]);
    const isBooleanColumn = useMemoizedFn((column: ColumnDef) =>
      pluginManager.hasCapability(column.type, "boolean")
    );
    const isCardField = useMemoizedFn(createCardFieldPredicate(pluginManager));
    const cardDisplay = useMemo(
      () =>
        resolveKanbanCardDisplay({
          columns,
          viewConfig,
          kanban,
          primaryColumnId: primaryColumn?.id,
          groupColumnId,
          isBooleanColumn,
          isCardField,
        }),
      [columns, viewConfig, kanban, primaryColumn?.id, groupColumnId, isBooleanColumn, isCardField]
    );

    const projection = useDatabaseStore(state => state.projection);
    const groupedData = projection.groups;

    const groupKind = groupColumn ? kanbanGroupKindOf(groupColumn, pluginManager) : null;
    const swimlaneKind = swimlaneColumn ? kanbanGroupKindOf(swimlaneColumn, pluginManager) : null;
    const groupReadonly = groupColumn ? isKanbanGroupReadonly(groupColumn, pluginManager) : true;
    const allowColumnReorder =
      groupKind === "select" ||
      groupKind === "multiSelect" ||
      groupKind === "boolean" ||
      groupKind === "relation";
    const swimlaneOptionMap = useMemo(() => {
      const options =
        (swimlaneColumn?.config as { options?: SelectOption[] } | undefined)?.options ?? [];
      return new Map(options.map(option => [option.id, option]));
    }, [swimlaneColumn]);

    const handleHoverRowChange = useMemoizedFn((target: KanbanHoverTarget, hovered: boolean) => {
      setHoveredMultiCard(current =>
        hovered ? target : current?.owner === target.owner ? null : current
      );
    });

    useEffect(() => {
      setHoveredMultiCard(null);
    }, [groupColumnId, swimlaneColumnId]);

    const swimlanes = useMemo(() => {
      if (!swimlaneColumn) return null;
      return buildKanbanSwimlanes(
        groupedData,
        swimlaneColumn,
        columns,
        pluginManager,
        related,
        rows
      );
    }, [groupedData, swimlaneColumn, columns, pluginManager, related, rows]);

    const rowMap = useMemo(() => new Map(rows.map(r => [r.id, r])), [rows]);

    const handleAddCard = useMemoizedFn((groupValue: CellValue, swimlaneValue?: CellValue) => {
      if (!groupColumn || groupReadonly) return;
      const cellVal = resolveKanbanDropValue(
        groupColumn,
        groupValue,
        null,
        pluginManager,
        kanban?.dateBucketMode ?? "smart"
      );
      const newRowData: Partial<RowData> = {};
      if (cellVal !== undefined) newRowData[groupColumn.id] = cellVal;

      if (
        swimlaneColumn &&
        !isKanbanGroupReadonly(swimlaneColumn, pluginManager) &&
        swimlaneValue !== undefined
      ) {
        const swimVal = resolveKanbanDropValue(
          swimlaneColumn,
          swimlaneValue,
          null,
          pluginManager,
          "smart"
        );
        if (swimVal !== undefined) newRowData[swimlaneColumn.id] = swimVal;
      }

      if (onRowAdd) {
        onRowAdd(newRowData);
      } else {
        const newId = uuidv4();
        newRowData.id = newId;
        addRow(newRowData);
        showRowDetail(newId);
      }
    });

    const handleMoveCard = useMemoizedFn((dragRowId: string, hoverRowId: string) => {
      moveRow(dragRowId, hoverRowId);
    });

    const dropPatches = useMemoizedFn(
      (item: KanbanCardDragItem, group: CellValue, lane?: CellValue) => {
        const row = rowMap.get(item.rowId);
        if (readonly || !row || !groupColumn) return [];
        const patches: { rowId: string; columnId: string; value: CellValue }[] = [];
        if (item.groupValue !== group) {
          const value = resolveKanbanDropValue(
            groupColumn,
            group,
            row,
            pluginManager,
            kanban?.dateBucketMode,
            undefined,
            item.groupValue
          );
          if (value === undefined) return [];
          patches.push({ rowId: row.id, columnId: groupColumn.id, value });
        }
        if (swimlaneColumn && item.swimlaneValue !== lane) {
          const value = resolveKanbanDropValue(
            swimlaneColumn,
            lane,
            row,
            pluginManager,
            "smart",
            undefined,
            item.swimlaneValue
          );
          if (value === undefined) return [];
          patches.push({ rowId: row.id, columnId: swimlaneColumn.id, value });
        }
        return patches;
      }
    );
    const canMoveCard = useMemoizedFn(
      (item: KanbanCardDragItem, group: CellValue, lane?: CellValue) =>
        dropPatches(item, group, lane).length > 0
    );
    const handleChangeCardGroup = useMemoizedFn(
      (item: KanbanCardDragItem, group: CellValue, lane?: CellValue) =>
        updateCells(dropPatches(item, group, lane))
    );
    const canAddInGroup =
      !readonly &&
      config?.allowAddRow !== false &&
      config?.allowAddRowInGroup !== false &&
      !groupReadonly &&
      (!swimlaneColumn || !isKanbanGroupReadonly(swimlaneColumn, pluginManager));

    const handleToggleDone = useMemoizedFn((rowId: string, checked: boolean) => {
      if (readonly) return;
      if (
        !cardDisplay.doneColumnId ||
        columns.find(col => col.id === cardDisplay.doneColumnId)?.readonly
      )
        return;
      updateCellValue(rowId, cardDisplay.doneColumnId, checked);
    });

    const handleMoveColumn = useMemoizedFn((dragGroupKey: string, hoverGroupKey: string) => {
      if (!groupColumn || !allowColumnReorder) return;
      const currentOrder = kanban?.columnOrder?.length
        ? [...kanban.columnOrder]
        : groupedData.map(group => group.key).filter(key => key !== "__uncategorized__");

      // 确保拖拽双方都在序列表里
      for (const g of groupedData) {
        if (g.key !== "__uncategorized__" && !currentOrder.includes(g.key)) {
          currentOrder.push(g.key);
        }
      }

      const dragIndex = currentOrder.indexOf(dragGroupKey);
      const hoverIndex = currentOrder.indexOf(hoverGroupKey);
      if (dragIndex === -1 || hoverIndex === -1) return;

      const newOrder = [...currentOrder];
      const [removed] = newOrder.splice(dragIndex, 1);
      newOrder.splice(hoverIndex, 0, removed);

      setViewOptions("kanban", {
        ...kanban,
        groupColumnId: groupColumn.id,
        columnOrder: newOrder,
      });
    });

    const handleDeleteCard = useMemoizedFn((rowId: string) => {
      if (onRowDelete) {
        onRowDelete(rowId);
      } else {
        setConfirmDeleteRowId(rowId);
      }
    });

    const toggleSwimlane = useMemoizedFn((key: string) => {
      setCollapsedSwimlanes(prev => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    });

    const allowAddColumn = config?.allowAddColumn ?? true;
    const allowDeleteColumn = config?.allowDeleteColumn ?? true;

    const handleAddColumn = useMemoizedFn(() => {
      if (!allowAddColumn) return;
      setEditingColumnId(null);
      setColumnEditOpen(true);
    });

    const handleSaveColumn = useMemoizedFn(
      (columnData: Partial<ColumnDef>, cellValues?: ColumnCellValue[]) => {
        if (editingColumnId) {
          editColumn(editingColumnId, columnData, cellValues);
        } else {
          if (!allowAddColumn) return;
          addColumn({
            title: columnData.title || `列 ${columns.length + 1}`,
            type: columnData.type || "text",
            ...columnData,
          });
        }
        setColumnEditOpen(false);
        setEditingColumnId(null);
      }
    );

    if (!groupColumn || !isKanbanGroupableColumn(groupColumn, pluginManager)) {
      return (
        <div className="text-ink-2 flex h-full w-full items-center justify-center">
          <div className="text-center">
            <div className="text-ink-1 text-tau-body-lg mb-2 font-medium">
              {t("kanban.cannotShow")}
            </div>
            <div className="text-tau-sm text-ink-3">
              {!groupColumn ? t("kanban.noGroupColumn") : t("kanban.badGroupColumn")}
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="flex h-full w-full flex-col">
        {groupReadonly && (
          <div className="border-line-2 flex items-center gap-2 border-b px-4 py-1.5">
            <span className="bg-warn-soft text-warn inline-flex h-6 items-center rounded-full px-2.5 text-[11.5px]">
              {t("kanban.readonlyGrouping")}
            </span>
          </div>
        )}

        {swimlanes ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            <div className="space-y-3">
              {swimlanes.map(lane => {
                const collapsed = collapsedSwimlanes.has(lane.key);
                return (
                  <div
                    key={lane.key}
                    className="border-line-1 bg-surface rounded-tau-md overflow-hidden border"
                  >
                    <button
                      type="button"
                      onClick={() => toggleSwimlane(lane.key)}
                      className="border-line-2 hover:bg-hover flex w-full cursor-pointer items-center gap-2 border-b px-3 py-2 text-left transition-colors"
                    >
                      {collapsed ? (
                        <ChevronRight className="text-ink-3 size-4 shrink-0" strokeWidth={1.75} />
                      ) : (
                        <ChevronDown className="text-ink-3 size-4 shrink-0" strokeWidth={1.75} />
                      )}
                      <Tag
                        color={
                          lane.empty
                            ? "gray"
                            : swimlaneKind === "multiSelect"
                              ? (swimlaneOptionMap.get(String(lane.value))?.color ?? "gray")
                              : "blue"
                        }
                      >
                        {lane.labelKey ? t(lane.labelKey) : lane.label}
                      </Tag>
                      <span className="text-ink-3 font-mono text-[11.5px]">{lane.totalCount}</span>
                    </button>
                    {!collapsed && (
                      <div className="overflow-x-auto p-2.5">
                        <div className="flex w-max gap-2.5">
                          {lane.groups.map((group, index) => (
                            <KanbanColumn
                              key={`${lane.key}:${group.key}`}
                              groupKey={group.key}
                              groupValue={group.value ?? null}
                              groupLabel={group.labelKey ? t(group.labelKey) : group.label}
                              subLabel={group.subLabel}
                              rows={group.rows}
                              columns={columns}
                              groupColumn={groupColumn}
                              pluginManager={pluginManager}
                              theme={theme}
                              readonly={readonly}
                              groupReadonly={
                                groupReadonly &&
                                (!swimlaneColumn ||
                                  isKanbanGroupReadonly(swimlaneColumn, pluginManager))
                              }
                              allowColumnReorder={allowColumnReorder}
                              compactHeight
                              swimlaneColumn={swimlaneColumn}
                              swimlaneValue={lane.value}
                              hoveredRowId={
                                group.rows.some(row => row.id === hoveredMultiCard?.rowId)
                                  ? hoveredMultiCard?.rowId
                                  : null
                              }
                              onHoverRowChange={handleHoverRowChange}
                              onCardClick={openRowDetail}
                              onAddCard={canAddInGroup ? handleAddCard : undefined}
                              onMoveCard={projection.canReorder ? handleMoveCard : undefined}
                              canMoveCard={canMoveCard}
                              onChangeCardGroup={handleChangeCardGroup}
                              onToggleDone={handleToggleDone}
                              onMoveColumn={handleMoveColumn}
                              onDeleteCard={
                                config?.allowDeleteRow !== false ? handleDeleteCard : undefined
                              }
                              doneColumnId={cardDisplay.doneColumnId}
                              visibleFieldIds={cardDisplay.visibleFieldIds}
                              showFieldLabels={cardDisplay.showFieldLabels}
                              index={index}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          /* 看板列容器：横向滚动条常显 */
          <div
            className={cn(
              "mb-2.5 min-h-0 flex-1 overflow-x-auto overflow-y-hidden",
              "[&::-webkit-scrollbar]:h-1! [&::-webkit-scrollbar-track]:mx-4",
              "[&::-webkit-scrollbar-thumb]:bg-track! [&::-webkit-scrollbar-thumb:hover]:bg-ink-3/65! [&::-webkit-scrollbar-thumb]:rounded-full!"
            )}
            ref={scrollParentRef}
          >
            <div className="flex h-full w-max gap-2 px-2 pt-3 pb-2">
              {groupedData.map((group, index) => (
                <KanbanColumn
                  key={group.key}
                  groupKey={group.key}
                  groupValue={group.value ?? null}
                  groupLabel={group.labelKey ? t(group.labelKey) : group.label}
                  subLabel={group.subLabel}
                  rows={group.rows}
                  columns={columns}
                  groupColumn={groupColumn}
                  pluginManager={pluginManager}
                  theme={theme}
                  readonly={readonly}
                  groupReadonly={groupReadonly}
                  allowColumnReorder={allowColumnReorder}
                  hoveredRowId={
                    group.rows.some(row => row.id === hoveredMultiCard?.rowId)
                      ? hoveredMultiCard?.rowId
                      : null
                  }
                  onHoverRowChange={handleHoverRowChange}
                  onCardClick={openRowDetail}
                  onAddCard={canAddInGroup ? handleAddCard : undefined}
                  onMoveCard={projection.canReorder ? handleMoveCard : undefined}
                  canMoveCard={canMoveCard}
                  onChangeCardGroup={handleChangeCardGroup}
                  onToggleDone={handleToggleDone}
                  onMoveColumn={handleMoveColumn}
                  onDeleteCard={config?.allowDeleteRow !== false ? handleDeleteCard : undefined}
                  doneColumnId={cardDisplay.doneColumnId}
                  visibleFieldIds={cardDisplay.visibleFieldIds}
                  showFieldLabels={cardDisplay.showFieldLabels}
                  index={index}
                />
              ))}
            </div>
          </div>
        )}

        {detailRowId && (
          <RowDetailModal
            rowId={detailRowId}
            columns={columns}
            pluginManager={pluginManager}
            theme={theme}
            onClose={closeRowDetail}
            onDeleteRow={config?.allowDeleteRow !== false ? handleDeleteCard : undefined}
            onAddColumn={handleAddColumn}
            readonly={readonly}
            allowDeleteColumn={allowDeleteColumn}
          />
        )}

        {columnEditOpen && (
          <ColumnEditModal
            open={columnEditOpen}
            column={
              editingColumnId
                ? (() => {
                    const found = columns.find(c => c.id === editingColumnId);
                    if (!found) return null;
                    const width = columnWidths[editingColumnId] || found.width || 200;
                    return { ...found, width } as ColumnDef;
                  })()
                : null
            }
            onCancel={() => setColumnEditOpen(false)}
            onSave={handleSaveColumn}
            theme={theme}
            pluginManager={pluginManager}
          />
        )}
        <ConfirmDialog
          open={confirmDeleteRowId !== null}
          onOpenChange={open => {
            if (!open) setConfirmDeleteRowId(null);
          }}
          title={t("kanban.deleteCardTitle")}
          impact={t("kanban.deleteCardImpact")}
          danger
          confirmText={t("common.delete")}
          onConfirm={() => {
            const rowId = confirmDeleteRowId;
            if (!rowId) return;
            deleteRow(rowId);
          }}
        />
      </div>
    );
  }
);

KanbanView.displayName = "KanbanView";

export default KanbanView;
