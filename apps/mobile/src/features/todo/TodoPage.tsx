import { useTodoI18n, todoTranslator } from "./i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckSquare,
  ChevronDown,
  Clock,
  Eye,
  FileText,
  Folder,
  FolderPlus,
  GitBranch,
  Hash,
  ListFilter,
  ListTodo,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { getNavigator } from "../../router";
import { PageHeader, PageHeaderButton, PageHeaderTextButton } from "../../components/PageHeader";
import { PageHeaderSearch } from "../../components/PageHeaderSearch";
import * as tauri from "../../services/tauri";
import { activeDatabase, databaseReplacementState } from "../../services/database-runtime";
import { toast } from "../../components/toast";
import type {
  MoveAndReorderTodoItemPayload,
  TodoGroup,
  TodoBatchUpdatePayload,
  TodoItem,
  TodoItemType,
  TodoPriority,
  TodoRecurrenceDay,
} from "../../types";
import { SELECTABLE_TODO_TYPES, TODO_PRIORITIES } from "../../types";
import { useEdgeFade } from "../../hooks/useScrollState";
import { isItemCompletedToday, toggleTodoComplete } from "./toggleComplete";
import { getTodoItemsCacheKey, type TodoFilterState, useTodoStore } from "./store/useTodoStore";
import {
  useTodayRecurringCompletions,
  useTodoGroupStats,
  useTodoGroups,
  useTodoItemsByCacheKey,
  useTodoSystemGroups,
} from "./queries";
import { TodoItemTree } from "./components/TodoItemTree";
import { PRIORITY_TONE, PriorityIcon, normalizeTagList } from "./components/TodoPriorityBadge";
import { TagPickerSheet } from "./components/TagPickerSheet";
import { BottomSheet } from "../../components/BottomSheet";
import { DateTimePickerSheet } from "../../components/DateTimePickerSheet";
import { MobileConfirmDialog } from "../../components/MobileConfirmDialog";
import { clampText } from "../../utils/richTextText";
import { ActionSheet } from "../../components/ActionSheet";
import type { ActionSheetItem } from "../../components/ActionSheet";

type TodoPageProps = {
  onBack: () => void;
  onOpenDetail: (todoId: number, groupId?: number) => void;
  onError: (error: unknown, fallback: string) => void;
  databaseName?: string | null;
  isVisible?: boolean;
  /** 从 FAB「新任务」进入时自动弹出创建面板 */
  autoOpenCreate?: boolean;
};

const TYPE_LABELS: Record<TodoItemType, string> = {
  get normal() {
    return todoTranslator.t("type.short.normal");
  },
  get deadline() {
    return todoTranslator.t("type.short.deadline");
  },
  get planned() {
    return todoTranslator.t("type.short.planned");
  },
  get recurring() {
    return todoTranslator.t("type.short.recurring");
  },
};

// 系统分组展示名：systemType → 业务语义（后端 title 仅作兜底）
const SYSTEM_GROUP_LABELS: Record<Exclude<TodoGroup["systemType"], null>, string> = {
  get all() {
    return todoTranslator.t("group.system.all");
  },
  get inbox() {
    return todoTranslator.t("group.system.inbox");
  },
  get normal() {
    return todoTranslator.t("type.full.normal");
  },
  get deadline() {
    return todoTranslator.t("type.full.deadline");
  },
  get recurring() {
    return todoTranslator.t("type.full.recurring");
  },
};

const SYSTEM_GROUP_ORDER: Exclude<TodoGroup["systemType"], null>[] = [
  "all",
  "inbox",
  "normal",
  "deadline",
  "recurring",
];

function applyFilters(
  items: TodoItem[],
  filters: TodoFilterState,
  todayCompletions?: Record<number, TodoRecurrenceDay | null>
) {
  const now = Date.now();
  const keyword = (filters.keyword ?? "").trim().toLowerCase();
  const selectedPriorities = filters.priorities ?? [];
  const selectedTags = filters.tags ?? [];
  return items.filter(item => {
    const done = isItemCompletedToday(item, todayCompletions);
    if (filters.completed != null && done !== filters.completed) {
      return false;
    }
    if (
      filters.overdue &&
      (done || item.type === "recurring" || item.dueAt == null || item.dueAt >= now)
    ) {
      return false;
    }
    if (filters.type && filters.type !== "all" && item.type !== filters.type) {
      return false;
    }
    if (selectedPriorities.length > 0 && !selectedPriorities.includes(item.priority ?? "none")) {
      return false;
    }
    if (selectedTags.length > 0) {
      const itemTags = item.tags ?? [];
      if (!selectedTags.every(tag => itemTags.includes(tag))) {
        return false;
      }
    }
    if (keyword) {
      const matchTitle = item.title.toLowerCase().includes(keyword);
      const matchTag = (item.tags ?? []).some(tag => tag.toLowerCase().includes(keyword));
      if (!matchTitle && !matchTag) {
        return false;
      }
    }
    return true;
  });
}

