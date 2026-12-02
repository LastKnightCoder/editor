import { useSystemTimeZone } from "@tau/shared/src/hooks/useSystemTimeZone";
import { ScheduleError } from "./errors";
import { useCallback, useMemo } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useDatabaseQuery } from "@/hooks/useDatabaseQuery";
import * as calendarCommands from "@/commands/calendar";
import * as groupCommands from "@/commands/calendar-group";
import * as todoCommands from "@/commands/todo";
import * as contentCommands from "@/commands/content";
import { getPomodoroEventBindings } from "@/commands/pomodoro";
import { emitTodoMutation, TODO_MUTATION_ACTIONS } from "@/mcp/todo/mutation";
import { on } from "@/electron";
import useDatabaseConnected from "@/hooks/useDatabaseConnected";
import useSettingStore from "@/stores/useSettingStore";
import { databaseQueryKey, getDatabaseConnection } from "@/services/command-context";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { queryClient } from "@/queryClient";
import {
  getDateStart,
  getDateEnd,
  getMonthGridRange,
  getWeekStart,
  getWeekEnd,
} from "@/utils/calendar";
import type {
  Calendar,
  CalendarGroup,
  CalendarEvent,
  CalendarViewType,
  CreateCalendar,
  UpdateCalendar,
  CreateCalendarGroup,
  CreateCalendarEvent,
  CreateTodoSchedule,
  UpdateCalendarEvent,
  PomodoroEventBinding,
  TodoCalendarEventSource,
  TodoScheduleSummary,
  TodoScheduleSlot,
  TodoItem,
  CreateTodoItem,
  TodoScheduleUndo,
} from "@/types";
import { useScheduleStore } from "./uiStore";
import { usePendingDeletes } from "./pendingDeleteStore";
import { usePeekStore } from "./peekStore";
import {
  buildCalendarKinds,
  buildCalendarRoles,
  type CalendarRole,
  type EventSourceKind,
} from "./eventTone";

const databaseId = (database: string) => database.replace(/\.db$/, "");
export const scheduleKeys = {
  root: (database: string) => ["schedule", databaseId(database)] as const,
  catalog: (database: string, connectionId?: string) =>
    databaseQueryKey([...scheduleKeys.root(database), "catalog"] as const, connectionId),
  events: (database: string, start: number, end: number, ids: number[], connectionId?: string) =>
    databaseQueryKey(
      [...scheduleKeys.root(database), "events", start, end, ids] as const,
      connectionId
    ),
  detail: (database: string, id: number | undefined, connectionId?: string) =>
    databaseQueryKey([...scheduleKeys.root(database), "detail", id] as const, connectionId),
  content: (database: string, id: number, connectionId?: string) =>
    databaseQueryKey([...scheduleKeys.root(database), "content", id] as const, connectionId),
  sources: (database: string, connectionId?: string) =>
    databaseQueryKey([...scheduleKeys.root(database), "todo-sources"] as const, connectionId),
  day: (database: string, day: number, connectionId?: string) =>
    databaseQueryKey([...scheduleKeys.root(database), "day", day] as const, connectionId),
  pomodoroBindings: (database: string, connectionId?: string) =>
    databaseQueryKey([...scheduleKeys.root(database), "pomodoro-bindings"] as const, connectionId),
  todoSchedules: (database: string, connectionId?: string) =>
    databaseQueryKey([...scheduleKeys.root(database), "todo-schedules"] as const, connectionId),
  reminders: (database: string, id: number, connectionId?: string) =>
    databaseQueryKey([...scheduleKeys.root(database), "reminders", id] as const, connectionId),
};

export function invalidateSchedule(client: QueryClient, database: string) {
  return Promise.all([
    client.invalidateQueries({
      queryKey: scheduleKeys.root(database),
      // 备注是表单快照，通知刷新不能覆盖尚未保存的编辑。
      predicate: query => query.queryKey[2] !== "content",
    }),
    client.invalidateQueries({ queryKey: ["home"] }),
  ]);
}

