import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import {
  occurrenceKey,
  normalizeTaskRecurrenceRule,
  taskOccurrencesInRange as occurrences,
  type TaskOccurrenceRef,
  type TaskOccurrenceState,
  type TaskRecurrenceRule,
  type TaskRecurrenceSegment,
  type TaskRef,
} from "@tau/shared/task-assistant";
export { taskOccurrencesInRange as occurrences } from "@tau/shared/task-assistant";
import TodoRecurrenceTable from "../tables/todo-recurrence";
import type { SqliteRow } from "../../types/table";
import { canonical, dateTime, fail, localDate } from "./common";

export function independentSegments(
  db: Database.Database,
  ref: Extract<TaskRef, { kind: "todo" }>
): TaskRecurrenceSegment[] {
  const rows = db
    .prepare(
      "SELECT * FROM todo_recurrence_history WHERE todo_item_id=? AND todo_created_at=? ORDER BY effective_date"
    )
    .all(ref.todoId, ref.createdAt) as Array<{
    series_id: string;
    effective_date: string;
    rule_json: string | null;
  }>;
  if (rows.length)
    return rows.map(row => ({
      seriesId: row.series_id,
      effectiveDate: row.effective_date,
      rule: row.rule_json ? normalizeTaskRecurrenceRule(JSON.parse(row.rule_json)) : null,
    }));
  if (
    db
      .prepare(
        "SELECT 1 FROM todo_recurrence_projection_state WHERE todo_item_id=? AND todo_created_at=?"
      )
      .get(ref.todoId, ref.createdAt)
  )
    return [];
  const oldRow = db
    .prepare("SELECT * FROM todo_recurrence WHERE todo_item_id=?")
    .get(ref.todoId) as SqliteRow | undefined;
  const old = oldRow ? TodoRecurrenceTable.parse(oldRow) : null;
  if (!old) return [];
  return [
    {
      seriesId: `recurrence:${old.id}:${old.createTime}`,
      effectiveDate: localDate(old.startDate),
      rule: normalizeTaskRecurrenceRule({
        type: old.type,
        interval: old.interval,
        startDate: localDate(old.startDate),
        endDate: old.endDate == null ? null : localDate(old.endDate),
        weekdays: old.weekdays ?? undefined,
        monthDay: old.monthDay ?? undefined,
        yearMonth: old.yearMonth ?? undefined,
        yearDay: old.yearDay ?? undefined,
        excludeHolidays: old.excludeHolidays,
        maxOccurrences: old.maxOccurrences,
      }),
    },
  ];
}

export function amendSegments(
  segments: TaskRecurrenceSegment[],
  effectiveDate: string,
  rule: TaskRecurrenceRule | null
): TaskRecurrenceSegment[] {
  rule = rule ? normalizeTaskRecurrenceRule(rule) : null;
  if (rule?.endDate && rule.endDate < rule.startDate)
    fail("INVALID_ARGUMENT", "重复规则结束日期早于开始日期");
  if (segments.some(segment => segment.effectiveDate > effectiveDate))
    fail("VERSION_CONFLICT", "已有更晚生效的规则，请先明确要修改的区间");
  return [
    ...segments.filter(segment => segment.effectiveDate < effectiveDate),
    {
      ...segments.find(segment => segment.effectiveDate === effectiveDate),
      seriesId:
        segments.find(segment => segment.effectiveDate === effectiveDate)?.seriesId ?? randomUUID(),
      effectiveDate,
      rule,
    },
  ];
}

