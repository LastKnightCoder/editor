import { requireCalendar } from "./directory-access";
import type Database from "better-sqlite3";
import {
  normalizeCalendarEventRecurrenceRule,
  type AssistantCalendarEvent,
  type CalendarEventException,
  type CalendarEventRecurrenceRule,
  type CalendarEventRecurrenceScope,
  type CalendarEventSeriesRef,
  type TaskOccurrenceRef,
  type TaskRef,
} from "@tau/shared/task-assistant";
import {
  addCalendarDays,
  calendarDayDifference,
  calendarOccurrencesInRange,
  localEventInstant,
  sameCalendarRecurrencePattern,
  shiftCalendarRecurrence,
} from "@tau/shared/calendar-utils";
import type { CalendarEventRecurrence } from "@/types/calendar";
import ContentTable from "../tables/content";
import ItemReminderTable from "../tables/item-reminder";
import { pluginContentRevision } from "../tables/plugin-content-write";
import CalendarTable from "../tables/calendar";
import CalendarEventTable from "../tables/calendar-event";
import {
  applyRecurringDelete,
  applyRecurringUpdate,
  getRecurrenceByEventId,
  upsertEventRecurrence,
} from "../tables/calendar-event-recurrence";
import type { EventZoneInput } from "../tables/calendar-event-time";
import type { SqliteRow } from "../../types/table";
import {
  checkRevision,
  dateTime,
  fail,
  localDate,
  parseSchedule,
  revision,
  type Row,
} from "./common";

export function toPublicRecurrenceRule(rule: CalendarEventRecurrence): CalendarEventRecurrenceRule {
  return normalizeCalendarEventRecurrenceRule({
    type: rule.type,
    interval: rule.interval,
    ...(rule.weekdays?.length ? { weekdays: rule.weekdays } : {}),
    ...(rule.monthDay != null ? { monthDay: rule.monthDay } : {}),
    ...(rule.monthNth != null ? { monthNth: rule.monthNth as 1 | 2 | 3 | 4 | -1 } : {}),
    ...(rule.monthWeekday != null ? { monthWeekday: rule.monthWeekday } : {}),
    ...(rule.yearMonth != null ? { yearMonth: rule.yearMonth } : {}),
    ...(rule.yearDay != null ? { yearDay: rule.yearDay } : {}),
    ...(rule.endDate != null ? { endDate: localDate(rule.endDate) } : {}),
    ...(rule.maxOccurrences != null ? { maxOccurrences: rule.maxOccurrences } : {}),
  });
}

function toDbRecurrenceRule(rule: CalendarEventRecurrenceRule): CalendarEventRecurrence {
  const normalized = normalizeCalendarEventRecurrenceRule(rule);
  return {
    type: normalized.type,
    interval: normalized.interval,
    weekdays: normalized.weekdays ?? null,
    monthDay: normalized.monthDay ?? null,
    monthNth: normalized.monthNth ?? null,
    monthWeekday: normalized.monthWeekday ?? null,
    yearMonth: normalized.yearMonth ?? null,
    yearDay: normalized.yearDay ?? null,
    endDate: normalized.endDate != null ? dateTime(normalized.endDate) : null,
    maxOccurrences: normalized.maxOccurrences ?? null,
  };
}

function readEventExceptions(db: Database.Database, masterId: number): CalendarEventException[] {
  const rows = db
    .prepare(
      `SELECT ex.occurrence_date, ex.is_deleted, ex.override_event_id, ov.create_time AS override_created_at
       FROM calendar_event_exception ex
       LEFT JOIN calendar_event ov ON ov.id = ex.override_event_id
       WHERE ex.event_id = ?
       ORDER BY ex.occurrence_date ASC, ex.id ASC`
    )
    .all(masterId) as Array<{
    occurrence_date: number;
    is_deleted: number;
    override_event_id: number | null;
    override_created_at: number | null;
  }>;
  return rows.map(row => {
    const originalDate = localDate(Number(row.occurrence_date));
    if (!row.is_deleted && row.override_event_id != null && row.override_created_at != null) {
      return {
        originalDate,
        status: "override",
        eventId: `${row.override_event_id}:${row.override_created_at}`,
      };
    }
    return { originalDate, status: "deleted" };
  });
}

