import { memo } from "react";
import { ArrowDownUp, Eye, Filter, Highlighter, Layers, Rows3, X } from "lucide-react";
import { cn } from "@tau/ui";
import type { ColumnDef, FilterGroup, TableHighlightColor, TableViewConfig } from "./types";
import type PluginManager from "./PluginManager";
import { HIGHLIGHT_BAR_CLASS, type NormalizedTableViewOptions } from "./core/tableHighlight";
import type { ViewSettingsSection } from "./ViewSettingsPanel";
import { useDatabaseI18n } from "./i18n";

export interface ActiveRulesBarProps {
  columns: ColumnDef[];
  viewConfig: TableViewConfig;
  pluginManager: PluginManager;
  canEditView: boolean;
  canGroup: boolean;
  showFieldsTool: boolean;
  showTableTools: boolean;
  filterCount: number;
  sortCount: number;
  hiddenColumnCount: number;
  tableOptions: NormalizedTableViewOptions;
  frozenColumnCount: number;
  activeHighlightColors: TableHighlightColor[];
  paddingClassName: string;
  onOpenFilter: (anchor: HTMLElement) => void;
  onOpenSort: (anchor: HTMLElement) => void;
  onOpenSettings: (section: Exclude<ViewSettingsSection, "home">, anchor: HTMLElement) => void;
  onClearFilters: () => void;
  onClearSorts: () => void;
  onClearGroupBy: () => void;
  onClearHiddenColumns: () => void;
  onResetLayout: () => void;
  onDisableHighlights: () => void;
  onResetAll: () => void;
}

interface ActiveChip {
  key: string;
  icon: typeof Filter;
  label: string;
  dots?: TableHighlightColor[];
  onOpen: (anchor: HTMLElement) => void;
  onRemove: () => void;
}

function findFirstFilterFieldId(group: FilterGroup | null | undefined): string | null {
  if (!group) return null;
  for (const child of group.children) {
    if (child.type === "group") {
      const nested = findFirstFilterFieldId(child);
      if (nested) return nested;
    } else if (child.fieldId) {
      return child.fieldId;
    }
  }
  return null;
}

