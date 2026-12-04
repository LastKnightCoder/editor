import { memo } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  Highlighter,
  Layers,
  Rows3,
  SlidersHorizontal,
} from "lucide-react";
import { cn } from "@tau/ui";
import type {
  ColumnDef,
  DatabaseView,
  DatabaseViewType,
  TableHighlightColor,
  TableViewConfig,
  TableViewOptions,
} from "./types";
import type PluginManager from "./PluginManager";
import type { ViewRegistry } from "./views/ViewRegistry";
import type { RelatedTables } from "./core/relations";
import {
  HIGHLIGHT_BAR_CLASS,
  TABLE_ROW_HEIGHTS,
  type NormalizedTableViewOptions,
} from "./core/tableHighlight";
import GroupPanel from "./GroupPanel";
import FieldsPanel from "./FieldsPanel";
import TableLayoutPanel from "./TableLayoutPanel";
import HighlightRulesPanel from "./HighlightRulesPanel";
import ViewEditPanel from "./ViewEditPanel";
import { useDatabaseI18n, viewTypeText } from "./i18n";

export type ViewSettingsSection = "home" | "group" | "fields" | "layout" | "highlight" | "viewEdit";

export interface ViewSettingsPanelProps {
  section: ViewSettingsSection;
  onSectionChange: (section: ViewSettingsSection) => void;
  onClose: () => void;
  activeView: DatabaseView | undefined;
  viewRegistry: ViewRegistry;
  columns: ColumnDef[];
  viewConfig: TableViewConfig;
  pluginManager: PluginManager;
  related: RelatedTables;
  theme: "light" | "dark";
  readonly: boolean;
  allowAddColumn: boolean;
  canGroup: boolean;
  showFieldsTool: boolean;
  showTableTools: boolean;
  hiddenColumnCount: number;
  totalCandidateColumnCount: number;
  visibleColumnCount: number;
  tableOptions: NormalizedTableViewOptions;
  frozenColumnCount: number;
  activeHighlightColors: TableHighlightColor[];
  onSetGroupBy: (groupBy: TableViewConfig["groupBy"]) => void;
  onToggleColumnHidden: (columnId: string) => void;
  onSetHiddenColumnIds: (ids: string[]) => void;
  onReorderColumn: (columnId: string, targetId: string, position: "before" | "after") => void;
  onEditColumn?: (columnId: string) => void;
  onAddColumn?: () => void;
  onUpdateTableOptions: (patch: Partial<TableViewOptions>) => void;
  onUpdateView?: (
    viewId: number,
    name: string,
    type: DatabaseViewType,
    viewOptions?: unknown
  ) => Promise<void>;
}

