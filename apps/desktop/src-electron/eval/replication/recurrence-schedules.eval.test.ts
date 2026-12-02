// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { canonicalJson } from "@tau/db-schema/replication";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { dateTime } from "../../main/modules/task-assistant/common";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import TodoRecurrenceCompletionTable from "../../main/modules/tables/todo-recurrence-completion";
import {
  closeRecurrenceReplicas,
  deliver,
  initialRule,
  owner,
  recurrenceReplica,
  writeState,
} from "./recurrence-projection-fixture";
import {
  prepareSchedules,
  seedLegacySchedules,
  scheduleRows,
  scheduleStates,
} from "./recurrence-schedule-fixture";

const databases: Database.Database[] = [];
afterEach(() => {
  closeRecurrenceReplicas();
  for (const db of databases.splice(0)) if (db.open) db.close();
});
function raw() {
  const db = new Database(":memory:");
  databases.push(db);
  ensureMainSchema(db);
  db.exec(
    "INSERT INTO todo_group(id,title,create_time,update_time)VALUES(1,'tasks',1,2); INSERT INTO todo_item(id,group_id,title,type,create_time,update_time)VALUES(1,1,'replica-projection-0','recurring',100,200),(2,1,'replica-projection-1','recurring',101,201)"
  );
  return db;
}
function material(db: Database.Database, id: number) {
  const events = `SELECT calendar_event_id FROM todo_calendar_mapping WHERE todo_item_id=${id} UNION SELECT id FROM calendar_event WHERE todo_item_id=${id}`;
  return [
    `SELECT * FROM todo_recurrence WHERE todo_item_id=${id} ORDER BY id`,
    `SELECT * FROM todo_recurrence_completion WHERE recurrence_id IN(SELECT id FROM todo_recurrence WHERE todo_item_id=${id}) ORDER BY id`,
    `SELECT * FROM todo_recurrence_history WHERE todo_item_id=${id} ORDER BY series_id`,
    `SELECT * FROM todo_occurrence_override WHERE todo_item_id=${id} ORDER BY series_id,occurrence_date`,
    `SELECT * FROM todo_calendar_mapping WHERE todo_item_id=${id} ORDER BY id`,
    `SELECT * FROM calendar_event WHERE id IN(${events}) ORDER BY id`,
    `SELECT * FROM todo_schedule_occurrence WHERE calendar_event_id IN(${events}) ORDER BY calendar_event_id`,
  ].map(sql => db.prepare(sql).all());
}
it("自动标记沿映射保留原日期，手动安排沿系列转换，显示日期和原始材料都不丢", () => {
  const db = raw(),
    seed = seedLegacySchedules(db);
  const originalEvents = db.prepare("SELECT * FROM calendar_event ORDER BY id").all();
  const result = prepareSchedules(db);
  expect(result.unresolved).toEqual([]);
  expect(db.prepare("SELECT recurrence_date,create_time FROM todo_calendar_mapping").get()).toEqual(
    { recurrence_date: dateTime("2026-02-01"), create_time: 1200 }
  );
  expect(
    db.prepare("SELECT series_id,occurrence_date FROM todo_schedule_occurrence").get()
  ).toEqual({ series_id: "recurrence:700:400", occurrence_date: "2026-02-02" });
  expect(
    db.prepare("SELECT * FROM todo_schedule_occurrence WHERE calendar_event_id=?").get(seed.auto)
  ).toBeUndefined();
  expect(db.prepare("SELECT * FROM calendar_event ORDER BY id").all()).toEqual(originalEvents);
  const archive = new RecoveryRowStore(db, "schedule-preparation", new Set());
  const mapping = result.recovered
    .map(id => archive.read(id))
    .find(row => row.header.table === "todo_calendar_mapping");
  if (!mapping) throw new Error("未保全原发生映射");
  expect(mapping.values[4]).toEqual({ type: "integer", value: String(dateTime("2026-02-01") + 1) });
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  expect(prepareSchedules(db).unresolved).toEqual([]);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});