on("schedule:changed", (_event, { databaseName }: { databaseName: string }) => {
  void invalidateSchedule(queryClient, databaseName);
});

/** 日程页里对待办的增删改：待办页 / 待安排面板读待办快照，经待办变更事件统一失效 */
function emitScheduleTodoMutation(
  action: (typeof TODO_MUTATION_ACTIONS)[keyof typeof TODO_MUTATION_ACTIONS],
  item: TodoItem
) {
  emitTodoMutation({
    source: "schedule",
    entityType: "item",
    action,
    entityId: item.id,
    groupId: item.groupId,
  });
}

const scheduleCommands = {
  ...calendarCommands,
  ...groupCommands,
  ...todoCommands,
  ...contentCommands,
  getPomodoroEventBindings,
};

export function useScheduleCommands() {
  const database = useSettingStore(state => state.setting.database.active);
  const sessionRevision = useScheduleStore(state => state.sessionRevision);
  const { commands, connectionId } = useDatabaseCommands(scheduleCommands, database);
  const assertCurrentDatabase = useCallback(() => {
    if (
      sessionRevision !== useScheduleStore.getState().sessionRevision ||
      databaseId(useSettingStore.getState().setting.database.active) !== databaseId(database)
    ) {
      throw new ScheduleError("DATABASE_CHANGED", "数据库已切换，请重新打开日程操作");
    }
    if (connectionId && getDatabaseConnection(database)?.connectionId !== connectionId)
      throw new ScheduleError("DATABASE_CHANGED", "数据库连接已更换，请重新打开日程操作");
  }, [database, connectionId, sessionRevision]);
  return { database, commands, connectionId, assertCurrentDatabase };
}

interface CalendarCatalog {
  calendars: Calendar[];
  calendarGroups: CalendarGroup[];
}
const EMPTY_CATALOG: CalendarCatalog = { calendars: [], calendarGroups: [] };
const EMPTY_EVENTS: CalendarEvent[] = [];

export function useCalendarCatalog(enabled = true) {
  const { database, connectionId } = useScheduleCommands();
  const connected = useDatabaseConnected();
  const query = useDatabaseQuery(
    scheduleCommands,
    { databaseName: database, connectionId },
    {
      queryKey: scheduleKeys.catalog(database, connectionId),
      queryFn: async (commands): Promise<CalendarCatalog> => {
        const [calendars, calendarGroups] = await Promise.all([
          commands.getAllCalendars(),
          commands.getAllCalendarGroups(),
        ]);
        return { calendars, calendarGroups };
      },
      enabled: enabled && connected,
      staleTime: 30_000,
      refetchOnMount: "always",
      refetchOnWindowFocus: true,
    }
  );
  return {
    ...(query.data ?? EMPTY_CATALOG),
    loading: query.isPending,
    error: query.error,
    retry: query.refetch,
  };
}

/** 可写入的用户日历（排除系统日历与已归档），首个为默认 */
export function useWritableCalendars() {
  const { calendars } = useCalendarCatalog();
  return useMemo(() => calendars.filter(c => !c.isInSystemGroup && !c.archived), [calendars]);
}

export function scheduleRange(view: CalendarViewType, date: number) {
  if (view === "day") return { start: getDateStart(date), end: getDateEnd(date) };
  if (view === "week") return { start: getWeekStart(date), end: getWeekEnd(date) };
  const current = new Date(date);
  return getMonthGridRange(current.getFullYear(), current.getMonth() + 1);
}

