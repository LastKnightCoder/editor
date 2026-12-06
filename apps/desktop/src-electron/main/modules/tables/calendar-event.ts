import Database from "better-sqlite3";
import { asynchronousDatabaseCommand } from "../database-command";
import {
  CalendarEvent,
  CreateCalendarEvent,
  DeleteRecurringCalendarEventPayload,
  UpdateCalendarEvent,
  UpdateRecurringCalendarEventPayload,
} from "@/types/calendar";
import type { CreateTodoSchedule } from "@/types/calendar";
import {
  annotateOverrideEvents,
  applyRecurringDelete,
  applyRecurringUpdate,
  expandRecurringCalendarEvents,
  getRecurrenceByEventId,
  getVirtualCalendarEvent,
  upsertEventRecurrence,
  prepareRecurringEventHolidays,
} from "./calendar-event-recurrence";
import { ProjectColorName } from "@/constants/project-colors";
import Operation from "./operation";
import ContentTable from "./content";
import CalendarTable from "./calendar";
import TodoCalendarSyncTable from "./todo-calendar-sync";
import TodoItemTable from "./todo-item";
import log from "electron-log";
import { getMarkdownText, mapContentSnapshots } from "../../services/content-conversion";
import { getNextTaskEntityId } from "./module-entity-id";
import type { SqliteRow } from "../../types/table";
import { localEventInstant, normalizeEventLocation } from "@tau/shared/calendar-utils";

import {
  localEventPoint,
  eventTimeStorage,
  todoScheduleTimeBlock,
  type EventZoneInput,
} from "./calendar-event-time";

export default class CalendarEventTable {
  static listEventIds(
    db: Database.Database,
    query: {
      afterId: number;
      limit: number;
      calendarIds?: number[];
      range?: { startDate: number; endDate: number };
    }
  ): number[] {
    const rows = db
      .prepare(
        `SELECT id FROM calendar_event WHERE id>? ${query.range ? "AND COALESCE(start_utc_ms,start_date)<? AND COALESCE(end_utc_ms,start_utc_ms,end_date,start_date)>=?" : ""} ${query.calendarIds?.length ? `AND calendar_id IN (${query.calendarIds.map(() => "?").join(",")})` : ""} ORDER BY id LIMIT ?`
      )
      .all(
        query.afterId,
        ...(query.range ? [query.range.endDate, query.range.startDate] : []),
        ...(query.calendarIds ?? []),
        query.limit
      ) as { id: number }[];
    return rows.map(row => row.id);
  }