it.each([
  "no-date",
  "date-type",
  "owner",
  "event",
  "duplicate-day",
  "duplicate-event",
  "series",
  "body",
] as const)("%s 歧义保留整个关联分量，独立任务仍整理成功", kind => {
  const db = raw(),
    seed = seedLegacySchedules(db),
    independent = seedLegacySchedules(db, 1);
  if (kind === "no-date")
    db.prepare("UPDATE todo_calendar_mapping SET recurrence_date=NULL WHERE id=?").run(
      seed.mapping
    );
  if (kind === "date-type")
    db.prepare("UPDATE todo_calendar_mapping SET recurrence_date='2026-02-01' WHERE id=?").run(
      seed.mapping
    );
  if (kind === "owner")
    db.prepare("UPDATE calendar_event SET todo_item_id=? WHERE id=?").run(
      independent.id,
      seed.auto
    );
  if (kind === "event") db.prepare("DELETE FROM calendar_event WHERE id=?").run(seed.auto);
  if (kind === "duplicate-event")
    db.prepare(
      "INSERT INTO todo_calendar_mapping(todo_item_id,calendar_event_id,sync_type,recurrence_date,create_time)VALUES(?,?,'recurring',?,1)"
    ).run(seed.id, seed.auto, dateTime("2026-02-03"));
  if (kind === "duplicate-day") {
    const extra = db
      .prepare(
        "INSERT INTO calendar_event(calendar_id,title,start_date,all_day,create_time,update_time)VALUES(?,'duplicate',?,1,1,1)"
      )
      .run(seed.calendar, dateTime("2026-02-09")).lastInsertRowid;
    db.prepare(
      "INSERT INTO todo_calendar_mapping(todo_item_id,calendar_event_id,sync_type,recurrence_date,create_time)VALUES(?,?,'recurring',?,1)"
    ).run(seed.id, extra, dateTime("2026-02-01"));
  }
  if (kind === "series")
    db.prepare(
      "UPDATE todo_schedule_occurrence SET series_id='unknown' WHERE calendar_event_id=?"
    ).run(seed.manual);
  if (kind === "body")
    db.prepare("INSERT INTO doc_task_calendar_link VALUES(?,1,1,'task',NULL,NULL,1)").run(
      seed.auto
    );
  const before = material(db, seed.id),
    result = prepareSchedules(db);
  expect(result.unresolved).toEqual([{ todo: BigInt(seed.id), reason: expect.any(String) }]);
  expect(result.prepared).toEqual([BigInt(independent.id)]);
  expect(material(db, seed.id)).toEqual(before);
  expect(
    db.prepare("SELECT * FROM recovery_records WHERE component_id=?").all(`todo:${seed.id}`)
  ).toEqual([]);
});

it("映射更新阶段故障回滚规则、例外、别名和保全材料，重开准备可安全重试", () => {
  const db = raw(),
    seed = seedLegacySchedules(db),
    before = material(db, seed.id);
  db.exec(
    "CREATE TRIGGER fail_mapping_preparation BEFORE UPDATE OF recurrence_date ON todo_calendar_mapping BEGIN SELECT RAISE(ABORT,'mapping-after-facts-failure'); END"
  );
  expect(() => prepareSchedules(db)).toThrow("mapping-after-facts-failure");
  expect(material(db, seed.id)).toEqual(before);
  expect(db.prepare("SELECT * FROM recovery_records").all()).toEqual([]);
  db.exec("DROP TRIGGER fail_mapping_preparation");
  expect(prepareSchedules(db).unresolved).toEqual([]);
});