export function useCalendarEvents() {
  const timeZone = useSystemTimeZone();
  const { database, connectionId } = useScheduleCommands();
  const connected = useDatabaseConnected();
  const catalog = useCalendarCatalog();
  const currentView = useScheduleStore(state => state.currentView);
  const currentDate = useScheduleStore(state => state.currentDate);
  const ids = catalog.calendars
    .filter(calendar => calendar.visible)
    .map(calendar => calendar.id)
    .sort((a, b) => a - b);
  const { start, end } = scheduleRange(currentView, currentDate);
  const query = useDatabaseQuery(
    scheduleCommands,
    { databaseName: database, connectionId },
    {
      queryKey: [...scheduleKeys.events(database, start, end, ids, connectionId), timeZone],
      queryFn: commands => commands.getEventsByDateRange(start, end, ids),
      enabled: connected && !catalog.loading && ids.length > 0,
      staleTime: 30_000,
      refetchOnMount: "always",
      refetchOnWindowFocus: true,
    }
  );
  // 延迟删除中的日程先从各视图隐藏
  const deleting = usePendingDeletes(state => state.ids);
  const visible = useMemo(
    () => (deleting.size && query.data ? query.data.filter(e => !deleting.has(e.id)) : query.data),
    [query.data, deleting]
  );
  return {
    events: ids.length ? (visible ?? EMPTY_EVENTS) : EMPTY_EVENTS,
    loading: catalog.loading || (ids.length > 0 && query.isPending),
    error: catalog.error ?? query.error,
    retry: catalog.error ? catalog.retry : query.refetch,
  };
}

export function useCalendarEventDetail(id: number | undefined) {
  const timeZone = useSystemTimeZone();
  const { database, commands, connectionId } = useScheduleCommands();
  const connected = useDatabaseConnected();
  return useQuery({
    queryKey: [...scheduleKeys.detail(database, id, connectionId), timeZone],
    queryFn: () => {
      if (id == null) throw new ScheduleError("EVENT_ID_MISSING", "缺少日程 ID");
      return commands.getCalendarEventById(id);
    },
    enabled: connected && id != null,
    staleTime: 0,
  });
}

export function useEventContent(id: number, enabled: boolean) {
  const { database, commands, connectionId } = useScheduleCommands();
  const connected = useDatabaseConnected();
  return useQuery({
    queryKey: scheduleKeys.content(database, id, connectionId),
    queryFn: () => commands.getContentById(id),
    enabled: connected && enabled && id > 0,
    staleTime: 0,
  });
}

/** 日程的提醒（开始前毫秒数）；新建日程 id 为 0 时不查询 */
export function useEventReminders(id: number, enabled = true) {
  const { database, commands, connectionId } = useScheduleCommands();
  const connected = useDatabaseConnected();
  return useQuery({
    queryKey: scheduleKeys.reminders(database, id, connectionId),
    queryFn: () => commands.getCalendarEventReminders(id),
    enabled: connected && enabled && id > 0,
    staleTime: 0,
  });
}

/** 地点输入框的「最近用过」：随日程写入一起失效。 */
export function useRecentEventLocations(enabled: boolean) {
  const { database, commands, connectionId } = useScheduleCommands();
  const connected = useDatabaseConnected();
  return useQuery({
    queryKey: databaseQueryKey(
      [...scheduleKeys.root(database), "locations"] as const,
      connectionId
    ),
    queryFn: () => commands.getRecentEventLocations(),
    enabled: connected && enabled,
  });
}

export function useEventConversionBlock(id: number, enabled: boolean) {
  const { database, commands, connectionId } = useScheduleCommands();
  const connected = useDatabaseConnected();
  const zone = useSystemTimeZone();
  return useQuery({
    queryKey: [...scheduleKeys.detail(database, id, connectionId), "conversion", zone],
    queryFn: () => commands.getEventConversionBlock(id),
    enabled: connected && enabled && id > 0,
    staleTime: 0,
  });
}