  static getListenEvents() {
    return {
      "calendar-event:create": (db: Database.Database, input: CreateCalendarEvent) =>
        this.createEvent(db, input),
      "calendar-event:create-for-todo": this.createEventForTodo.bind(this),
      "calendar-event:get-todo-schedules": this.getTodoSchedules.bind(this),
      "calendar-event:update": (db: Database.Database, input: UpdateCalendarEvent) =>
        this.updateEvent(db, input),
      "calendar-event:update-recurring": (
        db: Database.Database,
        input: UpdateRecurringCalendarEventPayload
      ) => this.updateRecurringEvent(db, input),
      "calendar-event:delete": this.deleteEvent.bind(this),
      "calendar-event:delete-recurring": (
        db: Database.Database,
        input: DeleteRecurringCalendarEventPayload
      ) => this.deleteRecurringEvent(db, input),
      "calendar-event:get-by-id": this.getEventById.bind(this),
      "calendar-event:get-by-calendar-id": this.getEventsByCalendarId.bind(this),
      "calendar-event:count-by-calendar-ids": this.countCalendarEvents.bind(this),
      "calendar-event:recent-locations": this.getRecentLocations.bind(this),
      "calendar-event:get-by-date-range": asynchronousDatabaseCommand(
        this.getEventsByDateRange.bind(this)
      ),
      "calendar-event:get-for-day": asynchronousDatabaseCommand(this.getEventsForDay.bind(this)),
      "calendar-event:get-for-week": asynchronousDatabaseCommand(this.getEventsForWeek.bind(this)),
      "calendar-event:get-for-month": asynchronousDatabaseCommand(
        this.getEventsForMonth.bind(this)
      ),
      "calendar-event:transfer-between-calendars": this.transferEventsBetweenCalendars.bind(this),
      "calendar-event:get-events-with-content": asynchronousDatabaseCommand(
        this.getEventsWithContent.bind(this)
      ),
    };
  }
  static parseCalendarEvent(row: SqliteRow): CalendarEvent {
    const event: CalendarEvent = {
      id: row.id as number,
      createTime: row.create_time as number,
      updateTime: row.update_time as number,
      calendarId: row.calendar_id as number,
      title: row.title as string,
      detailContentId: (row.detail_content_id as number) || 0,
      startDate: row.start_date as number,
      endDate: (row.end_date as number | null) || null,
      startTime: (row.start_time as number | null) ?? null,
      endTime: (row.end_time as number | null) ?? null,
      color: (row.color as ProjectColorName) || null,
      allDay: Boolean(row.all_day),
      todoItemId: (row.todo_item_id as number | null) ?? null,
      location: (row.location as string | null) || null,
    };

    if (typeof row.start_utc_ms === "number") {
      event.startInstant = row.start_utc_ms;
      if (typeof row.start_time_zone === "string") event.startTimeZone = row.start_time_zone;
      if (typeof row.end_utc_ms === "number") event.endInstant = row.end_utc_ms;
      const start = localEventPoint(row.start_utc_ms);
      const end = typeof row.end_utc_ms === "number" ? localEventPoint(row.end_utc_ms) : null;
      event.startDate = start.day;
      event.startTime = start.minute;
      if (end) {
        event.endDate = row.end_date == null && start.day === end.day ? null : end.day;
        event.endTime = end.minute;
      }
    }

    // 解析预加载的描述内容
    if (row.detail_content) {
      try {
        event.detailContent = JSON.parse(row.detail_content as string);
      } catch (error) {
        log.error("Failed to parse detail_content:", error);
      }
    }

    return event;
  }