export function TodoPage({
  onBack,
  onOpenDetail,
  onError,
  databaseName,
  isVisible = true,
  autoOpenCreate = false,
}: TodoPageProps) {
  const { t: translate, locale } = useTodoI18n();
  const store = useTodoStore();
  const [newTitle, setNewTitle] = useState("");
  const [newType, setNewType] = useState<TodoItemType>("normal");
  const [newPriority, setNewPriority] = useState<TodoPriority>("none");
  const [newTags, setNewTags] = useState<string[]>([]);
  const [newDueAt, setNewDueAt] = useState<number | null>(null);
  const [newGroupId, setNewGroupId] = useState<number | null>(null);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [createItemSheetOpen, setCreateItemSheetOpen] = useState(false);
  const createItemInputRef = useRef<HTMLInputElement>(null);

  // Group sheet
  const [groupSheetOpen, setGroupSheetOpen] = useState(false);
  const [newGroupTitle, setNewGroupTitle] = useState("");
  const groupInputRef = useRef<HTMLInputElement>(null);

  // Pickers inside create item sheet
  const [typeSheetOpen, setTypeSheetOpen] = useState(false);
  const [createGroupSheetOpen, setCreateGroupSheetOpen] = useState(false);
  const [createPrioSheetOpen, setCreatePrioSheetOpen] = useState(false);
  const [createDueSheetOpen, setCreateDueSheetOpen] = useState(false);
  const [createTagsSheetOpen, setCreateTagsSheetOpen] = useState(false);

  // Item ActionSheet
  const [actionItem, setActionItem] = useState<TodoItem | null>(null);
  const [actionSheetOpen, setActionSheetOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TodoItem | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  // Sub-task / insert BottomSheet
  const [subSheetOpen, setSubSheetOpen] = useState(false);
  const [subSheetTitle, setSubSheetTitle] = useState("");
  const [subSheetMode, setSubSheetMode] = useState<"child" | "above" | "below">("child");
  const subInputRef = useRef<HTMLInputElement>(null);

  // Search bar
  const [searchBarOpen, setSearchBarOpen] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const listScrollRef = useRef<HTMLDivElement>(null);
  useEdgeFade(listScrollRef);

  // A2 工具行：分组选择 / 筛选 Sheet
  const [groupPickerOpen, setGroupPickerOpen] = useState(false);
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);

  const groupsQuery = useTodoGroups();
  const systemGroupsQuery = useTodoSystemGroups();
  const statsQuery = useTodoGroupStats();
  const groups = groupsQuery.data ?? [];
  const systemGroups = systemGroupsQuery.data ?? [];
  const allGroups = useMemo(
    () => [...new Map([...systemGroups, ...groups].map(g => [g.id, g])).values()],
    [systemGroups, groups]
  );
  const customGroups = groups;
  const activeItemsKey = getTodoItemsCacheKey(store.activeGroupId, systemGroups);
  const itemsQuery = useTodoItemsByCacheKey(activeItemsKey, systemGroups);
  // data 未就绪时保持稳定空数组引用，避免下游 memo（TodoItemTree 的树扁平化）反复重算
  const emptyItems = useMemo<TodoItem[]>(() => [], []);
  const activeItems = itemsQuery.data ?? emptyItems;
  const todayCompletionsQuery = useTodayRecurringCompletions(activeItems);
  const todayCompletions = todayCompletionsQuery.data;
  const allAvailableTags = useMemo(
    () => normalizeTagList(activeItems.flatMap(item => item.tags ?? [])),
    [activeItems]
  );
  const filteredItems = useMemo(
    () => applyFilters(activeItems, store.filters, todayCompletions),
    [activeItems, store.filters, todayCompletions]
  );
  const dragSortEnabled =
    !store.filters.keyword &&
    store.filters.completed === undefined &&
    store.filters.overdue === undefined &&
    (store.filters.type ?? "all") === "all" &&
    !(store.filters.priorities && store.filters.priorities.length > 0) &&
    !(store.filters.tags && store.filters.tags.length > 0);

  useEffect(() => {
    // 依赖必须是稳定的 action 引用（store.initialize）而非整个 store 对象——
    // zustand 每次 set() 都产生新的 store 引用，依赖整体会导致 initialize 无限重跑
    void store.initialize(databaseName);
  }, [databaseName, store.initialize]);

  useEffect(() => {
    if (groupSheetOpen) {
      setTimeout(() => groupInputRef.current?.focus(), 100);
    }
  }, [groupSheetOpen]);

  useEffect(() => {
    if (createItemSheetOpen) {
      setTimeout(() => createItemInputRef.current?.focus(), 100);
    }
  }, [createItemSheetOpen]);

  useEffect(() => {
    if (subSheetOpen) {
      setTimeout(() => subInputRef.current?.focus(), 100);
    }
  }, [subSheetOpen]);

  const handleCreateGroup = async () => {
    const title = newGroupTitle.trim();
    if (!title) return;
    setCreatingGroup(true);
    try {
      await store.createGroup({ title });
      await store.reloadAfterDatabaseChange(databaseName ?? null);
      setNewGroupTitle("");
      setGroupSheetOpen(false);
    } catch (error) {
      onError(error, todoTranslator.t("error.group"));
    } finally {
      setCreatingGroup(false);
    }
  };

  const queryClient = useQueryClient();
  const [docTasksView, setDocTasksView] = useState(false);
  const docTasksQuery = useQuery({
    queryKey: ["todo", "docTasks", databaseName],
    queryFn: () => tauri.docTasksList(),
    staleTime: 15_000,
  });
  const docTaskGroups = useMemo(() => {
    const map = new Map<
      number,
      {
        contentId: number;
        sourceKind: string;
        sourceTitle: string;
        items: tauri.MobileDocTaskItem[];
      }
    >();
    for (const item of docTasksQuery.data ?? []) {
      let group = map.get(item.contentId);
      if (!group) {
        group = {
          contentId: item.contentId,
          sourceKind: item.sourceKind,
          sourceTitle:
            item.sourceTitle ||
            translate(
              `notes.kind.${item.sourceKind as "card" | "article" | "document" | "diary"}`
            ) + ` #${item.sourceId}`,
          items: [],
        };
        map.set(item.contentId, group);
      }
      group.items.push(item);
    }
    return Array.from(map.values());
  }, [docTasksQuery.data, translate]);
  const openDocTaskCount = useMemo(
    () => (docTasksQuery.data ?? []).filter(i => !i.checked).length,
    [docTasksQuery.data]
  );

  const [overdueSheetOpen, setOverdueSheetOpen] = useState(false);

  const overdueItems = useMemo(() => {
    const nowMs = Date.now();
    return activeItems.filter(
      item =>
        !isItemCompletedToday(item, todayCompletions) &&
        item.type !== "recurring" &&
        item.dueAt != null &&
        item.dueAt < nowMs
    );
  }, [activeItems, todayCompletions]);

  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [batchSheet, setBatchSheet] = useState<
    "date" | "priority" | "tags" | "group" | "delete" | null
  >(null);
  const [batchTags, setBatchTags] = useState("");
  const [batchBusy, setBatchBusy] = useState(false);
  const batchPending = useRef(false);
  const selectionScope = useRef({});
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    selectionScope.current = {};
    setSelectedIds(new Set());
    setSelectionMode(false);
    setBatchSheet(null);
  }, [databaseName, store.activeGroupId, docTasksView]);
  const toggleSelection = (item: TodoItem) => {
    if (batchPending.current) return;
    setSelectedIds(previous => {
      const next = new Set(previous);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  };
  const exitSelection = () => {
    if (batchPending.current) return;
    setSelectionMode(false);
    setSelectedIds(new Set());
    setBatchSheet(null);
  };
  const runBatch = async (payload: TodoBatchUpdatePayload) => {
    if (batchPending.current) return false;
    batchPending.current = true;
    setBatchBusy(true);
    const view = selectionScope.current;
    const name = activeDatabase();
    const replacement = databaseReplacementState(name);
    const isCurrent = () =>
      mounted.current &&
      selectionScope.current === view &&
      activeDatabase() === name &&
      databaseReplacementState(name).version === replacement.version;
    try {
      const context = await tauri.todoBatchContext();
      if (!isCurrent()) return false;
      const result = await tauri.todoBatchUpdateItems(payload, context);
      if (!isCurrent()) return false;
      if (result.updatedIds.length === 0) throw new Error(translate("batch.noChanges"));
      await store.reloadAfterDatabaseChange(name);
      if (!isCurrent()) return false;
      setSelectedIds(new Set());
      setSelectionMode(false);
      setBatchSheet(null);
      toast({
        type: "success",
        text: translate("batch.updated", { count: result.updatedIds.length }),
        duration: 6000,
        action: result.undoSnapshot.length
          ? {
              label: translate("batch.undo"),
              onClick: () => {
                if (!isCurrent()) {
                  toast.info(translate("batch.contextExpired"));
                  return;
                }
                void tauri
                  .todoBatchUpdateItems(
                    { action: "restoreSnapshot", snapshot: result.undoSnapshot },
                    context
                  )
                  .then(async () => {
                    if (isCurrent()) await store.reloadAfterDatabaseChange(name);
                  })
                  .catch(error => {
                    if (isCurrent()) onError(error, translate("error.action"));
                  });
              },
            }
          : undefined,
      });
      return true;
    } catch (error) {
      if (isCurrent()) onError(error, translate("error.action"));
      return false;
    } finally {
      batchPending.current = false;
      if (mounted.current) setBatchBusy(false);
    }
  };
  const handleRescheduleOverdue = async (offsetDays: number) => {
    if (overdueItems.length === 0) return;
    const target = new Date();
    target.setHours(0, 0, 0, 0);
    target.setDate(target.getDate() + offsetDays);
    await runBatch({
      action: "reschedule",
      ids: overdueItems.map(i => i.id),
      dueAt: target.getTime(),
      preserveTime: true,
    });
  };

  const openCreateItemSheet = () => {
    const active = allGroups.find(group => group.id === store.activeGroupId);
    const defaultGroupId =
      active && (!active.isSystem || active.systemType === "inbox")
        ? active.id
        : (groups[0]?.id ?? null);
    setNewTitle("");
    setNewType("normal");
    setNewPriority("none");
    setNewTags([]);
    setNewDueAt(null);
    setNewGroupId(defaultGroupId);
    setCreateItemSheetOpen(true);
  };

  const handleCreateItem = async () => {
    const title = newTitle.trim();
    if (!title) return;
    const activeGroup = allGroups.find(group => group.id === store.activeGroupId);
    let targetGroupId =
      newGroupId ?? (activeGroup?.isSystem ? (groups[0]?.id ?? null) : store.activeGroupId);
    try {
      if (targetGroupId == null) {
        const createdGroup = await store.createGroup({
          title: translate("group.defaultName"),
        });
        targetGroupId = createdGroup.id;
      }
      const resolvedType: TodoItemType =
        newType === "normal" && newDueAt != null ? "deadline" : newType;
      const item = await store.createItem({
        groupId: targetGroupId,
        title,
        type: resolvedType,
        priority: newPriority,
        tags: newTags,
        dueAt: resolvedType === "recurring" ? null : newDueAt,
      });
      setNewTitle("");
      setCreateItemSheetOpen(false);
      onOpenDetail(item.id, item.groupId);
    } catch (error) {
      onError(error, todoTranslator.t("error.create"));
    }
  };

  const handleToggleComplete = async (item: TodoItem, isCompleted: boolean) => {
    await toggleTodoComplete(item, isCompleted, onError);
  };

  const handleOpenActions = (item: TodoItem) => {
    setActionItem(item);
    setActionSheetOpen(true);
  };

  const handleCreateRelative = async () => {
    if (!actionItem) return;
    const title = subSheetTitle.trim();
    if (!title) return;
    try {
      await store.createItemRelative({
        refId: actionItem.id,
        position: subSheetMode,
        title,
        type: actionItem.type,
      });
      setSubSheetTitle("");
      setSubSheetOpen(false);
    } catch (error) {
      onError(error, todoTranslator.t("error.action"));
    }
  };

  const handleDeleteItem = async (item: TodoItem) => {
    if (deleteLoading) return;
    setDeleteLoading(true);
    try {
      // 统一走级联删除：叶子节点等价普通删除，有子任务时避免产生孤儿节点
      await store.deleteItemCascade(item.id);
      setDeleteTarget(null);
    } catch (error) {
      onError(error, todoTranslator.t("error.delete"));
    } finally {
      setDeleteLoading(false);
    }
  };

  const handleMoveAndReorder = async (payload: MoveAndReorderTodoItemPayload) => {
    try {
      await store.moveAndReorder(payload);
    } catch (error) {
      onError(error, todoTranslator.t("error.reorder"));
      throw error;
    }
  };

  const actionSheetItems: ActionSheetItem[] = actionItem
    ? [
        {
          label: translate("action.details"),
          icon: <Eye size={18} />,
          tone: "sky",
          onClick: () => {
            onOpenDetail(actionItem.id, actionItem.groupId);
          },
        },
        {
          label: translate("action.child"),
          icon: <GitBranch size={18} />,
          tone: "sage",
          onClick: () => {
            setSubSheetMode("child");
            setSubSheetTitle("");
            setSubSheetOpen(true);
          },
        },
        {
          label: translate("action.above"),
          icon: <ArrowUp size={18} />,
          tone: "apricot",
          onClick: () => {
            setSubSheetMode("above");
            setSubSheetTitle("");
            setSubSheetOpen(true);
          },
        },
        {
          label: translate("action.below"),
          icon: <ArrowDown size={18} />,
          tone: "apricot",
          onClick: () => {
            setSubSheetMode("below");
            setSubSheetTitle("");
            setSubSheetOpen(true);
          },
        },
        {
          label: translate("action.delete"),
          danger: true,
          icon: <Trash2 size={18} />,
          onClick: () => {
            setDeleteTarget(actionItem);
          },
        },
      ]
    : [];

  // Plus ActionSheet
  const [plusSheetOpen, setPlusSheetOpen] = useState(false);

  // 全局 ＋ 入口：兼容首次挂载与 keepAlive 复用，直接拉起新建任务 Sheet
  useEffect(() => {
    if (store.pendingCreateRequest > 0) {
      store.clearCreateRequest();
      openCreateItemSheet();
    } else if (autoOpenCreate) {
      openCreateItemSheet();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.pendingCreateRequest]);

  const plusSheetItems: ActionSheetItem[] = [
    {
      label: translate("action.create"),
      icon: <ListTodo size={18} />,
      tone: "sage",
      onClick: () => {
        openCreateItemSheet();
      },
    },
    {
      label: translate("action.group"),
      icon: <FolderPlus size={18} />,
      tone: "butter",
      onClick: () => {
        setNewGroupTitle("");
        setGroupSheetOpen(true);
      },
    },
  ];

  // ── A2 工具行派生数据 ──
  const statsMap = statsQuery.data ?? {};
  const orderedSystemGroups = useMemo(() => {
    const order = new Map<string, number>(SYSTEM_GROUP_ORDER.map((type, index) => [type, index]));
    return [...systemGroups].sort(
      (a, b) => (order.get(a.systemType ?? "") ?? 999) - (order.get(b.systemType ?? "") ?? 999)
    );
  }, [systemGroups]);
  const activeGroup = allGroups.find(group => group.id === store.activeGroupId) ?? null;
  const activeGroupStats = activeGroup ? statsMap[activeGroup.id] : undefined;
  const selectedPriorities = store.filters.priorities ?? [];
  const selectedTags = store.filters.tags ?? [];
  const stateFilterCount =
    (store.filters.completed !== undefined || store.filters.overdue === true ? 1 : 0) +
    selectedPriorities.length +
    selectedTags.length;
  const stateFilterActive = stateFilterCount > 0;
  const scopeCountLabel =
    store.filters.keyword || stateFilterActive
      ? translate("count.results", {
          count: filteredItems.length,
          amount: filteredItems.length.toLocaleString(locale),
        })
      : translate("count.open", {
          count: activeGroupStats?.uncompleted ?? 0,
          amount: (activeGroupStats?.uncompleted ?? 0).toLocaleString(locale),
        });

  const renderGroupRow = (group: TodoGroup) => {
    const isActive = store.activeGroupId === group.id;
    const stats = statsMap[group.id];
    const parts = [
      translate("count.total", {
        count: stats?.total ?? 0,
        amount: (stats?.total ?? 0).toLocaleString(locale),
      }),
    ];
    if (stats && stats.uncompleted > 0)
      parts.push(
        translate("count.incomplete", { amount: stats.uncompleted.toLocaleString(locale) })
      );
    if (stats && stats.overdue > 0)
      parts.push(translate("count.overdue", { amount: stats.overdue.toLocaleString(locale) }));
    const label = group.systemType
      ? (SYSTEM_GROUP_LABELS[group.systemType] ?? group.title)
      : group.title;
    return (
      <button
        key={group.id}
        type="button"
        onClick={() => {
          store.setActiveGroup(group.id);
          setGroupPickerOpen(false);
        }}
        className="border-line-1 flex w-full items-center gap-2.5 border-b border-dashed py-3 text-left last:border-b-0"
      >
        <span
          className={`grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border-2 transition-colors ${
            isActive ? "border-accent bg-accent" : "border-line-1"
          }`}
        >
          {isActive ? <Check size={10} strokeWidth={3.5} className="text-ink-inverse" /> : null}
        </span>
        <span
          className={`truncate text-[13.5px] font-bold ${isActive ? "text-accent" : "text-ink-1"}`}
        >
          {label}
        </span>
        <span className="text-ink-3 ml-auto shrink-0 text-[11.5px] tabular-nums">
          {parts.join(" · ")}
        </span>
      </button>
    );
  };

  const filterOptions: Array<{
    id: string;
    label: string;
    active: boolean;
    onClick: () => void;
  }> = [
    {
      id: "all",
      label: translate("filter.all"),
      active: store.filters.completed === undefined && !store.filters.overdue,
      onClick: () => store.setFilters({ completed: undefined, overdue: undefined }),
    },
    {
      id: "open",
      label: translate("filter.open"),
      active: store.filters.completed === false && !store.filters.overdue,
      onClick: () => store.setFilters({ completed: false, overdue: undefined }),
    },
    {
      id: "overdue",
      label: translate("filter.overdue"),
      active: store.filters.overdue === true,
      onClick: () => store.setFilters({ overdue: true, completed: undefined }),
    },
    {
      id: "completed",
      label: translate("filter.completed"),
      active: store.filters.completed === true && !store.filters.overdue,
      onClick: () => store.setFilters({ completed: true, overdue: undefined }),
    },
  ];

  const togglePriorityFilter = (priority: TodoPriority) => {
    const next = selectedPriorities.includes(priority)
      ? selectedPriorities.filter(p => p !== priority)
      : [...selectedPriorities, priority];
    store.setFilters({ priorities: next.length ? next : undefined });
  };

  const toggleTagFilter = (tag: string) => {
    const next = selectedTags.includes(tag)
      ? selectedTags.filter(t => t !== tag)
      : [...selectedTags, tag];
    store.setFilters({ tags: next.length ? next : undefined });
  };

  return (
    <div className="mobile-kb-screen bg-page fixed inset-0 z-50 flex flex-col">
      {selectionMode ? (
        <PageHeader
          title={translate("batch.selected", { count: selectedIds.size })}
          leading={
            <PageHeaderTextButton tone="muted" disabled={batchBusy} onClick={exitSelection}>
              {translate("batch.cancel")}
            </PageHeaderTextButton>
          }
          actions={
            <PageHeaderTextButton
              disabled={batchBusy}
              onClick={() => setSelectedIds(new Set(filteredItems.map(i => i.id)))}
            >
              {translate("batch.selectAll")}
            </PageHeaderTextButton>
          }
        />
      ) : searchBarOpen ? (
        <PageHeader>
          <PageHeaderSearch
            value={searchInput}
            placeholder={translate("search.placeholder")}
            onChange={value => {
              setSearchInput(value);
              store.setFilters({ keyword: value.trim() || undefined });
            }}
            onCancel={() => {
              setSearchBarOpen(false);
              setSearchInput("");
              store.setFilters({ keyword: undefined });
            }}
          />
        </PageHeader>
      ) : (
        <PageHeader
          title={translate("title")}
          onBack={onBack}
          actions={
            <>
              {!docTasksView && (
                <PageHeaderButton
                  icon={<CheckSquare size={17} />}
                  aria-label={translate("batch.manage")}
                  onClick={() => setSelectionMode(true)}
                />
              )}
              <PageHeaderButton
                icon={<Search size={17} strokeWidth={2} />}
                aria-label={translate("search")}
                onClick={() => {
                  setSearchInput(store.filters.keyword ?? "");
                  setSearchBarOpen(true);
                }}
              />
              <PageHeaderButton
                icon={<Plus size={18} strokeWidth={2.6} />}
                variant="brand"
                aria-label={translate("new")}
                onClick={() => setPlusSheetOpen(true)}
              />
            </>
          }
        />
      )}

      {/* A2 工具行：分组入口 + 筛选入口 + 当前范围待办数。
          统计大卡/分组 Tabs/双行筛选卡全部收纳进两个 Sheet，列表高度最大化 */}
      <div className="flex items-center gap-2 px-4 pt-1 pb-2.5">
        <button
          type="button"
          onClick={() => {
            setDocTasksView(false);
            setGroupPickerOpen(true);
          }}
          className={`border-line-1 shadow-card flex min-w-0 shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 transition-transform active:scale-[0.97] ${
            !docTasksView ? "bg-surface text-ink-1" : "bg-page text-ink-2"
          }`}
        >
          <span className="text-ink-1 max-w-[7em] truncate text-[13px] font-extrabold">
            {activeGroup
              ? activeGroup.systemType
                ? (SYSTEM_GROUP_LABELS[activeGroup.systemType] ?? activeGroup.title)
                : activeGroup.title
              : translate("task")}
          </span>
          {activeGroupStats && activeGroupStats.uncompleted > 0 ? (
            <span className="bg-page text-ink-3 rounded-full px-1.5 py-0.5 text-[10px] leading-none font-bold tabular-nums">
              {activeGroupStats.uncompleted.toLocaleString(locale)}
            </span>
          ) : null}
          <ChevronDown size={14} className="text-ink-3 shrink-0" />
        </button>
        <button
          type="button"
          onClick={() => setDocTasksView(prev => !prev)}
          className={`border-line-1 flex shrink-0 items-center gap-1 rounded-full border px-3 py-2 text-[12.5px] font-extrabold transition-transform active:scale-[0.97] ${
            docTasksView ? "border-accent bg-accent text-ink-inverse" : "bg-surface text-ink-2"
          }`}
        >
          <FileText size={13} strokeWidth={2} />
          <span>{translate("docs.tab")}</span>
          {openDocTaskCount > 0 ? (
            <span className="text-[11px] opacity-80">{openDocTaskCount}</span>
          ) : null}
        </button>
        {!docTasksView ? (
          <button
            type="button"
            onClick={() => setFilterSheetOpen(true)}
            className="border-line-1 bg-surface text-ink-2 shadow-card relative flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-[12.5px] font-extrabold transition-transform active:scale-[0.97]"
          >
            <ListFilter size={14} />
            {translate("filter.title")}
            {stateFilterActive ? (
              <span className="border-page bg-accent absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2" />
            ) : null}
          </button>
        ) : null}
        <span className="text-ink-3 ml-auto min-w-0 shrink-0 text-[11.5px] font-bold tabular-nums">
          {scopeCountLabel}
        </span>
      </div>

      {/* 已选筛选条 */}
      {stateFilterActive ? (
        <div className="flex flex-wrap items-center gap-1.5 px-4 pb-2">
          {store.filters.overdue === true ? (
            <button
              type="button"
              onClick={() => store.setFilters({ overdue: undefined })}
              className="bg-accent-soft text-accent-text rounded-full px-2.5 py-1 text-[11px] font-bold"
            >
              {translate("filter.overdue")} ×
            </button>
          ) : store.filters.completed === false ? (
            <button
              type="button"
              onClick={() => store.setFilters({ completed: undefined })}
              className="bg-accent-soft text-accent-text rounded-full px-2.5 py-1 text-[11px] font-bold"
            >
              {translate("filter.open")} ×
            </button>
          ) : store.filters.completed === true ? (
            <button
              type="button"
              onClick={() => store.setFilters({ completed: undefined })}
              className="bg-accent-soft text-accent-text rounded-full px-2.5 py-1 text-[11px] font-bold"
            >
              {translate("filter.completed")} ×
            </button>
          ) : null}
          {selectedPriorities.map(priority => (
            <button
              key={priority}
              type="button"
              onClick={() => togglePriorityFilter(priority)}
              className="bg-accent-soft text-accent-text inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold"
            >
              <PriorityIcon priority={priority} className="h-[10px] w-[10px]" />
              {translate(`priority.${priority}`)} ×
            </button>
          ))}
          {selectedTags.map(tag => (
            <button
              key={tag}
              type="button"
              onClick={() => toggleTagFilter(tag)}
              className="bg-accent-soft text-accent-text rounded-full px-2.5 py-1 text-[11px] font-bold"
            >
              #{tag} ×
            </button>
          ))}
          {overdueItems.length > 0 ? (
            <button
              type="button"
              onClick={() => setOverdueSheetOpen(true)}
              disabled={batchBusy}
              aria-label={translate("overdue.rescheduleAll")}
              className="bg-danger-soft text-danger rounded-full px-2.5 py-1 text-[11px] font-bold"
            >
              {translate("overdue.rescheduleAll")} ({overdueItems.length})
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => store.clearFilters()}
            className="text-ink-3 px-1.5 py-1 text-[11px] font-bold"
          >
            {translate("filter.clear")}
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overscroll-contain">
        <div
          ref={listScrollRef}
          className="edge-fade-scroll mobile-page-scroll flex-1 overflow-y-auto"
        >
          {docTasksView ? (
            <div className="flex flex-col gap-3 px-4 pb-8">
              {docTaskGroups.length === 0 ? (
                <div className="text-ink-3 py-12 text-center text-sm">
                  {translate("docs.empty")}
                </div>
              ) : (
                docTaskGroups.map(group => (
                  <div
                    key={group.contentId}
                    className="bg-surface shadow-card rounded-[18px] px-4 py-3"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-ink-1 min-w-0 truncate text-[13px] font-extrabold">
                        {group.sourceTitle}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          await tauri.docTasksExcludeDocument(group.contentId);
                          void queryClient.invalidateQueries({ queryKey: ["todo", "docTasks"] });
                        }}
                        className="border-line-1 bg-surface text-ink-3 shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-bold"
                      >
                        {translate("docs.exclude")}
                      </button>
                    </div>
                    <div className="divide-line-2 divide-y">
                      {group.items.map(item => (
                        <div
                          key={`${item.contentId}:${item.taskId}`}
                          className="flex items-start gap-2.5 py-2.5"
                        >
                          <button
                            type="button"
                            onClick={async () => {
                              await tauri.docTasksToggle(
                                item.contentId,
                                item.taskId,
                                !item.checked
                              );
                              void queryClient.invalidateQueries({
                                queryKey: ["todo", "docTasks", databaseName],
                              });
                            }}
                            className={`mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] border ${
                              item.checked
                                ? "border-accent bg-accent text-ink-inverse"
                                : "border-ink-3/70 bg-surface"
                            }`}
                          >
                            {item.checked ? <Check size={11} strokeWidth={3} /> : null}
                          </button>
                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() =>
                                getNavigator().push("contentDetail", {
                                  contentId: item.contentId,
                                  taskId: item.taskId,
                                  contentTitle: group.sourceTitle,
                                })
                              }
                              className={`text-left text-[13.5px] font-medium ${
                                item.checked ? "text-ink-3 line-through" : "text-ink-1"
                              }`}
                            >
                              {item.title}
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await tauri.docTasksPromote(item.contentId, item.taskId);
                                await store.reloadAfterDatabaseChange(databaseName ?? null);
                                void queryClient.invalidateQueries({
                                  queryKey: ["todo", "docTasks", databaseName],
                                });
                              }}
                              className="border-line-1 bg-surface text-ink-2 mt-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold"
                            >
                              {translate("docs.promote")}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : itemsQuery.isLoading ? (
            <div className="text-ink-3 px-4 py-8 text-center text-sm">{translate("loading")}</div>
          ) : (
            <TodoItemTree
              items={filteredItems}
              allItems={activeItems}
              todayCompletions={todayCompletions}
              activeTags={selectedTags}
              scrollContainerRef={listScrollRef}
              isVisible={isVisible}
              onOpenDetail={item => {
                onOpenDetail(item.id, item.groupId);
              }}
              onToggleComplete={(item, isCompleted) => {
                void handleToggleComplete(item, isCompleted);
              }}
              onOpenActions={item => {
                handleOpenActions(item);
              }}
              onMoveAndReorder={handleMoveAndReorder}
              enableDragSort={dragSortEnabled && !selectionMode && !batchBusy}
              selectionMode={selectionMode}
              selectedIds={selectedIds}
              onToggleSelection={toggleSelection}
              onLongPress={
                selectionMode || batchBusy
                  ? undefined
                  : item => {
                      setSelectionMode(true);
                      setSelectedIds(new Set([item.id]));
                    }
              }
            />
          )}
        </div>
      </div>

      {selectionMode && (
        <div className="bg-surface border-line-1 flex flex-wrap justify-center gap-2 border-t px-3 py-3 pb-[calc(12px+var(--mobile-safe-bottom,0px))]">
          {(["date", "priority", "tags", "group", "delete"] as const).map(action => (
            <PageHeaderTextButton
              key={action}
              disabled={batchBusy || selectedIds.size === 0}
              onClick={() => {
                setBatchTags("");
                setBatchSheet(action);
              }}
            >
              {translate(`batch.${action}`)}
            </PageHeaderTextButton>
          ))}
        </div>
      )}
      <DateTimePickerSheet
        open={batchSheet === "date"}
        title={translate("batch.date")}
        value={null}
        dateOnly
        onClose={() => setBatchSheet(null)}
        onConfirm={dueAt => {
          void runBatch({ action: "reschedule", ids: [...selectedIds], dueAt, preserveTime: true });
        }}
        onClear={() => {
          void runBatch({ action: "reschedule", ids: [...selectedIds], dueAt: null });
        }}
      />
      <ActionSheet
        open={batchSheet === "priority"}
        title={translate("batch.priority")}
        items={TODO_PRIORITIES.map(priority => ({
          label: translate(`priority.full.${priority}`),
          onClick: () => {
            void runBatch({ action: "setPriority", ids: [...selectedIds], priority });
          },
        }))}
        onClose={() => setBatchSheet(null)}
      />
      <ActionSheet
        open={batchSheet === "group"}
        title={translate("batch.group")}
        items={customGroups.map(g => ({
          label: g.systemType === "inbox" ? translate("group.system.inbox") : g.title,
          onClick: () => {
            void runBatch({ action: "moveGroup", ids: [...selectedIds], groupId: g.id });
          },
        }))}
        onClose={() => setBatchSheet(null)}
      />
      <BottomSheet
        open={batchSheet === "tags"}
        title={translate("batch.tags")}
        onClose={() => {
          if (!batchBusy) setBatchSheet(null);
        }}
      >
        <input
          value={batchTags}
          onChange={event => setBatchTags(event.target.value)}
          aria-label={translate("batch.tags")}
          placeholder={translate("batch.tagsPlaceholder")}
          className="bg-field text-ink-1 w-full rounded-xl px-3 py-3"
        />
        <PageHeaderTextButton
          disabled={batchBusy || !batchTags.trim()}
          onClick={() => {
            void runBatch({
              action: "addTags",
              ids: [...selectedIds],
              tags: normalizeTagList(batchTags.split(/[,，]/)),
            });
          }}
        >
          {translate("batch.apply")}
        </PageHeaderTextButton>
      </BottomSheet>
      <MobileConfirmDialog
        open={batchSheet === "delete"}
        title={translate("batch.delete")}
        description={translate("batch.deleteConfirm", { count: selectedIds.size })}
        danger
        loading={batchBusy}
        onCancel={() => {
          if (!batchBusy) setBatchSheet(null);
        }}
        onConfirm={() => {
          void runBatch({ action: "delete", ids: [...selectedIds] });
        }}
      />

      {/* 新增分组 Sheet */}
      <BottomSheet
        open={groupSheetOpen}
        title={translate("group.add")}
        onClose={() => setGroupSheetOpen(false)}
      >
        <input
          ref={groupInputRef}
          type="text"
          value={newGroupTitle}
          onChange={e => setNewGroupTitle(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter") void handleCreateGroup();
          }}
          placeholder={translate("group.placeholder")}
          className="input-base w-full px-4"
        />
        <button
          type="button"
          onClick={() => void handleCreateGroup()}
          disabled={creatingGroup || !newGroupTitle.trim()}
          className="shadow-lift text-ink-inverse mt-3 h-11 w-full rounded-full text-sm font-bold active:scale-[0.98] disabled:opacity-50"
        >
          {translate("create")}
        </button>
      </BottomSheet>

      {/* 分组选择 Sheet（A2）：系统分组（含类型维度）+ 自定义分组，行内带统计 */}
      <BottomSheet
        open={groupPickerOpen}
        title={translate("group.choose")}
        onClose={() => setGroupPickerOpen(false)}
      >
        <div className="text-ink-3 mb-1 text-[11.5px] font-extrabold">
          {translate("group.system")}
        </div>
        {orderedSystemGroups.map(renderGroupRow)}
        <div className="text-ink-3 mt-4 mb-1 text-[11.5px] font-extrabold">
          {translate("group.custom")}
        </div>
        {customGroups.length > 0 ? (
          customGroups.map(renderGroupRow)
        ) : (
          <div className="text-ink-3 py-3 text-[12.5px]">{translate("group.none")}</div>
        )}
      </BottomSheet>

      {/* 筛选 Sheet：状态 + 优先级多选 + 标签多选 */}
      <BottomSheet
        open={filterSheetOpen}
        title={translate("filter.title")}
        onClose={() => setFilterSheetOpen(false)}
      >
        <div className="mb-2 flex items-center justify-between">
          <span className="text-ink-3 text-[11.5px] font-extrabold">
            {translate("filter.status")}
          </span>
          {stateFilterActive ? (
            <button
              type="button"
              onClick={() => store.clearFilters()}
              className="text-ink-3 text-xs font-bold"
            >
              {translate("filter.reset")}
            </button>
          ) : null}
        </div>
        <div className="grid grid-cols-4 gap-2">
          {filterOptions.map(opt => (
            <button
              key={opt.id}
              type="button"
              onClick={opt.onClick}
              className={`rounded-full px-2 py-2 text-xs font-bold transition-all active:scale-95 ${
                opt.active ? "bg-accent shadow-lift text-ink-inverse" : "bg-page text-ink-2"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="text-ink-3 mt-4 mb-2 text-[11.5px] font-extrabold">
          {translate("filter.priority")}
        </div>
        <div className="grid grid-cols-4 gap-2">
          {(["high", "medium", "low", "none"] as const).map(priority => {
            const active = selectedPriorities.includes(priority);
            return (
              <button
                key={priority}
                type="button"
                aria-pressed={active}
                onClick={() => togglePriorityFilter(priority)}
                className={`inline-flex items-center justify-center gap-1 rounded-xl border px-2 py-2 text-xs font-bold transition-colors ${
                  active
                    ? "border-accent bg-accent-soft text-accent-text"
                    : "border-line-1 bg-page text-ink-2"
                }`}
              >
                {priority !== "none" ? (
                  <PriorityIcon priority={priority} className={PRIORITY_TONE[priority].text} />
                ) : null}
                {translate(`priority.${priority}`)}
              </button>
            );
          })}
        </div>

        {allAvailableTags.length > 0 ? (
          <>
            <div className="text-ink-3 mt-4 mb-2 text-[11.5px] font-extrabold">
              {translate("filter.tags")}
            </div>
            <div className="flex flex-wrap gap-2">
              {allAvailableTags.map(tag => {
                const active = selectedTags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleTagFilter(tag)}
                    className={`rounded-full border px-3 py-1.5 text-xs font-bold transition-colors ${
                      active
                        ? "border-accent bg-accent-soft text-accent-text"
                        : "border-line-1 bg-page text-ink-2"
                    }`}
                  >
                    #{tag}
                  </button>
                );
              })}
            </div>
          </>
        ) : null}

        <button
          type="button"
          onClick={() => setFilterSheetOpen(false)}
          className="bg-accent text-ink-inverse shadow-lift mt-5 h-11 w-full rounded-full text-sm font-bold"
        >
          {translate("filter.apply")}
        </button>
      </BottomSheet>

      {/* 新增子任务 / 插入 Sheet */}
      <BottomSheet
        open={subSheetOpen}
        title={
          subSheetMode === "child"
            ? translate("action.child")
            : subSheetMode === "above"
              ? translate("action.above")
              : translate("action.below")
        }
        onClose={() => setSubSheetOpen(false)}
      >
        <input
          ref={subInputRef}
          type="text"
          value={subSheetTitle}
          onChange={e => setSubSheetTitle(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter") void handleCreateRelative();
          }}
          placeholder={translate("task.placeholder")}
          className="input-base w-full px-4"
        />
        <button
          type="button"
          onClick={() => void handleCreateRelative()}
          disabled={!subSheetTitle.trim()}
          className="shadow-lift text-ink-inverse mt-3 h-11 w-full rounded-full text-sm font-bold active:scale-[0.98] disabled:opacity-50"
        >
          {translate("create")}
        </button>
      </BottomSheet>

      {/* 新建任务 Sheet：标题 + 可选快捷属性胶囊（分组、优先级、截止日期、标签、类型） */}
      <BottomSheet
        open={createItemSheetOpen}
        title={translate("action.create")}
        onClose={() => setCreateItemSheetOpen(false)}
      >
        <input
          ref={createItemInputRef}
          type="text"
          value={newTitle}
          onChange={e => setNewTitle(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter") void handleCreateItem();
          }}
          placeholder={translate("task.placeholder")}
          className="input-base w-full px-4"
        />
        <div className="mt-3 flex flex-wrap gap-2">
          {customGroups.length > 0 ? (
            <button
              type="button"
              onClick={() => setCreateGroupSheetOpen(true)}
              className="border-line-1 bg-page text-ink-1 inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold"
            >
              <Folder size={13} className="text-ink-3" />
              {customGroups.find(g => g.id === newGroupId)?.title ?? customGroups[0].title}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setCreatePrioSheetOpen(true)}
            className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold ${PRIORITY_TONE[newPriority].chip}`}
          >
            {newPriority !== "none" ? <PriorityIcon priority={newPriority} /> : null}
            {newPriority === "none"
              ? translate("priority.set")
              : translate(`priority.full.${newPriority}`)}
          </button>
          {newType !== "recurring" ? (
            <button
              type="button"
              onClick={() => setCreateDueSheetOpen(true)}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold ${
                newDueAt != null ? "bg-tag-1-soft text-tag-1" : "bg-page text-ink-3"
              }`}
            >
              <Clock size={12} />
              {newDueAt != null
                ? new Intl.DateTimeFormat(locale, {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                    hourCycle: "h23",
                  }).format(new Date(newDueAt))
                : translate("due.set")}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setCreateTagsSheetOpen(true)}
            className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold ${
              newTags.length > 0 ? "bg-accent-soft text-accent-text" : "bg-page text-ink-3"
            }`}
          >
            <Hash size={12} />
            {newTags.length > 0 ? newTags.map(t => `#${t}`).join(" ") : translate("tags.add")}
          </button>
          <button
            type="button"
            onClick={() =>
              setNewType(prev =>
                prev === "recurring" ? (newDueAt != null ? "deadline" : "normal") : "recurring"
              )
            }
            className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold ${
              newType === "recurring" ? "bg-tag-4-soft text-tag-4" : "bg-page text-ink-3"
            }`}
          >
            {newType === "recurring" ? TYPE_LABELS.recurring : translate("repeat.toggle")}
          </button>
        </div>
        <button
          type="button"
          onClick={() => void handleCreateItem()}
          disabled={!newTitle.trim()}
          className="bg-accent shadow-lift text-ink-inverse mt-4 h-11 w-full rounded-full text-sm font-bold active:scale-[0.98] disabled:opacity-50"
        >
          {translate("create")}
        </button>
      </BottomSheet>

      {/* 逾期一键顺延 */}
      <ActionSheet
        open={overdueSheetOpen}
        title={translate("overdue.rescheduleAll")}
        items={[
          {
            label: translate("overdue.toToday"),
            onClick: () => void handleRescheduleOverdue(0),
          },
          {
            label: translate("overdue.toTomorrow"),
            onClick: () => void handleRescheduleOverdue(1),
          },
        ]}
        onClose={() => setOverdueSheetOpen(false)}
      />

      {/* 新建任务：分组选择 */}
      <ActionSheet
        open={createGroupSheetOpen}
        title={translate("group.choose")}
        items={customGroups.map(g => ({
          label: g.title,
          selected: (newGroupId ?? customGroups[0]?.id) === g.id,
          onClick: () => setNewGroupId(g.id),
        }))}
        onClose={() => setCreateGroupSheetOpen(false)}
      />

      {/* 新建任务：优先级选择 */}
      <ActionSheet
        open={createPrioSheetOpen}
        title={translate("priority.choose")}
        items={TODO_PRIORITIES.map(p => ({
          label: translate(`priority.full.${p}`),
          selected: newPriority === p,
          onClick: () => setNewPriority(p),
        }))}
        onClose={() => setCreatePrioSheetOpen(false)}
      />

      {/* 新建任务：截止日期选择 */}
      <DateTimePickerSheet
        open={createDueSheetOpen}
        title={translate("date.due")}
        value={newDueAt}
        defaultHour={18}
        onConfirm={ts => {
          setNewDueAt(ts);
          if (newType === "normal") setNewType("deadline");
          setCreateDueSheetOpen(false);
        }}
        onClear={() => {
          setNewDueAt(null);
          if (newType === "deadline") setNewType("normal");
          setCreateDueSheetOpen(false);
        }}
        onClose={() => setCreateDueSheetOpen(false)}
      />

      {/* 新建任务：标签选择 */}
      <TagPickerSheet
        open={createTagsSheetOpen}
        value={newTags}
        suggestions={allAvailableTags}
        onChange={setNewTags}
        onClose={() => setCreateTagsSheetOpen(false)}
      />

      {/* 类型选择 ActionSheet */}
      <ActionSheet
        open={typeSheetOpen}
        title={translate("type.choose")}
        items={SELECTABLE_TODO_TYPES.map(t => ({
          label: TYPE_LABELS[t],
          selected: newType === t,
          onClick: () => setNewType(t),
        }))}
        onClose={() => setTypeSheetOpen(false)}
      />

      {/* + ActionSheet */}
      <ActionSheet
        open={plusSheetOpen}
        items={plusSheetItems}
        onClose={() => setPlusSheetOpen(false)}
      />

      {/* 任务操作 ActionSheet */}
      <ActionSheet
        open={actionSheetOpen}
        title={actionItem?.title}
        kind={translate("task")}
        items={actionSheetItems}
        onClose={() => setActionSheetOpen(false)}
      />

      <MobileConfirmDialog
        open={deleteTarget !== null}
        title={translate("action.delete")}
        description={
          deleteTarget && activeItems.some(i => i.parentId === deleteTarget.id)
            ? translate("delete.tree", { title: clampText(deleteTarget.title, 18) })
            : translate("delete.single", { title: clampText(deleteTarget?.title ?? "", 18) })
        }
        danger
        loading={deleteLoading}
        onCancel={() => {
          if (deleteLoading) return;
          setDeleteTarget(null);
        }}
        onConfirm={() => {
          if (deleteTarget) void handleDeleteItem(deleteTarget);
        }}
      />
    </div>
  );
}
