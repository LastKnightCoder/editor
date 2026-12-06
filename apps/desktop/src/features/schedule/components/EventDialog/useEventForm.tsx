/**
 * 日程表单（EventDialog 新建 / EventDrawer 查看编辑共用）：表单状态、保存换算与字段 JSX。
 *
 * 时间：起止各一个 DatePicker——定时日程 precision="minute"（"YYYY-MM-DD HH:mm"），
 * 全天 precision="day"；表单内部仍按 日期字符串 + "HH:mm" 分存，保存时换算回
 * 时间戳 + 分钟数（数据契约不变）。
 * 系统日历日程（番茄钟 / 待办同步）锁定日历、全天、时间、颜色，不可删除；
 * 待办日程（系统物化 + 用户日历里的安排）另锁标题——标题跟随待办（改待办标题时主进程同步）。
 * 删除不二次确认，走 pendingDeleteStore 的 Toast 撤销。
 * 新建时可切到「待办」：建普通待办（项目 + 优先级）并把它安排进这个时段，颜色 / 备注不适用。
 */

import { scheduleText, scheduleValue, useScheduleI18n } from "../../i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getContentKit } from "@/services/editorKit";
import dayjs from "dayjs";
import type { Descendant } from "slate";
import { Editor, type EditorRef } from "@tau/editor";
import {
  AlarmClock,
  Bell,
  CalendarDays,
  ChevronDown,
  Folder,
  Link2,
  MapPin,
  NotebookText,
  Repeat,
  SignalHigh,
  Palette,
  Sun,
} from "lucide-react";
import {
  Button,
  DatePicker,
  Input,
  Segmented,
  Select,
  Switch,
  cn,
  toast,
  type SelectOption,
} from "@tau/ui";
import { promptAppUpgradeFromError } from "@/app/upgradePromptStore";
import { PROJECT_COLORS, type ProjectColorName } from "@/constants/project-colors";
import type {
  CalendarEvent,
  CalendarEventRecurrence,
  CalendarRecurrenceScope,
  CreateCalendarEvent,
  TodoPriority,
  TodoScheduleSlot,
  UpdateCalendarEvent,
} from "@/types";
import { EventRecurrenceField, RecurrenceScopeDialog } from "./EventRecurrenceField";
import { EventNoteLinksSection } from "./EventNoteLinksSection";
import { richTextPlainText } from "@tau/shared/rich-text-text";
import { summarizeReminders } from "@tau/shared/reminders";
import { ReminderMenu } from "@/components/ReminderMenu";
import { TONE, toneStyle } from "../../eventTone";
import {
  useCalendarCatalog,
  useCalendarKinds,
  useEventContent,
  useEventReminders,
  useScheduleCommands,
  useScheduleMutations,
} from "../../queries";
import { scheduleEventDelete } from "../../pendingDeleteStore";
import { useScheduleStore, type NewEntryKind } from "../../uiStore";
import { scheduleCreatedTodoToast } from "../../todoFeedback";
import { useTodoGroups } from "@/features/todos/queries";
import { GroupDot, PriorityIcon, PRIORITY_TONE } from "@/features/todos/components/TodoBits";
import { useTodosI18n } from "@/features/todos/i18n";
import { ScheduleError } from "../../errors";
import { LocationActions, LocationInput } from "../LocationInput";

const FORM_PRIORITIES: readonly TodoPriority[] = ["none", "low", "medium", "high"];

interface FormValues {
  title: string;
  calendarId: number;
  startDate: string;
  endDate: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  recurrence: CalendarEventRecurrence | null;
  location: string;
  color: ProjectColorName | null;
  description: Descendant[];
  reminders: number[];
  kind: NewEntryKind;
  groupId: number | null;
  priority: TodoPriority;
}

function formSnapshot(value: FormValues) {
  return JSON.stringify([
    value.title,
    value.calendarId,
    value.startDate,
    value.endDate,
    value.allDay ? "" : value.startTime,
    value.allDay ? "" : value.endTime,
    value.allDay,
    value.recurrence,
    value.location.trim(),
    value.color,
    richTextPlainText(value.description),
    value.reminders,
    value.kind,
    value.groupId,
    value.priority,
  ]);
}

