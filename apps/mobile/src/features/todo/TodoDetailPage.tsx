import type { TodoReminderAnchor } from "@tau/shared/reminders";
import { useTodoI18n, todoTranslator } from "./i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMobileContentKit } from "../../services/editorKit";
import {
  Bell,
  CalendarDays,
  Clock,
  Folder,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { PageHeader, PageHeaderButton } from "../../components/PageHeader";
import { Editor, type EditorRef } from "@tau/editor";
import type { Descendant } from "slate";
import * as tauri from "../../services/tauri";
import { getQueryClient } from "../../router";
import type { RecurrenceType, TodoItem, TodoPriority, TodoRecurrence } from "../../types";
import { SELECTABLE_TODO_TYPES, TODO_PRIORITIES } from "../../types";
import {
  EMPTY_EDITOR_CONTENT,
  getContentLength,
  isEditorContentEmpty,
  normalizeEditorContent,
} from "../cards/editorContentUtils";
import { useEditContent } from "../../hooks/useEditContent";
import { useEdgeFade } from "../../hooks/useScrollState";
import { clampText } from "../../utils/richTextText";
import { getTodayNormalized, buildRecurringHeatmap, type HeatmapCell } from "./recurrence";
import { toggleTodoComplete } from "./toggleComplete";
import { TodoCheck } from "./TodoCheck";
import {
  PRIORITY_TONE,
  PriorityIcon,
  TodoTagPill,
  normalizeTagList,
} from "./components/TodoPriorityBadge";
import { TagPickerSheet } from "./components/TagPickerSheet";
import { RecurrenceSheet, type RecurrenceFormValue } from "./components/RecurrenceSheet";
import { useLocalDay } from "../../hooks/useLocalDay";
import { useRecurringTaskStatus } from "./useRecurringTaskStatus";
import { useTodoStore } from "./store/useTodoStore";
import { useTodoGroups, useTodoItemById, useTodoItems, useTodoRecurrenceDays } from "./queries";
import { ActionSheet } from "../../components/ActionSheet";
import type { ActionSheetItem } from "../../components/ActionSheet";
import { DateTimePickerSheet } from "../../components/DateTimePickerSheet";
import { MobileConfirmDialog } from "../../components/MobileConfirmDialog";
import { useContentMention } from "../cards/editorExtensions/useContentMention";
import { useMobileEditorToolbarController } from "../cards/editorToolbar/useMobileEditorToolbarController";
import { ContentLinkPickerSheet } from "../cards/editorExtensions/ContentLinkPickerSheet";
import { MobileNoteLinksCard } from "../../components/MobileNoteLinksCard";
import { useOptionalPageInstanceContext } from "../../router/pageLifecycle";
import { useMobileEntityHostRevision } from "../../services/pluginEntities";
import { useI18n } from "@tau/i18n/react";
import {
  isDateOnlyTimestamp,
  reminderMessages,
  summarizeClockReminders,
  summarizeReminders,
} from "@tau/shared/reminders";
import { mobileI18n } from "../../services/i18n";
import { toast } from "../../components/toast";
import { ReminderSheet } from "../reminders/ReminderSheet";
import { TaskRemindersSheet } from "../reminders/TaskRemindersSheet";
import { isReminderConflictError, saveReminders, useReminders } from "../reminders/queries";

type TodoDetailPageProps = {
  todoId: number;
  groupId?: number;
  onBack: () => void;
  onError: (error: unknown, fallback: string) => void;
};

const TYPE_LABELS: Record<TodoItem["type"], string> = {
  get normal() {
    return todoTranslator.t("type.full.normal");
  },
  get deadline() {
    return todoTranslator.t("type.full.deadline");
  },
  get planned() {
    return todoTranslator.t("type.full.planned");
  },
  get recurring() {
    return todoTranslator.t("type.full.recurring");
  },
};

function formatShortDateTime(
  ts: number | null | undefined,
  locale: string,
  withYear = false
): string {
  if (!ts) return "";
  return new Intl.DateTimeFormat(locale, {
    year: withYear ? "numeric" : undefined,
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(ts);
}

function recurrenceTypeLabel(type: RecurrenceType): string {
  if (type === "daily") return todoTranslator.t("recurrence.daily");
  if (type === "weekdays") return todoTranslator.t("recurrence.weekdays");
  if (type === "weekly") return todoTranslator.t("recurrence.weekly");
  if (type === "monthly") return todoTranslator.t("recurrence.monthly");
  if (type === "yearly") return todoTranslator.t("recurrence.yearly");
  return todoTranslator.t("recurrence.custom");
}

export function TodoDetailPage({ todoId, onBack, onError }: TodoDetailPageProps) {
  const { t: translate, locale } = useTodoI18n();
  const { t: reminderT } = useI18n(reminderMessages, mobileI18n);
  const contentKit = useMobileContentKit("edit");
  const store = useTodoStore();
  const scrollRef = useRef<HTMLDivElement>(null);
  useEdgeFade(scrollRef);
  const itemQuery = useTodoItemById(todoId);
  const groupsQuery = useTodoGroups();
  const allItemsQuery = useTodoItems({ systemType: "all" });
  const current = itemQuery.data ?? null;
  const groups = groupsQuery.data ?? [];
  const tagSuggestions = useMemo(
    () => normalizeTagList((allItemsQuery.data ?? []).flatMap(item => item.tags ?? [])),
    [allItemsQuery.data]
  );
  const recurringStatus = useRecurringTaskStatus(current);
  const today = useLocalDay();
  const historyStart = useMemo(() => {
    const date = new Date(today);
    date.setDate(date.getDate() - 29);
    return date.getTime();
  }, [today]);
  const recurrenceDaysQuery = useTodoRecurrenceDays(
    current?.type === "recurring" ? [todoId] : [],
    historyStart,
    today
  );
  const heatmap = useMemo(
    () => buildRecurringHeatmap(recurrenceDaysQuery.data?.[todoId] ?? [], today),
    [recurrenceDaysQuery.data, todoId, today]
  );
  const recurrenceCompletions = (recurrenceDaysQuery.data?.[todoId] ?? []).filter(
    day => day.completedAt != null || day.skipped
  );

  const [title, setTitle] = useState("");
  const [descriptionContentId, setDescriptionContentId] = useState<number | null>(null);

  // Sheets
  const [groupSheetOpen, setGroupSheetOpen] = useState(false);
  const [typeSheetOpen, setTypeSheetOpen] = useState(false);
  const [prioritySheetOpen, setPrioritySheetOpen] = useState(false);
  const [tagsSheetOpen, setTagsSheetOpen] = useState(false);
  const [dueTimeSheetOpen, setDueTimeSheetOpen] = useState(false);
  const [recurrenceSheetOpen, setRecurrenceSheetOpen] = useState(false);
  const [reminderSheetOpen, setReminderSheetOpen] = useState(false);
  const [expectedReminderOffsets, setExpectedReminderOffsets] = useState<number[] | undefined>(
    undefined
  );
  const [expectedReminderAnchor, setExpectedReminderAnchor] = useState<TodoReminderAnchor>();
  // 任何提醒或待办更新都会刷新 updateTime，避免只改第 2 条提醒时漏刷新
  const reminders = useReminders("todo", todoId, current?.updateTime);

  // 更多操作 / 删除
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TodoItem | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  // 描述编辑器挂载闸门：内容首载完成前不挂载；挂载后 key 恒为 todoId——
  // 否则「新描述首字符落库（contentId null→N）/外部内容同步」会改变 key，
  // 把正在输入的 Slate 编辑器整树重建、丢焦点
  const [descriptionEditorReady, setDescriptionEditorReady] = useState(false);
  const descriptionEditorRef = useRef<EditorRef | null>(null);
  const descriptionToolbar = useMobileEditorToolbarController({ editorRef: descriptionEditorRef });
  const page = useOptionalPageInstanceContext();
  const hostRevision = useMobileEntityHostRevision();
  const mentionDocument = useMemo(
    () => ({ todoId, createdAt: current?.createTime, descriptionEditorReady, hostRevision }),
    [todoId, current?.createTime, descriptionEditorReady, hostRevision]
  );

  const titleTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const {
    content,
    loading: descriptionLoading,
    saving: descriptionSaving,
    issue: descriptionSaveIssue,
    handleEditorContentChange,
  } = useEditContent(descriptionContentId ?? undefined, {
    onContentSync: next => {
      if (current) {
        store.patchItemDescriptionContent(current.id, current.groupId, next);
      }
    },
  });
  useContentMention({
    editorRef: descriptionEditorRef,
    documentKey: mentionDocument,
    enabled:
      Boolean(current && contentKit) &&
      descriptionEditorReady &&
      !descriptionLoading &&
      !deleteLoading &&
      page?.phase !== "paused",
    onRequest: descriptionToolbar.openContentMention,
  });

  // 字段级依赖：invalidate 后 current 引用变化但值未变时，不回灌覆盖用户正在输入的内容
  const currentId = current?.id;
  const currentTitle = current?.title;
  const currentDescriptionContentId = current?.descriptionContentId;
  useEffect(() => {
    if (currentId == null) return;
    setTitle(currentTitle ?? "");
    setDescriptionContentId(currentDescriptionContentId ?? null);
  }, [currentId, currentTitle, currentDescriptionContentId]);

  useEffect(() => {
    if (current || !itemQuery.error) return;
    onError(itemQuery.error, todoTranslator.t("error.detail"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, itemQuery.error]);

  // 标题 textarea 自增高（rows=1 起点，换行自动撑高）
  useEffect(() => {
    const el = titleTextareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);

  useEffect(() => {
    if (!descriptionLoading) setDescriptionEditorReady(true);
  }, [descriptionLoading]);

  // onError 入 ref：父层内联回调的引用变化不应触发记录重复拉取
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  useEffect(() => {
    const error = recurrenceDaysQuery.error ?? recurringStatus.error;
    if (error) onErrorRef.current(error, todoTranslator.t("error.records"));
  }, [recurrenceDaysQuery.error, recurringStatus.error]);

  const handleSaveTitle = async () => {
    if (!current) return;
    const trimmed = title.trim();
    if (!trimmed || trimmed === current.title) {
      setTitle(current.title);
      return;
    }
    try {
      await store.updateItem({ id: current.id, title: trimmed });
    } catch (error) {
      onError(error, todoTranslator.t("error.title"));
      setTitle(current.title);
    }
  };

  const handleUpdateItemField = async (
    patch: Partial<{
      type: TodoItem["type"];
      startAt: number | null;
      dueAt: number | null;
      remindBefore: number | null;
      priority: TodoPriority;
      tags: string[];
    }>
  ) => {
    if (!current) return;
    try {
      await store.updateItem({ id: current.id, ...patch });
      return true;
    } catch (error) {
      onError(error, todoTranslator.t("error.update"));
      return false;
    }
  };

  const handleMoveGroup = async (toGroupId: number) => {
    if (!current || toGroupId === current.groupId) return;
    try {
      await store.moveAndReorder({
        id: current.id,
        toGroupId,
        toParentId: current.parentId,
      });
    } catch (error) {
      onError(error, todoTranslator.t("error.update"));
    }
  };

  const handleDescriptionChange = async (nextContent: Descendant[]) => {
    if (!current) return;
    const normalized = normalizeEditorContent(nextContent);
    store.patchItemDescriptionContent(current.id, current.groupId, normalized);
    if (descriptionContentId != null && descriptionContentId > 0) {
      handleEditorContentChange(normalized);
      return;
    }
    if (isEditorContentEmpty(normalized)) return;
    try {
      const contentId = await tauri.createContent({
        content: normalized,
        count: getContentLength(normalized),
      });
      await store.updateItem({
        id: current.id,
        descriptionContentId: contentId,
      });
      setDescriptionContentId(contentId);
    } catch (error) {
      onError(error, todoTranslator.t("error.note"));
    }
  };

  const handleEnsureRecurrence = async (): Promise<TodoRecurrence> => {
    if (!current) throw new Error("TODO_NOT_FOUND: todo item does not exist");
    const existing = await tauri.todoGetRecurrenceByItem(current.id);
    if (existing) return existing;
    return await tauri.todoCreateRecurrence({
      todoItemId: current.id,
      type: "daily",
      interval: 1,
      startDate: getTodayNormalized(),
    });
  };

  const handleToggleTodayRecurring = async () => {
    if (!current || current.type !== "recurring") return;
    try {
      const recurrence = await handleEnsureRecurrence();
      const today = getTodayNormalized();
      const days = await tauri.todoGetRecurrenceDays([current.id], today, today);
      if (days[current.id]?.length && days[current.id].every(day => day.completedAt != null)) {
        await tauri.todoUncompleteRecurrence(recurrence.id, today);
      } else {
        await tauri.todoCompleteRecurrence(recurrence.id, today);
      }
      // 直调 tauri 绕过了 store 封装，手动失效缓存让列表与统计同步刷新
      getQueryClient().invalidateQueries({ queryKey: ["todo"] });
    } catch (error) {
      onError(error, todoTranslator.t("error.checkin"));
    }
  };

  const handleSkipTodayRecurring = async () => {
    if (!current || current.type !== "recurring") return;
    try {
      const recurrence = await handleEnsureRecurrence();
      const today = getTodayNormalized();
      if (recurringStatus.isTodaySkipped) {
        await tauri.todoUncompleteRecurrence(recurrence.id, today);
      } else {
        await tauri.todoSkipRecurrence(recurrence.id, today);
      }
      getQueryClient().invalidateQueries({ queryKey: ["todo"] });
    } catch (error) {
      onError(error, todoTranslator.t("error.checkin"));
    }
  };

  const handleSaveRecurrenceRule = async (value: RecurrenceFormValue) => {
    if (!current) return;
    try {
      if (recurringStatus.recurrence) {
        await tauri.todoUpdateRecurrence({
          id: recurringStatus.recurrence.id,
          type: value.type,
          interval: value.interval,
          weekdays: value.weekdays,
          monthDay: value.monthDay,
          yearMonth: value.yearMonth,
          yearDay: value.yearDay,
          excludeHolidays: value.excludeHolidays,
          startDate: value.startDate,
          endDate: value.endDate,
          maxOccurrences: value.maxOccurrences,
        });
      } else {
        await tauri.todoCreateRecurrence({
          todoItemId: current.id,
          type: value.type,
          interval: value.interval,
          weekdays: value.weekdays,
          monthDay: value.monthDay,
          yearMonth: value.yearMonth,
          yearDay: value.yearDay,
          excludeHolidays: value.excludeHolidays,
          startDate: value.startDate,
          endDate: value.endDate,
          maxOccurrences: value.maxOccurrences,
        });
      }
      getQueryClient().invalidateQueries({ queryKey: ["todo"] });
    } catch (error) {
      onError(error, todoTranslator.t("error.recurrenceSave"));
      throw error;
    }
  };

  const handleRemoveRecurrenceRule = async () => {
    if (!current) return;
    try {
      await tauri.todoDeleteRecurrenceByItem(current.id);
      await store.updateItem({ id: current.id, type: "normal" });
      getQueryClient().invalidateQueries({ queryKey: ["todo"] });
    } catch (error) {
      onError(error, todoTranslator.t("error.recurrenceRemove"));
      throw error;
    }
  };

  const handleHeatmapClick = async (cell: HeatmapCell) => {
    if (!recurringStatus.recurrence || cell.date > getTodayNormalized()) return;
    try {
      if (cell.status === "completed" || cell.status === "skipped") {
        await tauri.todoUncompleteRecurrence(recurringStatus.recurrence.id, cell.date);
      } else {
        await tauri.todoCompleteRecurrence(recurringStatus.recurrence.id, cell.date);
      }
      getQueryClient().invalidateQueries({ queryKey: ["todo"] });
    } catch (error) {
      onError(error, todoTranslator.t("error.heatmap"));
    }
  };

  const typeSheetItems: ActionSheetItem[] = SELECTABLE_TODO_TYPES.map(t => ({
    label: TYPE_LABELS[t],
    selected: current?.type === t,
    onClick: () => void handleUpdateItemField({ type: t }),
  }));

  const handleDeleteItem = async () => {
    if (!deleteTarget || deleteLoading) return;
    setDeleteLoading(true);
    try {
      // 与列表页一致：级联删除子任务，叶子节点等价普通删除
      await store.deleteItemCascade(deleteTarget.id);
      setDeleteTarget(null);
      onBack();
    } catch (error) {
      onError(error, todoTranslator.t("error.delete"));
    } finally {
      setDeleteLoading(false);
    }
  };

  const moreSheetItems: ActionSheetItem[] = current
    ? [
        {
          label: translate("action.delete"),
          danger: true,
          icon: <Trash2 size={18} />,
          onClick: () => setDeleteTarget(current),
        },
      ]
    : [];

  const dueAllDay = current?.dueAt != null && isDateOnlyTimestamp(current.dueAt);
  const reminderOffsets =
    current?.remindBefore != null ? (reminders.data ?? [current.remindBefore]) : [];
  const reminderLabel =
    current?.type === "recurring"
      ? summarizeClockReminders(reminderOffsets, { locale })
      : summarizeReminders(reminderOffsets, dueAllDay, { locale });

  const openReminderSheet = () => {
    if (!current) return;
    setExpectedReminderAnchor({
      type: current.type,
      dueAt: current.dueAt ?? null,
      createTime: current.createTime,
    });
    setExpectedReminderOffsets([...reminderOffsets]);
    setReminderSheetOpen(true);
  };

  const handleSaveTodoReminders = async (offsets: number[]): Promise<boolean> => {
    if (!current) return false;
    try {
      const saved = await saveReminders(
        "todo",
        current.id,
        offsets,
        expectedReminderOffsets,
        expectedReminderAnchor
      );
      setExpectedReminderOffsets(saved);
      return true;
    } catch (error) {
      if (isReminderConflictError(error)) {
        setReminderSheetOpen(false);
        void reminders.refetch();
        toast.info(reminderT("ui.conflict"));
        return false;
      }
      onError(error, todoTranslator.t("error.reminder"));
      return false;
    }
  };

  if (itemQuery.isLoading && !current) {
    return (
      <div className="mobile-kb-screen bg-page fixed inset-0 z-50 flex flex-col">
        <PageHeader title={translate("detail.title")} onBack={onBack} />
        <div className="text-ink-3 flex flex-1 items-center justify-center text-sm">
          {translate("loading")}
        </div>
      </div>
    );
  }

  if (!current) {
    return (
      <div className="mobile-kb-screen bg-page fixed inset-0 z-50 flex flex-col">
        <PageHeader title={translate("detail.title")} onBack={onBack} />
        <div className="text-ink-3 flex flex-1 items-center justify-center text-sm">
          {translate("detail.missing")}
        </div>
      </div>
    );
  }

  // ── B1 沉浸式布局派生状态 ──
  const isOverdue = !current.isCompleted && current.dueAt != null && current.dueAt < Date.now();
  // 主完成态：recurring 走「今日打卡」语义，其余类型走条目完成态
  const mainDone =
    current.type === "recurring" ? recurringStatus.isTodayCompleted : current.isCompleted;
  const mainLabel =
    current.type === "recurring"
      ? mainDone
        ? translate("action.undoToday")
        : translate("action.today")
      : mainDone
        ? translate("action.undoComplete")
        : translate("action.markComplete");

  const handleToggleMain = () => {
    if (current.type === "recurring") {
      void handleToggleTodayRecurring();
      return;
    }
    void toggleTodoComplete(current, !current.isCompleted, onError);
  };

  const chipBaseClass =
    "inline-flex items-center gap-1 rounded-full px-2.5 py-[6px] text-[11.5px] font-extrabold transition-transform active:scale-95";

  return (
    <div className="mobile-kb-screen bg-page fixed inset-0 z-50 flex flex-col">
      <PageHeader
        title={translate("detail.title")}
        onBack={onBack}
        actions={
          <PageHeaderButton
            icon={<MoreHorizontal />}
            aria-label={translate("action.more")}
            onClick={() => setMoreSheetOpen(true)}
          />
        }
      />

      {/* 底部安全区由常显操作条承载，滚动区末尾只留呼吸；渐隐带在操作条上缘 */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          data-page-footer
          className="edge-fade-scroll mobile-page-scroll flex-1 overflow-y-auto overscroll-contain"
        >
          {/* 标题编辑区：大完成圈 + 无边框标题输入 */}
          <div className="flex items-start gap-3 px-4 pt-3.5">
            <div className="mt-0.5">
              <TodoCheck
                size="lg"
                checked={mainDone}
                recurring={current.type === "recurring"}
                overdue={isOverdue}
                aria-label={
                  mainDone ? translate("action.uncomplete") : translate("action.complete")
                }
                onToggle={handleToggleMain}
              />
            </div>
            <textarea
              ref={titleTextareaRef}
              value={title}
              rows={1}
              onChange={event => setTitle(event.target.value)}
              onBlur={() => {
                void handleSaveTitle();
              }}
              onKeyDown={event => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
              placeholder={translate("detail.taskTitle")}
              className="text-ink-1 placeholder:text-ink-3 min-h-[27px] flex-1 resize-none border-none bg-transparent py-0 text-[18px] leading-[1.5] font-extrabold outline-none"
            />
          </div>

          {/* 属性胶囊行：分组 / 类型 / 优先级 / 截止或周期 / 提醒（已移除退役的 startAt 选择器） */}
          <div className="flex flex-wrap gap-1.5 pt-3 pr-4 pb-1 pl-[55px]">
            {groups.length > 0 && current.parentId == null ? (
              <button
                type="button"
                onClick={() => setGroupSheetOpen(true)}
                className={`${chipBaseClass} bg-surface border-line-1 text-ink-2 border`}
              >
                <Folder size={12} />
                {groups.find(g => g.id === current.groupId)?.title ?? translate("group.choose")}
              </button>
            ) : null}
            {current.type !== "recurring" ? (
              <button
                type="button"
                onClick={() => {
                  void handleUpdateItemField({ type: "recurring" }).then(ok => {
                    if (ok) setRecurrenceSheetOpen(true);
                  });
                }}
                className={`${chipBaseClass} bg-page text-ink-3`}
              >
                <RefreshCw size={12} />
                {translate("repeat.toggle")}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setPrioritySheetOpen(true)}
              className={`${chipBaseClass} ${PRIORITY_TONE[current.priority ?? "none"].chip}`}
            >
              {current.priority && current.priority !== "none" ? (
                <PriorityIcon priority={current.priority} />
              ) : null}
              {current.priority && current.priority !== "none"
                ? translate(`priority.full.${current.priority}`)
                : translate("priority.set")}
            </button>
            {current.type === "planned" && current.startAt ? (
              <span className={`${chipBaseClass} bg-tag-2-soft text-tag-2`}>
                <CalendarDays size={12} />
                {formatShortDateTime(current.startAt, locale)}
              </span>
            ) : null}
            {current.type !== "recurring" && (
              <>
                <button
                  type="button"
                  onClick={() => setDueTimeSheetOpen(true)}
                  className={`${chipBaseClass} ${
                    current.dueAt
                      ? isOverdue
                        ? "bg-tag-5-soft text-tag-5"
                        : "bg-tag-1-soft text-tag-1"
                      : "bg-page text-ink-3"
                  }`}
                >
                  <Clock size={12} />
                  {current.dueAt
                    ? isOverdue
                      ? translate("due.overdue", {
                          date: formatShortDateTime(current.dueAt, locale),
                        })
                      : formatShortDateTime(current.dueAt, locale)
                    : translate("due.set")}
                </button>
                <button
                  type="button"
                  onClick={openReminderSheet}
                  className={`${chipBaseClass} ${
                    current.remindBefore != null
                      ? "bg-accent-soft text-accent-text"
                      : "bg-page text-ink-3"
                  }`}
                >
                  <Bell size={12} />
                  {reminderLabel}
                </button>
              </>
            )}
            {current.type === "recurring" && (
              <button
                type="button"
                onClick={() => setRecurrenceSheetOpen(true)}
                className={`${chipBaseClass} bg-tag-1-soft text-tag-1`}
              >
                <RefreshCw size={12} />
                {recurringStatus.recurrence
                  ? translate("recurrence.summary", {
                      type: recurrenceTypeLabel(recurringStatus.recurrence.type),
                      amount: Math.max(1, recurringStatus.recurrence.interval).toLocaleString(
                        locale
                      ),
                    })
                  : translate("recurrence.configure")}
              </button>
            )}
            {current.type === "recurring" && (
              <button
                type="button"
                onClick={openReminderSheet}
                className={`${chipBaseClass} ${
                  reminderOffsets.length > 0
                    ? "bg-accent-soft text-accent-text"
                    : "bg-page text-ink-3"
                }`}
              >
                <Bell size={12} />
                {reminderLabel}
              </button>
            )}
          </div>

          {/* 标签行 */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1.5 pr-4 pb-0.5 pl-[55px]">
            {(current.tags ?? []).map(tag => (
              <TodoTagPill
                key={tag}
                tag={tag}
                onRemove={() =>
                  void handleUpdateItemField({
                    tags: (current.tags ?? []).filter(t => t !== tag),
                  })
                }
              />
            ))}
            <button
              type="button"
              onClick={() => setTagsSheetOpen(true)}
              className="border-line-1 text-ink-3 active:text-ink-1 inline-flex h-[22px] items-center gap-0.5 rounded-full border border-dashed px-2 text-[11px] font-bold"
            >
              <Plus size={11} />
              {translate("tags.add")}
            </button>
          </div>

          {/* 元信息小字：创建/完成时间，与胶囊行左对齐（非交互，弱化为辅助信息） */}
          <div className="text-ink-3 pt-1.5 pr-4 pl-[55px] text-[10.5px] leading-4">
            {translate("date.created", {
              date: formatShortDateTime(current.createTime, locale, true) || "-",
            })}
            {current.completedAt
              ? ` · ${translate("date.completed", { date: formatShortDateTime(current.completedAt, locale, true) })}`
              : ""}
          </div>

          {current.type === "recurring" && (
            <section className="card mx-4 mt-3 p-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-ink-1 text-sm font-bold">
                    {translate("recurrence.title")}
                  </div>
                  <div className="text-ink-2 text-xs">
                    {recurringStatus.recurrence
                      ? translate("recurrence.records", {
                          count: recurrenceCompletions.length,
                          amount: recurrenceCompletions.length.toLocaleString(locale),
                        })
                      : translate("recurrence.none")}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void handleSkipTodayRecurring();
                    }}
                    className={`rounded-full px-3.5 py-2 text-xs font-bold transition-transform active:scale-95 ${
                      recurringStatus.isTodaySkipped
                        ? "bg-warn-soft text-warn"
                        : "border-line-1 bg-page text-ink-2 border"
                    }`}
                  >
                    {recurringStatus.isTodaySkipped
                      ? translate("action.skippedToday")
                      : translate("action.skipToday")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handleToggleTodayRecurring();
                    }}
                    className={`rounded-full px-4 py-2 text-xs font-bold transition-transform active:scale-95 ${
                      recurringStatus.isTodayCompleted
                        ? "bg-tag-1-soft text-tag-1"
                        : "bg-accent shadow-lift text-ink-inverse"
                    }`}
                  >
                    {recurringStatus.isTodayCompleted
                      ? translate("action.undoToday")
                      : translate("action.today")}
                  </button>
                </div>
              </div>
              {recurringStatus.isLoading ? (
                <div className="text-ink-2 mt-3 text-xs">{translate("recurrence.loading")}</div>
              ) : (
                <div className="text-ink-2 mt-2 text-xs">
                  {translate(
                    recurringStatus.isTodayScheduled ? "recurrence.scheduled" : "recurrence.off",
                    {
                      status: translate(
                        recurringStatus.isTodayCompleted
                          ? "recurrence.done"
                          : recurringStatus.isTodaySkipped
                            ? "recurrence.skipped"
                            : "recurrence.open"
                      ),
                    }
                  )}
                </div>
              )}
              {heatmap.length > 0 && (
                <div className="mt-3">
                  <div className="mb-1 flex gap-1">
                    {heatmap.map((cell, index) => (
                      <div key={cell.date} className="text-ink-3 flex-1 text-center text-[9px]">
                        {index % 5 === 0 ? new Date(cell.date).getDate() : ""}
                      </div>
                    ))}
                  </div>
                  <div
                    className="grid gap-1"
                    style={{
                      gridTemplateColumns: `repeat(${heatmap.length}, 1fr)`,
                    }}
                  >
                    {heatmap.map(cell => (
                      <button
                        key={cell.date}
                        type="button"
                        onClick={() => {
                          void handleHeatmapClick(cell);
                        }}
                        className={`h-6 rounded-lg transition-transform active:scale-90 ${
                          cell.status === "completed"
                            ? "bg-tag-1"
                            : cell.status === "skipped"
                              ? "bg-tag-4"
                              : cell.status === "missed"
                                ? "bg-tag-5"
                                : "bg-line-1"
                        }`}
                        title={new Date(cell.date).toLocaleDateString(locale)}
                      />
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          <div className="bg-line-1 mx-4 my-3.5 h-px" />

          {/* 描述：全宽内联编辑区，无小标题——语义由 placeholder 表达；
            Editor 默认 readonly=true，必须显式传 false，key 恒为 todoId 靠挂载闸门保证 initValue 拿到首载内容；
            仅在有状态要表达（保存中/失败）时出现一行轻提示 */}
          <section className="px-4">
            {descriptionSaveIssue ? (
              <div className="text-tag-5 pb-1 text-xs font-bold">
                {translate("detail.saveRetry")}
              </div>
            ) : descriptionSaving ? (
              <div className="text-ink-3 pb-1 text-xs font-bold">{translate("detail.saving")}</div>
            ) : null}
            <div className="min-h-[200px]">
              {descriptionEditorReady && contentKit ? (
                <Editor
                  kit={contentKit}
                  key={`todo-description-${todoId}`}
                  ref={descriptionEditorRef}
                  initValue={normalizeEditorContent(content ?? EMPTY_EDITOR_CONTENT)}
                  readonly={deleteLoading}
                  showDragHandle={false}
                  placeHolder={translate("detail.note")}
                  onChange={next => {
                    void handleDescriptionChange(next);
                    descriptionToolbar.syncSelection();
                  }}
                  onSelectionChange={descriptionToolbar.syncSelection}
                />
              ) : (
                <div className="text-ink-3 grid h-[200px] place-items-center text-[13px]">
                  {translate("detail.loadingNote")}
                </div>
              )}
            </div>
          </section>

          <section className="px-4 pt-2 pb-6">
            <MobileNoteLinksCard
              ownerType="todo"
              ownerId={todoId}
              titleLabel={translate("notes.title")}
              addLabel={translate("notes.add")}
              emptyLabel={translate("notes.empty")}
              removeLabel={translate("notes.remove")}
              openErrorLabel={translate("notes.missing")}
              kindLabels={{
                card: translate("notes.kind.card"),
                article: translate("notes.kind.article"),
                document: translate("notes.kind.document"),
                project_item: translate("notes.kind.document"),
                "project-item": translate("notes.kind.document"),
                diary: translate("notes.kind.diary"),
                "diary-moment": translate("notes.kind.diary"),
                content: translate("notes.kind.content"),
              }}
            />
          </section>
        </div>
      </div>

      {/* 底部操作条：完成/打卡主操作（mobile-kb-screen 随键盘收缩视口自动上移） */}
      <ContentLinkPickerSheet
        open={descriptionToolbar.isContentLinkPickerOpen}
        intent={descriptionToolbar.contentLinkPickerIntent}
        onClose={descriptionToolbar.handleCloseContentLinkPicker}
        onSelect={descriptionToolbar.handleSelectContentLink}
      />
      <div className="border-line-1 bg-surface flex shrink-0 items-center gap-2.5 border-t px-4 pt-2.5 pb-[calc(10px+var(--mobile-screen-safe-bottom))]">
        <button
          type="button"
          onClick={handleToggleMain}
          className={`h-11 flex-1 rounded-full text-sm font-bold transition-transform active:scale-[0.98] ${
            mainDone ? "bg-tag-1-soft text-tag-1" : "shadow-lift text-ink-inverse bg-accent"
          }`}
        >
          {mainLabel}
        </button>
      </div>

      {/* 类型选择 */}
      <ActionSheet
        open={typeSheetOpen}
        title={translate("type.choose")}
        items={typeSheetItems}
        onClose={() => setTypeSheetOpen(false)}
      />

      {/* 提醒选择：重复待办用多钟点面板，其余沿用提前量多选面板 */}
      {current.type === "recurring" ? (
        <TaskRemindersSheet
          open={reminderSheetOpen}
          mode="clock"
          value={reminderOffsets}
          onCommit={handleSaveTodoReminders}
          onClose={() => setReminderSheetOpen(false)}
        />
      ) : (
        <ReminderSheet
          open={reminderSheetOpen}
          value={reminderOffsets}
          allDay={dueAllDay}
          anchor={current.dueAt ?? null}
          onChange={offsets => {
            void handleSaveTodoReminders(offsets);
          }}
          onClose={() => setReminderSheetOpen(false)}
        />
      )}

      {/* 更多操作 */}
      <ActionSheet
        open={moreSheetOpen}
        title={current.title}
        kind={translate("task")}
        items={moreSheetItems}
        onClose={() => setMoreSheetOpen(false)}
      />

      <MobileConfirmDialog
        open={deleteTarget !== null}
        title={translate("action.delete")}
        description={translate("delete.tree", { title: clampText(deleteTarget?.title ?? "", 18) })}
        danger
        loading={deleteLoading}
        onCancel={() => {
          if (deleteLoading) return;
          setDeleteTarget(null);
        }}
        onConfirm={() => {
          void handleDeleteItem();
        }}
      />

      {/* 分组选择 */}
      <ActionSheet
        open={groupSheetOpen}
        title={translate("group.move")}
        items={groups.map(group => ({
          label: group.title,
          selected: current.groupId === group.id,
          onClick: () => void handleMoveGroup(group.id),
        }))}
        onClose={() => setGroupSheetOpen(false)}
      />

      {/* 优先级选择 */}
      <ActionSheet
        open={prioritySheetOpen}
        title={translate("priority.choose")}
        items={TODO_PRIORITIES.map(priority => ({
          label: translate(`priority.full.${priority}`),
          selected: (current.priority ?? "none") === priority,
          onClick: () => void handleUpdateItemField({ priority }),
        }))}
        onClose={() => setPrioritySheetOpen(false)}
      />

      {/* 标签管理 */}
      <TagPickerSheet
        open={tagsSheetOpen}
        value={current.tags ?? []}
        suggestions={tagSuggestions}
        onChange={tags => handleUpdateItemField({ tags })}
        onClose={() => setTagsSheetOpen(false)}
      />

      {/* 周期规则编辑器 */}
      <RecurrenceSheet
        open={recurrenceSheetOpen}
        recurrence={recurringStatus.recurrence}
        onSave={handleSaveRecurrenceRule}
        onRemove={handleRemoveRecurrenceRule}
        onClose={() => setRecurrenceSheetOpen(false)}
      />

      {/* 截止时间（未设置时默认落到今天 18:00；普通任务设截止自动切为截止任务，清空切回普通） */}
      <DateTimePickerSheet
        open={dueTimeSheetOpen}
        title={translate("date.due")}
        value={current.dueAt ?? null}
        defaultHour={18}
        onConfirm={timestamp => {
          const anchorKindChanged =
            current.dueAt != null &&
            isDateOnlyTimestamp(current.dueAt) !== isDateOnlyTimestamp(timestamp);
          void handleUpdateItemField({
            dueAt: timestamp,
            ...(current.type === "normal" ? { type: "deadline" as const } : {}),
            ...(anchorKindChanged ? { remindBefore: null } : {}),
          });
          setDueTimeSheetOpen(false);
        }}
        onClear={() => {
          void handleUpdateItemField({
            dueAt: null,
            remindBefore: null,
            ...(current.type === "deadline" ? { type: "normal" as const } : {}),
          });
          setDueTimeSheetOpen(false);
        }}
        onClose={() => setDueTimeSheetOpen(false)}
      />
    </div>
  );
}

export default TodoDetailPage;
