import { invoke } from "@/electron";
import { bindDatabaseCommands, currentCommandScope } from "@/services/command-context";
import { getContentById } from "./content";
import {
  AttachCalendarEventNotePayload,
  Calendar,
  CalendarEvent,
  CalendarEventNoteLink,
  CreateCalendar,
  UpdateCalendar,
  CreateCalendarEvent,
  UpdateCalendarEvent,
  UpdateRecurringCalendarEventPayload,
  DeleteRecurringCalendarEventPayload,
  CreateTodoSchedule,
} from "@/types/calendar";
import type { TodoScheduleSummary } from "@/types/todo";

// 日历管理
export const createCalendar = async (calendar: CreateCalendar): Promise<Calendar> => {
  return await invoke("calendar:create", calendar);
};

export const updateCalendar = async (calendar: UpdateCalendar): Promise<Calendar> => {
  return await invoke("calendar:update", calendar);
};

export const deleteCalendar = async (id: number): Promise<number> => {
  return await invoke("calendar:delete", id);
};

export const getCalendarById = async (id: number): Promise<Calendar> => {
  return await invoke("calendar:get-by-id", id);
};

export const getAllCalendars = async (): Promise<Calendar[]> => {
  return await invoke("calendar:get-all");
};

export const getVisibleCalendars = async (): Promise<Calendar[]> => {
  return await invoke("calendar:get-visible");
};

export const getCalendarHolidays = async (
  year: number
): Promise<Record<string, "off" | "work">> => {
  return await invoke("calendar:get-holidays-by-year", year);
};

// 事件管理
export const createCalendarEvent = async (event: CreateCalendarEvent): Promise<CalendarEvent> => {
  return await invoke("calendar-event:create", event);
};

/** 新建待办的全天或定时安排（日历缺省为默认用户日历）。 */
export const createCalendarEventForTodo = async (
  payload: CreateTodoSchedule
): Promise<CalendarEvent> => {
  return await invoke("calendar-event:create-for-todo", payload);
};

/** 每条待办的安排概况（next / last / count） */
export const getTodoSchedules = async (
  todoItemIds: number[],
  now: number
): Promise<Record<number, TodoScheduleSummary>> => {
  return await invoke("calendar-event:get-todo-schedules", { todoItemIds, now });
};

export const updateCalendarEvent = async (event: UpdateCalendarEvent): Promise<CalendarEvent> => {
  const commands = bindDatabaseCommands({ invoke, getContentById }, currentCommandScope());
  if (event.detailContentPatch === undefined)
    return commands.invoke("calendar-event:update", event);
  const original = event.detailContentId
    ? await commands.getContentById(event.detailContentId)
    : null;
  const document = await (
    await import("@/services/editorKit")
  ).prepareNewContent(event.detailContentPatch, { ...original?.contracts, ...event.contracts });
  return commands.invoke("calendar-event:update", {
    ...event,
    detailContentPatch: document.content,
    contracts: document.contracts,
  });
};

export const updateRecurringCalendarEvent = async (
  payload: UpdateRecurringCalendarEventPayload
): Promise<CalendarEvent> => {
  const commands = bindDatabaseCommands({ invoke, getContentById }, currentCommandScope());
  if (payload.event.detailContent === undefined)
    return commands.invoke("calendar-event:update-recurring", payload);
  const original = payload.event.detailContentId
    ? await commands.getContentById(payload.event.detailContentId)
    : null;
  const document = await (
    await import("@/services/editorKit")
  ).prepareNewContent(payload.event.detailContent, {
    ...original?.contracts,
    ...payload.event.contracts,
  });
  return commands.invoke("calendar-event:update-recurring", {
    ...payload,
    event: { ...payload.event, detailContent: document.content, contracts: document.contracts },
  });
};

export const deleteCalendarEvent = async (id: number): Promise<number> => {
  return await invoke("calendar-event:delete", id);
};

export const deleteRecurringCalendarEvent = async (
  payload: DeleteRecurringCalendarEventPayload
): Promise<number> => {
  return await invoke("calendar-event:delete-recurring", payload);
};

export const listCalendarEventNotes = async (eventId: number): Promise<CalendarEventNoteLink[]> => {
  return await invoke("calendarNote:list", { eventId });
};

export const attachCalendarEventNote = async (
  payload: AttachCalendarEventNotePayload
): Promise<CalendarEventNoteLink> => {
  return await invoke("calendarNote:attachExisting", payload);
};

export const detachCalendarEventNote = async (linkId: number): Promise<number> => {
  return await invoke("calendarNote:detach", { linkId });
};

export const getCalendarEventById = async (id: number): Promise<CalendarEvent> => {
  return await invoke("calendar-event:get-by-id", id);
};

export const getEventsByCalendarId = async (calendarId: number): Promise<CalendarEvent[]> => {
  return await invoke("calendar-event:get-by-calendar-id", calendarId);
};

export const countCalendarEvents = async (
  calendarIds: number[]
): Promise<Record<number, number>> => {
  return await invoke("calendar-event:count-by-calendar-ids", calendarIds);
};

export const getRecentEventLocations = async (): Promise<{ location: string; count: number }[]> => {
  return await invoke("calendar-event:recent-locations");
};

export const getEventsByDateRange = async (
  startDate: number,
  endDate: number,
  calendarIds?: number[]
): Promise<CalendarEvent[]> => {
  return await invoke("calendar-event:get-by-date-range", startDate, endDate, calendarIds);
};

export const getEventsForDay = async (
  date: number,
  calendarIds?: number[]
): Promise<CalendarEvent[]> => {
  return await invoke("calendar-event:get-for-day", date, calendarIds);
};

export const getEventsForWeek = async (
  startDate: number,
  calendarIds?: number[]
): Promise<CalendarEvent[]> => {
  return await invoke("calendar-event:get-for-week", startDate, calendarIds);
};

export const getEventsForMonth = async (
  year: number,
  month: number,
  calendarIds?: number[]
): Promise<CalendarEvent[]> => {
  return await invoke("calendar-event:get-for-month", year, month, calendarIds);
};

export const mergeCalendars = async (
  sourceCalendarIds: number[],
  targetCalendarId: number
): Promise<{ transferredEvents: number; deletedCalendars: number }> => {
  return await invoke("calendar:merge", sourceCalendarIds, targetCalendarId);
};

export const getEventsWithContent = async (params: {
  dates?: string[];
  startDate?: string;
  endDate?: string;
  calendarIds?: number[];
  maxLength?: number;
}): Promise<
  Array<{
    id: number;
    title: string;
    calendarId: number;
    startDate: string;
    endDate: string | null;
    startTime: number | null;
    endTime: number | null;
    allDay: boolean;
    color: string | null;
    detailContent: string;
  }>
> => {
  return await invoke("calendar-event:get-events-with-content", params);
};

// 日程提醒（开始前毫秒数；全天日程以当天零点为基准）
export const getCalendarEventReminders = async (eventId: number): Promise<number[]> => {
  return invoke("calendar-event:get-reminders", eventId);
};

export const updateCalendarEventReminders = async (
  eventId: number,
  offsets: number[]
): Promise<number[]> => {
  return invoke("calendar-event:update-reminders", { eventId, offsets });
};
