import { todosTranslator, todosNumber, todosCount, useTodosI18n } from "@/features/todos/i18n";
import { monthDay, weekday } from "@/utils/date-format";
/**
 * 待办页视图 · 议程流「两块板」：
 * 一整张纸：纸顶固定工具栏（标题 + 今日摘要 + 按日期/按项目分段切换）与自然语言快速添加，
 * 纸内议程（时间分段）占满宽度；「今日」概览（今日打卡 / 本周负荷 / 最近完成）与任务详情都是右侧非模态抽屉，
 * 今日由工具栏按钮开关，打开任务时详情接替、关掉详情回到今日。
 * 项目筛选在侧栏「待办」入口的子项里（TodosNav，页面参数 id），页内不放项目 pills。
 *
 * 页面口径：不并入日程页、不放页面状态栏 PageStatusBar（计数在工具栏摘要与 pills）、删除不二次
 * 确认（立即从列表消失 + Toast 撤销，5 秒后才真正落库）、不保留独立 /todo 小窗口。
 *
 * 带日期的子任务按自己的日期进议程（行尾标父任务），不再只藏在父任务抽屉里。
 */

import { useEffect, useMemo, useRef, useState, Fragment } from "react";
import {
  ArchiveRestore,
  ArrowRightLeft,
  CalendarClock,
  CalendarDays,
  Check,
  CheckSquare,
  Folder,
  Hash,
  Inbox,
  ListChecks,
  PanelRightOpen,
  Plus,
  SignalHigh,
  Sunrise,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { MotionConfig } from "motion/react";
import {
  Button,
  ConfirmDialog,
  DatePickerPanel,
  Dialog,
  Loading,
  Menu,
  Popover,
  Segmented,
  toast,
} from "@tau/ui";
import { useOverlayDismiss, usePage, usePageParams } from "@/page/PageProvider";
import { TagPickerPanel } from "@/components/AddTag/TagPickerPanel";
import type { TodoGroup, TodoPriority } from "@/types";
import { countTags } from "@/utils/tags";
import {
  DAY_MS,
  TODO_PRIORITIES,
  bucketOf,
  doneToday,
  isOpen,
  isDateOnly,
  isOverdue,
  liveEntries,
  priorityOf,
  scheduledToday,
  startOfDay,
  tagsOf,
} from "../model";
import {
  showTodoMutationError,
  toggleTodoWithUndo,
  useNow,
  useTodoMutations,
  useTodoSnapshot,
} from "../queries";
import type { QuickAddResult } from "../quickAdd";
import type { BucketKey, TodoEntry } from "../types";
import { AgendaPanel, type AgendaMode } from "../components/AgendaPanel";
import { GroupDialog } from "@/components/GroupDialog";
import { QuickAddBar } from "../components/QuickAddBar";
import { TodayDrawer } from "../components/TodayDrawer";
import { TodoDrawer } from "../components/TodoDrawer";
import { GroupDot, PRIORITY_TONE, PriorityIcon } from "../components/TodoBits";
import { ActiveFilterStrip, TodoFilterPopover } from "../components/TodoFilterPopover";
import { useAppContextProvider } from "@/hooks/useAppContextProvider";
import { usePageShortcuts } from "@/features/shortcuts/usePageShortcuts";
import { readSavedGroupFilter, readSavedMode, saveGroupFilter, saveMode } from "../preferences";
import type { DocTaskItem, DocTaskSource } from "@/types/doc-tasks";
import {
  useDocTaskSnapshot,
  usePromoteDocTask,
  useSetDocTasksExcluded,
  useToggleDocTask,
  useDocTasksOf,
} from "@/hooks/useDocTasks";
import { DocTasksPanel } from "../components/DocTasksPanel";
import { DocTaskDrawer } from "../components/DocTaskDrawer";
import { docTaskBucket } from "../components/DocTaskBits";
import { DOC_TASKS_NAV_ID } from "../types";
const t = todosTranslator.t;

const docTaskKey = (task: DocTaskItem) => `${task.contentId}:${task.taskId}`;

const UNDO_MS = 5000;

type CustomRescheduleTarget =
  | { kind: "single"; entry: TodoEntry }
  | { kind: "overdue"; ids: number[] }
  | { kind: "batch"; ids: number[] };

function toYmd(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function fromYmd(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

export function TodosView() {
  const { locale } = useTodosI18n();
  const { navigator } = usePage();
  const { snapshot, loading } = useTodoSnapshot();
  const mutations = useTodoMutations();
  const now = useNow();

  const params = usePageParams<{ id?: string; selectedId?: number }>();
  /* 实例新建且未指定筛选（主入口/首页无参进入）时恢复上次的项目筛选偏好；
     合并保留同帧的其他参数（如外部 selectedId 定位），不被恢复顶掉 */
  useEffect(() => {
    if (params.id !== undefined) return;
    const saved = readSavedGroupFilter();
    if (saved) navigator.push("todos", { ...params, id: saved });
    // 仅挂载恢复一次：保活实例的参数一直在线
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /* 筛选变化即记偏好（含显式回"全部"），侧栏子项与页内切换所有路径统一收口 */
  useEffect(() => {
    if (params.id !== undefined) saveGroupFilter(params.id);
  }, [params.id]);
  const [mode, setMode] = useState<AgendaMode>(readSavedMode);
  // 项目筛选 = 侧栏子项选中的项目（0 = 全部）；项目被归档 / 删除后自然回到全部
  const groupFilter =
    params.id && snapshot?.groups.some(g => g.id === Number(params.id)) ? Number(params.id) : 0;
  // 侧栏「文档中」子项：按文档分组看正文里的勾选项
  const docView = params.id === DOC_TASKS_NAV_ID;
  const { snapshot: docSnapshot } = useDocTaskSnapshot();
  const toggleDocTask = useToggleDocTask();
  const promoteDoc = usePromoteDocTask();
  const setExcluded = useSetDocTasksExcluded();
  const [selectedDocKey, setSelectedDocKey] = useState<string | null>(null);
  const selectedDocContentId = selectedDocKey ? Number(selectedDocKey.split(":")[0]) : null;
  const selectedDocItems = useDocTasksOf(selectedDocContentId).data;
  const setGroupFilter = (groupId: number) =>
    navigator.push("todos", { id: groupId ? String(groupId) : "" });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const [todayOpen, setTodayOpen] = useState(false);
  const [priorityFilters, setPriorityFilters] = useState<Set<TodoPriority>>(() => new Set());
  const [tagFilters, setTagFilters] = useState<Set<string>>(() => new Set());
  const [groupDialog, setGroupDialog] = useState<{ group: TodoGroup | null } | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [visibleIds, setVisibleIds] = useState<number[]>([]);
  useEffect(() => {
    setFocusedId(current => (current != null && visibleIds.includes(current) ? current : null));
  }, [visibleIds]);
  const [batchSelectedIds, setBatchSelectedIds] = useState<Set<number>>(() => new Set());
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchTagOpen, setBatchTagOpen] = useState(false);
  const [pendingBatchTags, setPendingBatchTags] = useState<string[]>([]);
  const [customReschedule, setCustomReschedule] = useState<CustomRescheduleTarget | null>(null);
  const lastBatchAnchorRef = useRef<number | null>(null);
  const quickAddRef = useRef<HTMLInputElement>(null);
  const agendaAnchor = useRef<HTMLDivElement>(null);

  const exitBatchMode = () => {
    setBatchMode(false);
    setBatchSelectedIds(new Set());
    setBatchTagOpen(false);
    setPendingBatchTags([]);
    lastBatchAnchorRef.current = null;
  };

  useOverlayDismiss(exitBatchMode, batchMode && !batchDeleteOpen && customReschedule === null);

  const presetDueAt = (preset: "today" | "tomorrow" | "monday"): number => {
    const todayStart = startOfDay(now);
    if (preset === "today") return todayStart;
    if (preset === "tomorrow") {
      const day = new Date(todayStart);
      day.setDate(day.getDate() + 1);
      return day.getTime();
    }
    const d = new Date(todayStart);
    const add = (8 - d.getDay()) % 7 || 7;
    d.setDate(d.getDate() + add);
    return d.getTime();
  };

  const handleRescheduleOverdueToDate = async (ids: number[], dueAt: number) => {
    if (ids.length === 0) return;
    const result = await mutations.batchUpdate({
      action: "reschedule",
      ids,
      dueAt,
      preserveTime: true,
    });
    if (result.updatedIds.length === 0) return;
    toast.success(t("overdue.rescheduled", { count: result.updatedIds.length }), {
      action:
        result.undoSnapshot.length > 0
          ? {
              get label() {
                return t("common.undo");
              },
              onClick: () =>
                void mutations
                  .batchUpdate({
                    action: "restoreSnapshot",
                    snapshot: result.undoSnapshot,
                  })
                  .catch(error => showTodoMutationError(error, true)),
            }
          : undefined,
    });
  };

  const handleRescheduleOverdue = (ids: number[], preset: "today" | "tomorrow" | "monday") =>
    handleRescheduleOverdueToDate(ids, presetDueAt(preset));

  const runBatchAction = async (
    payload: Parameters<typeof mutations.batchUpdate>[0],
    options?: { isDelete?: boolean; message?: (count: number) => string }
  ) => {
    try {
      const result = await mutations.batchUpdate(payload);
      exitBatchMode();
      if (result.updatedIds.length === 0) return;
      const isDelete = Boolean(options?.isDelete);
      toast.success(
        options?.message
          ? options.message(result.updatedIds.length)
          : isDelete
            ? t("batch.deleted", { count: result.updatedIds.length })
            : t("batch.updated", { count: result.updatedIds.length }),
        {
          action:
            !isDelete && result.undoSnapshot.length > 0
              ? {
                  get label() {
                    return t("common.undo");
                  },
                  onClick: () =>
                    void mutations
                      .batchUpdate({
                        action: "restoreSnapshot",
                        snapshot: result.undoSnapshot,
                      })
                      .catch(error => showTodoMutationError(error, true)),
                }
              : undefined,
        }
      );
    } catch (error) {
      showTodoMutationError(error);
    }
  };

  const handleDragReschedule = (entry: TodoEntry, targetBucket: Exclude<BucketKey, "overdue">) => {
    const todayStart = startOfDay(now);
    let targetDueAt: number | null = null;
    if (targetBucket === "today") targetDueAt = todayStart;
    else if (targetBucket === "tomorrow") targetDueAt = todayStart + DAY_MS;
    else if (targetBucket === "week") targetDueAt = todayStart + 2 * DAY_MS;
    else if (targetBucket === "later") targetDueAt = todayStart + 7 * DAY_MS;
    else targetDueAt = null;

    if (targetDueAt != null && entry.dueAt != null) {
      const orig = new Date(entry.dueAt);
      if (!isDateOnly(entry.dueAt)) {
        const shifted = new Date(targetDueAt);
        shifted.setHours(orig.getHours(), orig.getMinutes(), 0, 0);
        targetDueAt = shifted.getTime();
      }
    }
    void mutations.updateItem(entry, {
      dueAt: targetDueAt,
      type: targetDueAt != null ? "deadline" : "normal",
    });
  };

  const togglePriorityFilter = (priority: TodoPriority) =>
    setPriorityFilters(prev => {
      const next = new Set(prev);
      if (next.has(priority)) next.delete(priority);
      else next.add(priority);
      return next;
    });
  const toggleTagFilter = (tag: string) =>
    setTagFilters(prev => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  const clearFilters = () => {
    setPriorityFilters(new Set());
    setTagFilters(new Set());
  };

  /* 删除暂存：立即从视图消失，撤销 toast 关闭时真正落库；撤销即取消；离开页面时立刻落库。
     落库挂在 toast 的 onClose 上：悬停冻结自动关闭会连带延长撤销窗口，不会有死按钮。
     落库成功后不清暂存——条目由失效重拉从快照中消失，提前清除会在重拉完成前闪现（列表抖动） */
  const [pendingDelete, setPendingDelete] = useState<ReadonlySet<number>>(() => new Set());
  const pendingToggles = useRef(new Set<number>());
  const pendingCommits = useRef(new Set<number>());
  const commitDelete = (id: number) => {
    if (!pendingCommits.current.has(id)) return;
    pendingCommits.current.delete(id);
    mutations.remove(id).catch(() => {
      toast.error(t("common.deleteFailed"));
      setPendingDelete(prev => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    });
  };
  const commitRef = useRef(commitDelete);
  commitRef.current = commitDelete;
  useEffect(
    () => () => {
      for (const id of [...pendingCommits.current]) commitRef.current(id);
    },
    []
  );

  const scheduleDelete = (entry: TodoEntry) => {
    if (selectedId === entry.id || entry.childIds.includes(selectedId ?? -1)) setSelectedId(null);
    setPendingDelete(prev => new Set(prev).add(entry.id));
    pendingCommits.current.add(entry.id);
    const children = entry.childIds.length;
    toast.info(
      children
        ? todosCount("toast.deletedWithChildren", children, { title: entry.title })
        : t("toast.deleted", { title: entry.title }),
      {
        duration: UNDO_MS,
        onClose: () => commitRef.current(entry.id),
        action: {
          get label() {
            return t("common.undo");
          },
          onClick: () => {
            // 撤销先于 onClose 触发：摘掉待落库条目后，随后的 onClose 空转
            pendingCommits.current.delete(entry.id);
            setPendingDelete(prev => {
              const next = new Set(prev);
              next.delete(entry.id);
              return next;
            });
          },
        },
      }
    );
  };

  /* 外部带 selectedId 进入（今日页待办卡等）：选中并滚到该行；目标不在当前项目筛选内时回到全部。
     参数随即消费掉（原位更新），关掉详情后再次从外部进入同一条仍能定位 */
  useEffect(() => {
    const id = params.selectedId;
    if (id == null || !snapshot) return;
    const target = snapshot.byId.get(id);
    const outOfFilter = target != null && groupFilter !== 0 && target.groupId !== groupFilter;
    navigator.push("todos", { id: outOfFilter ? "" : (params.id ?? "") });
    if (!target) return;
    setSelectedId(id);
    // 双帧：等筛选回到全部后的重渲染落定再找行
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        document
          .querySelector(`[data-row-id="${id}"]`)
          ?.scrollIntoView({ block: "center", behavior: "smooth" })
      )
    );
    // 只响应 selectedId 参数本身
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.selectedId, snapshot != null]);

  /* ⌘/Ctrl+/ 聚焦快速添加（仅本页在栈顶时生效） */
  useEffect(() => {
    const onKeydown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key !== "/" || e.altKey) return;
      if (navigator.current()?.key !== "todos") return;
      e.preventDefault();
      quickAddRef.current?.focus();
    };
    window.addEventListener("keydown", onKeydown);
    return () => window.removeEventListener("keydown", onKeydown);
  }, [navigator]);

  /* ---------- 派生 ---------- */

  const derived = useMemo(() => {
    if (!snapshot) return null;
    // 已删除暂存的子孙一并隐藏
    const hidden = new Set<number>();
    const hide = (id: number) => {
      hidden.add(id);
      snapshot.byId.get(id)?.childIds.forEach(hide);
    };
    pendingDelete.forEach(hide);
    const live = liveEntries(snapshot, hidden);
    const allRoots = live.filter(e => e.parentId == null);
    const roots = groupFilter ? allRoots.filter(e => e.groupId === groupFilter) : allRoots;
    // 带日期的子任务按自己的日期进议程（按日期模式）
    const datedChildren = live.filter(
      e =>
        e.parentId != null &&
        e.type === "deadline" &&
        e.dueAt != null &&
        (!groupFilter || e.groupId === groupFilter)
    );
    const timed = [...roots, ...datedChildren];
    const matchesFilters = (entry: TodoEntry) => {
      if (priorityFilters.size > 0 && !priorityFilters.has(priorityOf(entry))) return false;
      if (tagFilters.size > 0) {
        const entryTags = tagsOf(entry);
        for (const tag of tagFilters) {
          if (!entryTags.includes(tag)) return false;
        }
      }
      return true;
    };
    const tagCounts = countTags(
      live.map(entry => ({ tags: tagsOf(entry), usedAt: entry.updateTime }))
    );
    return {
      live,
      allRoots,
      roots,
      timed,
      filteredRoots: roots.filter(matchesFilters),
      filteredTimed: timed.filter(matchesFilters),
      tagCounts,
      completed: live.filter(
        e => e.type !== "recurring" && e.isCompleted && (!groupFilter || e.groupId === groupFilter)
      ),
      todayCount: timed.filter(e => bucketOf(e, now) === "today" && isOpen(e, now)).length,
      overdueCount: timed.filter(e => isOverdue(e, now)).length,
      habitsToday: roots.filter(e => scheduledToday(e, now)),
    };
  }, [snapshot, pendingDelete, groupFilter, now, priorityFilters, tagFilters]);

  const toggleBatchSelect = (id: number, shiftKey = false) => {
    setBatchMode(true);
    setSelectedId(null);
    setSelectedDocKey(null);
    const anchor = lastBatchAnchorRef.current;
    if (shiftKey && anchor != null) {
      const startIdx = visibleIds.indexOf(anchor);
      const endIdx = visibleIds.indexOf(id);
      if (startIdx !== -1 && endIdx !== -1) {
        const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        const range = visibleIds.slice(lo, hi + 1);
        setBatchSelectedIds(prev => {
          const next = new Set(prev);
          for (const itemId of range) next.add(itemId);
          return next;
        });
        lastBatchAnchorRef.current = id;
        return;
      }
    }
    setBatchSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    lastBatchAnchorRef.current = id;
  };

  const shortcutActionsRef = useRef<{
    toggle(entry: TodoEntry): void;
    reschedule(entry: TodoEntry, day: number): void;
  } | null>(null);

  usePageShortcuts(
    "todos",
    event => {
      if (docView || !snapshot) return;
      const key = event.key.toLowerCase();
      if (key === "n") {
        event.preventDefault();
        quickAddRef.current?.focus();
        return;
      }
      if (visibleIds.length === 0) return;

      const moveFocus = (delta: number) => {
        event.preventDefault();
        const anchor = focusedId ?? selectedId;
        const currentIdx = anchor != null ? visibleIds.indexOf(anchor) : -1;
        const nextIdx =
          currentIdx === -1
            ? delta > 0
              ? 0
              : visibleIds.length - 1
            : (currentIdx + delta + visibleIds.length) % visibleIds.length;
        const nextId = visibleIds[nextIdx];
        setFocusedId(nextId);
        requestAnimationFrame(() => {
          agendaAnchor.current
            ?.querySelector<HTMLElement>(`[data-row-id="${nextId}"]`)
            ?.scrollIntoView({ block: "nearest" });
        });
      };

      if (key === "j" || event.key === "ArrowDown") {
        moveFocus(1);
        return;
      }
      if (key === "k" || event.key === "ArrowUp") {
        moveFocus(-1);
        return;
      }

      const activeId = focusedId ?? selectedId;
      if (activeId == null || !visibleIds.includes(activeId)) return;
      const entry = snapshot.byId.get(activeId);
      if (!entry) return;

      if (event.key === " ") {
        event.preventDefault();
        shortcutActionsRef.current?.toggle(entry);
      } else if (event.key === "Enter") {
        event.preventDefault();
        setSelectedDocKey(null);
        setSelectedId(entry.id);
      } else if (key === "1" || key === "2" || key === "3" || key === "0") {
        event.preventDefault();
        const priorityMap: Record<string, TodoPriority> = {
          "1": "high",
          "2": "medium",
          "3": "low",
          "0": "none",
        };
        void mutations.updateItem(entry, { priority: priorityMap[key] });
      } else if (key === "t") {
        event.preventDefault();
        if (entry.type === "recurring") return;
        shortcutActionsRef.current?.reschedule(entry, startOfDay(now));
      } else if (key === "d") {
        event.preventDefault();
        if (entry.type === "recurring") return;
        setCustomReschedule({ kind: "single", entry });
      } else if (key === "x") {
        event.preventDefault();
        toggleBatchSelect(entry.id);
      }
    },
    !docView
  );

  // AI 上下文：当前打开的待办详情（selectedId 经 ref 保鲜，详情抽屉关闭时返回 null）
  useAppContextProvider("todo-detail", t("context.details"), () => {
    if (selectedId == null || !snapshot) return null;
    const entry = snapshot.byId.get(selectedId);
    if (!entry) return null;
    return {
      id: entry.id,
      title: entry.title,
      type: entry.type,
      priority: priorityOf(entry),
      tags: tagsOf(entry),
      isCompleted: entry.isCompleted,
      groupId: entry.groupId,
      parentId: entry.parentId,
      startAt: entry.startAt ?? null,
      dueAt: entry.dueAt ?? null,
      completedAt: entry.completedAt ?? null,
    };
  });

  if (loading || !snapshot || !derived) return <Loading />;

  const selected = selectedId != null ? (snapshot.byId.get(selectedId) ?? null) : null;
  const groups = snapshot.groups;

  /* ---------- 文档待办 ---------- */
  const docSources = new Map<number, DocTaskSource>(
    (docSnapshot?.sources ?? []).map(s => [s.contentId, s])
  );
  const docOpen = docSnapshot?.open ?? [];
  const selectedDoc =
    selectedDocKey != null
      ? ([...(selectedDocItems ?? []), ...docOpen].find(
          t => !t.promoted && docTaskKey(t) === selectedDocKey
        ) ?? null)
      : null;
  const openDoc = (task: DocTaskItem) => {
    setSelectedId(null);
    setTodayOpen(false);
    setSelectedDocKey(docTaskKey(task));
  };
  const toggleDoc = (task: DocTaskItem) =>
    void toggleDocTask(
      task,
      !task.checked,
      docSources.get(task.contentId)?.title ?? t("common.source")
    );
  // 议程只并入当前项目筛选内的文档条目；存在标签或非「无」优先级筛选时排除无属性的文档条目
  const hasFilters = priorityFilters.size > 0 || tagFilters.size > 0;
  const docsMatchFilter =
    tagFilters.size === 0 && (priorityFilters.size === 0 || priorityFilters.has("none"));
  const agendaDocs = groupFilter ? docOpen.filter(t => t.groupId === groupFilter) : docOpen;
  const filteredAgendaDocs = docsMatchFilter ? agendaDocs : [];
  const docToday = agendaDocs.filter(t => docTaskBucket(t, now) === "today").length;
  const docOverdue = agendaDocs.filter(t => docTaskBucket(t, now) === "overdue").length;

  /* ---------- 操作 ---------- */

  const toggle = async (entry: TodoEntry) => {
    if (pendingToggles.current.has(entry.id)) return;
    pendingToggles.current.add(entry.id);
    try {
      await toggleTodoWithUndo(entry, mutations, now);
    } finally {
      pendingToggles.current.delete(entry.id);
    }
  };

  const reschedule = (entry: TodoEntry, day: number) => {
    const base = entry.dueAt;
    let nextDueAt = day;
    if (entry.type === "deadline" && base != null) {
      const orig = new Date(base);
      if (!isDateOnly(base)) {
        const shifted = new Date(day);
        shifted.setHours(orig.getHours(), orig.getMinutes(), 0, 0);
        nextDueAt = shifted.getTime();
      }
      void mutations.updateItem(entry, { dueAt: nextDueAt });
    } else {
      // 普通任务改期 = 转为截止任务（全天）
      void mutations.updateItem(entry, { type: "deadline", dueAt: day });
    }
  };
  shortcutActionsRef.current = { toggle, reschedule };

  const createFromQuickAdd = async (parsed: QuickAddResult, groupId: number) => {
    try {
      const item = await mutations.createFromQuickAdd(parsed, groupId);
      toast.success(t("toast.added", { title: item.title }));
    } catch {
      toast.error(t("common.addFailed"));
      throw new Error("create failed");
    }
  };

  const renderMenu = (entry: TodoEntry) => {
    const today = startOfDay(now);
    const nextMonday = today + ((8 - new Date(now).getDay()) % 7 || 7) * DAY_MS;
    const currentPriority = priorityOf(entry);
    const entryTags = tagsOf(entry);
    const allTagNames = [...new Set([...derived.tagCounts.map(item => item.tag), ...entryTags])];
    return (
      <>
        <Menu.Item
          icon={<Check className="size-[15px]" strokeWidth={1.75} />}
          kbd="Space"
          onSelect={() => toggle(entry)}
        >
          {entry.type === "recurring"
            ? doneToday(entry, now)
              ? t("habit.undoToday")
              : t("habit.today")
            : entry.isCompleted
              ? t("common.uncheck")
              : t("common.complete")}
        </Menu.Item>
        <Menu.Item
          icon={<PanelRightOpen className="size-[15px]" strokeWidth={1.75} />}
          kbd="⏎"
          onSelect={() => setSelectedId(entry.id)}
        >
          {t("common.details")}
        </Menu.Item>
        <Menu.Submenu
          label={t("action.priority")}
          icon={<SignalHigh className="size-[15px]" strokeWidth={1.75} />}
        >
          <Menu.RadioGroup
            value={currentPriority}
            onValueChange={value =>
              void mutations.updateItem(entry, { priority: value as TodoPriority })
            }
          >
            {TODO_PRIORITIES.map(priority => (
              <Menu.RadioItem
                key={priority}
                value={priority}
                icon={<PriorityIcon priority={priority} className={PRIORITY_TONE[priority].text} />}
              >
                {t(`priority.full.${priority}`)}
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Submenu>
        {allTagNames.length > 0 && (
          <Menu.Submenu
            label={t("action.tags")}
            icon={<Hash className="size-[15px]" strokeWidth={1.75} />}
          >
            {allTagNames.map(tag => {
              const has = entryTags.includes(tag);
              return (
                <Menu.CheckboxItem
                  key={tag}
                  checked={has}
                  onCheckedChange={checked => {
                    const next = checked
                      ? [...entryTags, tag]
                      : entryTags.filter(item => item !== tag);
                    void mutations.updateItem(entry, { tags: next });
                  }}
                >
                  #{tag}
                </Menu.CheckboxItem>
              );
            })}
          </Menu.Submenu>
        )}
        {entry.type !== "recurring" && (
          <Menu.Submenu
            label={t("action.reschedule")}
            icon={<CalendarClock className="size-[15px]" strokeWidth={1.75} />}
          >
            <Menu.Item
              icon={<Sun className="size-[15px]" strokeWidth={1.75} />}
              onSelect={() => reschedule(entry, today)}
            >
              {t("bucket.today")}
            </Menu.Item>
            <Menu.Item
              icon={<Sunrise className="size-[15px]" strokeWidth={1.75} />}
              onSelect={() => reschedule(entry, today + DAY_MS)}
            >
              {t("bucket.tomorrow")}
            </Menu.Item>
            <Menu.Item
              icon={<CalendarDays className="size-[15px]" strokeWidth={1.75} />}
              onSelect={() => reschedule(entry, nextMonday)}
            >
              {t("action.nextMonday")}
            </Menu.Item>
            <Menu.Separator />
            <Menu.Item
              icon={<CalendarDays className="size-[15px]" strokeWidth={1.75} />}
              onSelect={() => setCustomReschedule({ kind: "single", entry })}
            >
              {t("action.pickDate")}
            </Menu.Item>
          </Menu.Submenu>
        )}
        {groups.length > 1 && (
          <Menu.Submenu
            label={t("action.move")}
            icon={<ArrowRightLeft className="size-[15px]" strokeWidth={1.75} />}
          >
            {groups
              .filter(g => g.id !== entry.groupId)
              .map(g => (
                <Menu.Item
                  key={g.id}
                  icon={<GroupDot color={g.color} className="size-[7px]" />}
                  onSelect={() => void mutations.moveToGroup(entry, g.id)}
                >
                  {g.title}
                </Menu.Item>
              ))}
          </Menu.Submenu>
        )}
        <Menu.Separator />
        <Menu.Item
          danger
          icon={<Trash2 className="size-[15px]" strokeWidth={1.75} />}
          onSelect={() => scheduleDelete(entry)}
        >
          {t("common.delete")}
        </Menu.Item>
      </>
    );
  };

  const jumpTo = (offset: number) => {
    const key =
      offset < 0 ? "overdue" : offset === 0 ? "today" : offset === 1 ? "tomorrow" : "week";
    setMode("date");
    requestAnimationFrame(() =>
      agendaAnchor.current
        ?.querySelector(`[data-bucket="${key}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" })
    );
  };

  const habitsDone = derived.habitsToday.filter(e => doneToday(e, now)).length;
  const currentGroup = groupFilter ? groups.find(g => g.id === groupFilter) : undefined;
  const docDrawer = (
    <DocTaskDrawer
      task={selectedDoc}
      source={selectedDoc ? docSources.get(selectedDoc.contentId) : undefined}
      groupTitle={
        selectedDoc?.groupId != null
          ? groups.find(g => g.id === selectedDoc.groupId)?.title
          : undefined
      }
      now={now}
      onClose={() => setSelectedDocKey(null)}
      onToggle={task => {
        toggleDoc(task);
        setSelectedDocKey(null);
      }}
      onPromote={async task => {
        const todoId = await promoteDoc(task, groupFilter || groups[0]?.id || null);
        if (todoId == null) return;
        setSelectedDocKey(null);
        // 转好的待办在项目视图里，回到全部再打开它
        navigator.push("todos", { id: "", selectedId: todoId });
        toast.success(t("toast.promoted", { title: task.title }));
      }}
      onExclude={async source => {
        if (!(await setExcluded(source.contentId, true))) return;
        setSelectedDocKey(null);
        toast.info(t("toast.excluded", { title: source.title }), {
          action: {
            get label() {
              return t("common.undo");
            },
            onClick: () => void setExcluded(source.contentId, false),
          },
        });
      }}
    />
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto flex h-full min-h-0 w-full max-w-[1720px] flex-col px-4 pt-1 pb-4">
        {/* 一整张纸：工具栏与快速添加固定在纸顶，议程与右栏在纸内各自滚动（同 Skill 页） */}
        <div className="bg-surface shadow-card rounded-tau-lg flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex flex-none flex-col px-8 pt-5">
            {/* 工具栏：计数摘要在此（不注册状态栏）；分段方式切换 */}
            <div className="mb-3 flex h-10 flex-none items-center gap-3">
              <h1 className="text-tau-title-lg shrink-0 font-semibold tracking-[-0.01em] whitespace-nowrap">
                {docView
                  ? t("nav.docs")
                  : currentGroup
                    ? currentGroup.systemType === "inbox"
                      ? t("nav.inbox")
                      : currentGroup.title
                    : t("nav.todos")}
              </h1>
              <span className="text-ink-2 text-tau-meta w-0 flex-1 truncate whitespace-nowrap tabular-nums">
                {docView ? (
                  <>
                    <SummaryMessage message="count.sourceDocs" count={docSources.size} />
                  </>
                ) : (
                  <>
                    <SummaryMessage message="count.today" count={derived.todayCount + docToday} />
                    {derived.overdueCount + docOverdue > 0 && (
                      <>
                        {" · "}
                        <span className="text-danger font-medium">
                          {todosCount("count.overdueTasks", derived.overdueCount + docOverdue)}
                        </span>
                      </>
                    )}
                  </>
                )}
                {derived.habitsToday.length > 0 && (
                  <>
                    {" · "}
                    <SummaryMessage
                      message="view.habitProgress"
                      highlight={`${todosNumber(habitsDone)}/${todosNumber(derived.habitsToday.length)}`}
                    />
                  </>
                )}
              </span>
              {!docView && (
                <Button
                  variant={batchMode ? "soft" : "ghost"}
                  size="sm"
                  icon={CheckSquare}
                  aria-pressed={batchMode}
                  className="shrink-0 whitespace-nowrap"
                  onClick={() => {
                    if (batchMode) exitBatchMode();
                    else {
                      setBatchMode(true);
                      setSelectedId(null);
                      setSelectedDocKey(null);
                    }
                  }}
                >
                  {t("batch.toggle")}
                </Button>
              )}
              {!docView && (
                <TodoFilterPopover
                  priorityFilters={priorityFilters}
                  tagFilters={tagFilters}
                  tagCounts={derived.tagCounts}
                  onTogglePriority={togglePriorityFilter}
                  onToggleTag={toggleTagFilter}
                  onClearAll={clearFilters}
                  onRenameTag={mutations.renameTag}
                  onRemoveTag={mutations.removeTag}
                  onTagRenamed={(from, to) =>
                    setTagFilters(prev => {
                      if (!prev.has(from)) return prev;
                      const next = new Set(prev);
                      next.delete(from);
                      next.add(to);
                      return next;
                    })
                  }
                  onTagRemoved={tag =>
                    setTagFilters(prev => {
                      if (!prev.has(tag)) return prev;
                      const next = new Set(prev);
                      next.delete(tag);
                      return next;
                    })
                  }
                />
              )}
              {!docView && (
                <Button
                  variant={todayOpen ? "soft" : "ghost"}
                  size="sm"
                  icon={ListChecks}
                  aria-pressed={todayOpen}
                  title={t("view.todayHint")}
                  className="shrink-0 whitespace-nowrap"
                  onClick={() => {
                    setTodayOpen(open => !open);
                    setSelectedId(null);
                    setSelectedDocKey(null);
                  }}
                >
                  {t("view.today")}
                </Button>
              )}
              {!docView && (
                <Segmented
                  label={t("view.segment")}
                  value={mode}
                  onValueChange={(v: AgendaMode) => {
                    setMode(v);
                    saveMode(v);
                  }}
                >
                  <Segmented.Item value="date" icon={CalendarDays} label={t("view.byDate")} />
                  <Segmented.Item value="group" icon={Folder} label={t("view.byGroup")} />
                  <Segmented.Item value="priority" icon={SignalHigh} label={t("view.byPriority")} />
                </Segmented>
              )}
            </div>
            {groups.length > 0 && !docView && (
              <QuickAddBar
                groups={groups}
                fallbackGroupId={groupFilter || groups[0].id}
                now={now}
                tagSuggestions={derived.tagCounts}
                onSubmit={createFromQuickAdd}
                inputRef={quickAddRef}
              />
            )}
            {!docView && (
              <ActiveFilterStrip
                priorityFilters={priorityFilters}
                tagFilters={tagFilters}
                onTogglePriority={togglePriorityFilter}
                onToggleTag={toggleTagFilter}
                onClearAll={clearFilters}
              />
            )}
          </div>

          {docView ? (
            <div className="relative grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)]">
              <div className="flex min-h-0 flex-col pl-2.5">
                {docSnapshot ? (
                  <DocTasksPanel
                    snapshot={docSnapshot}
                    now={now}
                    selected={selectedDoc}
                    onToggle={toggleDoc}
                    onOpen={openDoc}
                  />
                ) : (
                  <Loading />
                )}
              </div>
              {docDrawer}
            </div>
          ) : groups.length === 0 ? (
            <EmptyGroups
              archivedGroups={snapshot.archivedGroups}
              onCreate={() => setGroupDialog({ group: null })}
              onRestore={group => void mutations.setGroupArchived(group.id, false)}
            />
          ) : (
            // 议程占满；今日 / 详情抽屉在此绝对定位盖在右侧
            <div className="relative grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)]">
              <div ref={agendaAnchor} className="flex min-h-0 flex-col pl-2.5">
                <AgendaPanel
                  entries={mode === "group" ? derived.filteredRoots : derived.filteredTimed}
                  snapshot={snapshot}
                  groups={groupFilter ? groups.filter(g => g.id === groupFilter) : groups}
                  mode={mode}
                  now={now}
                  showGroup={mode !== "group" && groupFilter === 0}
                  selectedId={selectedId}
                  focusedId={focusedId}
                  onOpen={entry => {
                    setFocusedId(entry.id);
                    setSelectedDocKey(null);
                    setSelectedId(entry.id);
                  }}
                  onToggle={toggle}
                  renderMenu={renderMenu}
                  activeTagFilters={tagFilters}
                  onToggleTagFilter={toggleTagFilter}
                  filtered={hasFilters}
                  batchMode={batchMode}
                  batchSelectedIds={batchSelectedIds}
                  onToggleBatchSelect={toggleBatchSelect}
                  onVisibleIdsChange={setVisibleIds}
                  onRescheduleOverdue={(ids, preset) => void handleRescheduleOverdue(ids, preset)}
                  onRescheduleOverdueCustom={ids => setCustomReschedule({ kind: "overdue", ids })}
                  onDragReorder={(entry, targetGroupId, beforeId, afterId) =>
                    void mutations.moveAndReorder({
                      id: entry.id,
                      toGroupId: targetGroupId,
                      toParentId: null,
                      beforeId,
                      afterId,
                    })
                  }
                  onDragReschedule={handleDragReschedule}
                  onDragMoveToGroup={(entry, targetGroupId) =>
                    void mutations.moveToGroup(entry, targetGroupId)
                  }
                  docTasks={{
                    items: filteredAgendaDocs,
                    sources: docSources,
                    selected: selectedDoc,
                    onToggle: toggleDoc,
                    onOpen: openDoc,
                  }}
                />
              </div>
              {docDrawer}
              <TodayDrawer
                open={todayOpen && selected === null && selectedDoc === null}
                onClose={() => setTodayOpen(false)}
                subtitle={`${monthDay(now, locale)} ${weekday(now, locale)}`}
                roots={derived.timed}
                completed={derived.completed}
                now={now}
                selectedId={selectedId}
                onOpen={entry => setSelectedId(entry.id)}
                onToggleHabit={toggle}
                onJump={jumpTo}
              />
              <TodoDrawer
                entry={selected}
                snapshot={snapshot}
                groups={groups}
                now={now}
                mutations={mutations}
                onClose={() => setSelectedId(null)}
                onOpen={entry => setSelectedId(entry.id)}
                onToggle={toggle}
                onDelete={scheduleDelete}
              />
              {batchMode && (
                <div className="bg-surface border-line-1 shadow-float absolute bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-[14px] border px-3 py-2 whitespace-nowrap">
                  <span className="text-accent-text px-1.5 text-[12.5px] font-medium tabular-nums">
                    {t("batch.selected", { count: batchSelectedIds.size })}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={visibleIds.length === 0}
                    onClick={() => {
                      const allSelected =
                        visibleIds.length > 0 && visibleIds.every(id => batchSelectedIds.has(id));
                      setBatchSelectedIds(allSelected ? new Set() : new Set(visibleIds));
                    }}
                  >
                    {visibleIds.length > 0 && visibleIds.every(id => batchSelectedIds.has(id))
                      ? t("batch.deselectAll")
                      : t("batch.selectAll")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Check}
                    disabled={batchSelectedIds.size === 0}
                    onClick={() =>
                      void runBatchAction(
                        { action: "complete", ids: [...batchSelectedIds] },
                        { message: count => t("batch.completed", { count }) }
                      )
                    }
                  >
                    {t("common.complete")}
                  </Button>
                  <Menu
                    trigger={
                      <Button size="sm" variant="ghost" disabled={batchSelectedIds.size === 0}>
                        {t("action.reschedule")}
                      </Button>
                    }
                  >
                    <Menu.Item
                      icon={<Sun className="size-[14px]" strokeWidth={1.75} />}
                      onSelect={() =>
                        void runBatchAction({
                          action: "reschedule",
                          ids: [...batchSelectedIds],
                          dueAt: presetDueAt("today"),
                          preserveTime: true,
                        })
                      }
                    >
                      {t("action.today")}
                    </Menu.Item>
                    <Menu.Item
                      icon={<Sunrise className="size-[14px]" strokeWidth={1.75} />}
                      onSelect={() =>
                        void runBatchAction({
                          action: "reschedule",
                          ids: [...batchSelectedIds],
                          dueAt: presetDueAt("tomorrow"),
                          preserveTime: true,
                        })
                      }
                    >
                      {t("action.tomorrow")}
                    </Menu.Item>
                    <Menu.Item
                      icon={<CalendarClock className="size-[14px]" strokeWidth={1.75} />}
                      onSelect={() =>
                        void runBatchAction({
                          action: "reschedule",
                          ids: [...batchSelectedIds],
                          dueAt: presetDueAt("monday"),
                          preserveTime: true,
                        })
                      }
                    >
                      {t("action.nextMonday")}
                    </Menu.Item>
                    <Menu.Item
                      icon={<CalendarDays className="size-[14px]" strokeWidth={1.75} />}
                      onSelect={() =>
                        setCustomReschedule({ kind: "batch", ids: [...batchSelectedIds] })
                      }
                    >
                      {t("action.pickDate")}
                    </Menu.Item>
                    <Menu.Separator />
                    <Menu.Item
                      onSelect={() =>
                        void runBatchAction({
                          action: "reschedule",
                          ids: [...batchSelectedIds],
                          dueAt: null,
                        })
                      }
                    >
                      {t("batch.clearDue")}
                    </Menu.Item>
                  </Menu>
                  <Menu
                    trigger={
                      <Button size="sm" variant="ghost" disabled={batchSelectedIds.size === 0}>
                        {t("action.priority")}
                      </Button>
                    }
                  >
                    {TODO_PRIORITIES.map(level => (
                      <Menu.Item
                        key={level}
                        icon={
                          level !== "none" ? (
                            <PriorityIcon priority={level} className={PRIORITY_TONE[level].text} />
                          ) : undefined
                        }
                        onSelect={() =>
                          void runBatchAction({
                            action: "setPriority",
                            ids: [...batchSelectedIds],
                            priority: level,
                          })
                        }
                      >
                        {t(`priority.full.${level}`)}
                      </Menu.Item>
                    ))}
                  </Menu>
                  <Popover
                    open={batchTagOpen}
                    onOpenChange={open => {
                      setBatchTagOpen(open);
                      if (!open) setPendingBatchTags([]);
                    }}
                    placement="top"
                    className="w-[248px]"
                    trigger={
                      <Button size="sm" variant="ghost" disabled={batchSelectedIds.size === 0}>
                        {t("action.tags")}
                      </Button>
                    }
                  >
                    {batchTagOpen && (
                      <div className="flex flex-col">
                        <TagPickerPanel
                          selected={pendingBatchTags}
                          suggestions={derived.tagCounts}
                          onPick={tag =>
                            setPendingBatchTags(prev =>
                              prev.includes(tag) ? prev : [...prev, tag]
                            )
                          }
                        />
                        {pendingBatchTags.length > 0 && (
                          <div className="border-line-1 flex flex-wrap items-center gap-1 border-t px-2.5 py-2">
                            {pendingBatchTags.map(tag => (
                              <button
                                key={tag}
                                type="button"
                                onClick={() =>
                                  setPendingBatchTags(prev => prev.filter(item => item !== tag))
                                }
                                className="border-line-1 bg-surface text-ink-2 hover:text-ink-1 inline-flex h-[20px] items-center gap-1 rounded-full border px-2 text-[11px]"
                              >
                                <span>#{tag}</span>
                                <X className="size-2.5 opacity-70" strokeWidth={2} />
                              </button>
                            ))}
                          </div>
                        )}
                        <div className="border-line-1 flex justify-end gap-1.5 border-t px-2.5 py-2">
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={pendingBatchTags.length === 0}
                            onClick={() => {
                              const tags = [...pendingBatchTags];
                              setBatchTagOpen(false);
                              setPendingBatchTags([]);
                              void runBatchAction({
                                action: "addTags",
                                ids: [...batchSelectedIds],
                                tags,
                              });
                            }}
                          >
                            {t("batch.applyTags")}
                          </Button>
                        </div>
                      </div>
                    )}
                  </Popover>
                  <Menu
                    trigger={
                      <Button size="sm" variant="ghost" disabled={batchSelectedIds.size === 0}>
                        {t("action.move")}
                      </Button>
                    }
                  >
                    {groups.map(g => (
                      <Menu.Item
                        key={g.id}
                        icon={
                          g.systemType === "inbox" ? (
                            <Inbox className="text-accent-text size-[14px]" strokeWidth={1.85} />
                          ) : (
                            <GroupDot color={g.color} className="size-[7px]" />
                          )
                        }
                        onSelect={() =>
                          void runBatchAction({
                            action: "moveGroup",
                            ids: [...batchSelectedIds],
                            groupId: g.id,
                          })
                        }
                      >
                        {g.systemType === "inbox" ? t("nav.inbox") : g.title}
                      </Menu.Item>
                    ))}
                  </Menu>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-danger"
                    icon={Trash2}
                    disabled={batchSelectedIds.size === 0}
                    onClick={() => setBatchDeleteOpen(true)}
                  >
                    {t("common.delete")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={exitBatchMode}>
                    {t("batch.cancel")}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>

        <GroupDialog
          open={groupDialog !== null}
          group={groupDialog?.group ?? null}
          onClose={() => setGroupDialog(null)}
          onSubmit={async (title, color) => {
            if (groupDialog?.group) {
              await mutations.updateGroup(groupDialog.group.id, title, color);
              toast.success(t("group.updated"));
            } else {
              const created = await mutations.createGroup(title, color);
              setGroupFilter(created.id);
              toast.success(t("toast.createdGroup", { title: title }));
            }
          }}
        />
        <ConfirmDialog
          open={batchDeleteOpen}
          danger
          onOpenChange={open => !open && setBatchDeleteOpen(false)}
          title={t("batch.deleteTitle", { count: batchSelectedIds.size })}
          description={t("batch.deleteDesc")}
          confirmText={t("common.delete")}
          onConfirm={async () => {
            await runBatchAction(
              { action: "delete", ids: [...batchSelectedIds] },
              { isDelete: true }
            );
          }}
        />
        <Dialog
          open={customReschedule !== null}
          onOpenChange={open => {
            if (!open) setCustomReschedule(null);
          }}
          title={t("action.pickDateTitle")}
          width={336}
        >
          {customReschedule && (
            <div className="flex justify-center px-4 pb-4">
              <DatePickerPanel
                precision="day"
                clearable={customReschedule.kind !== "overdue"}
                value={
                  customReschedule.kind === "single" && customReschedule.entry.dueAt != null
                    ? toYmd(customReschedule.entry.dueAt)
                    : toYmd(now)
                }
                onCommit={value => {
                  const target = customReschedule;
                  setCustomReschedule(null);
                  if (!value) {
                    if (target.kind === "single") {
                      void mutations.updateItem(target.entry, { type: "normal", dueAt: null });
                    } else if (target.kind === "batch") {
                      void runBatchAction({
                        action: "reschedule",
                        ids: target.ids,
                        dueAt: null,
                      });
                    }
                    return;
                  }
                  const day = fromYmd(value);
                  if (target.kind === "single") {
                    reschedule(target.entry, day);
                  } else if (target.kind === "overdue") {
                    void handleRescheduleOverdueToDate(target.ids, day);
                  } else {
                    void runBatchAction({
                      action: "reschedule",
                      ids: target.ids,
                      dueAt: day,
                      preserveTime: true,
                    });
                  }
                }}
              />
            </div>
          )}
        </Dialog>
      </div>
    </MotionConfig>
  );
}

function EmptyGroups({
  archivedGroups,
  onCreate,
  onRestore,
}: {
  archivedGroups: TodoGroup[];
  onCreate(): void;
  onRestore(group: TodoGroup): void;
}) {
  useTodosI18n();
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-16 text-center">
      <p className="text-ink-2 text-[15px] font-medium">{t("group.empty")}</p>
      <p className="text-ink-3 text-[12.5px]">{t("group.emptyHint")}</p>
      <div className="mt-3 flex gap-2">
        <Button variant="primary" size="sm" icon={Plus} onClick={onCreate}>
          {t("nav.newGroup")}
        </Button>
        {archivedGroups.length > 0 && (
          <Menu
            trigger={
              <Button variant="secondary" size="sm" icon={ArchiveRestore}>
                {todosCount("count.restore", archivedGroups.length)}
              </Button>
            }
          >
            {archivedGroups.map(group => (
              <Menu.Item
                key={group.id}
                icon={<GroupDot color={group.color} className="size-[7px]" />}
                onSelect={() => onRestore(group)}
              >
                {group.title}
              </Menu.Item>
            ))}
          </Menu>
        )}
      </div>
    </div>
  );
}

function SummaryMessage({
  message,
  count = 0,
  highlight,
}: {
  message: Parameters<typeof todosTranslator.t>[0];
  count?: number;
  highlight?: string;
}) {
  useTodosI18n();
  const value = highlight ?? todosNumber(count);
  const parts = t(message, { count, amount: "\uFFFC", progress: "\uFFFC" }).split("\uFFFC");
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && <b className="text-ink-1 font-semibold">{value}</b>}
          {part}
        </Fragment>
      ))}
    </>
  );
}
