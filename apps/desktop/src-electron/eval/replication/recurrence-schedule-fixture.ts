import type Database from "better-sqlite3";
import { dateTime } from "../../main/modules/task-assistant/common";
import { prepareLegacyRecurrences } from "../../main/modules/database-replication/prepare-task-recurrence";
import TodoCalendarMappingTable from "../../main/modules/tables/todo-calendar-mapping";

export const prepareSchedules = (db: Database.Database, after?: bigint, limit = 16) =>
  prepareLegacyRecurrences(db, {
    source: "schedule-preparation",
    today: "2026-06-01",
    after,
    limit,
  });
export function seedLegacySchedules(db: Database.Database, at = 0) {
  const task = db
    .prepare("SELECT id,create_time FROM todo_item WHERE title=?")
    .get(`replica-projection-${at}`) as { id: number; create_time: number } | undefined;
  if (!task) throw new Error("缺少旧日程模拟待办");
  let calendar = db
    .prepare("SELECT id FROM calendar WHERE title='replica-schedule-calendar'")
    .pluck()
    .get() as number | undefined;
  if (calendar === undefined) {
    const group = db
      .prepare(
        "INSERT INTO calendar_group(name,create_time,update_time)VALUES('replica-schedules',1,2)"
      )
      .run().lastInsertRowid;
    calendar = Number(
      db
        .prepare(
          "INSERT INTO calendar(title,color,group_id,create_time,update_time)VALUES('replica-schedule-calendar','blue',?,3,4)"
        )
        .run(group).lastInsertRowid
    );
  }
  db.prepare("DELETE FROM todo_recurrence_history WHERE todo_item_id=?").run(task.id);
  const rule = 700 + at,
    birth = 400 + at;
  db.prepare(
    "INSERT INTO todo_recurrence(id,todo_item_id,type,start_date,create_time,update_time)VALUES(?,?,'daily',?,?,?)"
  ).run(rule, task.id, dateTime("2026-01-01") + at + 1, birth, 500 + at);
  db.prepare(
    "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,create_time)VALUES(?,?,?,?)"
  ).run(rule, dateTime("2026-02-01") + at + 1, 800 + at, 700 + at);
  db.prepare("INSERT INTO todo_occurrence_override VALUES(?,?,?,'2026-02-01',?,?)").run(
    task.id,
    task.create_time,
    `native:${rule}:${birth}`,
    JSON.stringify({ scheduledAt: "2026-02-09", unknown: { retained: at } }),
    900 + at
  );
  const auto = Number(
    db
      .prepare(
        "INSERT INTO calendar_event(calendar_id,title,start_date,end_date,all_day,create_time,update_time)VALUES(?,?,?,?,1,?,?)"
      )
      .run(
        calendar,
        `replica-auto-${at}`,
        dateTime("2026-02-09"),
        dateTime("2026-02-09"),
        1000 + at,
        1100 + at
      ).lastInsertRowid
  );
  const mapping = Number(
    db
      .prepare(
        "INSERT INTO todo_calendar_mapping(todo_item_id,calendar_event_id,sync_type,recurrence_date,create_time)VALUES(?,?,'recurring',?,?)"
      )
      .run(task.id, auto, dateTime("2026-02-01") + at + 1, 1200 + at).lastInsertRowid
  );
  const manual = Number(
    db
      .prepare(
        "INSERT INTO calendar_event(calendar_id,title,start_date,end_date,start_time,end_time,all_day,todo_item_id,create_time,update_time)VALUES(?,?,?,?,120,180,0,?,?,?)"
      )
      .run(
        calendar,
        `replica-manual-${at}`,
        dateTime("2026-02-10"),
        dateTime("2026-02-10"),
        task.id,
        1300 + at,
        1400 + at
      ).lastInsertRowid
  );
  db.prepare("INSERT INTO todo_schedule_occurrence VALUES(?,?,'2026-02-02')").run(
    manual,
    `native:${rule}:${birth}`
  );
  return { ...task, rule, auto, manual, mapping, calendar };
}
export function scheduleRows(db: Database.Database) {
  return db
    .prepare(`SELECT e.title,e.start_date,e.end_date,e.start_time,e.end_time,e.all_day,e.create_time,e.update_time,
    i.title AS task,m.sync_type,m.recurrence_date,s.occurrence_date,h.effective_date AS rule_from
    FROM calendar_event e
    LEFT JOIN todo_calendar_mapping m ON m.calendar_event_id=e.id
    LEFT JOIN todo_schedule_occurrence s ON s.calendar_event_id=e.id
    LEFT JOIN todo_recurrence_history h ON h.series_id=s.series_id
    LEFT JOIN todo_item i ON i.id=coalesce(e.todo_item_id,m.todo_item_id)
    WHERE e.title LIKE 'replica-auto-%' OR e.title LIKE 'replica-manual-%' ORDER BY e.title`)
    .all();
}
export function scheduleStates(db: Database.Database) {
  const events = db
    .prepare(
      "SELECT id,title FROM calendar_event WHERE title LIKE 'replica-auto-%' OR title LIKE 'replica-manual-%' ORDER BY title"
    )
    .all() as { id: number; title: string }[];
  const states = TodoCalendarMappingTable.getEventSources(db, {
    calendarEventIds: events.map(row => row.id),
  });
  return events.map(event => ({
    title: event.title,
    syncType: states[event.id]?.syncType,
    date: states[event.id]?.recurrenceDate,
    completed: states[event.id]?.isCompleted,
  }));
}
