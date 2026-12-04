import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownUp,
  Filter,
  MoreHorizontal,
  Plus,
  Search,
  SlidersHorizontal,
  Table2,
  X,
} from "lucide-react";
import { useMemoizedFn } from "ahooks";
import { useDrag, useDrop } from "react-dnd";
import { cn, Menu, Popover, Tooltip } from "@tau/ui";
import { EditText, EditTextHandle } from "@tau/ui";
import { DatabaseView, type DatabaseToolbarOptions, type TableViewOptions } from "./types";
import { useDatabaseStore } from "./hooks";
import SortPanel from "./SortPanel";
import PluginManager from "./PluginManager";
import FilterPanel from "./FilterPanel";
import { countHiddenViewColumns } from "./FieldsPanel";
import ViewSettingsPanel, { type ViewSettingsSection } from "./ViewSettingsPanel";
import ActiveRulesBar from "./ActiveRulesBar";
import { countFilterConditions } from "./core/filterTree";
import { readTableViewOptions } from "./core/tableHighlight";
import { getViewOptions } from "./core/viewOptions";
import ViewTypeSelectModal from "./ViewTypeSelectModal";
import ViewEditPanel from "./ViewEditPanel";
import { DatabaseViewType } from "./types";
import { builtInViewRegistry } from "./views/builtInViewRegistry";
import type { ViewRegistry } from "./views/ViewRegistry";
import { useDatabaseI18n } from "./i18n";

interface DragItem {
  type: "view-tab";
  id: number;
}

interface ViewTabsProps {
  pluginManager: PluginManager;
  /** 运行时视图注册表；缺省为仅含内置四视图的注册表 */
  viewRegistry?: ViewRegistry;
  onCreateView?: (type: DatabaseViewType, name: string, columnId?: string) => void;
  onDeleteView?: (viewId: number) => Promise<void>;
  onActiveViewIdChange?: (viewId: number) => Promise<void>;
  onRenameView?: (viewId: number, name: string) => Promise<void>;
  onUpdateView?: (
    viewId: number,
    updates: {
      name?: string;
      type?: DatabaseViewType;
      viewOptions?: unknown;
    }
  ) => Promise<void>;
  onReorderViews?: (orderedIds: number[]) => Promise<void> | void;
  theme: "light" | "dark";
  /** 铺在页面纸上：左右内距对齐纸内其它行（px-8） */
  bare?: boolean;
  readonly?: boolean;
  allowViewEditing?: boolean;
  allowAddColumn?: boolean;
  toolbar?: DatabaseToolbarOptions;
  /** 工具栏最右的「⋯」：导入、导出与复制视图 */
  dataMenu?: React.ReactNode;
}

interface ViewTabItemProps {
  canEditView: boolean;
  view: DatabaseView;
  index: number;
  isActive: boolean;
  isEditing: boolean;
  allowDelete: boolean;
  columns: { id: string; title: string; type: string }[];
  pluginManager: PluginManager;
  viewRegistry: ViewRegistry;
  getOrderedIds: () => number[];
  onActivate: (viewId: number) => void;
  onStartEdit: (viewId: number, currentName: string) => void;
  onDelete?: (viewId: number) => void;
  onCommit: (viewId: number, value: string, fallback: string) => void;
  onReorder?: (orderedIds: number[]) => void;
  onUpdateView?: (
    viewId: number,
    name: string,
    type: DatabaseViewType,
    viewOptions?: unknown
  ) => Promise<void>;
}