export function storeSegments(
  db: Database.Database,
  ref: Extract<TaskRef, { kind: "todo" }>,
  segments: TaskRecurrenceSegment[]
) {
  const states = independentStates(db, ref);
  const legacy = TodoRecurrenceTable.getRecurrenceByItemId(db, { todoItemId: ref.todoId });
  const previousSegments = independentSegments(db, ref);
  const fallback = !db
    .prepare(
      "SELECT 1 FROM todo_recurrence_history WHERE todo_item_id=? AND todo_created_at=? LIMIT 1"
    )
    .get(ref.todoId, ref.createdAt);
  for (const [key, state] of Object.entries(states)) {
    const split = key.lastIndexOf("/");
    db.prepare(`INSERT INTO todo_occurrence_override VALUES (?,?,?,?,?,?)
      ON CONFLICT(todo_item_id,todo_created_at,series_id,occurrence_date) DO UPDATE SET state_json=excluded.state_json,update_time=excluded.update_time`).run(
      ref.todoId,
      ref.createdAt,
      key.slice(0, split),
      key.slice(split + 1),
      JSON.stringify(state),
      Date.now()
    );
  }
  if (fallback && legacy)
    db.prepare(
      "DELETE FROM todo_occurrence_override WHERE todo_item_id=? AND todo_created_at=? AND series_id=?"
    ).run(ref.todoId, ref.createdAt, `native:${legacy.id}:${legacy.createTime}`);
  const now = Date.now();
  const retainedBaselines = new Set<string>();
  const insert =
    db.prepare(`INSERT INTO todo_recurrence_history(series_id,todo_item_id,todo_created_at,effective_date,rule_json,create_time,rule_create_time,rule_update_time) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(todo_item_id,todo_created_at,effective_date) DO UPDATE SET rule_json=excluded.rule_json,rule_create_time=coalesce(todo_recurrence_history.rule_create_time,excluded.rule_create_time),rule_update_time=excluded.rule_update_time WHERE todo_recurrence_history.rule_json IS NOT excluded.rule_json`);
  for (const segment of segments) {
    const retainedBaseline =
      fallback &&
      legacy &&
      previousSegments.some(
        previous =>
          previous.seriesId === segment.seriesId &&
          previous.effectiveDate === segment.effectiveDate &&
          canonical(previous.rule) === canonical(segment.rule)
      );
    if (retainedBaseline) retainedBaselines.add(segment.seriesId);
    insert.run(
      segment.seriesId,
      ref.todoId,
      ref.createdAt,
      segment.effectiveDate,
      segment.rule ? JSON.stringify(segment.rule) : null,
      now,
      legacy?.createTime ?? null,
      retainedBaseline ? legacy.updateTime : now
    );
  }
  const today = localDate(Date.now());
  const active = [...segments].reverse().find(segment => segment.effectiveDate <= today);
  const current = active?.rule
    ? active
    : segments.find(segment => segment.effectiveDate > today && segment.rule);
  if (current?.rule) {
    const rule = current.rule;
    const old = TodoRecurrenceTable.getRecurrenceByItemId(db, { todoItemId: ref.todoId });
    const input = {
      ...rule,
      startDate: dateTime(rule.startDate),
      endDate: rule.endDate ? dateTime(rule.endDate) : null,
    };
    const projected = old
      ? TodoRecurrenceTable.updateRecurrence(
          db,
          { id: old.id, ...input },
          { preserveHistory: true }
        )
      : TodoRecurrenceTable.createRecurrence(
          db,
          { todoItemId: ref.todoId, ...input },
          { preserveHistory: true }
        );
    const updateTime =
      retainedBaselines.has(current.seriesId) && legacy ? legacy.updateTime : projected.updateTime;
    if (updateTime !== projected.updateTime)
      db.prepare("UPDATE todo_recurrence SET update_time=? WHERE id=?").run(
        updateTime,
        projected.id
      );
    db.prepare(
      "UPDATE todo_recurrence_history SET rule_create_time=?,rule_update_time=? WHERE series_id=? AND (rule_create_time IS NOT ? OR rule_update_time IS NOT ?)"
    ).run(projected.createTime, updateTime, current.seriesId, projected.createTime, updateTime);
    db.prepare("UPDATE todo_item SET type='recurring',update_time=? WHERE id=?").run(
      Date.now(),
      ref.todoId
    );
  } else {
    db.prepare(
      "DELETE FROM todo_recurrence_completion WHERE recurrence_id IN (SELECT id FROM todo_recurrence WHERE todo_item_id=?)"
    ).run(ref.todoId);
    db.prepare("DELETE FROM todo_recurrence WHERE todo_item_id=?").run(ref.todoId);
    db.prepare("UPDATE todo_item SET type='recurring',update_time=? WHERE id=?").run(
      Date.now(),
      ref.todoId
    );
  }
}

export function independentStates(
  db: Database.Database,
  ref: Extract<TaskRef, { kind: "todo" }>
): Record<string, TaskOccurrenceState> {
  const result: Record<string, TaskOccurrenceState> = {};
  const oldRow = db
    .prepare("SELECT * FROM todo_recurrence WHERE todo_item_id=?")
    .get(ref.todoId) as SqliteRow | undefined;
  const old = oldRow ? TodoRecurrenceTable.parse(oldRow) : null;
  const adopted = Boolean(
    db
      .prepare(
        "SELECT 1 FROM todo_recurrence_projection_state WHERE todo_item_id=? AND todo_created_at=?"
      )
      .get(ref.todoId, ref.createdAt)
  );
  if (old && !adopted) {
    const rows = db
      .prepare("SELECT * FROM todo_recurrence_completion WHERE recurrence_id=?")
      .all(old.id) as Array<{
      scheduled_date: number;
      completed_at: number | null;
      skipped: number;
      create_time: number;
    }>;
    const segments = independentSegments(db, ref);
    for (const row of rows) {
      const day = localDate(row.scheduled_date);
      const segment = [...segments].reverse().find(entry => entry.effectiveDate <= day);
      if (segment)
        result[occurrenceKey({ seriesId: segment.seriesId, occurrenceDate: day })] = {
          completedAt: row.completed_at,
          skipped: !!row.skipped,
          completionCreatedAt: row.create_time,
        };
    }
  }
  const fallback =
    !adopted &&
    old &&
    independentSegments(db, ref).some(
      segment => segment.seriesId === `recurrence:${old.id}:${old.createTime}`
    );
  for (const row of db
    .prepare("SELECT * FROM todo_occurrence_override WHERE todo_item_id=? AND todo_created_at=?")
    .all(ref.todoId, ref.createdAt) as Array<{
    series_id: string;
    occurrence_date: string;
    state_json: string;
  }>) {
    const seriesId =
      fallback && row.series_id === `native:${old.id}:${old.createTime}`
        ? `recurrence:${old.id}:${old.createTime}`
        : row.series_id;
    const parsed: unknown = JSON.parse(row.state_json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("周期发生状态无效，原资料保留");
    const key = occurrenceKey({ seriesId, occurrenceDate: row.occurrence_date }),
      state = parsed as TaskOccurrenceState,
      created = state.completionCreatedAt ?? result[key]?.completionCreatedAt;
    result[key] = { ...state, ...(created === undefined ? {} : { completionCreatedAt: created }) };
  }
  return result;
}

export function assertOccurrence(
  segments: TaskRecurrenceSegment[],
  occurrence: TaskOccurrenceRef,
  holidays?: Set<number>
) {
  if (segments.some(segment => segment.rule?.excludeHolidays) && !holidays)
    fail("HOLIDAY_DATA_UNAVAILABLE", "节假日数据尚未就绪");
  if (
    !occurrences(segments, {}, occurrence.occurrenceDate, occurrence.occurrenceDate, holidays).some(
      entry => entry.occurrence.seriesId === occurrence.seriesId
    )
  )
    fail("NOT_FOUND", "指定周期实例不存在或已被规则修改");
}