const ActiveRulesBar: React.FC<ActiveRulesBarProps> = memo(
  ({
    columns,
    viewConfig,
    pluginManager,
    canEditView,
    canGroup,
    showFieldsTool,
    showTableTools,
    filterCount,
    sortCount,
    hiddenColumnCount,
    tableOptions,
    frozenColumnCount,
    activeHighlightColors,
    paddingClassName,
    onOpenFilter,
    onOpenSort,
    onOpenSettings,
    onClearFilters,
    onClearSorts,
    onClearGroupBy,
    onClearHiddenColumns,
    onResetLayout,
    onDisableHighlights,
    onResetAll,
  }) => {
    const { t } = useDatabaseI18n();
    const columnMap = new Map(columns.map(col => [col.id, col]));
    const chips: ActiveChip[] = [];

    if (filterCount > 0) {
      const firstFieldId = filterCount === 1 ? findFirstFilterFieldId(viewConfig.filters) : null;
      const firstColumn = firstFieldId ? columnMap.get(firstFieldId) : undefined;
      chips.push({
        key: "filter",
        icon: Filter,
        label: firstColumn
          ? t("view.activeBar.filterField", { field: firstColumn.title })
          : t("view.activeBar.filterCount", { count: filterCount }),
        onOpen: onOpenFilter,
        onRemove: onClearFilters,
      });
    }

    if (sortCount > 0) {
      const firstSort = sortCount === 1 ? viewConfig.sorts?.[0] : undefined;
      const firstColumn = firstSort?.fieldId ? columnMap.get(firstSort.fieldId) : undefined;
      chips.push({
        key: "sort",
        icon: ArrowDownUp,
        label:
          firstSort && firstColumn
            ? t("view.activeBar.sortSingle", {
                field: firstColumn.title,
                dir: firstSort.direction === "asc" ? "↑" : "↓",
              })
            : t("view.activeBar.sortCount", { count: sortCount }),
        onOpen: onOpenSort,
        onRemove: onClearSorts,
      });
    }

    if (canGroup && viewConfig.groupBy) {
      const groupBy = viewConfig.groupBy;
      const groupColumn = columnMap.get(groupBy.fieldId);
      const base = groupColumn?.title || t("sort.unnamedColumn");
      const fieldText =
        groupColumn && pluginManager.hasCapability(groupColumn.type, "date") && groupBy.granularity
          ? `${base} · ${t(`group.granularity.${groupBy.granularity}` as const)}`
          : base;
      chips.push({
        key: "group",
        icon: Layers,
        label: t("view.activeBar.groupBy", { field: fieldText }),
        onOpen: anchor => onOpenSettings("group", anchor),
        onRemove: onClearGroupBy,
      });
    }

    if (showFieldsTool && hiddenColumnCount > 0) {
      chips.push({
        key: "fields",
        icon: Eye,
        label: t("view.activeBar.hiddenColumns", { count: hiddenColumnCount }),
        onOpen: anchor => onOpenSettings("fields", anchor),
        onRemove: onClearHiddenColumns,
      });
    }

    if (showTableTools && (tableOptions.rowHeight !== "compact" || frozenColumnCount > 0)) {
      const parts: string[] = [];
      if (tableOptions.rowHeight !== "compact") {
        parts.push(
          t("view.activeBar.rowHeight", {
            height: t(`table.rowHeight.${tableOptions.rowHeight}` as const),
          })
        );
      }
      if (frozenColumnCount > 0) {
        parts.push(t("table.freeze.badge", { count: frozenColumnCount }));
      }
      chips.push({
        key: "layout",
        icon: Rows3,
        label: parts.join(" · "),
        onOpen: anchor => onOpenSettings("layout", anchor),
        onRemove: onResetLayout,
      });
    }

    if (showTableTools && activeHighlightColors.length > 0) {
      chips.push({
        key: "highlight",
        icon: Highlighter,
        label: t("view.activeBar.highlightCount", { count: activeHighlightColors.length }),
        dots: activeHighlightColors.slice(0, 3),
        onOpen: anchor => onOpenSettings("highlight", anchor),
        onRemove: onDisableHighlights,
      });
    }

    if (chips.length === 0) return null;

    return (
      <div
        data-active-rules-bar
        className={cn(
          "border-line-2 bg-surface-hover/55 flex flex-wrap items-center gap-1.5 border-b py-1.5",
          paddingClassName
        )}
      >
        {chips.map(chip => {
          const Icon = chip.icon;
          return (
            <span
              key={chip.key}
              className={cn(
                "border-line-1 bg-surface text-ink-2 inline-flex h-6 max-w-full items-center gap-1 rounded-full border pl-2 text-[12px]",
                canEditView ? "pr-1" : "pr-2.5"
              )}
            >
              {canEditView ? (
                <button
                  type="button"
                  onClick={event => chip.onOpen(event.currentTarget)}
                  className="hover:text-ink-1 ease-tau-out inline-flex min-w-0 cursor-pointer items-center gap-1 transition-colors duration-[160ms]"
                >
                  <Icon className="text-accent-text size-3 shrink-0" strokeWidth={1.8} />
                  <span className="truncate">{chip.label}</span>
                  {chip.dots && chip.dots.length > 0 && (
                    <span className="flex shrink-0 items-center gap-0.5 pl-0.5" aria-hidden="true">
                      {chip.dots.map((color, index) => (
                        <span
                          key={`${color}-${index}`}
                          className={cn("size-1.5 rounded-full", HIGHLIGHT_BAR_CLASS[color])}
                        />
                      ))}
                    </span>
                  )}
                </button>
              ) : (
                <span className="inline-flex min-w-0 items-center gap-1">
                  <Icon className="text-accent-text size-3 shrink-0" strokeWidth={1.8} />
                  <span className="truncate">{chip.label}</span>
                  {chip.dots && chip.dots.length > 0 && (
                    <span className="flex shrink-0 items-center gap-0.5 pl-0.5" aria-hidden="true">
                      {chip.dots.map((color, index) => (
                        <span
                          key={`${color}-${index}`}
                          className={cn("size-1.5 rounded-full", HIGHLIGHT_BAR_CLASS[color])}
                        />
                      ))}
                    </span>
                  )}
                </span>
              )}
              {canEditView && (
                <button
                  type="button"
                  aria-label={t("view.activeBar.remove", { label: chip.label })}
                  onClick={chip.onRemove}
                  className="text-ink-3 hover:bg-hover hover:text-ink-1 ease-tau-out grid size-4 shrink-0 cursor-pointer place-items-center rounded-full transition-colors duration-[160ms]"
                >
                  <X className="size-2.5" strokeWidth={2.2} />
                </button>
              )}
            </span>
          );
        })}

        {canEditView && chips.length > 1 && (
          <button
            type="button"
            onClick={onResetAll}
            className="text-ink-3 hover:bg-hover hover:text-ink-1 ease-tau-out ml-auto cursor-pointer rounded-[6px] px-1.5 py-0.5 text-[12px] transition-colors duration-[160ms]"
          >
            {t("view.activeBar.resetAll")}
          </button>
        )}
      </div>
    );
  }
);

ActiveRulesBar.displayName = "ActiveRulesBar";

export default ActiveRulesBar;