function readOverrideSeries(
  db: Database.Database,
  eventId: number
): CalendarEventSeriesRef | undefined {
  const row = db
    .prepare(
      `SELECT ex.event_id, ex.occurrence_date, m.create_time AS master_created_at
       FROM calendar_event_exception ex
       JOIN calendar_event m ON m.id = ex.event_id
       WHERE ex.override_event_id = ?
       LIMIT 1`
    )
    .get(eventId) as
    | { event_id: number; occurrence_date: number; master_created_at: number }
    | undefined;
  if (!row) return undefined;
  return {
    masterId: `${row.event_id}:${row.master_created_at}`,
    originalDate: localDate(Number(row.occurrence_date)),
    detached: true,
  };
}

export function readCalendarEvent(db: Database.Database, id: number): AssistantCalendarEvent {
  const row = db.prepare("SELECT * FROM calendar_event WHERE id=?").get(id) as Row | undefined;
  if (!row) return fail("NOT_FOUND", "日程已删除");
  const link = db
    .prepare("SELECT * FROM doc_task_calendar_link WHERE calendar_event_id=?")
    .get(id) as Row | undefined;
  const occurrence = db
    .prepare(
      "SELECT series_id,occurrence_date FROM todo_schedule_occurrence WHERE calendar_event_id=?"
    )
    .get(id) as Row | undefined;
  const todoId =
    row.todo_item_id ??
    (
      db
        .prepare("SELECT todo_item_id FROM todo_calendar_mapping WHERE calendar_event_id=?")
        .get(id) as { todo_item_id: number } | undefined
    )?.todo_item_id;
  const todo = todoId
    ? (db.prepare("SELECT create_time FROM todo_item WHERE id=?").get(todoId) as
        | { create_time: number }
        | undefined)
    : undefined;
  const ref: TaskRef | undefined = link
    ? {
        kind: "document",
        contentId: Number(link.content_id),
        createdAt: Number(link.content_created_at),
        taskId: String(link.task_id),
      }
    : todo
      ? { kind: "todo", todoId: Number(todoId), createdAt: todo.create_time }
      : undefined;
  const start = new Date(Number(row.start_date));
  const end = new Date(Number(row.end_date ?? row.start_date));
  if (row.start_utc_ms != null) {
    start.setTime(Number(row.start_utc_ms));
    end.setTime(Number(row.end_utc_ms ?? row.start_utc_ms));
  } else if (row.all_day) end.setDate(end.getDate() + 1);
  else {
    start.setMinutes(Number(row.start_time ?? 0));
    end.setMinutes(Number(row.end_time ?? 0));
  }
  const writable = CalendarTable.getDirectoryItem(db, Number(row.calendar_id))?.writable ?? false;
  const reminders = ItemReminderTable.list(db, "event", id);
  const notes = Number(row.detail_content_id)
    ? ContentTable.getContentById(db, Number(row.detail_content_id))
    : null;
  const zones = row.start_time_zone
    ? {
        startTimeZone: String(row.start_time_zone),
        ...(row.end_time_zone ? { endTimeZone: String(row.end_time_zone) } : {}),
      }
    : {};
  const location = typeof row.location === "string" && row.location ? row.location : null;
  const dbRule = getRecurrenceByEventId(db, id);
  const recurrence = dbRule ? toPublicRecurrenceRule(dbRule) : undefined;
  const recurrenceExceptions = dbRule ? readEventExceptions(db, id) : undefined;
  const series = dbRule ? undefined : readOverrideSeries(db, id);
  return {
    ...zones,
    ...(location ? { location } : {}),
    reminderOffsets: reminders,
    ...(notes ? { notes: { contentId: notes.id, createdAt: notes.createTime } } : {}),
    ...(recurrence ? { recurrence, recurrenceExceptions } : {}),
    ...(series ? { series } : {}),
    eventId: id,
    createdAt: Number(row.create_time),
    revision: revision({
      title: row.title,
      calendarId: row.calendar_id,
      ...zones,
      ...(location ? { location } : {}),
      ...(recurrence ? { recurrence, recurrenceExceptions } : {}),
      ...(series ? { series } : {}),
      start: start.toISOString(),
      end: end.toISOString(),
      allDay: !!row.all_day,
      reminders,
      notes: notes ? pluginContentRevision(notes) : null,
      ref,
      occurrence,
      writable,
    }),
    title: String(row.title),
    calendarId: Number(row.calendar_id),
    start: row.all_day ? localDate(start) : start.toISOString(),
    end: row.all_day ? localDate(end) : end.toISOString(),
    allDay: !!row.all_day,
    ...(ref ? { taskRef: ref } : {}),
    ...((): { occurrence?: { seriesId: string; occurrenceDate: string } } => {
      const linkSeries = link ?? occurrence;
      return linkSeries?.series_id && linkSeries?.occurrence_date
        ? {
            occurrence: {
              seriesId: String(linkSeries.series_id),
              occurrenceDate: String(linkSeries.occurrence_date),
            },
          }
        : {};
    })(),
    writable,
  };
}