const ViewTabItem: React.FC<ViewTabItemProps> = memo(
  ({
    view,
    index,
    isActive,
    isEditing,
    canEditView,
    allowDelete,
    columns,
    pluginManager,
    viewRegistry,
    getOrderedIds,
    onActivate,
    onStartEdit,
    onDelete,
    onCommit,
    onReorder,
    onUpdateView,
  }) => {
    const editRef = useRef<EditTextHandle | null>(null);
    const [showEditPopover, setShowEditPopover] = useState(false);
    const moreButtonRef = useRef<HTMLButtonElement>(null);
    const { t } = useDatabaseI18n();
    const ViewIcon = viewRegistry.get(view.type)?.icon ?? Table2;

    useEffect(() => {
      if (isEditing) {
        editRef.current?.setContentEditable(true);
        editRef.current?.focusEnd();
      } else {
        editRef.current?.setContentEditable(false);
        editRef.current?.setValue(view.name);
      }
    }, [isEditing, view.name]);

    const [{ isDragging }, drag] = useDrag(
      () => ({
        type: "view-tab",
        item: { type: "view-tab", id: view.id },
        collect: monitor => ({
          isDragging: monitor.isDragging(),
        }),
      }),
      [view.id]
    );

    const [, drop] = useDrop<DragItem>(
      () => ({
        accept: "view-tab",
        hover: item => {
          if (!onReorder || item.id === view.id) return;
          const currentOrder = getOrderedIds();
          const dragIndex = currentOrder.indexOf(item.id);
          if (dragIndex === -1 || dragIndex === index) return;
          const nextIds = [...currentOrder];
          nextIds.splice(dragIndex, 1);
          nextIds.splice(index, 0, item.id);
          onReorder(nextIds);
        },
      }),
      [getOrderedIds, onReorder, view.id, index]
    );

    const setContainerRef = (node: HTMLDivElement | null) => {
      if (!node) return;
      drag(drop(node));
    };

    const commitChange = () => {
      const value = editRef.current?.getValue() ?? view.name;
      onCommit(view.id, value, view.name);
    };

    const handleEditClick = useMemoizedFn(() => {
      setShowEditPopover(true);
    });

    const handleUpdateView = useMemoizedFn(
      async (viewId: number, name: string, type: DatabaseViewType, viewOptions?: unknown) => {
        await onUpdateView?.(viewId, name, type, viewOptions);
        setShowEditPopover(false);
      }
    );

    return (
      <div
        ref={setContainerRef}
        style={{ opacity: isDragging ? 0.6 : 1 }}
        className={cn(
          "group/tab relative inline-flex h-full shrink-0 cursor-pointer items-center gap-1.5",
          "ease-tau-out transition-colors duration-[160ms]",
          isActive ? "text-ink-1 font-medium" : "text-ink-3 hover:text-ink-2"
        )}
        onClick={() => onActivate(view.id)}
        onDoubleClick={event => {
          event.stopPropagation();
          if (canEditView && !isEditing) {
            onStartEdit(view.id, view.name);
          }
        }}
      >
        <ViewIcon className="size-[14px] shrink-0 opacity-80" strokeWidth={1.75} />
        <EditText
          ref={editRef}
          key={`${view.id}-${view.name}`}
          defaultValue={view.name}
          contentEditable={isEditing}
          className={cn(
            "text-tau-body flex h-7 max-w-[140px] cursor-pointer items-center truncate px-0 outline-none",
            { "cursor-default select-none": !isEditing }
          )}
          onBlur={commitChange}
          onPressEnter={commitChange}
          isSlateEditor={true}
        />
        {canEditView && (
          <Menu
            trigger={
              <button
                ref={moreButtonRef}
                type="button"
                title={t("view.tabActions")}
                className={cn(
                  "text-ink-3 hover:bg-hover hover:text-ink-1 -mr-1 grid size-[22px] place-items-center rounded-[6px] opacity-0 transition-opacity",
                  "focus-visible:opacity-100 group-hover/tab:opacity-100 aria-expanded:opacity-100"
                )}
                onClick={e => e.stopPropagation()}
              >
                <MoreHorizontal className="size-4" strokeWidth={1.75} />
              </button>
            }
          >
            <Menu.Item onSelect={handleEditClick}>{t("common.edit")}</Menu.Item>
            {allowDelete && (
              <Menu.Item
                danger
                onSelect={() => {
                  onDelete?.(view.id);
                }}
              >
                {t("common.delete")}
              </Menu.Item>
            )}
          </Menu>
        )}
        <Popover
          anchor={moreButtonRef.current}
          open={canEditView && showEditPopover}
          onOpenChange={setShowEditPopover}
          placement="bottom-end"
          arrow={false}
          className="w-[380px] max-w-[calc(100vw-32px)] min-w-0"
        >
          <ViewEditPanel
            view={view}
            columns={columns}
            pluginManager={pluginManager}
            viewRegistry={viewRegistry}
            onConfirm={handleUpdateView}
            onClose={() => setShowEditPopover(false)}
          />
        </Popover>
        {/* 选中指示线压在卡片头部分隔线上（bottom -1px），把头部与内容缝成一块 */}
        {isActive && (
          <span className="bg-ink-1 pointer-events-none absolute inset-x-0 -bottom-px h-0.5 rounded-full" />
        )}
      </div>
    );
  }
);

