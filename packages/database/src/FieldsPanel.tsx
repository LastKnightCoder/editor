import React, { memo, useMemo, useRef, useState } from "react";
import { Eye, EyeOff, GripVertical, Pencil, Plus, Search, X } from "lucide-react";
import { cn, Tooltip } from "@tau/ui";
import type { ColumnDef, FilterGroup, TableViewConfig } from "./types";
import type PluginManager from "./PluginManager";
import ColumnIcon from "./ColumnIcon";
import { useDatabaseI18n } from "./i18n";

export interface FieldsPanelProps {
  columns: ColumnDef[];
  viewConfig: TableViewConfig;
  pluginManager: PluginManager;
  readonly?: boolean;
  allowAddColumn?: boolean;
  onToggleHidden: (columnId: string) => void;
  onSetHiddenColumnIds: (hiddenColumnIds: string[]) => void;
  onReorderColumn: (columnId: string, targetId: string, position: "before" | "after") => void;
  onEditColumn?: (columnId: string) => void;
  onAddColumn?: () => void;
}

type FieldUsage = "group" | "filter" | "sort";

function collectFilterFieldIds(group: FilterGroup | null | undefined, out: Set<string>) {
  if (!group) return;
  for (const child of group.children) {
    if (child.type === "group") collectFilterFieldIds(child, out);
    else if (child.fieldId) out.add(child.fieldId);
  }
}

function renderHighlightedTitle(title: string, query: string) {
  const trimmed = query.trim();
  if (!trimmed) return title;
  const index = title.toLowerCase().indexOf(trimmed.toLowerCase());
  if (index < 0) return title;
  return (
    <>
      {title.slice(0, index)}
      <mark className="bg-accent-soft text-accent-text rounded-[3px] px-0.5">
        {title.slice(index, index + trimmed.length)}
      </mark>
      {title.slice(index + trimmed.length)}
    </>
  );
}

/** 统计当前视图中有效且非主列的隐藏列数量 */
export function countHiddenViewColumns(
  columns: readonly ColumnDef[],
  hiddenColumnIds?: readonly string[]
): number {
  if (!hiddenColumnIds?.length) return 0;
  const hidden = new Set(hiddenColumnIds);
  let count = 0;
  for (const column of columns) {
    if (!column.hidden && !column.isPrimary && hidden.has(column.id)) count += 1;
  }
  return count;
}

