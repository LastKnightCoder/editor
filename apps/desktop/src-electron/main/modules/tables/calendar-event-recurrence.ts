import Database from "better-sqlite3";
import {
  addCalendarDays,
  calendarDayDifference,
  calendarOccurrencesInRange,
  sameCalendarRecurrencePattern,
  shiftCalendarRecurrence,
} from "@tau/shared/calendar-utils";
import type {
  CalendarEvent,
  CalendarEventRecurrence,
  CalendarEventRecurrenceType,
  DeleteRecurringCalendarEventPayload,
  UpdateRecurringCalendarEventPayload,
} from "@/types/calendar";
import type { SqliteRow } from "../../types/table";
import ItemReminderTable from "./item-reminder";
import ContentTable from "./content";
import CalendarEventNoteLinkTable from "./calendar-event-note-link";
import holidayService from "../holiday-service";

export async function prepareRecurringEventHolidays(
  db: Database.Database,
  rangeStart: number,
  rangeEnd: number
): Promise<void> {
  const rules = db
    .prepare(
      `SELECT e.start_date, e.end_date, r.max_occurrences
     FROM calendar_event e JOIN calendar_event_recurrence r ON r.event_id=e.id
     WHERE r.exclude_holidays=1`
    )
    .all() as Array<{
    start_date: number;
    end_date: number | null;
    max_occurrences: number | null;
  }>;
  if (!rules.length) return;
  let start = rangeStart;
  for (const rule of rules) {
    const span =
      rule.end_date == null
        ? 0
        : Math.max(0, calendarDayDifference(rule.start_date, rule.end_date));
    start = Math.min(start, addCalendarDays(rangeStart, -span));
    if (rule.max_occurrences != null) start = Math.min(start, rule.start_date);
  }
  await holidayService.preloadHolidayYears(start, rangeEnd);
}

function eventOccurrencesInRange(
  rule: CalendarEventRecurrence,
  masterStartDate: number,
  rangeStart: number,
  rangeEnd: number
): number[] {
  const sets = rule.excludeHolidays
    ? holidayService.cachedHolidaySets(
        rule.maxOccurrences != null ? Math.min(masterStartDate, rangeStart) : rangeStart,
        rangeEnd
      )
    : undefined;
  return calendarOccurrencesInRange(
    { ...rule, startDate: masterStartDate },
    rangeStart,
    rangeEnd,
    sets?.holidays,
    sets ? { holidayBehavior: "skip", workdays: sets.workdays } : undefined
  );
}

function parseWeekdays(raw: unknown): number[] | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(Number).filter(n => n >= 0 && n <= 6) : null;
  } catch {
    return null;
  }
}

export function parseEventRecurrenceRow(row: SqliteRow): CalendarEventRecurrence {
  return {
    id: row.id as number,
    eventId: row.event_id as number,
    type: row.type as CalendarEventRecurrenceType,
    interval: Math.max(1, Number(row.interval || 1)),
    weekdays: parseWeekdays(row.weekdays),
    monthDay: (row.month_day as number | null) ?? null,
    monthNth: (row.month_nth as number | null) ?? null,
    monthWeekday: (row.month_weekday as number | null) ?? null,
    yearMonth: (row.year_month as number | null) ?? null,
    yearDay: (row.year_day as number | null) ?? null,
    endDate: (row.end_date as number | null) ?? null,
    maxOccurrences: (row.max_occurrences as number | null) ?? null,
    excludeHolidays: Boolean(row.exclude_holidays),
  };
}

export function getRecurrenceByEventId(
  db: Database.Database,
  eventId: number
): CalendarEventRecurrence | null {
  const row = db
    .prepare(`SELECT * FROM calendar_event_recurrence WHERE event_id = ? LIMIT 1`)
    .get(eventId) as SqliteRow | undefined;
  return row ? parseEventRecurrenceRow(row) : null;
}