export function useScheduleMutations() {
  const client = useQueryClient();
  const { database, commands, connectionId, assertCurrentDatabase } = useScheduleCommands();
  return useMemo(() => {
    const refresh = () => invalidateSchedule(client, database);
    const findCalendar = (id: number) => {
      const calendar = client
        .getQueryData<CalendarCatalog>(scheduleKeys.catalog(database, connectionId))
        ?.calendars.find(item => item.id === id);
      if (!calendar) throw new ScheduleError("CALENDAR_NOT_FOUND", "日历已不存在，请刷新后重试");
      return calendar;
    };
    return {
      async createCalendar(input: CreateCalendar) {
        assertCurrentDatabase();
        const result = await commands.createCalendar(input);
        refresh();
        return result;
      },
      async updateCalendar(input: UpdateCalendar) {
        assertCurrentDatabase();
        const result = await commands.updateCalendar(input);
        refresh();
        return result;
      },
      async deleteCalendar(id: number) {
        assertCurrentDatabase();
        const result = await commands.deleteCalendar(id);
        refresh();
        return result;
      },
      async archiveCalendar(id: number) {
        assertCurrentDatabase();
        const result = await commands.updateCalendar({ ...findCalendar(id), archived: true });
        refresh();
        return result;
      },
      async unarchiveCalendar(id: number) {
        assertCurrentDatabase();
        const result = await commands.updateCalendar({ ...findCalendar(id), archived: false });
        refresh();
        return result;
      },
      async toggleCalendarVisibility(id: number) {
        assertCurrentDatabase();
        const calendar = findCalendar(id);
        const result = await commands.updateCalendar({ ...calendar, visible: !calendar.visible });
        client.setQueryData<CalendarCatalog>(
          scheduleKeys.catalog(database, connectionId),
          previous =>
            previous
              ? {
                  ...previous,
                  calendars: previous.calendars.map(item =>
                    item.id === result.id ? result : item
                  ),
                }
              : previous
        );
        refresh();
      },
      async createCalendarGroup(input: CreateCalendarGroup) {
        assertCurrentDatabase();
        const result = await commands.createCalendarGroup(input);
        refresh();
        return result;
      },
      async deleteCalendarGroup(id: number) {
        assertCurrentDatabase();
        const result = await commands.deleteCalendarGroup(id);
        refresh();
        return result;
      },
      async createEvent(input: CreateCalendarEvent) {
        assertCurrentDatabase();
        const result = await commands.createCalendarEvent(input);
        refresh();
        return result;
      },
      /** 新建关联待办的全天或定时安排。 */
      async scheduleTodo(input: CreateTodoSchedule) {
        assertCurrentDatabase();
        const result = await commands.createCalendarEventForTodo(input);
        refresh();
        return result;
      },
      /** 新建普通待办并安排进该时段（日程页新建弹窗的「待办」） */
      async createTodoEvent(input: CreateTodoItem & { schedule: TodoScheduleSlot }) {
        assertCurrentDatabase();
        const result = await commands.createTodoWithSchedule(input);
        assertCurrentDatabase();
        emitScheduleTodoMutation(TODO_MUTATION_ACTIONS.CREATE_ITEM, result.item);
        refresh();
        return result;
      },
      /** 撤销新建待办：待办连同这次安排一起删掉 */
      async deleteCreatedTodo(item: TodoItem, undo: TodoScheduleUndo) {
        assertCurrentDatabase();
        const request = usePeekStore.getState();
        const eventId = await commands.undoCreateTodoWithSchedule(undo);
        assertCurrentDatabase();
        usePeekStore.getState().receive(request.revision, eventId, null);
        emitScheduleTodoMutation(TODO_MUTATION_ACTIONS.DELETE_ITEM_CASCADE, item);
        await refresh();
      },
      async convertEventToTodo(input: { eventId: number; groupId: number }) {
        assertCurrentDatabase();
        const request = usePeekStore.getState();
        const result = await commands.convertEventToTodo(input);
        assertCurrentDatabase();
        usePeekStore.getState().receive(request.revision, input.eventId, result.event);
        emitScheduleTodoMutation(TODO_MUTATION_ACTIONS.CREATE_ITEM, result.item);
        refresh();
        return result;
      },
      async undoConvertEventToTodo(input: { item: TodoItem; undo: TodoScheduleUndo }) {
        assertCurrentDatabase();
        const request = usePeekStore.getState();
        const result = await commands.undoConvertEventToTodo(input.undo);
        assertCurrentDatabase();
        usePeekStore.getState().receive(request.revision, result.id, result);
        emitScheduleTodoMutation(TODO_MUTATION_ACTIONS.DELETE_ITEM_CASCADE, input.item);
        await refresh();
        return result;
      },
      async unlinkTodoSchedule(eventId: number, todoItemId: number) {
        assertCurrentDatabase();
        const request = usePeekStore.getState();
        const result = await commands.unlinkTodoSchedule(eventId);
        assertCurrentDatabase();
        usePeekStore.getState().receive(request.revision, eventId, result);
        emitTodoMutation({
          source: "schedule",
          entityType: "item",
          action: TODO_MUTATION_ACTIONS.UPDATE_ITEM,
          entityId: todoItemId,
        });
        refresh();
        return result;
      },
      async updateEvent(input: UpdateCalendarEvent) {
        assertCurrentDatabase();
        const result = await commands.updateCalendarEvent({
          ...input,
          expectedTodoItemId: input.todoItemId ?? null,
        });
        refresh();
        return result;
      },
      async setEventReminders(id: number, offsets: number[]) {
        assertCurrentDatabase();
        const result = await commands.updateCalendarEventReminders(id, offsets);
        client.setQueryData(scheduleKeys.reminders(database, id, connectionId), result);
        return result;
      },
      async deleteEvent(id: number) {
        assertCurrentDatabase();
        const result = await commands.deleteCalendarEvent(id);
        if (!result) throw new ScheduleError("EVENT_NOT_FOUND", "日程已不存在");
        // 延迟删除在 resolve 后放开 pending（pendingDeleteStore）：等重拉落地，避免已删日程闪回
        await refresh();
        return result;
      },
      async mergeCalendars(sourceIds: number[], targetId: number) {
        assertCurrentDatabase();
        const result = await commands.mergeCalendars(sourceIds, targetId);
        refresh();
        if (
          databaseId(useSettingStore.getState().setting.database.active) === databaseId(database)
        ) {
          useScheduleStore.setState({ selectedCalendarsForMerge: [], mergeModeEnabled: false });
        }
        return result;
      },
    };
  }, [client, database, commands, connectionId, assertCurrentDatabase]);
}