export function expandCalendarOccurrenceEvent(
  masterRow: SqliteRow,
  masterEvent: AssistantCalendarEvent,
  occDateMs: number
): AssistantCalendarEvent {
  const parsed = CalendarEventTable.parseCalendarEvent(masterRow);
  const occDateStr = localDate(occDateMs);
  const spanDays =
    parsed.endDate != null
      ? Math.max(0, calendarDayDifference(parsed.startDate, parsed.endDate))
      : 0;
  let start: string;
  let end: string;
  if (parsed.allDay) {
    start = occDateStr;
    end = localDate(addCalendarDays(occDateMs, spanDays + 1));
  } else if (occDateMs === parsed.startDate && masterRow.start_utc_ms != null) {
    start = masterEvent.start;
    end = masterEvent.end;
  } else {
    const startMs = localEventInstant(occDateMs, parsed.startTime ?? 0);
    const endDayMs = addCalendarDays(occDateMs, spanDays);
    let endMs = localEventInstant(endDayMs, parsed.endTime ?? parsed.startTime ?? 0);
    if (endMs <= startMs) {
      const duration = Math.max(
        60_000,
        Date.parse(masterEvent.end) - Date.parse(masterEvent.start)
      );
      endMs = startMs + duration;
    }
    start = new Date(startMs).toISOString();
    end = new Date(endMs).toISOString();
  }
  const { recurrenceExceptions: _exceptions, ...rest } = masterEvent;
  return {
    ...rest,
    start,
    end,
    series: {
      masterId: `${masterEvent.eventId}:${masterEvent.createdAt}`,
      originalDate: occDateStr,
      detached: false,
    },
    revision: revision({ masterRevision: masterEvent.revision, originalDate: occDateStr }),
  };
}

export function readCalendarEventOccurrence(
  db: Database.Database,
  id: number,
  createdAt: number,
  occurrenceDateStr: string
): AssistantCalendarEvent | null {
  const row = db.prepare("SELECT * FROM calendar_event WHERE id=?").get(id) as
    | SqliteRow
    | undefined;
  if (!row || Number(row.create_time) !== createdAt) return null;
  const dbRule = getRecurrenceByEventId(db, id);
  if (!dbRule) return null;
  const occDateMs = dateTime(occurrenceDateStr);
  const parsed = CalendarEventTable.parseCalendarEvent(row);
  if (
    !calendarOccurrencesInRange(
      { ...dbRule, startDate: parsed.startDate },
      occDateMs,
      occDateMs
    ).includes(occDateMs)
  )
    return null;
  if (
    db
      .prepare("SELECT 1 FROM calendar_event_exception WHERE event_id=? AND occurrence_date=?")
      .get(id, occDateMs)
  )
    return null;
  return expandCalendarOccurrenceEvent(row, readCalendarEvent(db, id), occDateMs);
}

