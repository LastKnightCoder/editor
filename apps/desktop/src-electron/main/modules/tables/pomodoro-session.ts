import Database from "better-sqlite3";
import type {
  PauseSpan,
  PomodoroBindTarget,
  PomodoroEventBinding,
  PomodoroFocusSummary,
  PomodoroSession,
  PomodoroStatus,
} from "@/types";
import CalendarEventTable from "./calendar-event";
import PomodoroPresetTable from "./pomodoro-preset";
import PomodoroCalendarMappingTable from "./pomodoro-calendar-mapping";
import TodoCalendarMappingTable from "./todo-calendar-mapping";
import type { CreateCalendarEvent } from "@/types/calendar";
import type { PomodoroNotePage, PomodoroNoteRequest } from "@tau/db-schema/pomodoro";
import {
  localPomodoroCalendarPlan,
  materializePomodoroCalendarPlan,
} from "@tau/database-replication/main/pomodoro-calendar-plan";

export type { PauseSpan, PomodoroSession, PomodoroStatus } from "@/types";

export interface PomodoroSessionRow {
  id: number;
  preset_id: number;
  start_time: number;
  end_time: number | null;
  expected_ms: number | null;
  focus_ms: number;
  pause_total_ms: number;
  pause_count: number;
  pauses: string; // JSON
  status: PomodoroStatus;
  create_time: number;
  update_time: number;
  bound_event_id: number | null;
  bound_todo_id: number | null;
  bound_title: string | null;
  cycle_id: number | null;
  cycle_round: number | null;
}

/** 会话上的绑定三列 */
export interface PomodoroBinding {
  boundEventId?: number;
  boundTodoId?: number;
  boundTitle?: string;
}

const parse = (row: PomodoroSessionRow): PomodoroSession => ({
  id: row.id,
  presetId: row.preset_id,
  startTime: row.start_time,
  endTime: row.end_time ?? undefined,
  expectedMs: row.expected_ms ?? undefined,
  focusMs: row.focus_ms,
  pauseTotalMs: row.pause_total_ms,
  pauseCount: row.pause_count,
  pauses: JSON.parse(row.pauses || "[]"),
  status: row.status,
  createTime: row.create_time,
  updateTime: row.update_time,
  boundEventId: row.bound_event_id ?? undefined,
  boundTodoId: row.bound_todo_id ?? undefined,
  boundTitle: row.bound_title ?? undefined,
  cycleId: row.cycle_id ?? undefined,
  cycleRound: row.cycle_round ?? undefined,
});

/** 番茄写入日历的标题：有绑定用绑定标题，否则用预设名 */
export function pomodoroEventTitle(boundTitle: string | undefined, presetName: string): string {
  return `🍅 ${boundTitle || presetName}`;
}

interface CalendarEventSegment {
  startDate: number; // 开始日期时间戳
  endDate: number | null; // 结束日期时间戳（可能为null表示同一天）
  startTime: number; // 开始时间（分钟数 0-1439）
  endTime: number; // 结束时间（分钟数 0-1439）
}

/**
 * 将可能跨天的番茄钟会话分割成多个日历事件段
 * @param startTimeMs 开始时间戳（毫秒）
 * @param endTimeMs 结束时间戳（毫秒）
 * @returns 事件段数组
 */