/** calendarId → 系统日历角色（番茄钟 / 截止 / 计划 / 周期），随日历与分组变化重算 */
export function useCalendarRoles(): Map<number, CalendarRole> {
  const { calendars, calendarGroups } = useCalendarCatalog();
  return useMemo(() => buildCalendarRoles(calendars, calendarGroups), [calendars, calendarGroups]);
}

/** calendarId → 来源类型（番茄钟 / 待办），随日历与分组变化重算 */
export function useCalendarKinds(): Map<number, EventSourceKind> {
  const { calendars, calendarGroups } = useCalendarCatalog();
  return useMemo(() => buildCalendarKinds(calendars, calendarGroups), [calendars, calendarGroups]);
}

/** 当前可见日程里待办来源那部分的完成状态（eventId → source） */
export function useTodoEventSources(events: CalendarEvent[]) {
  const { database, connectionId } = useScheduleCommands();
  const connected = useDatabaseConnected();
  const kinds = useCalendarKinds();
  const ids = useMemo(
    () =>
      events
        .filter(e => kinds.get(e.calendarId) === "todo" || e.todoItemId != null)
        .map(e => e.id)
        .sort((a, b) => a - b),
    [events, kinds]
  );
  const query = useDatabaseQuery(
    scheduleCommands,
    { databaseName: database, connectionId },
    {
      queryKey: [...scheduleKeys.sources(database, connectionId), ids],
      queryFn: commands => commands.getCalendarEventSources(ids),
      enabled: connected && ids.length > 0,
      staleTime: 30_000,
    }
  );
  return query.data ?? EMPTY_SOURCES;
}

const EMPTY_SOURCES: Record<number, TodoCalendarEventSource> = {};