const FieldsPanel: React.FC<FieldsPanelProps> = memo(
  ({
    columns,
    viewConfig,
    pluginManager,
    readonly = false,
    allowAddColumn = true,
    onToggleHidden,
    onSetHiddenColumnIds,
    onReorderColumn,
    onEditColumn,
    onAddColumn,
  }) => {
    const { t } = useDatabaseI18n();
    const [search, setSearch] = useState("");
    const [draggingId, setDraggingId] = useState<string | null>(null);
    const [dropIndicator, setDropIndicator] = useState<{
      targetId: string;
      position: "before" | "after";
    } | null>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);

    const orderedColumns = useMemo(() => {
      const map = new Map(columns.filter(col => !col.hidden).map(col => [col.id, col]));
      const result: ColumnDef[] = [];
      const seen = new Set<string>();
      for (const id of viewConfig.columnOrder) {
        const col = map.get(id);
        if (col && !seen.has(id)) {
          result.push(col);
          seen.add(id);
        }
      }
      for (const col of columns) {
        if (!col.hidden && !seen.has(col.id)) {
          result.push(col);
          seen.add(col.id);
        }
      }
      return result;
    }, [columns, viewConfig.columnOrder]);

    const hiddenSet = useMemo(() => {
      const configured = new Set(viewConfig.hiddenColumnIds ?? []);
      const valid = new Set<string>();
      for (const col of orderedColumns) {
        if (!col.isPrimary && configured.has(col.id)) valid.add(col.id);
      }
      return valid;
    }, [orderedColumns, viewConfig.hiddenColumnIds]);

    const fieldUsage = useMemo(() => {
      const map = new Map<string, FieldUsage>();
      for (const sort of viewConfig.sorts ?? []) {
        if (sort.fieldId && !map.has(sort.fieldId)) map.set(sort.fieldId, "sort");
      }
      const filterIds = new Set<string>();
      collectFilterFieldIds(viewConfig.filters, filterIds);
      for (const id of filterIds) map.set(id, "filter");
      if (viewConfig.groupBy?.fieldId) map.set(viewConfig.groupBy.fieldId, "group");
      return map;
    }, [viewConfig.filters, viewConfig.sorts, viewConfig.groupBy]);

    const trimmedSearch = search.trim().toLowerCase();
    const matchesSearch = (column: ColumnDef) =>
      !trimmedSearch || column.title.toLowerCase().includes(trimmedSearch);

    const visibleColumns = orderedColumns.filter(
      col => !hiddenSet.has(col.id) && matchesSearch(col)
    );
    const hiddenColumns = orderedColumns.filter(col => hiddenSet.has(col.id) && matchesSearch(col));

    const hideableVisibleCount = orderedColumns.filter(
      col => !hiddenSet.has(col.id) && !col.isPrimary
    ).length;
    const totalHiddenCount = hiddenSet.size;
    const canDrag = !trimmedSearch;

    const usageLabel = (usage: FieldUsage) => {
      if (usage === "group") return t("fields.usedInGroup");
      if (usage === "filter") return t("fields.usedInFilter");
      return t("fields.usedInSort");
    };

    const handleHideAll = () => {
      onSetHiddenColumnIds(orderedColumns.filter(col => !col.isPrimary).map(col => col.id));
    };

    const handleShowAll = () => {
      onSetHiddenColumnIds([]);
    };

    const resetDrag = () => {
      setDraggingId(null);
      setDropIndicator(null);
    };

    return (
      <div className="flex w-[296px] flex-col overflow-hidden">
        {/* 搜索栏 */}
        <div className="px-2.5 pt-2.5 pb-1.5">
          <div className="bg-surface ring-line-1 focus-within:ring-accent flex h-8 items-center gap-1.5 rounded-[8px] px-2.5 ring-1 ring-inset focus-within:ring-[1.5px]">
            <Search className="text-ink-3 size-[13.5px] shrink-0" strokeWidth={1.75} />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={event => setSearch(event.target.value)}
              onKeyDown={event => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing && search) {
                  event.stopPropagation();
                  setSearch("");
                }
              }}
              placeholder={t("fields.searchPlaceholder")}
              aria-label={t("fields.searchPlaceholder")}
              className="text-ink-1 placeholder:text-ink-3 min-w-0 flex-1 bg-transparent text-[12.5px] outline-none"
            />
            {search && (
              <button
                type="button"
                aria-label={t("view.searchClear")}
                onClick={() => {
                  setSearch("");
                  searchInputRef.current?.focus();
                }}
                className="text-ink-3 hover:bg-hover hover:text-ink-1 grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-full"
              >
                <X className="size-3" strokeWidth={2} />
              </button>
            )}
          </div>
        </div>

        {/* 字段列表 */}
        <div className="max-h-[360px] overflow-y-auto px-1.5 pt-1 pb-2">
          {visibleColumns.length === 0 && hiddenColumns.length === 0 ? (
            <div className="text-ink-3 py-6 text-center text-[12px]">{t("fields.noMatch")}</div>
          ) : (
            <>
              {visibleColumns.length > 0 && (
                <div>
                  <div className="text-ink-3 flex items-center justify-between px-1.5 pt-1.5 pb-1 text-[11.5px]">
                    <span>{t("fields.visibleSection", { count: visibleColumns.length })}</span>
                    {!trimmedSearch && (
                      <button
                        type="button"
                        disabled={hideableVisibleCount === 0}
                        onClick={handleHideAll}
                        className="text-ink-2 hover:bg-hover hover:text-ink-1 disabled:text-ink-3 cursor-pointer rounded-[5px] px-1.5 py-0.5 text-[11.5px] transition-colors disabled:cursor-default disabled:opacity-55 disabled:hover:bg-transparent"
                      >
                        {t("fields.hideAll")}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-col">
                    {visibleColumns.map(column => {
                      const usage = fieldUsage.get(column.id);
                      const isDragging = draggingId === column.id;
                      const isDropBefore =
                        dropIndicator?.targetId === column.id &&
                        dropIndicator.position === "before";
                      const isDropAfter =
                        dropIndicator?.targetId === column.id && dropIndicator.position === "after";
                      const canEditThis = !readonly && !column.readonly && Boolean(onEditColumn);

                      return (
                        <div
                          key={column.id}
                          draggable={canDrag}
                          onDragStart={event => {
                            if (!canDrag) return;
                            setDraggingId(column.id);
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/plain", column.id);
                          }}
                          onDragEnd={resetDrag}
                          onDragOver={event => {
                            if (!canDrag || !draggingId || draggingId === column.id) return;
                            event.preventDefault();
                            const rect = event.currentTarget.getBoundingClientRect();
                            const position =
                              event.clientY - rect.top < rect.height / 2 ? "before" : "after";
                            setDropIndicator(prev =>
                              prev?.targetId === column.id && prev.position === position
                                ? prev
                                : { targetId: column.id, position }
                            );
                          }}
                          onDrop={event => {
                            if (!canDrag || !draggingId || draggingId === column.id) return;
                            event.preventDefault();
                            const position = dropIndicator?.position ?? "after";
                            const sourceId = draggingId;
                            resetDrag();
                            onReorderColumn(sourceId, column.id, position);
                          }}
                          className={cn(
                            "group/field hover:bg-hover relative flex h-[33px] items-center gap-1.5 rounded-[8px] pr-1.5 pl-1 transition-colors",
                            isDragging && "opacity-40"
                          )}
                        >
                          {isDropBefore && (
                            <span
                              aria-hidden="true"
                              className="bg-accent pointer-events-none absolute inset-x-2 -top-[1px] h-[2px] rounded-full"
                            />
                          )}
                          {isDropAfter && (
                            <span
                              aria-hidden="true"
                              className="bg-accent pointer-events-none absolute inset-x-2 -bottom-[1px] h-[2px] rounded-full"
                            />
                          )}
                          <span
                            aria-hidden="true"
                            title={canDrag ? t("fields.dragToReorder") : undefined}
                            className={cn(
                              "text-ink-3 grid h-[22px] w-4 shrink-0 place-items-center rounded-[4px] transition-opacity",
                              canDrag
                                ? "cursor-grab opacity-55 group-hover/field:text-ink-2 group-hover/field:opacity-100 active:cursor-grabbing"
                                : "invisible"
                            )}
                          >
                            <GripVertical className="size-3" strokeWidth={1.75} />
                          </span>
                          <span className="text-ink-2 inline-flex shrink-0 items-center [&_span]:mr-0">
                            <ColumnIcon type={column.type} pluginManager={pluginManager} />
                          </span>
                          <span className="text-ink-1 min-w-0 flex-1 truncate text-[12.5px]">
                            {renderHighlightedTitle(column.title, search)}
                          </span>
                          {column.isPrimary && (
                            <span className="bg-hover text-ink-3 shrink-0 rounded-[4px] px-1.5 py-px text-[10.5px] leading-[15px]">
                              {t("fields.primaryBadge")}
                            </span>
                          )}
                          {usage && (
                            <span className="bg-hover text-ink-2 shrink-0 rounded-[4px] px-1.5 py-px text-[10.5px] leading-[15px]">
                              {usageLabel(usage)}
                            </span>
                          )}
                          {canEditThis && (
                            <Tooltip content={t("fields.editField")}>
                              <button
                                type="button"
                                aria-label={t("fields.editFieldAria", { name: column.title })}
                                onClick={event => {
                                  event.stopPropagation();
                                  onEditColumn?.(column.id);
                                }}
                                className="text-ink-3 hover:bg-press hover:text-ink-1 grid size-[22px] shrink-0 cursor-pointer place-items-center rounded-[6px] opacity-0 transition-[opacity,background-color,color] group-hover/field:opacity-100 focus-visible:opacity-100"
                              >
                                <Pencil className="size-3" strokeWidth={1.75} />
                              </button>
                            </Tooltip>
                          )}
                          {column.isPrimary ? (
                            <Tooltip content={t("fields.primaryLocked")}>
                              <button
                                type="button"
                                disabled
                                aria-label={t("fields.primaryLocked")}
                                className="text-ink-3 grid size-6 shrink-0 cursor-not-allowed place-items-center rounded-[6px] opacity-45"
                              >
                                <Eye className="size-[14px]" strokeWidth={1.75} />
                              </button>
                            </Tooltip>
                          ) : (
                            <Tooltip content={t("fields.hideInView")}>
                              <button
                                type="button"
                                aria-label={t("fields.hideFieldAria", { name: column.title })}
                                onClick={event => {
                                  event.stopPropagation();
                                  onToggleHidden(column.id);
                                }}
                                className="text-ink-2 hover:bg-press hover:text-ink-1 grid size-6 shrink-0 cursor-pointer place-items-center rounded-[6px] transition-colors"
                              >
                                <Eye className="size-[14px]" strokeWidth={1.75} />
                              </button>
                            </Tooltip>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {hiddenColumns.length > 0 && (
                <div
                  className={cn(visibleColumns.length > 0 && "border-line-2 mt-1.5 border-t pt-1")}
                >
                  <div className="text-ink-3 flex items-center justify-between px-1.5 pt-1.5 pb-1 text-[11.5px]">
                    <span>{t("fields.hiddenSection", { count: hiddenColumns.length })}</span>
                    {!trimmedSearch && (
                      <button
                        type="button"
                        disabled={totalHiddenCount === 0}
                        onClick={handleShowAll}
                        className="text-ink-2 hover:bg-hover hover:text-ink-1 disabled:text-ink-3 cursor-pointer rounded-[5px] px-1.5 py-0.5 text-[11.5px] transition-colors disabled:cursor-default disabled:opacity-55 disabled:hover:bg-transparent"
                      >
                        {t("fields.showAll")}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-col">
                    {hiddenColumns.map(column => {
                      const usage = fieldUsage.get(column.id);
                      const canEditThis = !readonly && !column.readonly && Boolean(onEditColumn);

                      return (
                        <div
                          key={column.id}
                          className="group/field hover:bg-hover text-ink-3 flex h-[33px] items-center gap-1.5 rounded-[8px] pr-1.5 pl-1 transition-colors"
                        >
                          <span aria-hidden="true" className="invisible h-[22px] w-4 shrink-0" />
                          <span className="inline-flex shrink-0 items-center opacity-65 [&_span]:mr-0">
                            <ColumnIcon type={column.type} pluginManager={pluginManager} />
                          </span>
                          <span className="min-w-0 flex-1 truncate text-[12.5px]">
                            {renderHighlightedTitle(column.title, search)}
                          </span>
                          {usage && (
                            <span className="bg-hover text-ink-2 shrink-0 rounded-[4px] px-1.5 py-px text-[10.5px] leading-[15px]">
                              {usageLabel(usage)}
                            </span>
                          )}
                          {canEditThis && (
                            <Tooltip content={t("fields.editField")}>
                              <button
                                type="button"
                                aria-label={t("fields.editFieldAria", { name: column.title })}
                                onClick={event => {
                                  event.stopPropagation();
                                  onEditColumn?.(column.id);
                                }}
                                className="text-ink-3 hover:bg-press hover:text-ink-1 grid size-[22px] shrink-0 cursor-pointer place-items-center rounded-[6px] opacity-0 transition-[opacity,background-color,color] group-hover/field:opacity-100 focus-visible:opacity-100"
                              >
                                <Pencil className="size-3" strokeWidth={1.75} />
                              </button>
                            </Tooltip>
                          )}
                          <Tooltip content={t("fields.showInView")}>
                            <button
                              type="button"
                              aria-label={t("fields.showFieldAria", { name: column.title })}
                              onClick={event => {
                                event.stopPropagation();
                                onToggleHidden(column.id);
                              }}
                              className="text-ink-3 hover:bg-press hover:text-ink-1 grid size-6 shrink-0 cursor-pointer place-items-center rounded-[6px] transition-colors"
                            >
                              <EyeOff className="size-[14px]" strokeWidth={1.75} />
                            </button>
                          </Tooltip>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* 底部新建字段入口 */}
        {!readonly && allowAddColumn && onAddColumn && (
          <div className="border-line-1 border-t p-1.5">
            <button
              type="button"
              onClick={onAddColumn}
              className="text-ink-2 hover:bg-hover hover:text-ink-1 flex h-[30px] w-full cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-[12.5px] transition-colors"
            >
              <Plus className="size-[13.5px]" strokeWidth={1.75} />
              <span>{t("fields.addField")}</span>
            </button>
          </div>
        )}
      </div>
    );
  }
);

FieldsPanel.displayName = "FieldsPanel";

export default FieldsPanel;