export function createEvent(
  db: Database.Database,
  input: {
    title?: string;
    calendarId?: number;
    startTimeZone?: string;
    endTimeZone?: string;
    location?: string | null;
    recurrence?: CalendarEventRecurrenceRule | null;
    start: string;
    end: string;
    allDay: boolean;
    taskRef?: TaskRef;
    occurrence?: TaskOccurrenceRef;
    reminderOffsets?: number[];
  },
  taskTitle?: string,
  notes?: Pick<import("@/types/content").IContent, "content" | "contracts">
) {
  const calendarId = requireCalendar(db, input.calendarId);
  const title = taskTitle ?? input.title;
  if (!title) return fail("INVALID_ARGUMENT", "独立日程必须有标题");
  if ((input.taskRef || input.allDay) && (input.startTimeZone || input.endTimeZone))
    fail("INVALID_ARGUMENT", "只有独立定时日程可以指定时区");
  if (input.taskRef && input.recurrence != null)
    fail("INVALID_ARGUMENT", "关联待办的日程不能设置独立重复规则");
  const event = CalendarEventTable.createEvent(
    db,
    {
      calendarId,
      title,
      ...parseSchedule(input, !input.taskRef),
      detailContentId: notes ? ContentTable.createContent(db, notes) : 0,
      color: null,
      todoItemId: input.taskRef?.kind === "todo" ? input.taskRef.todoId : null,
      location: input.location ?? null,
      recurrence: input.recurrence ? toDbRecurrenceRule(input.recurrence) : null,
    },
    input.taskRef
      ? false
      : { ...input, startInstant: Date.parse(input.start), endInstant: Date.parse(input.end) }
  );
  if (input.reminderOffsets !== undefined)
    ItemReminderTable.replace(db, "event", event.id, input.reminderOffsets);
  if (input.taskRef?.kind === "document") {
    const ref = input.taskRef;
    db.prepare("INSERT INTO doc_task_calendar_link VALUES (?,?,?,?,?,?,?)").run(
      event.id,
      ref.contentId,
      ref.createdAt,
      ref.taskId,
      input.occurrence?.seriesId ?? null,
      input.occurrence?.occurrenceDate ?? null,
      Date.now()
    );
  }
  if (input.taskRef?.kind === "todo" && input.occurrence)
    db.prepare("INSERT INTO todo_schedule_occurrence VALUES (?,?,?)").run(
      event.id,
      input.occurrence.seriesId,
      input.occurrence.occurrenceDate
    );
  return readCalendarEvent(db, event.id);
}

function relocateMasterRule(
  existing: CalendarEventRecurrence,
  requested: CalendarEventRecurrence | null,
  from: number,
  to: number
): CalendarEventRecurrence | null {
  if (!requested || !sameCalendarRecurrencePattern(existing, requested)) return requested;
  try {
    const next = shiftCalendarRecurrence(requested, from, to);
    if (next.endDate != null && next.endDate === existing.endDate)
      next.endDate = addCalendarDays(next.endDate, calendarDayDifference(from, to));
    return next;
  } catch (error) {
    return fail(
      "INVALID_ARGUMENT",
      error instanceof Error ? error.message : "重复日程日期与规则冲突"
    );
  }
}