it("检查点及后续完成改期增量在异地重映射日程、待办和系列，现有读取一次看到提交后结果", async () => {
  const left = await recurrenceReplica("a", undefined, ":memory:", {
      schedules: true,
      recoveryRecords: true,
      initialize: db => {
        seedLegacySchedules(db);
        expect(prepareSchedules(db).unresolved).toEqual([]);
      },
    }),
    right = await recurrenceReplica("z", left.store.checkpoint(), ":memory:", {
      schedules: true,
      recoveryRecords: true,
      initialize: db => {
        for (const table of [
          "todo_group",
          "todo_item",
          "calendar_group",
          "calendar",
          "calendar_event",
          "todo_calendar_mapping",
        ]) {
          db.prepare("DELETE FROM sqlite_sequence WHERE name=?").run(table);
          db.prepare("INSERT INTO sqlite_sequence(name,seq)VALUES(?,5000)").run(table);
        }
      },
    });
  expect(
    left.db.prepare("SELECT id FROM calendar_event WHERE title='replica-manual-0'").pluck().get()
  ).not.toBe(
    right.db.prepare("SELECT id FROM calendar_event WHERE title='replica-manual-0'").pluck().get()
  );
  expect(scheduleRows(left.db)).toEqual(scheduleRows(right.db));
  expect(scheduleStates(left.db)).toEqual(scheduleStates(right.db));
  const handle = right.store.driver.db,
    seen: unknown[] = [];
  right.store.onCommitted(change => {
    if (change.origin === "remote")
      seen.push({
        tables: change.tables,
        states: scheduleStates(right.db),
        rows: scheduleRows(right.db),
      });
  });
  left.store.write(() => {
    writeState(left, { scheduledAt: "2026-02-12" });
    left.db
      .prepare(
        "UPDATE calendar_event SET start_date=?,end_date=?,update_time=1600 WHERE title='replica-auto-0'"
      )
      .run(dateTime("2026-02-12"), dateTime("2026-02-12"));
  });
  const clock = vi.spyOn(Date, "now").mockReturnValue(1700);
  try {
    const recurrence = right.db
      .prepare("SELECT id FROM todo_recurrence WHERE todo_item_id=?")
      .pluck()
      .get(owner(right).todoId) as number;
    TodoRecurrenceCompletionTable.skipRecurrence(right.db, {
      recurrenceId: recurrence,
      scheduledDate: dateTime("2026-02-02"),
      originalOccurrence: true,
    });
  } finally {
    clock.mockRestore();
  }
  await deliver(left, right, true);
  await deliver(right, left);
  expect(scheduleRows(left.db)).toEqual(scheduleRows(right.db));
  expect(scheduleStates(left.db)).toEqual(scheduleStates(right.db));
  expect(scheduleStates(right.db)).toContainEqual({
    title: "replica-auto-0",
    syncType: "recurring",
    date: dateTime("2026-02-01"),
    completed: true,
  });
  expect(seen).toEqual([
    {
      tables: expect.arrayContaining(["calendar_event", "todo_occurrence_override"]),
      states: scheduleStates(right.db),
      rows: scheduleRows(right.db),
    },
  ]);
  expect(right.store.driver.db).toBe(handle);
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
  for (const replica of [left, right]) {
    expect(replica.db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(replica.db.pragma("foreign_key_check")).toEqual([]);
  }
});

it("并发改安排时系列和原日期保持同一原子身份，不拼出双方都没写过的实例", async () => {
  const left = await recurrenceReplica("a", undefined, ":memory:", {
      schedules: true,
      initialize: db => {
        seedLegacySchedules(db);
        expect(prepareSchedules(db).unresolved).toEqual([]);
      },
    }),
    right = await recurrenceReplica("z", left.store.checkpoint(), ":memory:", { schedules: true });
  const ref = owner(left);
  left.store.write(db => {
    db.prepare(
      "INSERT INTO todo_recurrence_history(series_id,todo_item_id,todo_created_at,effective_date,rule_json,create_time,rule_create_time,rule_update_time)VALUES('new-series',?,?,'2026-03-01',?,1800,400,1800)"
    ).run(ref.todoId, ref.createdAt, JSON.stringify({ ...initialRule, startDate: "2026-03-01" }));
    db.prepare(
      "UPDATE todo_schedule_occurrence SET series_id='new-series',occurrence_date='2026-03-02'"
    ).run();
  });
  right.store.write(db =>
    db.prepare("UPDATE todo_schedule_occurrence SET occurrence_date='2026-01-03'").run()
  );
  await deliver(left, right, true);
  await deliver(right, left);
  const read = (db: Database.Database) =>
    db
      .prepare(
        "SELECT h.effective_date,s.occurrence_date FROM todo_schedule_occurrence s JOIN todo_recurrence_history h ON h.series_id=s.series_id"
      )
      .get();
  expect(read(left.db)).toEqual(read(right.db));
  expect([
    { effective_date: "2026-01-01", occurrence_date: "2026-01-03" },
    { effective_date: "2026-03-01", occurrence_date: "2026-03-02" },
  ]).toContainEqual(read(right.db));
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
});