/** 勾选 / 取消勾选待办日程：普通任务走级联完成，周期任务只动这一次 */
export function useToggleTodoEvent() {
  const queryClient = useQueryClient();
  const { database, commands, assertCurrentDatabase } = useScheduleCommands();
  const mutation = useMutation({
    mutationFn: async (source: TodoCalendarEventSource) => {
      assertCurrentDatabase();
      const next = !source.isCompleted;
      if (source.syncType === "recurring") {
        if (source.recurrenceId == null || source.recurrenceDate == null) return;
        if (next)
          await commands.completeRecurrence(source.recurrenceId, source.recurrenceDate, true);
        else await commands.uncompleteRecurrence(source.recurrenceId, source.recurrenceDate, true);
        return;
      }
      await commands.toggleCompleteCascade(source.todoItemId, next);
    },
    onSuccess: (_result, source) => {
      void invalidateSchedule(queryClient, database);
      // 待办页 / 待安排面板读待办快照：经待办变更事件统一失效
      emitTodoMutation({
        source: "schedule",
        entityType: source.syncType === "recurring" ? "recurrence" : "item",
        action: source.isCompleted
          ? TODO_MUTATION_ACTIONS.UNCOMPLETE_ITEM
          : TODO_MUTATION_ACTIONS.COMPLETE_ITEM,
        entityId: source.todoItemId,
      });
    },
  });
  return mutation.mutate;
}

/** 某一天的日程（不依赖日程页视图状态，供番茄「专注于…」等域外入口用）；随 schedule:changed 失效 */
export function useEventsOfDay(day: number, enabled = true): CalendarEvent[] {
  const timeZone = useSystemTimeZone();
  const { database, connectionId } = useScheduleCommands();
  const connected = useDatabaseConnected();
  const query = useDatabaseQuery(
    scheduleCommands,
    { databaseName: database, connectionId },
    {
      queryKey: [...scheduleKeys.day(database, day, connectionId), timeZone],
      queryFn: commands => commands.getEventsForDay(day),
      enabled: enabled && connected,
      staleTime: 30_000,
    }
  );
  return query.data ?? EMPTY_EVENTS;
}

const EMPTY_BINDINGS: Record<number, PomodoroEventBinding> = {};

/** 可见日程里番茄事件所属会话的绑定（番茄事件 id → 绑定），用于把专注收进绑定事件 */
export function usePomodoroBindings(events: CalendarEvent[]) {
  const { database, connectionId } = useScheduleCommands();
  const connected = useDatabaseConnected();
  const roles = useCalendarRoles();
  const ids = useMemo(
    () =>
      events
        .filter(e => roles.get(e.calendarId) === "pomodoro")
        .map(e => e.id)
        .sort((a, b) => a - b),
    [events, roles]
  );
  const query = useDatabaseQuery(
    scheduleCommands,
    { databaseName: database, connectionId },
    {
      queryKey: [...scheduleKeys.pomodoroBindings(database, connectionId), ids],
      queryFn: commands => commands.getPomodoroEventBindings(ids),
      enabled: connected && ids.length > 0,
      staleTime: 30_000,
    }
  );
  return query.data ?? EMPTY_BINDINGS;
}

const EMPTY_SCHEDULES: Record<number, TodoScheduleSummary> = {};

/**
 * 待办的安排概况（日历里关联它的事件：next / last / count），供待安排面板与待办详情；
 * 随 schedule:changed 失效。now 取分钟粒度，避免每次渲染都换查询键。
 */
export function useTodoSchedules(todoIds: number[], enabled = true) {
  const { database, connectionId } = useScheduleCommands();
  const connected = useDatabaseConnected();
  const ids = useMemo(() => [...new Set(todoIds)].sort((a, b) => a - b), [todoIds]);
  const minute = Math.floor(Date.now() / 60_000);
  const query = useDatabaseQuery(
    scheduleCommands,
    { databaseName: database, connectionId },
    {
      queryKey: [...scheduleKeys.todoSchedules(database, connectionId), ids, minute],
      queryFn: commands => commands.getTodoSchedules(ids, minute * 60_000),
      enabled: enabled && connected && ids.length > 0,
      staleTime: 30_000,
      placeholderData: previous => previous,
    }
  );
  return query.data ?? EMPTY_SCHEDULES;
}