export function splitCrossDaySession(
  startTimeMs: number,
  endTimeMs: number
): CalendarEventSegment[] {
  if (
    !Number.isSafeInteger(startTimeMs) ||
    !Number.isSafeInteger(endTimeMs) ||
    endTimeMs < startTimeMs ||
    !Number.isFinite(new Date(startTimeMs).getTime()) ||
    !Number.isFinite(new Date(endTimeMs).getTime()) ||
    endTimeMs - startTimeMs > 4095 * 86400000
  )
    throw new Error("番茄钟时间范围无效或超过片段预算，原资料保留");
  const startDate = new Date(startTimeMs);
  const endDate = new Date(endTimeMs);

  // 获取开始日期的午夜时间戳
  const startDayTimestamp = new Date(
    startDate.getFullYear(),
    startDate.getMonth(),
    startDate.getDate()
  ).getTime();

  // 获取结束日期的午夜时间戳
  const endDayTimestamp = new Date(
    endDate.getFullYear(),
    endDate.getMonth(),
    endDate.getDate()
  ).getTime();

  // 如果在同一天
  if (startDayTimestamp === endDayTimestamp) {
    const startMinutes = startDate.getHours() * 60 + startDate.getMinutes();
    const endMinutes = endDate.getHours() * 60 + endDate.getMinutes();

    return [
      {
        startDate: startDayTimestamp,
        endDate: null,
        startTime: startMinutes,
        endTime: endMinutes,
      },
    ];
  }

  // 跨天情况，需要分割
  const segments: CalendarEventSegment[] = [];

  // 第一天：从开始时间到 23:59
  const firstDayStartMinutes = startDate.getHours() * 60 + startDate.getMinutes();
  segments.push({
    startDate: startDayTimestamp,
    endDate: startDayTimestamp,
    startTime: firstDayStartMinutes,
    endTime: 1439, // 23:59
  });

  // 中间的完整天（如果有）
  const currentDay = new Date(startDayTimestamp);
  currentDay.setDate(currentDay.getDate() + 1);
  let currentDayTimestamp = currentDay.getTime();
  while (currentDayTimestamp < endDayTimestamp) {
    segments.push({
      startDate: currentDayTimestamp,
      endDate: currentDayTimestamp,
      startTime: 0, // 00:00
      endTime: 1439, // 23:59
    });
    currentDay.setDate(currentDay.getDate() + 1);
    currentDayTimestamp = currentDay.getTime();
  }

  // 最后一天：从 00:00 到结束时间
  const lastDayEndMinutes = endDate.getHours() * 60 + endDate.getMinutes();
  segments.push({
    startDate: endDayTimestamp,
    endDate: endDayTimestamp,
    startTime: 0, // 00:00
    endTime: lastDayEndMinutes,
  });

  return segments;
}

class PomodoroSessionTable {
  static getListenEvents() {
    return {
      "pomodoro:list-sessions": this.listSessions.bind(this),
      "pomodoro:list-notes": this.listNotes.bind(this),
      "pomodoro:summary-today": this.summaryToday.bind(this),
      "pomodoro:summary-total": this.summaryTotal.bind(this),
      "pomodoro:delete-session": this.deleteSession.bind(this),
      "pomodoro:delete-sessions": this.deleteSessions.bind(this),
      "pomodoro:update-session": this.updateSession.bind(this),
      "pomodoro:summary-by-todo": this.summaryByTodo.bind(this),
      "pomodoro:get-event-bindings": this.getEventBindings.bind(this),
    } as const;
  }