export function mutateEvent(
  db: Database.Database,
  input: {
    eventId: number;
    createdAt: number;
    revision: string;
    occurrenceDate?: string;
    scope?: CalendarEventRecurrenceScope;
    patch?: Record<string, unknown>;
  },
  remove: boolean,
  preparedNotes?: Pick<import("@/types/content").IContent, "content" | "contracts">
): AssistantCalendarEvent | { deleted: AssistantCalendarEvent } {
  const previous = readCalendarEvent(db, input.eventId);
  if (previous.createdAt !== input.createdAt) fail("NOT_FOUND", "日程身份已变化");
  if (!previous.writable) fail("READ_ONLY", "系统任务标记请通过待办工具修改");

  const dbRule = getRecurrenceByEventId(db, input.eventId);
  const isRecurringMaster = !!dbRule;
  const isDetachedOverride = previous.series?.detached === true;

  if (input.occurrenceDate) {
    if (!isRecurringMaster) return fail("NOT_FOUND", "该日程不是重复日程");
    const scope =
      input.scope ??
      fail("INVALID_ARGUMENT", "修改或删除重复日程实例须指定 scope（this / following / all）");
    const currentOcc =
      readCalendarEventOccurrence(db, input.eventId, input.createdAt, input.occurrenceDate) ??
      fail("VERSION_CONFLICT", "重复日程实例已不存在或已偏离，请重新查询");
    if (input.revision !== currentOcc.revision && input.revision !== previous.revision)
      checkRevision(input.revision, currentOcc.revision);
    const occDateMs = dateTime(input.occurrenceDate);

    if (remove) {
      applyRecurringDelete(
        db,
        {
          masterId: input.eventId,
          occurrenceDate: occDateMs,
          scope,
        },
        {
          getEventById: (d, id) => CalendarEventTable.getEventById(d, id),
          deleteEvent: (d, id) => CalendarEventTable.deleteEvent(d, id),
        }
      );
      return { deleted: currentOcc };
    }

    const patch = input.patch;
    if (!patch || !Object.keys(patch).length) return fail("INVALID_ARGUMENT", "修改字段不能为空");
    if (patch.ensureNotes) return fail("INVALID_ARGUMENT", "请对日程本体或拆出的例外日程建立备注");
    if (scope === "this" && patch.recurrence != null)
      return fail("INVALID_ARGUMENT", "仅修改单次实例时不能设置重复规则");

    const next = { ...currentOcc, ...patch } as AssistantCalendarEvent;
    if (next.allDay && (patch.startTimeZone || patch.endTimeZone))
      return fail("INVALID_ARGUMENT", "只有独立定时日程可以指定时区");
    requireCalendar(db, next.calendarId);
    const stored = CalendarEventTable.getEventById(db, input.eventId);
    const scheduleFields = parseSchedule(next, true);
    const nextDbRule =
      patch.recurrence === undefined
        ? undefined
        : patch.recurrence === null
          ? null
          : toDbRecurrenceRule(patch.recurrence as CalendarEventRecurrenceRule);

    const timeZoneOnly: EventZoneInput | undefined = !next.allDay
      ? {
          ...(next.startTimeZone ? { startTimeZone: next.startTimeZone } : {}),
          ...(next.endTimeZone ? { endTimeZone: next.endTimeZone } : {}),
        }
      : undefined;
    const exactZone: EventZoneInput | undefined = !next.allDay
      ? {
          startInstant: Date.parse(next.start),
          endInstant: Date.parse(next.end),
          ...timeZoneOnly,
        }
      : undefined;

    let updated;
    try {
      updated = applyRecurringUpdate(
        db,
        {
          masterId: input.eventId,
          occurrenceDate: occDateMs,
          scope,
          event: {
            calendarId: next.calendarId,
            title: next.title,
            detailContentId: stored.detailContentId,
            color: stored.color,
            todoItemId: null,
            location:
              patch.location === undefined
                ? (stored.location ?? null)
                : (patch.location as string | null),
            ...scheduleFields,
          },
          ...(nextDbRule !== undefined ? { recurrence: nextDbRule } : {}),
          ...(patch.reminderOffsets !== undefined
            ? { reminders: patch.reminderOffsets as number[] }
            : {}),
        },
        {
          getEventById: (d, id) => CalendarEventTable.getEventById(d, id),
          createEvent: (d, data) => CalendarEventTable.createEvent(d, data, exactZone),
          updateEvent: (d, data) =>
            CalendarEventTable.updateEvent(
              d,
              data,
              occDateMs === stored.startDate ? exactZone : timeZoneOnly
            ),
          deleteEvent: (d, id) => CalendarEventTable.deleteEvent(d, id),
        }
      );
    } catch (error) {
      return fail("INVALID_ARGUMENT", error instanceof Error ? error.message : "修改重复日程失败");
    }
    if (scope === "all" && nextDbRule === null) {
      db.prepare("DELETE FROM calendar_event_exception WHERE event_id=?").run(input.eventId);
    }
    return readCalendarEvent(db, updated.id);
  }

  checkRevision(input.revision, previous.revision);

  if (isRecurringMaster) {
    const ensureNotesOnly =
      !remove &&
      input.patch != null &&
      input.patch.ensureNotes === true &&
      Object.keys(input.patch).length === 1;
    if (!ensureNotesOnly) {
      if (!input.scope) {
        fail(
          "INVALID_ARGUMENT",
          remove
            ? '删除重复日程须显式指定 scope: "all"，或使用实例 ID 指定 this / following'
            : '修改重复日程须显式指定 scope: "all"，或使用实例 ID 指定 this / following'
        );
      }
      if (input.scope !== "all") {
        fail("INVALID_ARGUMENT", "按 this 或 following 操作重复日程时请使用实例 ID（含原定日期）");
      }
    }
  } else if (input.scope !== undefined) {
    fail(
      "INVALID_ARGUMENT",
      isDetachedOverride
        ? "已偏离的例外日程是独立日程，不支持指定 scope"
        : "非重复日程不支持指定 scope"
    );
  }

  if (remove) {
    CalendarEventTable.deleteEvent(db, input.eventId);
    db.prepare("DELETE FROM doc_task_calendar_link WHERE calendar_event_id=?").run(input.eventId);
    return { deleted: previous };
  }

  const patch = input.patch;
  if (!patch || !Object.keys(patch).length) return fail("INVALID_ARGUMENT", "修改字段不能为空");
  if (patch.title !== undefined && previous.taskRef)
    fail("INVALID_ARGUMENT", "关联安排的标题跟随待办，请修改待办标题");
  if (patch.recurrence != null) {
    if (previous.taskRef) fail("INVALID_ARGUMENT", "关联待办的日程不能设置独立重复规则");
    if (isDetachedOverride) fail("INVALID_ARGUMENT", "已偏离的例外日程不能再设置重复规则");
  }

  const next = { ...previous, ...patch } as AssistantCalendarEvent;
  if ((previous.taskRef || next.allDay) && (patch.startTimeZone || patch.endTimeZone))
    fail("INVALID_ARGUMENT", "只有独立定时日程可以指定时区");
  requireCalendar(db, next.calendarId);
  const stored = CalendarEventTable.getEventById(db, input.eventId);
  if (!stored) fail("NOT_FOUND", "日程已删除");
  if (patch.ensureNotes && !stored.detailContentId) {
    stored.detailContentId = ContentTable.createContent(
      db,
      preparedNotes ?? fail("INVALID_ARGUMENT", "备注正文尚未准备")
    );
  }

  const timeChanged = ["start", "end", "allDay"].some(key => patch[key] !== undefined);
  const parsedSchedule = timeChanged ? parseSchedule(next, !previous.taskRef) : null;
  let nextDbRule: CalendarEventRecurrence | null | undefined;
  if (patch.recurrence !== undefined) {
    nextDbRule =
      patch.recurrence === null
        ? null
        : toDbRecurrenceRule(patch.recurrence as CalendarEventRecurrenceRule);
  } else if (dbRule && parsedSchedule && parsedSchedule.startDate !== stored.startDate) {
    nextDbRule = relocateMasterRule(dbRule, dbRule, stored.startDate, parsedSchedule.startDate);
  }

  CalendarEventTable.updateEvent(
    db,
    {
      ...stored,
      recurrence: undefined,
      title: next.title,
      calendarId: next.calendarId,
      ...(patch.location !== undefined ? { location: patch.location as string | null } : {}),
      ...(parsedSchedule ?? {}),
    },
    previous.taskRef
      ? false
      : !next.allDay &&
          (previous.startTimeZone ||
            patch.start ||
            patch.end ||
            patch.startTimeZone ||
            patch.endTimeZone)
        ? {
            startInstant: Date.parse(next.start),
            endInstant: Date.parse(next.end),
            startTimeZone: next.startTimeZone,
            endTimeZone: next.endTimeZone,
          }
        : undefined
  );
  if (nextDbRule !== undefined) {
    upsertEventRecurrence(db, input.eventId, nextDbRule);
    if (nextDbRule === null) {
      db.prepare("DELETE FROM calendar_event_exception WHERE event_id=?").run(input.eventId);
    }
  }
  if (patch.reminderOffsets !== undefined)
    ItemReminderTable.replace(db, "event", input.eventId, patch.reminderOffsets as number[]);
  return readCalendarEvent(db, input.eventId);
}