ViewTabItem.displayName = "ViewTabItem";

/** 工具栏按钮：图标 + 文字 + 激活计数/状态点；窄容器自动收起文字保留图标与计数 */
const ToolbarPill = ({
  active,
  count,
  dot = false,
  label,
  icon: Icon,
  onClick,
  buttonRef,
  className,
}: {
  active: boolean;
  count?: number;
  dot?: boolean;
  label: string;
  icon: typeof Filter;
  onClick: () => void;
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  className?: string;
}) => (
  <Tooltip content={label}>
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "ease-tau-out relative flex h-7 shrink-0 items-center gap-1.5 rounded-[8px] px-2 whitespace-nowrap transition-[background-color,color] duration-[160ms] @min-[560px]/db-toolbar:px-2.5",
        active
          ? "bg-accent-soft text-accent-text"
          : "text-ink-3 hover:bg-hover hover:text-ink-1 active:bg-press",
        className
      )}
    >
      <Icon className="size-[13px] shrink-0" strokeWidth={1.75} />
      <span className="text-tau-meta hidden @min-[560px]/db-toolbar:inline">{label}</span>
      {active && count ? (
        <span className="text-[10.5px] font-bold tabular-nums">{count}</span>
      ) : null}
      {active && dot && !count ? (
        <span className="bg-accent size-1.5 shrink-0 rounded-full" aria-hidden="true" />
      ) : null}
    </button>
  </Tooltip>
);

/** 搜索：默认只有一个图标钮，点击展开输入框；清空 + 失焦收回，有关键词时保持展开 */
const CollapsibleSearch = ({
  value,
  onChange,
}: {
  value: string;
  onChange: (text: string) => void;
}) => {
  const [expanded, setExpanded] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const { t } = useDatabaseI18n();

  // 关键词被外部清空（如切换视图）时收起；输入中清空（焦点仍在）保持展开
  useEffect(() => {
    if (value === "" && document.activeElement !== inputRef.current) setExpanded(false);
  }, [value]);

  if (!expanded) {
    return (
      <Tooltip content={t("view.searchLabel")}>
        <button
          type="button"
          aria-label={t("view.searchLabel")}
          onClick={() => {
            setExpanded(true);
            requestAnimationFrame(() => inputRef.current?.focus());
          }}
          className="text-ink-3 hover:bg-hover hover:text-ink-1 ease-tau-out grid size-7 cursor-pointer place-items-center rounded-[8px] transition-colors duration-[160ms]"
        >
          <Search className="size-[15px]" strokeWidth={1.75} />
        </button>
      </Tooltip>
    );
  }

  return (
    <div className="border-line-1 bg-page flex h-7 w-52 items-center gap-1.5 rounded-full border px-2.5">
      <Search className="text-ink-3 size-[15px] shrink-0" strokeWidth={1.75} />
      <input
        ref={inputRef}
        value={value}
        placeholder={t("view.searchPlaceholder")}
        onChange={e => onChange(e.target.value)}
        onBlur={() => {
          if (value === "") setExpanded(false);
        }}
        onKeyDown={e => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing) {
            if (value !== "") onChange("");
            else setExpanded(false);
            e.stopPropagation();
          }
        }}
        className="text-ink-1 placeholder:text-ink-3 min-w-0 flex-1 bg-transparent text-[12.5px] outline-none"
      />
      {value !== "" && (
        <button
          type="button"
          aria-label={t("view.searchClear")}
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
          className="text-ink-3 hover:bg-hover hover:text-ink-1 grid size-[20px] shrink-0 cursor-pointer place-items-center rounded-[6px]"
        >
          <X className="size-3" strokeWidth={2.2} />
        </button>
      )}
    </div>
  );
};