  static insertCompletedSession(
    db: Database.Database,
    session: {
      presetId: number;
      startTime: number;
      endTime: number;
      expectedMs?: number;
      focusMs: number;
      pauseTotalMs: number;
      pauseCount: number;
      pauses: PauseSpan[];
      status: "completed" | "stopped";
      cycleId?: number;
      cycleRound?: number;
    } & PomodoroBinding
  ): PomodoroSession {
    const now = Date.now();

    // 直接插入完成的 session
    db.prepare(
      `INSERT INTO pomodoro_sessions (preset_id, start_time, end_time, expected_ms, focus_ms, pause_total_ms, pause_count, pauses, status, create_time, update_time, bound_event_id, bound_todo_id, bound_title, cycle_id, cycle_round)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      session.presetId,
      session.startTime,
      session.endTime,
      session.expectedMs ?? null,
      session.focusMs,
      session.pauseTotalMs,
      session.pauseCount,
      JSON.stringify(session.pauses),
      session.status,
      now,
      now,
      session.boundEventId ?? null,
      session.boundTodoId ?? null,
      session.boundTitle ?? null,
      session.cycleId ?? null,
      session.cycleRound ?? null
    );

    const inserted = db.prepare(`SELECT last_insert_rowid() as id`).get() as {
      id: number | bigint;
    };
    const id = Number(inserted.id);

    const res = this.getById(db, id);
    if (!res) throw new Error("failed to fetch inserted pomodoro session");
    return res;
  }

  static getById(db: Database.Database, id: number): PomodoroSession | null {
    const row = db.prepare(`SELECT * FROM pomodoro_sessions WHERE id = ?`).get(id) as
      | PomodoroSessionRow
      | undefined;
    return row ? parse(row) : null;
  }

  static listNotes(db: Database.Database, params: PomodoroNoteRequest): PomodoroNotePage {
    const { sessionId, after = 0, limit = 50 } = params;
    if (
      !Number.isSafeInteger(sessionId) ||
      sessionId < 1 ||
      !Number.isSafeInteger(after) ||
      after < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new Error("专注备注分页参数无效");
    if (!db.prepare("SELECT 1 FROM pomodoro_sessions WHERE id=?").get(sessionId))
      throw new Error("专注记录不存在");
    if (
      db
        .prepare(
          "SELECT 1 FROM pomodoro_calendar_mapping m LEFT JOIN calendar_event_records r ON r.id=m.calendar_event_id WHERE m.pomodoro_session_id=? AND r.id IS NULL LIMIT 1"
        )
        .get(sessionId)
    )
      throw new Error("专注历史记录缺失，请先恢复资料");
    const rows = db
      .prepare(`SELECT r.id AS eventId,r.detail_content_id AS contentId,r.title,r.start_date AS startDate,r.start_time AS startTime,r.end_time AS endTime,
      NOT EXISTS(SELECT 1 FROM calendar_event e WHERE e.id=r.id) AS hidden FROM calendar_event_records r
      WHERE r.id>? AND coalesce(r.detail_content_id,0)>0 AND EXISTS(SELECT 1 FROM pomodoro_calendar_mapping m WHERE m.pomodoro_session_id=? AND m.calendar_event_id=r.id)
      ORDER BY r.id LIMIT ?`)
      .all(after, sessionId, limit + 1) as Array<
      Omit<PomodoroNotePage["items"][number], "hidden"> & { hidden: number }
    >;
    const items = rows.slice(0, limit).map(row => {
      if (
        !Number.isSafeInteger(row.eventId) ||
        !Number.isSafeInteger(row.contentId) ||
        !Number.isFinite(new Date(row.startDate).getTime())
      )
        throw new Error("专注备注地址或日期不能安全读取，原资料保留");
      return { ...row, hidden: Boolean(row.hidden) };
    });
    return { items, nextAfter: rows.length > limit ? (items.at(-1)?.eventId ?? null) : null };
  }

  static listSessions(
    db: Database.Database,
    params: {
      presetId?: number;
      start?: number;
      end?: number;
      limit?: number;
      offset?: number;
      status?: PomodoroStatus;
    }
  ): PomodoroSession[] {
    const clauses: string[] = [];
    const values: (number | string)[] = [];
    if (params.presetId !== undefined) {
      clauses.push("preset_id = ?");
      values.push(params.presetId);
    }
    if (params.status) {
      clauses.push("status = ?");
      values.push(params.status);
    }
    if (params.start) {
      clauses.push("start_time >= ?");
      values.push(params.start);
    }
    if (params.end) {
      clauses.push("start_time < ?");
      values.push(params.end);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limitValue = params.limit !== undefined ? Math.max(0, Math.floor(params.limit)) : null;
    const offsetValue = params.offset !== undefined ? Math.max(0, Math.floor(params.offset)) : null;
    const limitClause =
      limitValue !== null ? ` LIMIT ${limitValue}` : offsetValue !== null ? " LIMIT -1" : "";
    const offsetClause = offsetValue !== null ? ` OFFSET ${offsetValue}` : "";
    const rows = db
      .prepare(
        `SELECT * FROM pomodoro_sessions ${where} ORDER BY start_time DESC${limitClause}${offsetClause}`
      )
      .all(...values) as PomodoroSessionRow[];
    return rows.map(parse);
  }

  /** 系统分组下的「番茄钟」日历；只读，不创建 */
  static getPomodoroCalendarId(db: Database.Database): number | null {
    const row = db
      .prepare(
        `SELECT c.id FROM calendar c JOIN calendar_group g ON c.group_id = g.id
         WHERE c.system_key='pomodoro:calendar' AND g.system_key='calendar:system'
         ORDER BY c.id LIMIT 1`
      )
      .get() as { id: number } | undefined;
    return row?.id ?? null;
  }

  /** 绑定对象 → 三列；绑定待办来源事件时反查待办 */
  static resolveBinding(
    db: Database.Database,
    target: PomodoroBindTarget | null | undefined
  ): PomodoroBinding {
    if (!target) return {};
    if (target.kind === "todo") {
      const todo = db.prepare("SELECT title FROM todo_item WHERE id = ?").get(target.todoId) as
        | { title: string }
        | undefined;
      if (!todo) throw new Error(`Todo ${target.todoId} not found`);
      return { boundTodoId: target.todoId, boundTitle: todo.title };
    }
    const event = db
      .prepare("SELECT title, calendar_id, todo_item_id FROM calendar_event WHERE id = ?")
      .get(target.eventId) as
      | { title: string; calendar_id: number; todo_item_id: number | null }
      | undefined;
    if (!event) throw new Error(`Calendar event ${target.eventId} not found`);
    if (event.calendar_id === this.getPomodoroCalendarId(db)) {
      throw new Error("Cannot bind a pomodoro event");
    }
    // 安排（任务型事件）直接带待办；系统日历物化事件经映射反查
    const todoId =
      event.todo_item_id ?? TodoCalendarMappingTable.getTodoIdByEventId(db, target.eventId);
    return {
      boundEventId: target.eventId,
      boundTodoId: todoId ?? undefined,
      boundTitle: event.title,
    };
  }

  /** 结束时刷新标题：对象仍在取最新标题（待办优先，事件 id 可能被移动端重建换掉），否则保留快照 */
  static refreshBinding(db: Database.Database, binding: PomodoroBinding): PomodoroBinding {
    const fresh = (sql: string, id?: number) =>
      id === undefined
        ? undefined
        : (db.prepare(sql).get(id) as { title: string } | undefined)?.title;
    const title =
      fresh("SELECT title FROM todo_item WHERE id = ?", binding.boundTodoId) ??
      fresh("SELECT title FROM calendar_event WHERE id = ?", binding.boundEventId) ??
      binding.boundTitle;
    return { ...binding, boundTitle: title };
  }

  /** 为已落库的会话写「番茄钟」日历事件（跨天切段）与映射；日历缺失时跳过 */
  static writeCalendarEvents(db: Database.Database, sessionId: number): number[] {
    return db.transaction(() => this.writeCalendarEventsInTransaction(db, sessionId)).immediate();
  }

  private static writeCalendarEventsInTransaction(
    db: Database.Database,
    sessionId: number
  ): number[] {
    const session = this.getById(db, sessionId);
    const calendarId = this.getPomodoroCalendarId(db);
    if (!session?.endTime || calendarId === null) {
      if (calendarId === null) console.error("Pomodoro calendar not found");
      return [];
    }
    const existing = PomodoroCalendarMappingTable.getEventsBySessionId(db, sessionId);
    if (existing.length) {
      if (
        existing.some(id => !db.prepare("SELECT 1 FROM calendar_event_records WHERE id=?").get(id))
      )
        throw new Error("番茄钟历史日程缺失，保留来源并恢复后再重试");
      const row = db
        .prepare("SELECT calendar_plan FROM pomodoro_sessions WHERE id=?")
        .get(sessionId) as { calendar_plan: string | null };
      return row.calendar_plan === null
        ? existing
        : (localPomodoroCalendarPlan(row.calendar_plan) ?? []).map(span => Number(span.eventId));
    }
    const presetName = PomodoroPresetTable.getById(db, session.presetId)?.name ?? "未知";
    const title = pomodoroEventTitle(session.boundTitle, presetName);
    const eventIds = splitCrossDaySession(session.startTime, session.endTime).map(
      segment =>
        CalendarEventTable.createEvent(db, {
          calendarId,
          title,
          detailContentId: 0,
          startDate: segment.startDate,
          endDate: segment.endDate,
          startTime: segment.startTime,
          endTime: segment.endTime,
          allDay: false,
          color: null,
        }).id
    );
    if (eventIds.length > 0) {
      PomodoroCalendarMappingTable.createMappings(db, sessionId, eventIds);
    }
    return eventIds;
  }

  static summaryByTodo(db: Database.Database, todoId: number): PomodoroFocusSummary {
    const row = db
      .prepare(
        `SELECT COUNT(*) as c, COALESCE(SUM(focus_ms), 0) as s FROM pomodoro_sessions
         WHERE bound_todo_id = ? AND end_time IS NOT NULL`
      )
      .get(todoId) as { c: number; s: number };
    return { count: row.c || 0, focusMs: row.s || 0 };
  }

  /** 番茄自身生成的日历事件 → 所属会话的绑定（日程画专注条用） */
  static getEventBindings(
    db: Database.Database,
    params: { calendarEventIds: number[] }
  ): Record<number, PomodoroEventBinding> {
    const ids = params.calendarEventIds;
    const result: Record<number, PomodoroEventBinding> = {};
    if (ids.length === 0) return result;
    const rows = db
      .prepare(
        `SELECT m.calendar_event_id as eventId, s.id as sessionId,
                s.bound_event_id as boundEventId, s.bound_todo_id as boundTodoId
         FROM pomodoro_calendar_mapping m JOIN pomodoro_sessions s ON s.id = m.pomodoro_session_id
         WHERE m.calendar_event_id IN (${ids.map(() => "?").join(",")})`
      )
      .all(...ids) as Array<PomodoroEventBinding & { eventId: number }>;
    for (const { eventId, ...binding } of rows) result[eventId] = binding;
    return result;
  }

  static summaryToday(db: Database.Database): {
    count: number;
    focusMs: number;
  } {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date();
    end.setHours(23, 59, 59, 999);
    const rows = db
      .prepare(
        `SELECT focus_ms FROM pomodoro_sessions WHERE end_time IS NOT NULL AND end_time >= ? AND end_time <= ?`
      )
      .all(start.getTime(), end.getTime()) as Array<{ focus_ms: number }>;
    return {
      count: rows.length,
      focusMs: rows.reduce((a, b) => a + (b.focus_ms || 0), 0),
    };
  }

  static summaryTotal(db: Database.Database): {
    count: number;
    focusMs: number;
  } {
    const row = db
      .prepare(
        `SELECT COUNT(*) as c, COALESCE(SUM(focus_ms),0) as s FROM pomodoro_sessions WHERE end_time IS NOT NULL`
      )
      .get() as { c: number; s: number };
    return { count: row.c || 0, focusMs: row.s || 0 };
  }

  static deleteSession(db: Database.Database, sessionId: number): number {
    return db
      .transaction(() => {
        const eventIds = PomodoroCalendarMappingTable.getEventsBySessionId(db, sessionId);
        for (const eventId of eventIds) CalendarEventTable.deleteEvent(db, eventId);
        PomodoroCalendarMappingTable.deleteBySessionId(db, sessionId);
        const stmt = db.prepare("DELETE FROM pomodoro_sessions WHERE id = ?");
        const result = stmt.run(sessionId);
        return result.changes;
      })
      .immediate();
  }

  static deleteSessions(db: Database.Database, sessionIds: number[]): number {
    let totalDeleted = 0;
    for (const sessionId of sessionIds) {
      try {
        const deleted = this.deleteSession(db, sessionId);
        totalDeleted += deleted;
      } catch (e) {
        console.error(`Failed to delete session ${sessionId}:`, e);
        // 继续删除其他会话
      }
    }
    return totalDeleted;
  }

  static updateSession(
    db: Database.Database,
    params: { sessionId: number; focusMs: number }
  ): PomodoroSession {
    return db.transaction(() => this.updateSessionInTransaction(db, params)).immediate();
  }

  private static updateSessionInTransaction(
    db: Database.Database,
    params: { sessionId: number; focusMs: number }
  ): PomodoroSession {
    const { sessionId, focusMs } = params;
    if (!Number.isSafeInteger(focusMs) || focusMs < 0)
      throw new Error("专注时长必须是非负毫秒整数");

    // 1. 获取原有 session 数据
    const existingSession = this.getById(db, sessionId);
    if (!existingSession) {
      throw new Error(`Session ${sessionId} not found`);
    }

    if (existingSession.endTime === undefined) {
      throw new Error(`Cannot update running session ${sessionId}`);
    }

    const validPauses: PauseSpan[] = [];
    let pauseTotalMs = 0;

    // 计算新的结束时间（不包括暂停）
    let newEndTime = existingSession.startTime + focusMs;

    // 请求时长不含暂停；落在暂停区间时须补足整段，不能只补到旧候选结束时刻。
    let pauseEndAt = existingSession.startTime;
    for (const pause of [...existingSession.pauses].sort(
      (left, right) => left.start - right.start
    )) {
      if (
        !Number.isSafeInteger(pause.start) ||
        (pause.end !== undefined &&
          (!Number.isSafeInteger(pause.end) || pause.end < pause.start)) ||
        pause.start < pauseEndAt
      )
        throw new Error("暂停记录不能安全解释，原资料保留");
      pauseEndAt = pause.end ?? pause.start;
      if (pause.start < newEndTime && pause.end !== undefined) {
        const pauseEnd = pause.end;
        const pauseDuration = pauseEnd - pause.start;

        if (pauseDuration > 0) {
          validPauses.push({ start: pause.start, end: pauseEnd });
          pauseTotalMs += pauseDuration;
          // 延长结束时间以补偿暂停
          newEndTime += pauseDuration;
        }
      }
    }

    const pauseCount = validPauses.length;
    const now = Date.now();

    if (!Number.isSafeInteger(newEndTime) || !Number.isFinite(new Date(newEndTime).getTime()))
      throw new Error("调整后的结束时间超出范围");
    const originals = db
      .prepare(
        `SELECT r.* FROM calendar_event_records r JOIN pomodoro_calendar_mapping m ON m.calendar_event_id=r.id WHERE m.pomodoro_session_id=? ORDER BY r.start_date,r.start_time,r.id`
      )
      .all(sessionId) as Array<{
      id: number;
      start_date: number;
      calendar_id: number;
      title: string;
      color: CreateCalendarEvent["color"];
    }>;
    const mapped = PomodoroCalendarMappingTable.getEventsBySessionId(db, sessionId);
    if (originals.length !== mapped.length) throw new Error("番茄钟历史日程缺失，原资料保留");
    const rawPlan = db
      .prepare("SELECT calendar_plan FROM pomodoro_sessions WHERE id=?")
      .get(sessionId) as { calendar_plan: string | null };
    const previousPlan = localPomodoroCalendarPlan(rawPlan.calendar_plan);
    const byDay = new Map<number, number>();
    for (const row of originals) if (!byDay.has(row.start_date)) byDay.set(row.start_date, row.id);
    for (const span of previousPlan ?? []) byDay.set(span.startDate, Number(span.eventId));
    const base = originals[0],
      calendarId = base?.calendar_id ?? this.getPomodoroCalendarId(db);
    const title =
      base?.title ??
      pomodoroEventTitle(
        existingSession.boundTitle,
        PomodoroPresetTable.getById(db, existingSession.presetId)?.name ?? "未知"
      );
    const spans =
      calendarId === null
        ? []
        : splitCrossDaySession(existingSession.startTime, newEndTime).map(span => {
            let eventId = byDay.get(span.startDate);
            if (eventId === undefined) {
              eventId = CalendarEventTable.createEvent(
                db,
                {
                  calendarId,
                  title,
                  detailContentId: 0,
                  ...span,
                  allDay: false,
                  color: base?.color ?? null,
                },
                false
              ).id;
              PomodoroCalendarMappingTable.createMappings(db, sessionId, [eventId]);
            }
            return { eventId: String(eventId), ...span };
          });

    // 5. 更新数据库中的 session 记录
    db.prepare(
      `UPDATE pomodoro_sessions 
       SET focus_ms = ?, 
           end_time = ?, 
           pause_total_ms = ?, 
           pause_count = ?, 
           pauses = ?, 
           update_time = ?, calendar_plan = ?
       WHERE id = ?`
    ).run(
      focusMs,
      newEndTime,
      pauseTotalMs,
      pauseCount,
      JSON.stringify(validPauses),
      now,
      JSON.stringify(spans),
      sessionId
    );

    materializePomodoroCalendarPlan(db, sessionId);

    // 7. 返回更新后的 session
    const updatedSession = this.getById(db, sessionId);
    if (!updatedSession) {
      throw new Error("Failed to fetch updated session");
    }

    return updatedSession;
  }
}

export default PomodoroSessionTable;