export function upsertEventRecurrence(
  db: Database.Database,
  eventId: number,
  rule: CalendarEventRecurrence | null | undefined
): CalendarEventRecurrence | null {
  db.prepare("UPDATE calendar_event SET update_time = MAX(update_time + 1, ?) WHERE id = ?").run(
    Date.now(),
    eventId
  );
  if (!rule) {
    db.prepare(`DELETE FROM calendar_event_recurrence WHERE event_id = ?`).run(eventId);
    return null;
  }
  const now = Date.now();
  const weekdaysJson =
    rule.weekdays && rule.weekdays.length > 0 ? JSON.stringify(rule.weekdays) : null;
  db.prepare(
    `INSERT INTO calendar_event_recurrence
      (event_id, type, interval, weekdays, month_day, month_nth, month_weekday, year_month, year_day, end_date, max_occurrences, exclude_holidays, create_time, update_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(event_id) DO UPDATE SET
      type = excluded.type,
      interval = excluded.interval,
      weekdays = excluded.weekdays,
      month_day = excluded.month_day,
      month_nth = excluded.month_nth,
      month_weekday = excluded.month_weekday,
      year_month = excluded.year_month,
      year_day = excluded.year_day,
      end_date = excluded.end_date,
      max_occurrences = excluded.max_occurrences,
      exclude_holidays = excluded.exclude_holidays,
      update_time = excluded.update_time`
  ).run(
    eventId,
    rule.type,
    Math.max(1, rule.interval || 1),
    weekdaysJson,
    rule.monthDay ?? null,
    rule.monthNth ?? null,
    rule.monthWeekday ?? null,
    rule.yearMonth ?? null,
    rule.yearDay ?? null,
    rule.endDate ?? null,
    rule.maxOccurrences ?? null,
    rule.excludeHolidays ? 1 : 0,
    now,
    now
  );
  return getRecurrenceByEventId(db, eventId);
}

/** 虚拟实例稳定负整数 ID，避免同周/同月多个展开实例在前端键与布局算法中冲突 */
export function virtualOccurrenceId(masterId: number, masterStartDate: number, occDate: number) {
  if (occDate === masterStartDate) return masterId;
  const dayOffset = Math.max(1, Math.abs(calendarDayDifference(masterStartDate, occDate)));
  return -(masterId * 100_000 + dayOffset);
}

function occurrenceEvent(
  master: CalendarEvent,
  recurrence: CalendarEventRecurrence,
  date: number
): CalendarEvent {
  const span =
    master.endDate == null
      ? 0
      : Math.max(0, calendarDayDifference(master.startDate, master.endDate));
  return {
    ...master,
    id: virtualOccurrenceId(master.id, master.startDate, date),
    startDate: date,
    endDate: span ? addCalendarDays(date, span) : null,
    startInstant: undefined,
    endInstant: undefined,
    recurrence,
    recurringMasterId: master.id,
    occurrenceDate: date,
    isRecurringOverride: false,
  };
}

export function getVirtualCalendarEvent(
  db: Database.Database,
  id: number,
  readMaster: (id: number) => CalendarEvent
): CalendarEvent {
  if (!Number.isSafeInteger(id) || id >= 0 || -id % 100_000 === 0)
    throw new Error("CALENDAR_EVENT_NOT_FOUND: 日程不存在");
  const master = readMaster(Math.floor(-id / 100_000));
  const rule = getRecurrenceByEventId(db, master.id);
  const date = addCalendarDays(master.startDate, -id % 100_000);
  assertOccurrence(db, master, rule, date);
  return occurrenceEvent(master, rule, date);
}

function relocatedRule(
  existing: CalendarEventRecurrence,
  requested: CalendarEventRecurrence | null,
  from: number,
  to: number
) {
  if (!requested || !sameCalendarRecurrencePattern(existing, requested)) return requested;
  const next = shiftCalendarRecurrence(requested, from, to);
  if (next.endDate != null && next.endDate === existing.endDate)
    next.endDate = addCalendarDays(next.endDate, calendarDayDifference(from, to));
  return next;
}