const ViewTabs: React.FC<ViewTabsProps> = memo(
  ({
    pluginManager,
    viewRegistry = builtInViewRegistry,
    onCreateView,
    onDeleteView,
    onActiveViewIdChange,
    onRenameView,
    onUpdateView,
    onReorderViews,
    theme,
    bare = false,
    readonly = false,
    allowViewEditing = false,
    allowAddColumn = true,
    toolbar,
    dataMenu,
  }) => {
    const { t } = useDatabaseI18n();
    const {
      activeViewId,
      views,
      viewConfig,
      setGroupBy,
      columns,
      visibleColumnCount,
      related,
      setSorts,
      setFilters,
      setViewOptions,
      setActiveViewId,
      toggleColumnHidden,
      setHiddenColumnIds,
      reorderColumn,
      requestColumnAction,
      searchKeyword,
      setQuery,
    } = useDatabaseStore(state => ({
      activeViewId: state.activeViewId,
      views: state.views,
      viewConfig: state.viewConfig,
      setGroupBy: state.setGroupBy,
      columns: state.columns,
      visibleColumnCount: state.projection.columnIds.length,
      related: state.related,
      setSorts: state.setSorts,
      setFilters: state.setFilters,
      setViewOptions: state.setViewOptions,
      setActiveViewId: state.setActiveViewId,
      toggleColumnHidden: state.toggleColumnHidden,
      setHiddenColumnIds: state.setHiddenColumnIds,
      reorderColumn: state.reorderColumn,
      requestColumnAction: state.requestColumnAction,
      searchKeyword: state.query.text,
      setQuery: state.setQuery,
    }));
    type ActivePanel =
      | null
      | { kind: "filter" }
      | { kind: "sort" }
      | { kind: "settings"; section: ViewSettingsSection };

    const [activePanel, setActivePanel] = useState<ActivePanel>(null);
    const [showViewTypeSelect, setShowViewTypeSelect] = useState(false);

    // 切换视图时清空搜索词并收起已打开的配置面板（不跨视图保留）
    const previousViewIdRef = useRef(activeViewId);
    useEffect(() => {
      if (previousViewIdRef.current !== activeViewId) {
        previousViewIdRef.current = activeViewId;
        if (searchKeyword !== "") setQuery({ text: "" });
        setActivePanel(null);
      }
    }, [activeViewId, searchKeyword, setQuery]);

    const filterButtonRef = useRef<HTMLButtonElement>(null);
    const sortButtonRef = useRef<HTMLButtonElement>(null);
    const settingsButtonRef = useRef<HTMLButtonElement>(null);
    const [panelAnchor, setPanelAnchor] = useState<HTMLElement | null>(null);

    const openPanel = useMemoizedFn((anchor: HTMLElement | null, next: ActivePanel) => {
      setPanelAnchor(anchor);
      setActivePanel(next);
    });

    const closePanel = useMemoizedFn(() => {
      setActivePanel(null);
    });

    const activeView = views.find(view => view.id === activeViewId);
    const isTableView = !activeView || activeView.type === "table";
    const canGroup = viewRegistry.get(activeView?.type ?? "table")?.grouping === undefined;
    const canEditView = !readonly || allowViewEditing;
    const showFieldsTool = isTableView && canEditView && columns.length > 0;
    const showTableTools = isTableView && canEditView && columns.length > 0;
    const showViewSettings =
      canEditView &&
      (canGroup || showFieldsTool || showTableTools || Boolean(activeView && onUpdateView));

    const totalCandidateColumnCount = useMemo(
      () => columns.filter(col => !col.hidden).length,
      [columns]
    );
    const hiddenColumnCount = useMemo(
      () => (showFieldsTool ? countHiddenViewColumns(columns, viewConfig.hiddenColumnIds) : 0),
      [showFieldsTool, columns, viewConfig.hiddenColumnIds]
    );
    const tableOptions = useMemo(() => readTableViewOptions(viewConfig), [viewConfig]);
    const frozenColumnCount = Math.min(tableOptions.frozenColumnCount, visibleColumnCount);
    const layoutActive =
      showTableTools && (tableOptions.rowHeight !== "compact" || frozenColumnCount > 0);
    const activeHighlightColors = useMemo(
      () =>
        showTableTools
          ? tableOptions.highlightRules.filter(rule => rule.enabled).map(rule => rule.color)
          : [],
      [showTableTools, tableOptions.highlightRules]
    );
    const viewSettingsActive =
      (canGroup && Boolean(viewConfig.groupBy)) ||
      hiddenColumnCount > 0 ||
      layoutActive ||
      activeHighlightColors.length > 0;

    const updateTableOptions = useMemoizedFn((patch: Partial<TableViewOptions>) => {
      const existing = getViewOptions<TableViewOptions>(viewConfig, "table") ?? {};
      setViewOptions("table", { ...existing, ...patch });
    });

    const disableAllHighlights = useMemoizedFn(() => {
      if (!tableOptions.highlightRules.some(rule => rule.enabled)) return;
      updateTableOptions({
        highlightRules: tableOptions.highlightRules.map(rule => ({ ...rule, enabled: false })),
      });
    });

    const resetLayout = useMemoizedFn(() => {
      updateTableOptions({ rowHeight: "compact", frozenColumnCount: 0 });
    });

    const filterCount = useMemo(
      () => countFilterConditions(viewConfig.filters),
      [viewConfig.filters]
    );
    const sortCount = viewConfig.sorts?.length ?? 0;

    const handleResetAllRules = useMemoizedFn(() => {
      if (filterCount > 0) setFilters(null);
      if (sortCount > 0) setSorts([]);
      if (canGroup && viewConfig.groupBy) setGroupBy(null);
      if (showFieldsTool && hiddenColumnCount > 0) setHiddenColumnIds([]);
      if (showTableTools && (layoutActive || activeHighlightColors.length > 0)) {
        updateTableOptions({
          ...(layoutActive ? { rowHeight: "compact", frozenColumnCount: 0 } : {}),
          ...(activeHighlightColors.length > 0
            ? {
                highlightRules: tableOptions.highlightRules.map(rule => ({
                  ...rule,
                  enabled: false,
                })),
              }
            : {}),
        });
      }
      setActivePanel(null);
    });

    const orderedIds = useMemo(() => views.map(view => view.id), [views]);
    const orderedIdsRef = useRef<number[]>(orderedIds);
    const previousOrderRef = useRef(JSON.stringify(orderedIds));

    useEffect(() => {
      orderedIdsRef.current = orderedIds;
      previousOrderRef.current = JSON.stringify(orderedIds);
    }, [orderedIds]);

    const [editingId, setEditingId] = useState<number | null>(null);

    const stopEditing = useMemoizedFn(() => {
      setEditingId(null);
    });

    const handleActivate = useMemoizedFn((viewId: number) => {
      setActiveViewId(viewId);
      onActiveViewIdChange?.(viewId);
    });

    const handleDelete = useMemoizedFn((viewId: number) => {
      if (!canEditView || !onDeleteView) return;
      if (editingId === viewId) {
        stopEditing();
      }
      onDeleteView(viewId);
    });

    const handleStartEdit = useMemoizedFn((viewId: number) => {
      setEditingId(viewId);
    });

    const handleCommit = useMemoizedFn(async (viewId: number, value: string, fallback: string) => {
      if (!canEditView || editingId !== viewId) return;
      const trimmed = value.trim();
      if (!trimmed) {
        stopEditing();
        return;
      }
      if (!onRenameView) {
        stopEditing();
        return;
      }
      if (trimmed === fallback) {
        stopEditing();
        return;
      }
      try {
        await onRenameView(viewId, trimmed);
        stopEditing();
      } catch (error) {
        console.error("重命名视图失败:", error);
      }
    });

    const handleReorder = useMemoizedFn((nextOrderedIds: number[]) => {
      if (!canEditView || !onReorderViews) return;
      const serialized = JSON.stringify(nextOrderedIds);
      if (serialized === previousOrderRef.current) return;
      previousOrderRef.current = serialized;
      orderedIdsRef.current = nextOrderedIds;
      onReorderViews(nextOrderedIds);
    });

    const handleCreateView = useMemoizedFn(
      (type: DatabaseViewType, name: string, columnId?: string) => {
        if (!canEditView) return;
        onCreateView?.(type, name, columnId);
        setShowViewTypeSelect(false);
      }
    );

    const handleUpdateView = useMemoizedFn(
      async (viewId: number, name: string, type: DatabaseViewType, viewOptions?: unknown) => {
        if (!canEditView || !onUpdateView) return;
        await onUpdateView(viewId, {
          name,
          type,
          viewOptions,
        });
      }
    );

    const paddingClassName = toolbar?.flush ? "px-0" : bare ? "pl-8 pr-7" : "pl-4 pr-3";
    const showFilter = activePanel?.kind === "filter";
    const showSorting = activePanel?.kind === "sort";
    const settingsSection = activePanel?.kind === "settings" ? activePanel.section : null;

    return (
      <div className="@container/db-toolbar flex flex-col">
        <div
          className={cn(
            "border-line-1 flex h-[46px] items-center gap-2 border-b",
            paddingClassName
          )}
        >
          {toolbar?.lead}
          <div className="flex h-full min-w-0 items-center gap-5 overflow-x-auto overflow-y-hidden">
            {views.map((view, index) => (
              <ViewTabItem
                key={view.id}
                view={view}
                index={index}
                isActive={view.id === activeViewId}
                canEditView={canEditView}
                isEditing={canEditView && editingId === view.id}
                allowDelete={views.length > 1}
                columns={columns}
                pluginManager={pluginManager}
                viewRegistry={viewRegistry}
                getOrderedIds={() => orderedIdsRef.current}
                onActivate={handleActivate}
                onStartEdit={handleStartEdit}
                onDelete={onDeleteView ? handleDelete : undefined}
                onCommit={handleCommit}
                onReorder={onReorderViews ? handleReorder : undefined}
                onUpdateView={handleUpdateView}
              />
            ))}
            {canEditView && (
              <Tooltip content={t("view.newView")}>
                <button
                  type="button"
                  className="text-ink-3 hover:bg-hover hover:text-ink-1 ease-tau-out -ml-2 grid size-6 shrink-0 place-items-center rounded-[6px] transition-colors duration-[160ms]"
                  onClick={() => setShowViewTypeSelect(true)}
                >
                  <Plus className="size-4" strokeWidth={1.75} />
                </button>
              </Tooltip>
            )}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            {toolbar?.extra}
            <CollapsibleSearch value={searchKeyword} onChange={text => setQuery({ text })} />
            {canEditView && (
              <>
                <ToolbarPill
                  active={filterCount > 0}
                  count={filterCount}
                  label={t("view.filter")}
                  icon={Filter}
                  buttonRef={filterButtonRef}
                  onClick={() =>
                    showFilter
                      ? closePanel()
                      : openPanel(filterButtonRef.current, { kind: "filter" })
                  }
                />
                <Popover
                  anchor={panelAnchor}
                  open={showFilter}
                  onOpenChange={open => {
                    if (!open) closePanel();
                  }}
                  placement="bottom-end"
                  arrow={false}
                  className="max-w-[472px]"
                >
                  <FilterPanel
                    columns={columns}
                    related={related}
                    filters={viewConfig.filters ?? null}
                    pluginManager={pluginManager}
                    onChange={nextFilters => setFilters(nextFilters)}
                    onClose={closePanel}
                    theme={theme}
                  />
                </Popover>
                <ToolbarPill
                  active={sortCount > 0}
                  count={sortCount}
                  label={t("view.sort")}
                  icon={ArrowDownUp}
                  buttonRef={sortButtonRef}
                  onClick={() =>
                    showSorting ? closePanel() : openPanel(sortButtonRef.current, { kind: "sort" })
                  }
                />
                <Popover
                  anchor={panelAnchor}
                  open={showSorting}
                  onOpenChange={open => {
                    if (!open) closePanel();
                  }}
                  placement="bottom-end"
                  arrow={false}
                >
                  <SortPanel
                    pluginManager={pluginManager}
                    columns={columns}
                    sorts={viewConfig.sorts ?? []}
                    onChange={nextSorts => setSorts(nextSorts)}
                    onClose={closePanel}
                  />
                </Popover>
                {showViewSettings && (
                  <>
                    <span className="bg-line-1 mx-0.5 h-3.5 w-px shrink-0" aria-hidden="true" />
                    <ToolbarPill
                      active={viewSettingsActive}
                      dot
                      label={t("view.settings.trigger")}
                      icon={SlidersHorizontal}
                      buttonRef={settingsButtonRef}
                      onClick={() =>
                        settingsSection !== null
                          ? closePanel()
                          : openPanel(settingsButtonRef.current, {
                              kind: "settings",
                              section: "home",
                            })
                      }
                    />
                    <Popover
                      anchor={panelAnchor}
                      open={settingsSection !== null}
                      onOpenChange={open => {
                        if (!open) closePanel();
                      }}
                      placement="bottom-end"
                      arrow={false}
                      className={
                        settingsSection === "highlight"
                          ? "max-w-[min(544px,calc(100vw-32px))]"
                          : "max-w-[calc(100vw-32px)]"
                      }
                    >
                      {settingsSection !== null && (
                        <ViewSettingsPanel
                          section={settingsSection}
                          onSectionChange={section => setActivePanel({ kind: "settings", section })}
                          onClose={closePanel}
                          activeView={activeView}
                          viewRegistry={viewRegistry}
                          columns={columns}
                          viewConfig={viewConfig}
                          pluginManager={pluginManager}
                          related={related}
                          theme={theme}
                          readonly={readonly}
                          allowAddColumn={allowAddColumn}
                          canGroup={canGroup}
                          showFieldsTool={showFieldsTool}
                          showTableTools={showTableTools}
                          hiddenColumnCount={hiddenColumnCount}
                          totalCandidateColumnCount={totalCandidateColumnCount}
                          visibleColumnCount={visibleColumnCount}
                          tableOptions={tableOptions}
                          frozenColumnCount={frozenColumnCount}
                          activeHighlightColors={activeHighlightColors}
                          onSetGroupBy={setGroupBy}
                          onToggleColumnHidden={toggleColumnHidden}
                          onSetHiddenColumnIds={setHiddenColumnIds}
                          onReorderColumn={reorderColumn}
                          onEditColumn={
                            readonly
                              ? undefined
                              : columnId => {
                                  closePanel();
                                  requestColumnAction({ kind: "edit", columnId });
                                }
                          }
                          onAddColumn={
                            !readonly && allowAddColumn
                              ? () => {
                                  closePanel();
                                  requestColumnAction({ kind: "create" });
                                }
                              : undefined
                          }
                          onUpdateTableOptions={updateTableOptions}
                          onUpdateView={onUpdateView ? handleUpdateView : undefined}
                        />
                      )}
                    </Popover>
                  </>
                )}
              </>
            )}
            {dataMenu}
          </div>
          <ViewTypeSelectModal
            open={canEditView && showViewTypeSelect}
            onCancel={() => setShowViewTypeSelect(false)}
            onConfirm={handleCreateView}
            columns={columns}
            pluginManager={pluginManager}
            viewRegistry={viewRegistry}
            theme={theme}
          />
        </div>
        <ActiveRulesBar
          columns={columns}
          viewConfig={viewConfig}
          pluginManager={pluginManager}
          canEditView={canEditView}
          canGroup={canGroup}
          showFieldsTool={showFieldsTool}
          showTableTools={showTableTools}
          filterCount={filterCount}
          sortCount={sortCount}
          hiddenColumnCount={hiddenColumnCount}
          tableOptions={tableOptions}
          frozenColumnCount={frozenColumnCount}
          activeHighlightColors={activeHighlightColors}
          paddingClassName={paddingClassName}
          onOpenFilter={anchor => openPanel(anchor, { kind: "filter" })}
          onOpenSort={anchor => openPanel(anchor, { kind: "sort" })}
          onOpenSettings={(section, anchor) => openPanel(anchor, { kind: "settings", section })}
          onClearFilters={() => setFilters(null)}
          onClearSorts={() => setSorts([])}
          onClearGroupBy={() => setGroupBy(null)}
          onClearHiddenColumns={() => setHiddenColumnIds([])}
          onResetLayout={resetLayout}
          onDisableHighlights={disableAllHighlights}
          onResetAll={handleResetAllRules}
        />
      </div>
    );
  }
);

ViewTabs.displayName = "ViewTabs";

export default ViewTabs;