  static createEvent(
    db: Database.Database,
    data: CreateCalendarEvent,
    source?: EventZoneInput | false
  ): CalendarEvent {
    const now = Date.now();
    const calendar = CalendarTable.getDirectoryItem(db, data.calendarId);
    if (data.todoItemId != null && calendar?.editable && todoScheduleTimeBlock(data))
      throw new Error("INVALID_SCHEDULE: 待办安排需要有效的单日时段");
    const independent = source !== false && !data.todoItemId && !data.allDay && calendar?.editable;
    const zoned = independent
      ? eventTimeStorage(data, source || undefined)
      : [null, null, null, null];
    const stmt = db.prepare(`
      INSERT INTO calendar_event
      (id, create_time, update_time, calendar_id, title, detail_content_id, start_date, end_date, start_time, end_time, color, all_day, todo_item_id, start_utc_ms, end_utc_ms, start_time_zone, end_time_zone, location)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const res = stmt.run(
      getNextTaskEntityId(db, "calendar_event"),
      now,
      now,
      data.calendarId,
      data.title,
      data.detailContentId || 0,
      data.startDate,
      data.endDate || null,
      data.startTime !== null ? data.startTime : null,
      data.endTime !== null ? data.endTime : null,
      data.color || null,
      Number(data.allDay || false),
      data.todoItemId ?? null,
      ...zoned,
      normalizeEventLocation(data.location)
    );

    Operation.insertOperation(db, "calendar_event", "insert", res.lastInsertRowid, now);
    const createdId = Number(res.lastInsertRowid);
    if (data.recurrence) {
      upsertEventRecurrence(db, createdId, data.recurrence);
    }

    return this.getEventById(db, createdId);
  }

  /** 默认用户日历：首个非系统分组、未归档的日历（与日程页补记同口径） */
  static getDefaultUserCalendarId(db: Database.Database): number | null {
    return (
      CalendarTable.getAllCalendars(db).find(c => !c.isInSystemGroup && !c.archived)?.id ?? null
    );
  }

  /** 新建待办的全天或定时安排（标题取待办，备注不与待办描述共用）。 */
  static createEventForTodo(db: Database.Database, data: CreateTodoSchedule): CalendarEvent {
    if ("endDate" in data && data.endDate != null && data.endDate !== data.startDate)
      throw new Error("INVALID_SCHEDULE: 待办安排不能跨天");
    const todo = db.prepare("SELECT title FROM todo_item WHERE id = ?").get(data.todoItemId) as
      | { title: string }
      | undefined;
    if (!todo) throw new Error(`Todo ${data.todoItemId} not found`);
    const calendarId = data.calendarId ?? this.getDefaultUserCalendarId(db);
    if (calendarId == null) throw new Error("NO_USER_CALENDAR: 请先创建一个日历");
    if (!CalendarTable.getDirectoryItem(db, calendarId)?.writable)
      throw new Error("CALENDAR_READONLY: 日程所在日历不可修改");
    return this.createEvent(db, {
      calendarId,
      title: todo.title,
      detailContentId: 0,
      startDate: data.startDate,
      endDate: data.startDate,
      startTime: data.allDay ? null : data.startTime,
      endTime: data.allDay ? null : data.endTime,
      color: null,
      allDay: data.allDay ?? false,
      todoItemId: data.todoItemId,
    });
  }

  /**
   * 每条待办的安排：next = 尚未结束的最早一条（含进行中），last = 已结束的最近一条，count = 总条数。
   * 按 todo_item_id 索引取，每条待办的安排数量很小，排序在内存里做。
   */
  static getTodoSchedules(
    db: Database.Database,
    params: { todoItemIds: number[]; now: number }
  ): Record<number, { next?: CalendarEvent; last?: CalendarEvent; count: number }> {
    const result: Record<number, { next?: CalendarEvent; last?: CalendarEvent; count: number }> =
      {};
    const ids = [...new Set(params.todoItemIds)];
    const startOf = (e: CalendarEvent) =>
      e.startInstant ?? localEventInstant(e.startDate, e.allDay ? 0 : (e.startTime ?? 0));
    const endOf = (e: CalendarEvent) =>
      e.endInstant ??
      localEventInstant(
        e.endDate ?? e.startDate,
        e.allDay ? 1440 : (e.endTime ?? (e.startTime ?? 0) + 60)
      );
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      const rows = db
        .prepare(
          `SELECT * FROM calendar_event WHERE todo_item_id IN (${part.map(() => "?").join(",")})`
        )
        .all(...part) as SqliteRow[];
      for (const event of rows.map(row => this.parseCalendarEvent(row))) {
        if (event.todoItemId == null) continue;
        const entry = (result[event.todoItemId] ??= { count: 0 });
        entry.count += 1;
        if (endOf(event) > params.now) {
          if (!entry.next || startOf(event) < startOf(entry.next)) entry.next = event;
        } else if (!entry.last || startOf(event) > startOf(entry.last)) {
          entry.last = event;
        }
      }
    }
    return result;
  }

  static updateEvent(
    db: Database.Database,
    data: UpdateCalendarEvent,
    source?: EventZoneInput | false
  ): CalendarEvent {
    const now = Date.now();
    const previous = db.prepare("SELECT * FROM calendar_event WHERE id=?").get(data.id) as
      | SqliteRow
      | undefined;
    if (!previous) throw new Error("日程已删除");
    if (
      data.expectedTodoItemId !== undefined &&
      data.expectedTodoItemId !== (previous.todo_item_id ?? null)
    )
      throw new Error("EVENT_CHANGED: 日程关联已变化，请重新打开后编辑");
    const changedTime =
      previous.start_date !== data.startDate ||
      (previous.end_date ?? previous.start_date) !== (data.endDate ?? data.startDate) ||
      previous.start_time !== data.startTime ||
      previous.end_time !== data.endTime ||
      Boolean(previous.all_day) !== data.allDay;
    if (
      previous.todo_item_id != null &&
      changedTime &&
      CalendarTable.getDirectoryItem(db, Number(previous.calendar_id))?.editable &&
      todoScheduleTimeBlock(data)
    )
      throw new Error("INVALID_SCHEDULE: 待办安排需要有效的单日时段");
    const needsZone = previous.start_utc_ms != null || changedTime || source;
    const independent =
      needsZone &&
      source !== false &&
      !data.allDay &&
      previous.todo_item_id == null &&
      CalendarTable.getDirectoryItem(db, data.calendarId)?.editable &&
      !db
        .prepare(
          "SELECT 1 FROM doc_task_calendar_link WHERE calendar_event_id=? UNION ALL SELECT 1 FROM todo_calendar_mapping WHERE calendar_event_id=? LIMIT 1"
        )
        .get(data.id, data.id);
    const zoned = independent
      ? eventTimeStorage(data, source || undefined, previous)
      : [null, null, null, null];
    const keepWall =
      !changedTime ||
      (zoned[0] != null && previous.start_utc_ms === zoned[0] && previous.end_utc_ms === zoned[1]);
    const detailContentId =
      data.detailContentPatch === undefined
        ? data.detailContentId || 0
        : ContentTable.createContent(db, {
            content: structuredClone(data.detailContentPatch),
            contracts:
              data.contracts ??
              (previous.detail_content_id
                ? ContentTable.getContentById(db, Number(previous.detail_content_id))?.contracts
                : undefined),
          });
    const stmt = db.prepare(`
      UPDATE calendar_event SET
        update_time = MAX(update_time + 1, ?),
        calendar_id = ?,
        title = ?,
        detail_content_id = ?,
        start_date = ?,
        end_date = ?,
        start_time = ?,
        end_time = ?,
        color = ?,
        all_day = ?, start_utc_ms=?, end_utc_ms=?, start_time_zone=?, end_time_zone=?, location=?
      WHERE id = ?
    `);

    stmt.run(
      now,
      data.calendarId,
      data.title,
      detailContentId,
      keepWall ? previous.start_date : data.startDate,
      keepWall ? previous.end_date : (data.endDate ?? null),
      keepWall ? previous.start_time : (data.startTime ?? null),
      keepWall ? previous.end_time : (data.endTime ?? null),
      data.color || null,
      Number(data.allDay || false),
      ...zoned,
      data.location === undefined
        ? ((previous.location as string | null) ?? null)
        : normalizeEventLocation(data.location),
      data.id
    );

    if (previous.detail_content_id && previous.detail_content_id !== detailContentId) {
      ContentTable.deleteContent(db, Number(previous.detail_content_id));
    }
    Operation.insertOperation(db, "calendar_event", "update", data.id, now);
    if (data.recurrence !== undefined) {
      upsertEventRecurrence(db, data.id, data.recurrence);
    }

    return this.getEventById(db, data.id);
  }

  static updateRecurringEvent(
    db: Database.Database,
    payload: UpdateRecurringCalendarEventPayload
  ): CalendarEvent {
    return applyRecurringUpdate(db, payload, {
      getEventById: (d, id) => this.getEventById(d, id),
      createEvent: (d, data) => this.createEvent(d, data),
      updateEvent: (d, data) => this.updateEvent(d, data),
      deleteEvent: (d, id) => this.deleteEvent(d, id),
    });
  }

  static deleteRecurringEvent(
    db: Database.Database,
    payload: DeleteRecurringCalendarEventPayload
  ): number {
    return applyRecurringDelete(db, payload, {
      getEventById: (d, id) => this.getEventById(d, id),
      deleteEvent: (d, id) => this.deleteEvent(d, id),
    });
  }

  static deleteEvent(db: Database.Database, id: number): number {
    if (id <= 0) throw new Error("CALENDAR_RECURRENCE_SCOPE_REQUIRED: 删除重复实例时请选择作用域");
    const overrides = db
      .prepare(
        "SELECT override_event_id AS id FROM calendar_event_exception WHERE event_id=? AND override_event_id IS NOT NULL"
      )
      .all(id) as Array<{ id: number }>;
    for (const override of overrides) this.deleteEvent(db, override.id);
    // 删除关联的详情内容与多笔记引用（维护 contents.ref_count）
    const event = this.getEventById(db, id);
    if (event && event.detailContentId) {
      ContentTable.deleteContent(db, event.detailContentId);
    }
    const noteLinks = db
      .prepare("SELECT content_id FROM calendar_event_note_link WHERE event_id = ?")
      .all(id) as Array<{ content_id: number }>;
    if (noteLinks.length > 0) {
      db.prepare("DELETE FROM calendar_event_note_link WHERE event_id = ?").run(id);
      for (const link of noteLinks) {
        if (link.content_id) ContentTable.releaseDeferred(db, link.content_id);
      }
    }
    db.prepare("DELETE FROM doc_task_calendar_link WHERE calendar_event_id=?").run(id);
    db.prepare("DELETE FROM todo_schedule_occurrence WHERE calendar_event_id=?").run(id);

    const stmt = db.prepare("DELETE FROM calendar_event WHERE id = ?");
    Operation.insertOperation(db, "calendar_event", "delete", id, Date.now());
    return stmt.run(id).changes;
  }

  static getEventById(db: Database.Database, id: number): CalendarEvent {
    if (id < 0) return getVirtualCalendarEvent(db, id, masterId => this.getEventById(db, masterId));
    const stmt = db.prepare("SELECT * FROM calendar_event WHERE id = ?");
    const row = stmt.get(id) as SqliteRow | undefined;
    if (!row) {
      throw new Error(`CalendarEvent with id ${id} not found`);
    }
    const event = this.parseCalendarEvent(row);
    const recurrence = getRecurrenceByEventId(db, event.id);
    if (recurrence) {
      event.recurrence = recurrence;
      event.recurringMasterId = event.id;
      event.occurrenceDate = event.startDate;
    }
    annotateOverrideEvents(db, [event]);
    return event;
  }

  static getEventsByCalendarId(db: Database.Database, calendarId: number): CalendarEvent[] {
    const stmt = db.prepare(
      "SELECT * FROM calendar_event WHERE calendar_id = ? ORDER BY COALESCE(start_utc_ms,start_date+COALESCE(start_time,0)*60000), id"
    );
    const rows = stmt.all(calendarId) as SqliteRow[];
    return rows.map(row => this.parseCalendarEvent(row));
  }

  static countCalendarEvents(db: Database.Database, calendarIds: number[]): Record<number, number> {
    const ids = [...new Set(calendarIds.filter(Number.isSafeInteger))];
    if (!ids.length) return {};
    const counts: Record<number, number> = Object.fromEntries(ids.map(id => [id, 0]));
    const rows = db
      .prepare(
        `
      SELECT calendar_id AS id, COUNT(*) AS count FROM calendar_event
      WHERE calendar_id IN (${ids.map(() => "?").join(",")}) GROUP BY calendar_id
    `
      )
      .all(...ids) as { id: number; count: number }[];
    for (const row of rows) counts[row.id] = row.count;
    return counts;
  }

  /** 最近用过的地点：取最近更新的 500 条带地点日程，按使用次数、再按最近使用排序。 */
  static getRecentLocations(
    db: Database.Database,
    limit = 8
  ): { location: string; count: number }[] {
    return db
      .prepare(
        `SELECT location, COUNT(*) AS count FROM (
           SELECT location, update_time FROM calendar_event
           WHERE location IS NOT NULL ORDER BY update_time DESC LIMIT 500
         ) GROUP BY location ORDER BY count DESC, MAX(update_time) DESC LIMIT ?`
      )
      .all(Math.min(Math.max(1, Math.trunc(limit) || 8), 50)) as {
      location: string;
      count: number;
    }[];
  }

  static async getEventsByDateRange(
    db: Database.Database,
    startDate: number,
    endDate: number,
    calendarIds?: number[]
  ): Promise<CalendarEvent[]> {
    // 获取待办清单日历 ID
    const todoCalendars = db.transaction(() => TodoCalendarSyncTable.getTodoCalendars(db))();
    const recurringCalendarId = todoCalendars.recurring;

    let query = `
      SELECT
        e.*,
        c.content as detail_content
      FROM calendar_event e
      LEFT JOIN content_snapshots c ON e.detail_content_id = c.id
      WHERE (
        COALESCE(e.start_utc_ms,e.start_date) < ? AND COALESCE(e.end_utc_ms,e.start_utc_ms,e.end_date,e.start_date) >= ?
      )
      AND NOT EXISTS (SELECT 1 FROM calendar_event_recurrence r WHERE r.event_id = e.id)
    `;
    const params: number[] = [new Date(endDate).setHours(24, 0, 0, 0), startDate];

    // 如果指定了日历过滤
    if (calendarIds && calendarIds.length > 0) {
      // 从过滤列表中排除周期任务日历（将动态生成）
      const filteredCalendarIds = calendarIds.filter(id => id !== recurringCalendarId);
      if (filteredCalendarIds.length > 0) {
        const placeholders = filteredCalendarIds.map(() => "?").join(",");
        query += ` AND e.calendar_id IN (${placeholders})`;
        params.push(...filteredCalendarIds);
      } else {
        // 如果过滤后为空，说明只选择了周期任务日历，返回空查询
        query += ` AND 1 = 0`;
      }
    } else {
      // 如果没有指定日历过滤，排除周期任务日历（将动态生成）
      query += ` AND e.calendar_id != ?`;
      params.push(recurringCalendarId);
    }

    query += " ORDER BY COALESCE(e.start_utc_ms,e.start_date+COALESCE(e.start_time,0)*60000), e.id";

    const stmt = db.prepare(query);
    const rows = stmt.all(...params) as SqliteRow[];
    const events = rows.map(row => this.parseCalendarEvent(row));
    annotateOverrideEvents(db, events);

    await prepareRecurringEventHolidays(db, startDate, endDate);

    // 虚拟展开原生重复日程
    const recurringEvents = expandRecurringCalendarEvents(
      db,
      startDate,
      endDate,
      calendarIds,
      row => this.parseCalendarEvent(row)
    );
    events.push(...recurringEvents);

    // 动态生成周期任务的日历事件
    try {
      // 检查是否需要显示周期任务日历
      const shouldShowRecurring =
        !calendarIds || calendarIds.length === 0 || calendarIds.includes(recurringCalendarId);

      if (shouldShowRecurring) {
        // 获取所有周期任务
        const recurringTodos = TodoItemTable.listItemsByType(db, {
          type: "recurring",
        });

        // 为每个周期任务生成日历事件
        for (const todo of recurringTodos) {
          if (todo.isArchived) continue; // 跳过已归档的任务

          try {
            // 调用同步方法生成事件
            const eventIds = await TodoCalendarSyncTable.syncRecurringTasksForRange(db, {
              todoItemId: todo.id,
              startDate,
              endDate,
            });

            // 获取生成的事件
            for (const eventId of eventIds) {
              try {
                const event = this.getEventById(db, eventId);
                events.push(event);
              } catch (e) {
                // 事件可能已被删除,忽略
              }
            }
          } catch (e) {
            log.error(`Failed to sync recurring task ${todo.id}:`, e);
          }
        }
      }
    } catch (e) {
      log.error("Failed to generate recurring task events:", e);
    }

    return events;
  }

  static async getEventsForDay(
    db: Database.Database,
    date: number,
    calendarIds?: number[]
  ): Promise<CalendarEvent[]> {
    const midnight = new Date(date).setHours(0, 0, 0, 0);
    return this.getEventsByDateRange(db, midnight, midnight, calendarIds);
  }

  static async getEventsForWeek(
    db: Database.Database,
    startDate: number,
    calendarIds?: number[]
  ): Promise<CalendarEvent[]> {
    // 假设一周是 7 天
    const last = new Date(startDate);
    const endDate = last.setDate(last.getDate() + 6);
    return this.getEventsByDateRange(db, startDate, endDate, calendarIds);
  }

  static async getEventsForMonth(
    db: Database.Database,
    year: number,
    month: number,
    calendarIds?: number[]
  ): Promise<CalendarEvent[]> {
    // 计算月份的开始和结束日期
    const startDate = new Date(year, month - 1, 1).setHours(0, 0, 0, 0);
    const endDate = new Date(year, month, 0).setHours(23, 59, 59, 999);
    return this.getEventsByDateRange(db, startDate, endDate, calendarIds);
  }

  static transferEventsBetweenCalendars(
    db: Database.Database,
    sourceCalendarId: number,
    targetCalendarId: number
  ): number {
    const now = Date.now();
    const stmt = db.prepare(`
      UPDATE calendar_event
      SET calendar_id = ?, update_time = ?
      WHERE calendar_id = ?
    `);

    const result = stmt.run(targetCalendarId, now, sourceCalendarId);

    // 记录操作日志
    if (result.changes > 0) {
      log.info(
        `Transferred ${result.changes} events from calendar ${sourceCalendarId} to ${targetCalendarId}`
      );
    }

    return result.changes;
  }

  // 根据精确日期列表查询事件（只查询 start_date 在指定日期的事件）
  static getEventsByExactDates(
    db: Database.Database,
    dates: string[],
    calendarIds?: number[]
  ): CalendarEvent[] {
    if (dates.length === 0) return [];

    // 将日期字符串转换为时间戳范围
    const dateRanges = dates.map(dateStr => ({
      start: new Date(`${dateStr}T00:00:00`).setHours(0, 0, 0, 0),
      end: new Date(`${dateStr}T00:00:00`).setHours(23, 59, 59, 999),
    }));

    // 构建 OR 条件
    const dateConditions = dateRanges
      .map(() => "(COALESCE(e.start_utc_ms,e.start_date) BETWEEN ? AND ?)")
      .join(" OR ");

    let query = `
      SELECT
        e.*,
        c.content as detail_content
      FROM calendar_event e
      LEFT JOIN content_snapshots c ON e.detail_content_id = c.id
      WHERE (${dateConditions})
    `;

    const queryParams: number[] = [];
    dateRanges.forEach(range => {
      queryParams.push(range.start, range.end);
    });

    // 日历过滤
    if (calendarIds && calendarIds.length > 0) {
      const placeholders = calendarIds.map(() => "?").join(",");
      query += ` AND e.calendar_id IN (${placeholders})`;
      queryParams.push(...calendarIds);
    }

    query += " ORDER BY COALESCE(e.start_utc_ms,e.start_date+COALESCE(e.start_time,0)*60000), e.id";

    const stmt = db.prepare(query);
    const rows = stmt.all(...queryParams) as SqliteRow[];
    return rows.map(row => this.parseCalendarEvent(row));
  }

  // 获取带内容的事件（Markdown 格式）
  static async getEventsWithContent(
    db: Database.Database,
    params: {
      dates?: string[];
      startDate?: string;
      endDate?: string;
      calendarIds?: number[];
      maxLength?: number;
    }
  ): Promise<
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
  > {
    let events: CalendarEvent[];

    if (params.dates && params.dates.length > 0) {
      // 批量日期查询 - 精确匹配指定日期
      events = this.getEventsByExactDates(db, params.dates, params.calendarIds);
    } else if (params.startDate && params.endDate) {
      // 范围查询
      const startTimestamp = new Date(`${params.startDate}T00:00:00`).setHours(0, 0, 0, 0);
      const endTimestamp = new Date(`${params.endDate}T00:00:00`).setHours(23, 59, 59, 999);
      events = await this.getEventsByDateRange(
        db,
        startTimestamp,
        endTimestamp,
        params.calendarIds
      );
    } else {
      return [];
    }

    const snapshots = events.map(event => ({
      event,
      content:
        event.detailContentId && event.detailContentId > 0
          ? ContentTable.getContentById(db, event.detailContentId)
          : null,
    }));
    return mapContentSnapshots(snapshots, async ({ event, content }) => {
      let detailContent = "";
      if (content?.content)
        detailContent = await getMarkdownText(content.content, content.contracts);

      const maxLength = params.maxLength;
      if (maxLength && detailContent.length > maxLength) {
        let truncated = detailContent.substring(0, maxLength);
        const breakPoints = ["\n\n", "\n", "。", "！", "？", ".", "!", "?"];
        let bestBreak = -1;

        for (const bp of breakPoints) {
          const idx = truncated.lastIndexOf(bp);
          if (idx > maxLength * 0.8) {
            bestBreak = idx + bp.length;
            break;
          }
        }

        if (bestBreak > 0) {
          truncated = truncated.substring(0, bestBreak);
        }

        detailContent = truncated + "\n\n[内容已截断...]";
      }

      const formatDate = (timestamp: number) => {
        const date = new Date(timestamp);
        return [
          date.getFullYear(),
          String(date.getMonth() + 1).padStart(2, "0"),
          String(date.getDate()).padStart(2, "0"),
        ].join("-");
      };

      return {
        id: event.id,
        title: event.title,
        calendarId: event.calendarId,
        startDate: formatDate(event.startDate),
        endDate: event.endDate ? formatDate(event.endDate) : null,
        startTime: event.startTime,
        endTime: event.endTime,
        allDay: event.allDay,
        color: event.color,
        detailContent,
      };
    });
  }
}