export function prevLocalDay(midnightMs: number): number {
  const d = new Date(midnightMs);
  d.setDate(d.getDate() - 1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function expandRecurringCalendarEvents(
  db: Database.Database,
  startDate: number,
  endDate: number,
  calendarIds: number[] | undefined,
  parseEvent: (row: SqliteRow) => CalendarEvent
): CalendarEvent[] {
  let sql = `
    SELECT
      e.*,
      c.content AS detail_content,
      r.id AS rec_id, r.type AS rec_type, r.interval AS rec_interval,
      r.weekdays AS rec_weekdays, r.month_day AS rec_month_day,
      r.month_nth AS rec_month_nth, r.month_weekday AS rec_month_weekday,
      r.year_month AS rec_year_month, r.year_day AS rec_year_day,
      r.end_date AS rec_end_date, r.max_occurrences AS rec_max_occurrences,
      r.exclude_holidays AS rec_exclude_holidays
    FROM calendar_event e
    JOIN calendar_event_recurrence r ON r.event_id = e.id
    LEFT JOIN content_snapshots c ON e.detail_content_id = c.id
    WHERE 1 = 1
  `;
  const params: number[] = [];
  if (calendarIds && calendarIds.length > 0) {
    sql += ` AND e.calendar_id IN (${calendarIds.map(() => "?").join(",")})`;
    params.push(...calendarIds);
  }
  const rows = db.prepare(sql).all(...params) as SqliteRow[];
  if (rows.length === 0) return [];

  const masterIds = rows.map(r => r.id as number);
  const excRows = db
    .prepare(
      `SELECT event_id, occurrence_date, is_deleted, override_event_id
       FROM calendar_event_exception
       WHERE event_id IN (${masterIds.map(() => "?").join(",")})`
    )
    .all(...masterIds) as Array<{
    event_id: number;
    occurrence_date: number;
    is_deleted: number;
    override_event_id: number | null;
  }>;
  const excMap = new Map<number, Set<number>>();
  for (const ex of excRows) {
    let set = excMap.get(ex.event_id);
    if (!set) {
      set = new Set();
      excMap.set(ex.event_id, set);
    }
    set.add(ex.occurrence_date);
  }

  const expanded: CalendarEvent[] = [];
  for (const row of rows) {
    const master = parseEvent(row);
    const recurrence: CalendarEventRecurrence = {
      id: row.rec_id as number,
      eventId: master.id,
      type: row.rec_type as CalendarEventRecurrenceType,
      interval: Math.max(1, Number(row.rec_interval || 1)),
      weekdays: parseWeekdays(row.rec_weekdays),
      monthDay: (row.rec_month_day as number | null) ?? null,
      monthNth: (row.rec_month_nth as number | null) ?? null,
      monthWeekday: (row.rec_month_weekday as number | null) ?? null,
      yearMonth: (row.rec_year_month as number | null) ?? null,
      yearDay: (row.rec_year_day as number | null) ?? null,
      endDate: (row.rec_end_date as number | null) ?? null,
      maxOccurrences: (row.rec_max_occurrences as number | null) ?? null,
      excludeHolidays: Boolean(row.rec_exclude_holidays),
    };

    const spanDays =
      master.endDate != null
        ? Math.max(0, calendarDayDifference(master.startDate, master.endDate))
        : 0;
    const occDates = eventOccurrencesInRange(
      recurrence,
      master.startDate,
      addCalendarDays(startDate, -spanDays),
      endDate
    );

    const skipped = excMap.get(master.id);
    for (const occDate of occDates) {
      if (skipped?.has(occDate)) continue;
      expanded.push(occurrenceEvent(master, recurrence, occDate));
    }
  }
  return expanded;
}

/** 标注通过「仅此日程」拆出的独立例外行，让前端展示「已偏离重复序列」 */
export function annotateOverrideEvents(db: Database.Database, events: CalendarEvent[]): void {
  const ids = events.filter(e => e.id > 0 && !e.recurrence).map(e => e.id);
  if (ids.length === 0) return;
  const rows = db
    .prepare(
      `SELECT event_id, occurrence_date, override_event_id
       FROM calendar_event_exception
       WHERE override_event_id IN (${ids.map(() => "?").join(",")})`
    )
    .all(...ids) as Array<{
    event_id: number;
    occurrence_date: number;
    override_event_id: number;
  }>;
  const byOverride = new Map(rows.map(r => [r.override_event_id, r]));
  for (const ev of events) {
    const meta = byOverride.get(ev.id);
    if (meta) {
      ev.recurringMasterId = meta.event_id;
      ev.occurrenceDate = meta.occurrence_date;
      ev.isRecurringOverride = true;
    }
  }
}

function assertOccurrence(
  db: Database.Database,
  master: CalendarEvent,
  rule: CalendarEventRecurrence | null,
  occurrenceDate: number,
  expectedUpdateTime?: number
): asserts rule is CalendarEventRecurrence {
  if (
    !rule ||
    (expectedUpdateTime !== undefined && expectedUpdateTime !== master.updateTime) ||
    !eventOccurrencesInRange(rule, master.startDate, occurrenceDate, occurrenceDate).includes(
      occurrenceDate
    ) ||
    db
      .prepare("SELECT 1 FROM calendar_event_exception WHERE event_id = ? AND occurrence_date = ?")
      .get(master.id, occurrenceDate)
  )
    throw new Error("CALENDAR_EVENT_REVISION_CONFLICT: 日程已变化，请重新打开后操作");
}

function detachedContentId(
  db: Database.Database,
  event: UpdateRecurringCalendarEventPayload["event"]
): number {
  const original = event.detailContentId
    ? ContentTable.getContentById(db, event.detailContentId)
    : null;
  if (event.detailContent === undefined && !original) return 0;
  return ContentTable.createContent(db, {
    content: structuredClone(event.detailContent ?? original?.content ?? []),
    contracts: event.contracts ?? original?.contracts,
  });
}

function copyEventLinks(db: Database.Database, fromId: number, toId: number): void {
  for (const link of CalendarEventNoteLinkTable.list(db, { eventId: fromId })) {
    CalendarEventNoteLinkTable.attachExisting(db, { ...link, eventId: toId });
  }
}

export function applyRecurringUpdate(
  db: Database.Database,
  payload: UpdateRecurringCalendarEventPayload,
  ops: {
    getEventById: (db: Database.Database, id: number) => CalendarEvent;
    createEvent: (
      db: Database.Database,
      data: Omit<CalendarEvent, "id" | "createTime" | "updateTime">
    ) => CalendarEvent;
    updateEvent: (
      db: Database.Database,
      data: Omit<CalendarEvent, "createTime" | "updateTime">
    ) => CalendarEvent;
    deleteEvent: (db: Database.Database, id: number) => number;
  }
): CalendarEvent {
  return db.transaction(() => {
    const master = ops.getEventById(db, payload.masterId);
    const existingRule = getRecurrenceByEventId(db, payload.masterId);
    assertOccurrence(db, master, existingRule, payload.occurrenceDate, payload.expectedUpdateTime);
    const now = Date.now();

    if (payload.scope === "this") {
      const detached = ops.createEvent(db, {
        ...payload.event,
        detailContentId: detachedContentId(db, payload.event),
        recurrence: null,
      });
      if (payload.reminders) {
        ItemReminderTable.replace(db, "event", detached.id, payload.reminders);
      } else {
        const masterReminders = ItemReminderTable.list(db, "event", payload.masterId);
        if (masterReminders.length > 0) {
          ItemReminderTable.replace(db, "event", detached.id, masterReminders);
        }
      }
      db.prepare(
        `INSERT INTO calendar_event_exception
          (event_id, occurrence_date, is_deleted, override_event_id, create_time, update_time)
         VALUES (?, ?, 0, ?, ?, ?)
         ON CONFLICT(event_id, occurrence_date) DO UPDATE SET
          is_deleted = 0,
          override_event_id = excluded.override_event_id,
          update_time = excluded.update_time`
      ).run(payload.masterId, payload.occurrenceDate, detached.id, now, now);
      copyEventLinks(db, master.id, detached.id);
      db.prepare(
        "UPDATE calendar_event SET update_time = MAX(update_time + 1, ?) WHERE id = ?"
      ).run(now, master.id);
      return {
        ...detached,
        recurringMasterId: payload.masterId,
        occurrenceDate: payload.occurrenceDate,
        isRecurringOverride: true,
      };
    }

    if (payload.scope === "following" && payload.occurrenceDate > master.startDate) {
      const cutoff = prevLocalDay(payload.occurrenceDate);
      if (existingRule) {
        upsertEventRecurrence(db, payload.masterId, {
          ...existingRule,
          endDate: cutoff,
          maxOccurrences: null,
        });
      }
      const futureExceptions = db
        .prepare(
          `SELECT override_event_id FROM calendar_event_exception
           WHERE event_id = ? AND occurrence_date >= ?`
        )
        .all(payload.masterId, payload.occurrenceDate) as Array<{
        override_event_id: number | null;
      }>;
      for (const ex of futureExceptions) {
        if (ex.override_event_id) ops.deleteEvent(db, ex.override_event_id);
      }
      db.prepare(
        `DELETE FROM calendar_event_exception WHERE event_id = ? AND occurrence_date >= ?`
      ).run(payload.masterId, payload.occurrenceDate);

      const nextMaster = ops.createEvent(db, {
        ...payload.event,
        detailContentId: detachedContentId(db, payload.event),
        recurrence: null,
        startDate: payload.event.startDate ?? payload.occurrenceDate,
      });
      const ruleToSave = payload.recurrence === undefined ? existingRule : payload.recurrence;
      let nextRule = relocatedRule(
        existingRule,
        ruleToSave,
        payload.occurrenceDate,
        payload.event.startDate
      );
      if (
        nextRule?.maxOccurrences != null &&
        nextRule.maxOccurrences === existingRule.maxOccurrences
      ) {
        const consumed = eventOccurrencesInRange(
          existingRule,
          master.startDate,
          master.startDate,
          cutoff
        ).length;
        nextRule = { ...nextRule, maxOccurrences: Math.max(1, nextRule.maxOccurrences - consumed) };
      }
      const savedRule = upsertEventRecurrence(db, nextMaster.id, nextRule);
      copyEventLinks(db, master.id, nextMaster.id);
      ItemReminderTable.replace(
        db,
        "event",
        nextMaster.id,
        payload.reminders ?? ItemReminderTable.list(db, "event", master.id)
      );
      return {
        ...ops.getEventById(db, nextMaster.id),
        recurrence: savedRule,
        recurringMasterId: savedRule ? nextMaster.id : null,
      };
    }

    // scope === "all"（或 following 且正好在首日）
    const nextStartDate = addCalendarDays(
      master.startDate,
      calendarDayDifference(payload.occurrenceDate, payload.event.startDate)
    );
    const spanDays =
      payload.event.endDate != null
        ? Math.max(0, calendarDayDifference(payload.event.startDate, payload.event.endDate))
        : 0;
    const detailContentId =
      payload.event.detailContent === undefined
        ? payload.event.detailContentId
        : detachedContentId(db, payload.event);
    const updated = ops.updateEvent(db, {
      ...payload.event,
      id: payload.masterId,
      detailContentId,
      recurrence: undefined,
      startDate: nextStartDate,
      endDate: spanDays > 0 ? addCalendarDays(nextStartDate, spanDays) : null,
    });
    const savedRule = upsertEventRecurrence(
      db,
      payload.masterId,
      relocatedRule(
        existingRule,
        payload.recurrence === undefined ? existingRule : payload.recurrence,
        payload.occurrenceDate,
        payload.event.startDate
      )
    );
    if (payload.reminders) {
      ItemReminderTable.replace(db, "event", payload.masterId, payload.reminders);
    }
    return {
      ...ops.getEventById(db, updated.id),
      recurrence: savedRule,
      recurringMasterId: savedRule ? updated.id : null,
    };
  })();
}

export function applyRecurringDelete(
  db: Database.Database,
  payload: DeleteRecurringCalendarEventPayload,
  ops: {
    getEventById: (db: Database.Database, id: number) => CalendarEvent;
    deleteEvent: (db: Database.Database, id: number) => number;
  }
): number {
  return db.transaction(() => {
    const master = ops.getEventById(db, payload.masterId);
    const existingRule = getRecurrenceByEventId(db, payload.masterId);
    assertOccurrence(db, master, existingRule, payload.occurrenceDate, payload.expectedUpdateTime);
    const now = Date.now();

    if (payload.scope === "this") {
      db.prepare(
        `INSERT INTO calendar_event_exception
          (event_id, occurrence_date, is_deleted, override_event_id, create_time, update_time)
         VALUES (?, ?, 1, NULL, ?, ?)
         ON CONFLICT(event_id, occurrence_date) DO UPDATE SET
          is_deleted = 1,
          override_event_id = NULL,
          update_time = excluded.update_time`
      ).run(payload.masterId, payload.occurrenceDate, now, now);
      db.prepare(
        "UPDATE calendar_event SET update_time = MAX(update_time + 1, ?) WHERE id = ?"
      ).run(now, master.id);
      return 1;
    }

    if (payload.scope === "following" && payload.occurrenceDate > master.startDate) {
      const cutoff = prevLocalDay(payload.occurrenceDate);
      if (existingRule) {
        upsertEventRecurrence(db, payload.masterId, {
          ...existingRule,
          endDate: cutoff,
          maxOccurrences: null,
        });
      }
      const futureExceptions = db
        .prepare(
          `SELECT override_event_id FROM calendar_event_exception
           WHERE event_id = ? AND occurrence_date >= ?`
        )
        .all(payload.masterId, payload.occurrenceDate) as Array<{
        override_event_id: number | null;
      }>;
      for (const ex of futureExceptions) {
        if (ex.override_event_id) ops.deleteEvent(db, ex.override_event_id);
      }
      db.prepare(
        `DELETE FROM calendar_event_exception WHERE event_id = ? AND occurrence_date >= ?`
      ).run(payload.masterId, payload.occurrenceDate);
      return 1;
    }

    // scope === "all"
    const overrides = db
      .prepare(
        `SELECT override_event_id FROM calendar_event_exception
         WHERE event_id = ? AND override_event_id IS NOT NULL`
      )
      .all(payload.masterId) as Array<{ override_event_id: number }>;
    let removed = 0;
    for (const ex of overrides) {
      removed += ops.deleteEvent(db, ex.override_event_id);
    }
    removed += ops.deleteEvent(db, payload.masterId);
    return removed;
  })();
}