const ViewSettingsPanel: React.FC<ViewSettingsPanelProps> = memo(
  ({
    section,
    onSectionChange,
    onClose,
    activeView,
    viewRegistry,
    columns,
    viewConfig,
    pluginManager,
    related,
    theme,
    readonly,
    allowAddColumn,
    canGroup,
    showFieldsTool,
    showTableTools,
    hiddenColumnCount,
    totalCandidateColumnCount,
    visibleColumnCount,
    tableOptions,
    frozenColumnCount,
    activeHighlightColors,
    onSetGroupBy,
    onToggleColumnHidden,
    onSetHiddenColumnIds,
    onReorderColumn,
    onEditColumn,
    onAddColumn,
    onUpdateTableOptions,
    onUpdateView,
  }) => {
    const { t } = useDatabaseI18n();
    const activeDefinition = activeView ? viewRegistry.get(activeView.type) : undefined;
    const activeViewTypeName = activeView
      ? viewTypeText(t, activeView.type, "name", activeDefinition?.name ?? activeView.type)
      : viewTypeText(t, "table", "name", "表格");

    const sectionTitle = (target: Exclude<ViewSettingsSection, "home">) => {
      switch (target) {
        case "group":
          return t("view.group");
        case "fields":
          return t("view.fields");
        case "layout":
          return t("view.settings.layout");
        case "highlight":
          return t("table.highlight.title");
        case "viewEdit":
          return t("view.settings.viewConfig");
      }
    };

    if (section !== "home") {
      return (
        <div className="flex flex-col">
          <div className="border-line-2 flex items-center gap-1 border-b px-2 py-2">
            <button
              type="button"
              aria-label={t("view.settings.back")}
              onClick={() => onSectionChange("home")}
              className="text-ink-2 hover:bg-hover hover:text-ink-1 ease-tau-out inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-1.5 text-[12px] transition-colors duration-[160ms]"
            >
              <ChevronLeft className="size-3.5 shrink-0" strokeWidth={1.9} />
              <span>{t("view.settings.title")}</span>
            </button>
            <span className="text-ink-3 text-[12px]">/</span>
            <span className="text-ink-1 truncate text-[12px] font-semibold">
              {sectionTitle(section)}
            </span>
          </div>

          {section === "group" && canGroup && (
            <GroupPanel
              pluginManager={pluginManager}
              columns={columns}
              config={viewConfig.groupBy ?? null}
              onClose={onClose}
              onSubmit={onSetGroupBy}
            />
          )}

          {section === "fields" && showFieldsTool && (
            <FieldsPanel
              columns={columns}
              viewConfig={viewConfig}
              pluginManager={pluginManager}
              readonly={readonly}
              allowAddColumn={allowAddColumn}
              onToggleHidden={onToggleColumnHidden}
              onSetHiddenColumnIds={onSetHiddenColumnIds}
              onReorderColumn={onReorderColumn}
              onEditColumn={onEditColumn}
              onAddColumn={onAddColumn}
            />
          )}

          {section === "layout" && showTableTools && (
            <TableLayoutPanel
              rowHeight={tableOptions.rowHeight}
              frozenColumnCount={frozenColumnCount}
              visibleColumnCount={visibleColumnCount}
              onRowHeightChange={rowHeight => onUpdateTableOptions({ rowHeight })}
              onFrozenColumnCountChange={nextCount =>
                onUpdateTableOptions({ frozenColumnCount: nextCount })
              }
            />
          )}

          {section === "highlight" && showTableTools && (
            <HighlightRulesPanel
              columns={columns}
              related={related}
              rules={tableOptions.highlightRules}
              pluginManager={pluginManager}
              onChange={highlightRules => onUpdateTableOptions({ highlightRules })}
              theme={theme}
            />
          )}

          {section === "viewEdit" && activeView && onUpdateView && (
            <div className="w-[380px] max-w-[calc(100vw-32px)] min-w-0">
              <ViewEditPanel
                view={activeView}
                columns={columns}
                pluginManager={pluginManager}
                viewRegistry={viewRegistry}
                onConfirm={async (viewId, name, type, viewOptions) => {
                  await onUpdateView(viewId, name, type, viewOptions);
                  onClose();
                }}
                onClose={onClose}
              />
            </div>
          )}
        </div>
      );
    }

    const groupColumn = viewConfig.groupBy
      ? columns.find(col => col.id === viewConfig.groupBy?.fieldId)
      : undefined;
    const groupSummary = viewConfig.groupBy
      ? (() => {
          const base = groupColumn?.title || t("sort.unnamedColumn");
          if (
            groupColumn &&
            pluginManager.hasCapability(groupColumn.type, "date") &&
            viewConfig.groupBy.granularity
          ) {
            return `${base} · ${t(`group.granularity.${viewConfig.groupBy.granularity}` as const)}`;
          }
          return base;
        })()
      : t("common.none");

    const shownColumnCount = Math.max(0, totalCandidateColumnCount - hiddenColumnCount);
    const fieldsSummary =
      hiddenColumnCount > 0
        ? t("view.settings.fieldsHidden", { count: hiddenColumnCount })
        : t("view.settings.fieldsShown", {
            visible: shownColumnCount,
            total: totalCandidateColumnCount,
          });

    const rowHeightLabel = t(`table.rowHeight.${tableOptions.rowHeight}` as const);
    const layoutSummary =
      frozenColumnCount > 0
        ? `${rowHeightLabel} · ${t("table.freeze.badge", { count: frozenColumnCount })}`
        : rowHeightLabel;
    const layoutActive = tableOptions.rowHeight !== "compact" || frozenColumnCount > 0;
    const highlightActive = activeHighlightColors.length > 0;
    const showViewConfigItem = Boolean(activeView && onUpdateView);

    return (
      <div className="text-ink-1 flex w-[296px] flex-col gap-1 p-2">
        <div className="flex items-center justify-between px-2 py-1">
          <span className="text-tau-meta text-ink-1 font-semibold">{t("view.settings.title")}</span>
          <span className="text-tau-micro text-ink-3">{activeViewTypeName}</span>
        </div>

        <div className="flex flex-col gap-0.5">
          {canGroup && (
            <SettingsRow
              icon={Layers}
              label={t("view.group")}
              summary={groupSummary}
              active={Boolean(viewConfig.groupBy)}
              onClick={() => onSectionChange("group")}
            />
          )}

          {showFieldsTool && (
            <SettingsRow
              icon={Eye}
              label={t("view.fields")}
              summary={fieldsSummary}
              active={hiddenColumnCount > 0}
              onClick={() => onSectionChange("fields")}
            />
          )}

          {showTableTools && (
            <>
              <SettingsRow
                icon={Rows3}
                label={t("view.settings.layout")}
                summary={layoutSummary}
                active={layoutActive}
                onClick={() => onSectionChange("layout")}
              />
              <SettingsRow
                icon={Highlighter}
                label={t("table.highlight.title")}
                summary={
                  highlightActive
                    ? t("view.settings.highlightActive", { count: activeHighlightColors.length })
                    : t("view.settings.highlightNone")
                }
                dots={activeHighlightColors.slice(0, 3)}
                active={highlightActive}
                onClick={() => onSectionChange("highlight")}
              />
            </>
          )}
        </div>

        {showViewConfigItem && (
          <>
            {(canGroup || showFieldsTool || showTableTools) && (
              <div className="border-line-2 my-1 border-t" />
            )}
            <SettingsRow
              icon={SlidersHorizontal}
              label={t("view.settings.viewConfig")}
              summary={activeViewTypeName}
              active={false}
              onClick={() => onSectionChange("viewEdit")}
            />
          </>
        )}

        {showTableTools && (
          <div className="border-line-2 mt-1 flex items-center justify-between gap-2 border-t px-2 pt-2 pb-0.5">
            <span className="text-tau-sm text-ink-2 shrink-0">
              {t("view.settings.quickRowHeight")}
            </span>
            <div
              className="bg-hover inline-flex rounded-[7px] p-0.5"
              role="radiogroup"
              aria-label={t("view.settings.quickRowHeight")}
            >
              {TABLE_ROW_HEIGHTS.map(option => {
                const selected = tableOptions.rowHeight === option;
                return (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => onUpdateTableOptions({ rowHeight: option })}
                    className={cn(
                      "ease-tau-out h-6 cursor-pointer rounded-[5px] px-2 text-[11.5px] transition-colors duration-[160ms]",
                      selected
                        ? "bg-surface text-ink-1 shadow-card font-medium"
                        : "text-ink-3 hover:text-ink-1"
                    )}
                  >
                    {t(`table.rowHeight.${option}` as const)}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  }
);

ViewSettingsPanel.displayName = "ViewSettingsPanel";

const SettingsRow = ({
  icon: Icon,
  label,
  summary,
  dots,
  active,
  onClick,
}: {
  icon: typeof Layers;
  label: string;
  summary: string;
  dots?: TableHighlightColor[];
  active: boolean;
  onClick: () => void;
}) => (
  <button
    type="button"
    onClick={onClick}
    className="hover:bg-hover ease-tau-out flex h-8 w-full cursor-pointer items-center gap-2 rounded-[8px] px-2 text-left transition-colors duration-[160ms]"
  >
    <Icon
      className={cn("size-[14px] shrink-0", active ? "text-accent-text" : "text-ink-3")}
      strokeWidth={1.75}
    />
    <span className="text-tau-sm text-ink-1 min-w-0 flex-1 truncate font-medium">{label}</span>
    {dots && dots.length > 0 && (
      <span className="flex shrink-0 items-center gap-1" aria-hidden="true">
        {dots.map((color, index) => (
          <span
            key={`${color}-${index}`}
            className={cn("size-1.5 rounded-full", HIGHLIGHT_BAR_CLASS[color])}
          />
        ))}
      </span>
    )}
    <span
      className={cn(
        "text-tau-micro max-w-[120px] shrink-0 truncate tabular-nums",
        active ? "text-accent-text" : "text-ink-3"
      )}
    >
      {summary}
    </span>
    <ChevronRight className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.8} />
  </button>
);

export default ViewSettingsPanel;