export function documentEventIds(
  db: Database.Database,
  ref: Extract<TaskRef, { kind: "document" }>
): number[] {
  return (
    db
      .prepare(
        "SELECT calendar_event_id FROM doc_task_calendar_link WHERE content_id=? AND content_created_at=? AND task_id=?"
      )
      .all(ref.contentId, ref.createdAt, ref.taskId) as { calendar_event_id: number }[]
  ).map(row => row.calendar_event_id);
}
export function syncDocumentSchedules(
  db: Database.Database,
  ref: Extract<TaskRef, { kind: "document" }>,
  title: string | null
) {
  for (const id of documentEventIds(db, ref)) {
    const row = db.prepare("SELECT * FROM calendar_event WHERE id=?").get(id) as Row | undefined;
    if (!row) {
      db.prepare("DELETE FROM doc_task_calendar_link WHERE calendar_event_id=?").run(id);
      continue;
    }
    if (title !== null)
      db.prepare("UPDATE calendar_event SET title=?,update_time=? WHERE id=? AND title<>?").run(
        title,
        Date.now(),
        id,
        title
      );
    else {
      const start =
        Number(row.start_date) + (row.all_day ? 0 : Number(row.start_time ?? 0) * 60_000);
      if (start > Date.now()) CalendarEventTable.deleteEvent(db, id);
      db.prepare("DELETE FROM doc_task_calendar_link WHERE calendar_event_id=?").run(id);
    }
  }
}