const DEFAULT_CONTENT: Descendant[] = [
  {
    type: "paragraph",
    children: [{ type: "formatted", text: "" }],
  },
];

const toHHmm = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

/**
 * editingEvent：id 为 0 即新建；onDone：保存成功后调用（关闭容器）。
 * autoFocusTitle：标题输入框挂 data-autofocus（模态弹窗落初始焦点用）。
 */
export function useEventForm(
  editingEvent: CalendarEvent | null,
  onDone: () => void,
  { autoFocusTitle = false }: { autoFocusTitle?: boolean } = {}
) {
  const { locale } = useScheduleI18n();

  const { calendars } = useCalendarCatalog();
  const mutations = useScheduleMutations();
  const {
    createEvent,
    updateEvent,
    updateRecurringEvent,
    deleteEvent,
    deleteRecurringEvent,
    setEventReminders,
    createTodoEvent,
  } = mutations;
  const { t: todoText } = useTodosI18n();
  const { commands, assertCurrentDatabase } = useScheduleCommands();
  const needsContent = !!editingEvent?.detailContentId && !editingEvent.detailContent;
  const contentQuery = useEventContent(editingEvent?.detailContentId ?? 0, needsContent);
  const kinds = useCalendarKinds();

  const [title, setTitle] = useState("");
  const [calendarId, setCalendarId] = useState(0);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("10:00");
  const [allDay, setAllDay] = useState(false);
  const [recurrence, setRecurrence] = useState<CalendarEventRecurrence | null>(null);
  const [scopePrompt, setScopePrompt] = useState<"edit" | "delete" | null>(null);
  const [location, setLocation] = useState("");
  const [color, setColor] = useState<ProjectColorName | null>(null);
  const [description, setDescription] = useState<Descendant[]>(DEFAULT_CONTENT);
  const [reminders, setReminders] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const isNew = !editingEvent || editingEvent.id === 0;
  const [kind, setKind] = useState<NewEntryKind>("event");
  const asTodo = isNew && kind === "todo";
  const todoGroups = useTodoGroups(isNew);
  const [groupId, setGroupId] = useState<number | null>(null);
  const [priority, setPriority] = useState<TodoPriority>("none");
  const lastGroupId = useScheduleStore(s => s.lastTodoGroupId);
  const effectiveGroupId =
    groupId != null && todoGroups.some(g => g.id === groupId)
      ? groupId
      : (todoGroups.find(g => g.id === lastGroupId)?.id ?? todoGroups[0]?.id ?? null);
  // 未保存修改：载入完成后记下基线快照，当前值与之不同即 dirty。
  // 备注按纯文本比较——编辑器载入时的规范化会改动 JSON，按 JSON 比会误报
  const snapshot = formSnapshot({
    title,
    calendarId,
    startDate,
    endDate,
    startTime,
    endTime,
    allDay,
    recurrence,
    location,
    color,
    description,
    reminders,
    kind,
    groupId,
    priority,
  });
  const [baseline, setBaseline] = useState<string | null>(null);
  const [baselineToken, setBaselineToken] = useState(0);
  const initialForm = useRef<{
    event: CalendarEvent;
    values: FormValues;
    contentReady: boolean;
    remindersReady: boolean;
  } | null>(null);
  const captureBaseline = useCallback(() => {
    if (initialForm.current) setBaseline(formSnapshot(initialForm.current.values));
  }, []);
  /** 放弃修改：同一条日程重新载入（表单值与基线一起回到原样） */
  const [reloadToken, setReloadToken] = useState(0);
  const dirty = baseline !== null && snapshot !== baseline;
  const editorRef = useRef<EditorRef>(null);
  const descriptionEdited = useRef(false);
  const remindersEdited = useRef(false);
  const draftZone = useRef(Intl.DateTimeFormat().resolvedOptions().timeZone);

  const loadedForm = useRef<{ id: number; reload: number } | null>(null);
  const keepDraft =
    dirty &&
    loadedForm.current?.id === editingEvent?.id &&
    loadedForm.current?.reload === reloadToken &&
    draftZone.current !== Intl.DateTimeFormat().resolvedOptions().timeZone;

  const eventCalendar = editingEvent
    ? calendars.find(c => c.id === editingEvent.calendarId)
    : undefined;
  const isSystemCalendarEvent = eventCalendar?.isInSystemGroup ?? false;
  // 系统待办日历的物化事件，或用户日历里关联待办的安排：标题跟随待办
  const isTodoEvent = editingEvent
    ? kinds.get(editingEvent.calendarId) === "todo" || editingEvent.todoItemId != null
    : false;
  // 系统日历（待办截止/周期标记、番茄钟记录）不可设独立日程提醒；用户日历里的普通日程与待办安排均可设提醒
  const remindable = !isSystemCalendarEvent;
  const singleDayOnly = asTodo || (!isSystemCalendarEvent && editingEvent?.todoItemId != null);
  const reminderTargetId =
    editingEvent && editingEvent.id !== 0
      ? editingEvent.isRecurringOverride
        ? editingEvent.id
        : (editingEvent.recurringMasterId ?? editingEvent.id)
      : 0;
  const remindersQuery = useEventReminders(reminderTargetId, remindable);

  useEffect(() => {
    if (!editingEvent || keepDraft) return;
    loadedForm.current = { id: editingEvent.id, reload: reloadToken };
    draftZone.current = Intl.DateTimeFormat().resolvedOptions().timeZone;
    descriptionEdited.current = false;
    remindersEdited.current = false;
    const values: FormValues = {
      title: editingEvent.title,
      calendarId: editingEvent.calendarId,
      startDate: dayjs(editingEvent.startDate).format("YYYY-MM-DD"),
      endDate: editingEvent.endDate ? dayjs(editingEvent.endDate).format("YYYY-MM-DD") : "",
      allDay: editingEvent.allDay,
      recurrence: editingEvent.recurrence ?? null,
      location: editingEvent.location ?? "",
      color: editingEvent.color,
      startTime: editingEvent.startTime !== null ? toHHmm(editingEvent.startTime) : "09:00",
      endTime: editingEvent.endTime !== null ? toHHmm(editingEvent.endTime) : "10:00",
      kind: editingEvent.id === 0 ? useScheduleStore.getState().newEntryKind : "event",
      description: DEFAULT_CONTENT,
      reminders: [],
      groupId: null,
      priority: "none",
    };
    initialForm.current = {
      event: editingEvent,
      values,
      contentReady: false,
      remindersReady: false,
    };
    setBaseline(formSnapshot(values));
    setTitle(values.title);
    setCalendarId(values.calendarId);
    setStartDate(values.startDate);
    setEndDate(values.endDate);
    setAllDay(values.allDay);
    setRecurrence(values.recurrence);
    setScopePrompt(null);
    setLocation(values.location);
    setColor(values.color);
    setStartTime(values.startTime);
    setEndTime(values.endTime);
    setKind(values.kind);
    setDescription(DEFAULT_CONTENT);
    setReminders([]);
    setBaselineToken(t => t + 1);
    setGroupId(null);
    setPriority("none");
  }, [editingEvent, reloadToken]);

  useEffect(() => {
    if (!editingEvent || keepDraft) return;
    const apply = (content: Descendant[]) => {
      const initial = initialForm.current;
      if (!initial || initial.contentReady) return;
      initial.values.description = content;
      initial.contentReady = true;
      captureBaseline();
      if (descriptionEdited.current) return;
      setDescription(content);
      setBaselineToken(t => t + 1);
    };
    // 优先用预加载内容，缺失时按 id 拉取
    if (editingEvent.detailContent) {
      apply(editingEvent.detailContent);
    } else if (editingEvent.detailContentId) {
      if (contentQuery.data !== undefined) apply(contentQuery.data?.content ?? DEFAULT_CONTENT);
    } else {
      apply(DEFAULT_CONTENT);
    }
  }, [editingEvent, reloadToken, contentQuery.data, captureBaseline]);

  // 提醒随日程载入；已有日程等查询完成再定基线，避免载入中被当成修改
  useEffect(() => {
    if (!editingEvent || keepDraft) return;
    const initial = initialForm.current;
    if (!initial || initial.remindersReady) return;
    const value =
      !remindable || editingEvent.id === 0
        ? []
        : remindersQuery.isFetching
          ? undefined
          : remindersQuery.data;
    if (value === undefined) return;
    initial.values.reminders = value;
    initial.remindersReady = true;
    captureBaseline();
    if (!remindersEdited.current) setReminders(value);
  }, [
    editingEvent,
    reloadToken,
    remindable,
    remindersQuery.data,
    remindersQuery.isFetching,
    captureBaseline,
  ]);

  const calendarOptions = useMemo<SelectOption<number>[]>(
    () =>
      calendars
        .filter(c => (!c.isInSystemGroup && !c.archived) || c.id === calendarId)
        .map(c => ({
          value: c.id,
          searchText: c.title,
          label: (
            <span className="flex items-center gap-2">
              <span
                className={cn("size-2 shrink-0 rounded-[3px] bg-[var(--cal)]", TONE)}
                style={toneStyle(c.color)}
              />
              {c.title}
            </span>
          ),
        })),
    [calendars, calendarId]
  );

  const isExistingRecurringSeries = Boolean(
    editingEvent &&
    editingEvent.id !== 0 &&
    !editingEvent.isRecurringOverride &&
    (editingEvent.recurrence != null || editingEvent.recurringMasterId != null)
  );

  const performSave = async (scope?: CalendarRecurrenceScope) => {
    if (!canSave || !startDate) return;
    if (asTodo) return saveTodo();

    const startDateTs = dayjs(startDate).startOf("day").valueOf();
    const endDateTs = endDate ? dayjs(endDate).startOf("day").valueOf() : null;
    const startTimeMinutes = allDay ? null : toMinutes(startTime);
    const endTimeMinutes = allDay ? null : toMinutes(endTime);

    const endKey = (endDateTs ?? startDateTs) * 1 + (endTimeMinutes ?? 0) * 60000;
    const startKey = startDateTs + (startTimeMinutes ?? 0) * 60000;
    if (!allDay && draftZone.current !== Intl.DateTimeFormat().resolvedOptions().timeZone) {
      toast.warning(scheduleText("validation.zoneChanged"));
      return;
    }
    const originalTimes =
      editingEvent &&
      editingEvent.startDate === startDateTs &&
      editingEvent.startTime === startTimeMinutes &&
      editingEvent.endDate === endDateTs &&
      editingEvent.endTime === endTimeMinutes;
    if (
      (endKey < startKey || (singleDayOnly && !allDay && endKey === startKey)) &&
      !originalTimes
    ) {
      toast.warning(scheduleText("validation.endBeforeStart"));
      return;
    }

    if (isExistingRecurringSeries && !scope) {
      setScopePrompt("edit");
      return;
    }

    setSaving(true);
    try {
      assertCurrentDatabase();
      const hasContent = JSON.stringify(description) !== JSON.stringify(DEFAULT_CONTENT);
      let detailContentId = editingEvent?.detailContentId || 0;
      if (hasContent && isNew) {
        if (detailContentId) {
          await commands.updateContent(detailContentId, description);
        } else {
          const contentId = await commands.createContent(description, 0);
          if (!contentId) throw new Error("日程备注保存失败");
          detailContentId = contentId;
        }
      }

      const fields = {
        title: title.trim(),
        calendarId,
        detailContentId,
        startDate: startDateTs,
        endDate: endDateTs,
        startTime: startTimeMinutes,
        endTime: endTimeMinutes,
        allDay,
        color,
        location: location.trim() || null,
        recurrence,
      };
      if (isExistingRecurringSeries && editingEvent && scope) {
        await updateRecurringEvent({
          masterId: editingEvent.recurringMasterId ?? editingEvent.id,
          occurrenceDate: editingEvent.occurrenceDate ?? editingEvent.startDate,
          scope,
          expectedUpdateTime: editingEvent.updateTime,
          event: {
            ...fields,
            ...(descriptionEdited.current ? { detailContent: description } : {}),
          },
          recurrence,
          reminders: remindable ? reminders : undefined,
        });
      } else {
        const saved =
          editingEvent && editingEvent.id !== 0
            ? await updateEvent({
                ...editingEvent,
                ...fields,
                ...(descriptionEdited.current ? { detailContentPatch: description } : {}),
              } satisfies UpdateCalendarEvent)
            : await createEvent(fields satisfies CreateCalendarEvent);
        if (remindable && saved) await setEventReminders(saved.id, reminders);
      }
      setBaseline(snapshot);
      onDone();
    } catch (error) {
      console.error("Failed to save event:", error);
      const revertTime =
        editingEvent && editingEvent.id !== 0
          ? () => {
              setStartDate(dayjs(editingEvent.startDate).format("YYYY-MM-DD"));
              setEndDate(
                editingEvent.endDate ? dayjs(editingEvent.endDate).format("YYYY-MM-DD") : ""
              );
              setAllDay(editingEvent.allDay);
              setStartTime(
                editingEvent.startTime !== null ? toHHmm(editingEvent.startTime) : "09:00"
              );
              setEndTime(editingEvent.endTime !== null ? toHHmm(editingEvent.endTime) : "10:00");
              toast.info(scheduleText("feedback.timeReverted"));
            }
          : undefined;
      if (
        promptAppUpgradeFromError(error, {
          reason: "calendar-timezone-write",
          context: title.trim() || editingEvent?.title,
          secondaryAction: revertTime
            ? { label: scheduleText("action.revertTime"), onClick: revertTime }
            : undefined,
        })
      ) {
        return;
      }
      toast.error(scheduleText("feedback.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = () => performSave();

  const singleDay = !endDate || dayjs(endDate).isSame(dayjs(startDate), "day");

  /** 待办安排只接受单日时段，不能静默丢弃用户选择的结束日期。 */
  const saveTodo = async () => {
    if (effectiveGroupId == null) return;
    if (!singleDay) {
      toast.warning(scheduleText("validation.todoSingleDay"));
      return;
    }
    if (!allDay && draftZone.current !== Intl.DateTimeFormat().resolvedOptions().timeZone) {
      toast.warning(scheduleText("validation.zoneChanged"));
      return;
    }
    const startDateTs = dayjs(startDate).startOf("day").valueOf();
    const schedule: TodoScheduleSlot = allDay
      ? { startDate: startDateTs, calendarId, allDay: true }
      : { startDate: startDateTs, calendarId, startTime: toMinutes(startTime), endTime: 0 };
    if (!schedule.allDay) {
      schedule.endTime = toMinutes(endTime);
      if (schedule.endTime <= schedule.startTime) {
        toast.warning(scheduleText("validation.endBeforeStart"));
        return;
      }
    }
    setSaving(true);
    try {
      const { item, event, undo } = await createTodoEvent({
        groupId: effectiveGroupId,
        title: title.trim(),
        priority,
        schedule,
        eventReminders: reminders,
      });
      assertCurrentDatabase();
      useScheduleStore.getState().setLastTodoGroupId(effectiveGroupId);
      scheduleCreatedTodoToast(mutations, item, event, undo);
      setBaseline(snapshot);
      onDone();
    } catch (error) {
      console.error("Failed to create todo:", error);
      if (error instanceof ScheduleError && error.code === "DATABASE_CHANGED") return;
      toast.error(
        error instanceof Error && error.message.includes("NO_USER_CALENDAR")
          ? scheduleText("feedback.createCalendarFirst")
          : scheduleText("feedback.saveFailed")
      );
    } finally {
      setSaving(false);
    }
  };

  const startValue = startDate ? (allDay ? startDate : `${startDate} ${startTime}`) : null;
  const endValue = endDate ? (allDay ? endDate : `${endDate} ${endTime}`) : null;
  const precision = allDay ? "day" : "minute";

  const splitPicked = (
    picked: string | null,
    setDate: (v: string) => void,
    setTime: (v: string) => void
  ) => {
    if (!picked) {
      setDate("");
      return;
    }
    const [date, time] = picked.split(" ");
    setDate(date);
    if (time) setTime(time);
  };

  const durationHint = (() => {
    if (allDay || !startDate) return null;
    const start = toMinutes(startTime);
    const end = toMinutes(endTime);
    const days = endDate ? dayjs(endDate).diff(dayjs(startDate), "day") : 0;
    const total = days * 1440 + end - start;
    if (total <= 0) return null;
    const hours = Math.floor(total / 60);
    const mins = total % 60;
    return [
      hours && scheduleText("duration.hours", { hours: scheduleValue(hours) }),
      mins && scheduleText("duration.minutes", { minutes: scheduleValue(mins) }),
    ]
      .filter(Boolean)
      .join(" ");
  })();

  /** 删除：重复日程弹三作用域选择；单次日程保持延时撤销 */
  const remove = () => {
    if (!editingEvent || editingEvent.id === 0) return;
    if (isExistingRecurringSeries) {
      setScopePrompt("delete");
      return;
    }
    const target = editingEvent;
    scheduleEventDelete(target, () => deleteEvent(target.id));
    setBaseline(snapshot);
    onDone();
  };

  const handleScopeSelect = async (scope: CalendarRecurrenceScope) => {
    const mode = scopePrompt;
    setScopePrompt(null);
    if (!mode || !editingEvent) return;
    if (mode === "edit") {
      await performSave(scope);
    } else {
      setSaving(true);
      try {
        await deleteRecurringEvent({
          masterId: editingEvent.recurringMasterId ?? editingEvent.id,
          occurrenceDate: editingEvent.occurrenceDate ?? editingEvent.startDate,
          expectedUpdateTime: editingEvent.updateTime,
          scope,
        });
        setBaseline(snapshot);
        onDone();
      } catch (error) {
        console.error("Failed to delete recurring event:", error);
        toast.error(scheduleText("feedback.deleteFailed"));
      } finally {
        setSaving(false);
      }
    }
  };

  const fields = (
    <div className="flex flex-col gap-1">
      {needsContent && contentQuery.isError && (
        <div role="alert" className="text-danger flex items-center gap-2">
          {scheduleText("error.notesLoad")}
          <Button variant="secondary" size="sm" onClick={() => void contentQuery.refetch()}>
            {scheduleText("action.retry")}
          </Button>
        </div>
      )}
      {remindable && remindersQuery.isError && (
        <div role="alert" className="text-danger flex items-center gap-2">
          {scheduleText("error.remindersLoad")}
          <Button size="sm" variant="secondary" onClick={() => void remindersQuery.refetch()}>
            {scheduleText("action.retry")}
          </Button>
        </div>
      )}
      {isNew && (
        <Segmented
          label={scheduleText("entry.kind")}
          size="sm"
          className="mb-2.5 self-start"
          value={kind}
          onValueChange={(next: NewEntryKind) => {
            setKind(next);
            useScheduleStore.getState().setNewEntryKind(next);
          }}
        >
          <Segmented.Item value="event" label={scheduleText("entry.event")} />
          <Segmented.Item value="todo" label={scheduleText("entry.todo")} />
        </Segmented>
      )}
      <div className="mb-2">
        <Input
          data-autofocus={autoFocusTitle || undefined}
          value={title}
          onChange={e => setTitle(e.target.value)}
          placeholder={
            asTodo ? scheduleText("entry.todoPlaceholder") : scheduleText("event.titlePlaceholder")
          }
          disabled={isTodoEvent}
        />
      </div>
      {asTodo && <p className="text-ink-3 text-tau-meta mb-2">{scheduleText("entry.todoHint")}</p>}
      {isSystemCalendarEvent && (
        <p className="bg-warn-soft text-warn text-tau-meta rounded-tau-sm mb-2 px-3 py-1.5">
          {isTodoEvent ? scheduleText("event.todoReadonly") : scheduleText("event.systemReadonly")}
        </p>
      )}
      {!isSystemCalendarEvent && isTodoEvent && (
        <p className="text-ink-3 text-tau-meta mb-2">{scheduleText("event.todoScheduled")}</p>
      )}

      <FieldRow icon={AlarmClock} label={scheduleText("field.time")}>
        <div className="flex flex-wrap items-center gap-2">
          <DatePicker
            size="sm"
            precision={precision}
            value={startValue}
            disabled={isSystemCalendarEvent}
            onValueChange={v => splitPicked(v, setStartDate, setStartTime)}
            placeholder={scheduleText("field.start")}
          />
          <span className="text-ink-3">→</span>
          <DatePicker
            size="sm"
            precision={precision}
            value={endValue}
            clearable
            disabled={isSystemCalendarEvent}
            onValueChange={v => splitPicked(v, setEndDate, setEndTime)}
            placeholder={scheduleText("field.endOptional")}
          />
          {durationHint && <span className="text-ink-3 text-tau-meta">{durationHint}</span>}
        </div>
      </FieldRow>

      {singleDayOnly && !singleDay && (
        <p role="alert" className="text-warn text-tau-meta">
          {scheduleText("validation.todoSingleDay")}
        </p>
      )}

      <FieldRow icon={Sun} label={scheduleText("time.allDay")}>
        <Switch
          size="sm"
          checked={allDay}
          disabled={isSystemCalendarEvent}
          onCheckedChange={next => {
            // 全天与定时的提醒基准不同（当天零点 / 开始时刻），切换后旧提醒失去含义
            setAllDay(next);
            remindersEdited.current = true;
            setReminders([]);
          }}
          aria-label={scheduleText("time.allDay")}
        />
      </FieldRow>

      {!asTodo && !isSystemCalendarEvent && !isTodoEvent && (
        <FieldRow icon={Repeat} label={scheduleText("field.recurrence")}>
          {editingEvent?.isRecurringOverride ? (
            <span className="text-ink-3 text-[12px]">{scheduleText("recurrence.detached")}</span>
          ) : (
            <EventRecurrenceField
              value={recurrence}
              anchorDate={startDate}
              disabled={isSystemCalendarEvent}
              onChange={setRecurrence}
            />
          )}
        </FieldRow>
      )}

      {!asTodo && !isSystemCalendarEvent && (
        <FieldRow icon={MapPin} label={scheduleText("field.location")}>
          <div className="flex items-center gap-1">
            <div className="min-w-0 flex-1">
              <LocationInput value={location} onChange={setLocation} />
            </div>
            <LocationActions location={location} />
          </div>
        </FieldRow>
      )}

      {asTodo && (
        <>
          <FieldRow icon={Folder} label={scheduleText("field.project")}>
            <Select
              size="sm"
              className="w-[220px]"
              options={todoGroups.map(g => ({
                value: g.id,
                searchText: g.title,
                label: (
                  <span className="flex items-center gap-2">
                    <GroupDot color={g.color} className="size-2" />
                    {g.title}
                  </span>
                ),
              }))}
              value={effectiveGroupId}
              onValueChange={setGroupId}
              searchable={todoGroups.length > 8}
              placeholder={scheduleText("field.chooseProject")}
            />
          </FieldRow>
          <FieldRow icon={SignalHigh} label={todoText("priority.label")}>
            <Segmented
              label={todoText("priority.label")}
              size="sm"
              value={priority}
              onValueChange={(next: TodoPriority) => setPriority(next)}
            >
              {FORM_PRIORITIES.map(level => (
                <Segmented.Item
                  key={level}
                  value={level}
                  className="px-2.5"
                  label={
                    <span className="inline-flex items-center gap-1">
                      {level !== "none" && (
                        <PriorityIcon priority={level} className={PRIORITY_TONE[level].text} />
                      )}
                      {todoText(`priority.${level}`)}
                    </span>
                  }
                />
              ))}
            </Segmented>
          </FieldRow>
        </>
      )}

      {remindable && (
        <FieldRow icon={Bell} label={scheduleText("field.reminders")}>
          <ReminderMenu
            allDay={allDay}
            value={reminders}
            onChange={next => {
              remindersEdited.current = true;
              setReminders(next);
            }}
            trigger={
              <Button variant="secondary" size="sm">
                <span className={cn(!reminders.length && "text-ink-3")}>
                  {summarizeReminders(reminders, allDay, { locale })}
                </span>
                <ChevronDown className="text-ink-3 size-[13px]" strokeWidth={1.75} />
              </Button>
            }
          />
        </FieldRow>
      )}

      <FieldRow icon={CalendarDays} label={scheduleText("field.calendar")}>
        <Select
          size="sm"
          className="w-[220px]"
          options={calendarOptions}
          value={calendarId || null}
          onValueChange={setCalendarId}
          disabled={isSystemCalendarEvent}
          searchable={calendarOptions.length > 8}
          placeholder={scheduleText("field.chooseCalendar")}
        />
      </FieldRow>

      {!asTodo && (
        <FieldRow icon={Palette} label={scheduleText("field.color")}>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              title={scheduleText("color.inherit")}
              aria-pressed={color === null}
              disabled={isSystemCalendarEvent}
              onClick={() => setColor(null)}
              className={cn(
                "text-ink-3 border-line-1 h-[20px] rounded-[6px] border px-1.5 text-[11px]",
                "disabled:cursor-not-allowed disabled:opacity-60",
                color === null && "border-accent text-accent-text"
              )}
            >
              {scheduleText("color.inherit")}
            </button>
            {PROJECT_COLORS.map(c => (
              <button
                key={c.name}
                type="button"
                title={scheduleText(`color.${c.name}`)}
                aria-label={scheduleText(`color.${c.name}`)}
                aria-pressed={color === c.name}
                disabled={isSystemCalendarEvent}
                onClick={() => setColor(c.name)}
                style={toneStyle(c.name)}
                className={cn(
                  "size-[18px] rounded-[6px] bg-[var(--cal)] transition-shadow",
                  "disabled:cursor-not-allowed disabled:opacity-60",
                  TONE,
                  color === c.name &&
                    "shadow-[0_0_0_2px_var(--tau-bg-surface),0_0_0_3.5px_var(--cal)]"
                )}
              />
            ))}
          </div>
        </FieldRow>
      )}

      {!asTodo && editingEvent && editingEvent.id !== 0 && (
        <FieldRow icon={Link2} label={scheduleText("notes.linkedTitle")} alignTop>
          <EventNoteLinksSection
            eventId={
              editingEvent.isRecurringOverride
                ? editingEvent.id
                : (editingEvent.recurringMasterId ?? editingEvent.id)
            }
            eventTitle={title || editingEvent.title}
            readonly={isSystemCalendarEvent}
          />
        </FieldRow>
      )}

      {!asTodo && (
        <FieldRow icon={NotebookText} label={scheduleText("field.notes")} alignTop>
          <div
            className={cn(
              "border-line-1 bg-surface rounded-tau-md min-h-[140px] border px-3 py-2",
              "focus-within:border-accent transition-shadow focus-within:shadow-[var(--tau-focus-ring)]"
            )}
          >
            <Editor
              key={baselineToken}
              kit={getContentKit()}
              ref={editorRef}
              initValue={description}
              onChange={content => {
                if (!initialForm.current?.contentReady) return;
                descriptionEdited.current = true;
                setDescription(content);
              }}
              readonly={Boolean(
                editingEvent?.detailContentId &&
                !editingEvent.detailContent &&
                contentQuery.data === undefined
              )}
              placeHolder={scheduleText("field.addNotes")}
            />
          </div>
        </FieldRow>
      )}
      <RecurrenceScopeDialog
        open={scopePrompt !== null}
        mode={scopePrompt ?? "edit"}
        title={title.trim() || editingEvent?.title}
        onClose={() => setScopePrompt(null)}
        onSelect={scope => void handleScopeSelect(scope)}
      />
    </div>
  );

  const canSave =
    !!title.trim() &&
    !!calendarId &&
    initialForm.current?.event === editingEvent &&
    (!singleDayOnly || singleDay) &&
    (!remindable ||
      isNew ||
      (remindersQuery.data !== undefined &&
        !remindersQuery.isFetching &&
        !remindersQuery.isError)) &&
    (asTodo ? effectiveGroupId != null : !needsContent || contentQuery.isSuccess);

  return {
    fields,
    save: handleSave,
    remove,
    saving,
    canSave,
    /** 新建且切到了「待办」 */
    asTodo,
    /** 有未保存的修改（载入完成前恒为 false） */
    dirty,
    /** 丢弃修改，按当前日程重新载入 */
    reset: () => setReloadToken(t => t + 1),
    isNew,
    isSystemCalendarEvent,
    calendarTitle: calendars.find(c => c.id === calendarId)?.title,
  };
}

function FieldRow({
  icon: Icon,
  label,
  alignTop,
  children,
}: {
  icon: typeof AlarmClock;
  label: string;
  alignTop?: boolean;
  children: React.ReactNode;
}) {
  useScheduleI18n();

  return (
    <div
      className={cn(
        "grid grid-cols-[72px_1fr] gap-2 py-1.5",
        alignTop ? "items-start" : "items-center"
      )}
    >
      <span
        className={cn("text-ink-2 text-tau-meta flex items-center gap-1.5", alignTop && "pt-2")}
      >
        <Icon className="text-ink-3 size-[15px]" strokeWidth={1.75} />
        {label}
      </span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
