// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import RECORD_SQL from "@tau/db-schema/schema/main/58_calendar_event_records.sql?raw";
import { canonicalJson } from "@tau/db-schema/replication";
import { ensureMainSchema } from "../../main/modules/main-schema";
import CalendarEventTable from "../../main/modules/tables/calendar-event";
import TodoCalendarSyncTable from "../../main/modules/tables/todo-calendar-sync";
import PomodoroSessionTable from "../../main/modules/tables/pomodoro-session";
import { onOperationRecorded } from "../../main/modules/operation-events";
import {
  calendarRecordReplica,
  closeCalendarRecordReplicas,
  manualEvent,
  marker,
  exchangeCalendarRecords,
} from "./calendar-records-fixture";

afterEach(closeCalendarRecordReplicas);
it("待办标记的创建更新删除与孤立清理不产生用户活动，手动安排仍记录活动", async () => {
  const replica = await calendarRecordReplica("a");
  replica.db.exec(
    "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(1,999,'calendar_event','old-marker')"
  );
  const before = replica.db.prepare("SELECT * FROM operation ORDER BY id").all(),
    recorded: unknown[] = [],
    unsubscribe = onOperationRecorded(event => recorded.push(event));
  try {
    const todo = replica.db.prepare("SELECT id FROM todo_item").pluck().get() as number;
    marker(replica);
    replica.db.exec("UPDATE todo_item SET title='record-task changed marker'");
    marker(replica);
    TodoCalendarSyncTable.removeTodoItem(replica.db, { todoItemId: todo });
    marker(replica);
    replica.db.exec("DELETE FROM todo_calendar_mapping");
    TodoCalendarSyncTable.cleanupOrphanedEvents(replica.db);
    expect(replica.db.prepare("SELECT count(*) FROM calendar_event").pluck().get()).toBe(0);
    expect(replica.db.prepare("SELECT * FROM operation ORDER BY id").all()).toEqual(before);
    expect(recorded).toEqual([]);
    const event = manualEvent(replica);
    expect(
      replica.db
        .prepare(
          "SELECT operation_id,operation_action FROM operation WHERE operation_content_type='calendar_event' AND operation_action='insert'"
        )
        .all()
    ).toEqual([{ operation_id: event.id, operation_action: "insert" }]);
    await vi.waitFor(() =>
      expect(recorded).toEqual([
        expect.objectContaining({
          entityId: event.id,
          contentType: "calendar_event",
          action: "insert",
        }),
      ])
    );
  } finally {
    unsubscribe();
  }
});

it("孤立清理只移除已证明的待办缓存，旧来源和用户日程保留，失败整笔回滚", async () => {
  const replica = await calendarRecordReplica("a"),
    id = marker(replica);
  replica.db.exec("DELETE FROM todo_calendar_mapping");
  const calendar = TodoCalendarSyncTable.getTodoCalendars(replica.db).deadline;
  replica.db
    .prepare(
      "INSERT INTO calendar_event(calendar_id,title,start_date,detail_content_id,create_time,update_time)VALUES(?,'unproven',0,0,1,1),(?,'user history',0,0,1,1)"
    )
    .run(calendar, calendar);
  replica.db.exec(
    "UPDATE calendar_event_origins SET kind='legacy' WHERE calendar_event_id=(SELECT id FROM calendar_event WHERE title='unproven')"
  );
  const before = replica.db.prepare("SELECT * FROM calendar_event ORDER BY id").all(),
    operations = replica.db.prepare("SELECT * FROM operation ORDER BY id").all();
  replica.store.driver.db.exec(
    "CREATE TRIGGER reject_marker_cleanup BEFORE DELETE ON calendar_event WHEN OLD.id=" +
      String(id) +
      " BEGIN SELECT RAISE(ABORT,'cleanup-failure'); END"
  );
  expect(() => TodoCalendarSyncTable.cleanupOrphanedEvents(replica.db)).toThrow("cleanup-failure");
  expect(replica.db.prepare("SELECT * FROM calendar_event ORDER BY id").all()).toEqual(before);
  replica.store.driver.db.exec("DROP TRIGGER reject_marker_cleanup");
  expect(TodoCalendarSyncTable.cleanupOrphanedEvents(replica.db)).toBe(1);
  expect(replica.db.prepare("SELECT title FROM calendar_event ORDER BY id").pluck().all()).toEqual([
    "unproven",
    "user history",
  ]);
  expect(replica.db.prepare("SELECT * FROM operation ORDER BY id").all()).toEqual(operations);
});

it("用户日程沿规范记录增量更新，自动标记在两端各自生成而不产生新的日程事件", async () => {
  const left = await calendarRecordReplica("a"),
    created = manualEvent(left),
    right = await calendarRecordReplica("z", left.store.checkpoint(), ":memory:", {
      initialize: db => {
        db.prepare("INSERT INTO sqlite_sequence(name,seq)VALUES('calendar_event',?)").run(5000);
      },
    });
  await exchangeCalendarRecords(left, right);
  const rightManual = right.db
    .prepare("SELECT id,title FROM calendar_event WHERE title='manual'")
    .get() as { id: number; title: string };
  expect(rightManual.id).not.toBe(created.id);
  for (const replica of [left, right]) {
    const frames = replica.store.frames();
    const id = marker(replica);
    expect(id).not.toBeNull();
    expect(replica.db.prepare("SELECT count(*) FROM calendar_event_records").pluck().get()).toBe(1);
    expect(
      replica.db
        .prepare("SELECT kind FROM calendar_event_origins WHERE calendar_event_id=?")
        .pluck()
        .get(id)
    ).toBe("todo");
    expect(replica.store.frames()).toEqual(frames);
  }
  left.store.write(db =>
    db.prepare("UPDATE todo_item SET title='record-task changed',update_time=22").run()
  );
  left.db.prepare("UPDATE calendar_event SET location='市图书馆' WHERE id=?").run(created.id);
  await exchangeCalendarRecords(left, right);
  expect(
    right.db.prepare("SELECT location FROM calendar_event WHERE id=?").pluck().get(rightManual.id)
  ).toBe("市图书馆");
  expect(
    right.db
      .prepare("SELECT location FROM calendar_event_records WHERE id=?")
      .pluck()
      .get(rightManual.id)
  ).toBe("市图书馆");
  const frames = right.store.frames();
  marker(right);
  expect(right.store.frames()).toEqual(frames);
  expect(
    right.db
      .prepare(
        "SELECT e.title FROM calendar_event e JOIN todo_calendar_mapping m ON m.calendar_event_id=e.id"
      )
      .pluck()
      .all()
  ).toEqual(["record-task changed"]);
  CalendarEventTable.deleteEvent(left.db, created.id);
  await exchangeCalendarRecords(left, right);
  expect(right.db.prepare("SELECT title FROM calendar_event").pluck().all()).toEqual([
    "record-task changed",
  ]);
  expect(right.db.prepare("SELECT * FROM calendar_event_records").all()).toEqual([]);
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
});
it("自动映射丢失后缓存不会被更新晋升为用户事实，清理和重新生成仍没有规范事件", async () => {
  const replica = await calendarRecordReplica("a"),
    id = marker(replica);
  const frames = replica.store.frames();
  replica.store.write(db => db.prepare("DELETE FROM todo_calendar_mapping").run());
  replica.store.write(db =>
    db.prepare("UPDATE calendar_event SET title='orphan cache' WHERE id=?").run(id)
  );
  expect(replica.db.prepare("SELECT * FROM calendar_event_records").all()).toEqual([]);
  expect(
    replica.db
      .prepare("SELECT kind FROM calendar_event_origins WHERE calendar_event_id=?")
      .pluck()
      .get(id)
  ).toBe("todo");
  replica.store.write(() => TodoCalendarSyncTable.cleanupOrphanedEvents(replica.db));
  marker(replica);
  expect(replica.db.prepare("SELECT count(*) FROM calendar_event").pluck().get()).toBe(1);
  expect(replica.store.frames()).toEqual(frames);
});
it("跨天番茄钟的历史日程与来源一起增量接收，预设改名和重复生成不改写历史", async () => {
  const start = new Date(2026, 1, 1, 23, 30).getTime(),
    end = new Date(2026, 1, 2, 0, 30).getTime();
  const replica = await calendarRecordReplica("a", undefined, ":memory:", {
    initialize: db => {
      db.exec(
        "INSERT INTO calendar(title,color,group_id,system_key,create_time,update_time)SELECT 'record-pomo','red',id,'pomodoro:calendar',1,1 FROM calendar_group WHERE system_key='calendar:system';INSERT INTO pomodoro_presets(id,name,mode,duration_min,create_time,update_time)VALUES(1,'focus','countup',25,1,1)"
      );
      db.prepare(
        "INSERT INTO pomodoro_sessions(id,preset_id,start_time,end_time,focus_ms,status,create_time,update_time)VALUES(1,1,?,?,?,'completed',1,1)"
      ).run(start, end, end - start);
    },
  });
  const target = await calendarRecordReplica("z", replica.store.checkpoint());
  const events = PomodoroSessionTable.writeCalendarEvents(replica.db, 1);
  expect(events).toHaveLength(2);
  expect(
    replica.db
      .prepare("SELECT kind FROM calendar_event_origins ORDER BY calendar_event_id")
      .pluck()
      .all()
  ).toEqual(["pomodoro", "pomodoro"]);
  await exchangeCalendarRecords(replica, target);
  expect(
    target.db.prepare("SELECT title FROM calendar_event_records ORDER BY start_date").pluck().all()
  ).toEqual(["🍅 focus", "🍅 focus"]);
  expect(
    target.db
      .prepare("SELECT kind FROM calendar_event_origins ORDER BY calendar_event_id")
      .pluck()
      .all()
  ).toEqual(["pomodoro", "pomodoro"]);
  expect(
    target.db
      .prepare(
        "SELECT count(*) FROM pomodoro_calendar_mapping m JOIN pomodoro_sessions s ON s.id=m.pomodoro_session_id JOIN calendar_event_records e ON e.id=m.calendar_event_id WHERE s.end_time=?"
      )
      .pluck()
      .get(end)
  ).toBe(2);
  replica.db.prepare("UPDATE pomodoro_presets SET name='renamed' WHERE id=1").run();
  const frames = replica.store.frames();
  expect(PomodoroSessionTable.writeCalendarEvents(replica.db, 1)).toEqual(events);
  expect(replica.store.frames()).toEqual(frames);
  await exchangeCalendarRecords(replica, target);
  expect(
    target.db.prepare("SELECT title FROM calendar_event ORDER BY start_date").pluck().all()
  ).toEqual(["🍅 focus", "🍅 focus"]);
});
it("已经发布的用户日程不能通过新增自动映射改成缓存", async () => {
  const replica = await calendarRecordReplica("a"),
    event = manualEvent(replica),
    frames = replica.store.frames();
  const todo = replica.db.prepare("SELECT id FROM todo_item").pluck().get();
  expect(() =>
    replica.store.write(db =>
      db
        .prepare(
          "INSERT INTO todo_calendar_mapping(todo_item_id,calendar_event_id,sync_type,recurrence_date,create_time)VALUES(?,?,'deadline',NULL,1)"
        )
        .run(todo, event.id)
    )
  ).toThrow("published manual calendar event");
  expect(replica.db.prepare("SELECT title FROM calendar_event_records").pluck().all()).toEqual([
    "manual",
  ]);
  expect(replica.db.prepare("SELECT * FROM todo_calendar_mapping").all()).toEqual([]);
  expect(replica.store.frames()).toEqual(frames);
});
it("自动标记创建中途失败时，临时规范行、来源回执、日程和操作一起回滚", async () => {
  const replica = await calendarRecordReplica("a"),
    before = replica.store.frames();
  replica.store.driver.db.exec(
    "CREATE TRIGGER fail_marker BEFORE INSERT ON todo_calendar_mapping BEGIN SELECT RAISE(ABORT,'marker-create-failure'); END"
  );
  expect(() => marker(replica)).toThrow("marker-create-failure");
  for (const table of [
    "calendar_event",
    "calendar_event_records",
    "calendar_event_origins",
    "todo_calendar_mapping",
  ])
    expect(replica.db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
  expect(replica.store.frames()).toEqual(before);
  replica.store.driver.db.exec("DROP TRIGGER fail_marker");
  marker(replica);
  expect(replica.db.prepare("SELECT count(*) FROM calendar_event").pluck().get()).toBe(1);
});
it("同一本机标记不能同时被待办和番茄钟来源认领", async () => {
  const replica = await calendarRecordReplica("a"),
    event = marker(replica),
    before = replica.store.frames();
  expect(() =>
    replica.store.write(db =>
      db
        .prepare(
          "INSERT INTO pomodoro_calendar_mapping(pomodoro_session_id,calendar_event_id,create_time)VALUES(1,?,1)"
        )
        .run(event)
    )
  ).toThrow("cannot become a marker");
  expect(
    replica.db
      .prepare("SELECT kind FROM calendar_event_origins WHERE calendar_event_id=?")
      .pluck()
      .get(event)
  ).toBe("todo");
  expect(replica.db.prepare("SELECT * FROM pomodoro_calendar_mapping").all()).toEqual([]);
  expect(replica.store.frames()).toEqual(before);
});
it("接收规范更新和读取投影在原事务一起回滚，重试只通知完整结果且保持连接", async () => {
  const left = await calendarRecordReplica("a"),
    event = manualEvent(left),
    fault = { fail: false },
    right = await calendarRecordReplica("z", left.store.checkpoint(), ":memory:", { fault });
  const handle = right.store.driver.db,
    notices: unknown[] = [];
  await exchangeCalendarRecords(left, right);
  right.store.onCommitted(change =>
    notices.push({
      origin: change.origin,
      rows: right.db.prepare("SELECT title,start_date FROM calendar_event").all(),
    })
  );
  left.store.write(db =>
    db.prepare("UPDATE calendar_event SET title='edited',update_time=30 WHERE id=?").run(event.id)
  );
  for (const frame of left.store.frames()) await right.store.receive(frame);
  fault.fail = true;
  expect(() => right.store.reconcile()).toThrow("after-calendar-projection");
  expect(right.db.prepare("SELECT title FROM calendar_event_records").pluck().get()).toBe("manual");
  expect(right.db.prepare("SELECT title FROM calendar_event").pluck().get()).toBe("manual");
  expect(notices).toEqual([]);
  fault.fail = false;
  right.store.reconcile();
  expect(notices).toEqual([
    {
      origin: "remote",
      rows: right.db.prepare("SELECT title,start_date FROM calendar_event").all(),
    },
  ]);
  expect(right.db.prepare("SELECT title FROM calendar_event").pluck().get()).toBe("edited");
  expect(right.store.driver.db).toBe(handle);
});
it("读取缓存缺失可从规范事实恢复，但规范事实缺失不会从缓存重新播种", async () => {
  const replica = await calendarRecordReplica("a"),
    event = manualEvent(replica),
    facts = canonicalJson(replica.store.logicalRows()),
    frames = replica.store.frames();
  replica.store.driver.db.transaction(() => {
    replica.store.driver.db.exec("UPDATE replica_install_context SET active=1 WHERE id='main'");
    replica.store.driver.db.prepare("DELETE FROM calendar_event WHERE id=?").run(event.id);
    replica.store.driver.db.exec("UPDATE replica_install_context SET active=0 WHERE id='main'");
  })();
  replica.store.refreshProjections();
  expect(replica.db.prepare("SELECT title FROM calendar_event").pluck().get()).toBe("manual");
  expect(canonicalJson(replica.store.logicalRows())).toBe(facts);
  expect(replica.store.frames()).toEqual(frames);
  replica.store.driver.db.prepare("DELETE FROM calendar_event_records WHERE id=?").run(event.id);
  expect(() => ensureMainSchema(replica.store.driver.db)).toThrow("规范记录缺失");
  expect(replica.db.prepare("SELECT title FROM calendar_event").pluck().get()).toBe("manual");
});
it("远端删除读取行不重放来源提醒清理，未被该来源观察的本机材料仍保留", async () => {
  const left = await calendarRecordReplica("a"),
    created = manualEvent(left),
    right = await calendarRecordReplica("z", left.store.checkpoint());
  await exchangeCalendarRecords(left, right);
  const event = right.db.prepare("SELECT id FROM calendar_event_records").pluck().get();
  right.store.driver.db
    .prepare("INSERT INTO item_reminder(owner_type,owner_id,offset_ms)VALUES('event',?,1234)")
    .run(event);
  CalendarEventTable.deleteEvent(left.db, created.id);
  await exchangeCalendarRecords(left, right);
  expect(right.db.prepare("SELECT * FROM calendar_event").all()).toEqual([]);
  expect(right.db.prepare("SELECT owner_type,owner_id,offset_ms FROM item_reminder").all()).toEqual(
    [{ owner_type: "event", owner_id: event, offset_ms: 1234 }]
  );
  expect(
    right.db.prepare("SELECT active FROM replica_install_context WHERE id='main'").pluck().get()
  ).toBe(0);
});
it("旧有映射只标为待证明来源，未准备时拒绝以规范日程配置启用", async () => {
  await expect(
    calendarRecordReplica("a", undefined, ":memory:", {
      initialize: db => {
        const event = db
          .prepare(
            "INSERT INTO calendar_event(calendar_id,title,start_date,create_time,update_time)VALUES(1,'old',0,1,1)"
          )
          .run().lastInsertRowid;
        db.prepare("UPDATE calendar_event_origins SET kind='legacy' WHERE calendar_event_id=?").run(
          event
        );
      },
    })
  ).rejects.toThrow("旧日程来源尚未证明");
});

it("旧库的规范副本升级保留全部存储值及坏 UTF8，失败回滚且重复开库不重写", () => {
  const db = new Database(":memory:");
  try {
    if (!MAIN_SQL.includes(RECORD_SQL.trim())) throw new Error("旧库升级夹具未移除新分片");
    db.exec(MAIN_SQL.replace(RECORD_SQL.trim(), ""));
    db.exec(
      "INSERT INTO calendar_event(id,calendar_id,title,start_date,create_time,update_time)VALUES(10,40,CAST(x'61FF0062' AS TEXT),123,9223372036854775800,777),(11,40,'legacy',456,2,3);INSERT INTO todo_calendar_mapping(todo_item_id,calendar_event_id,sync_type,recurrence_date,create_time)VALUES(27,11,'recurring',456,5);INSERT INTO calendar_group(id,name,is_system,create_time,update_time)VALUES(30,'system',1,1,1);INSERT INTO calendar(id,title,color,group_id,create_time,update_time)VALUES(41,'orphan markers','red',30,1,1);INSERT INTO calendar_event(id,calendar_id,title,start_date,create_time,update_time)VALUES(12,41,'old unlinked marker',0,1,1)"
    );
    const columns = (
      db.prepare("PRAGMA table_info(calendar_event)").all() as { name: string }[]
    ).map(column => column.name);
    const projection = columns
      .flatMap((column, index) => [
        `typeof("${column}") AS t${index}`,
        `hex(CAST("${column}" AS BLOB)) AS b${index}`,
      ])
      .join(",");
    const original = db.prepare(`SELECT ${projection} FROM calendar_event ORDER BY id`).all();
    db.exec(
      "CREATE TRIGGER fail_calendar_schema BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'calendar-records-upgrade-failure'); END"
    );
    expect(() => ensureMainSchema(db)).toThrow("calendar-records-upgrade-failure");
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name IN('calendar_event_records','calendar_event_origins')"
        )
        .all()
    ).toEqual([]);
    expect(db.prepare(`SELECT ${projection} FROM calendar_event ORDER BY id`).all()).toEqual(
      original
    );
    db.exec("DROP TRIGGER fail_calendar_schema");
    ensureMainSchema(db);
    expect(
      db.prepare(`SELECT ${projection} FROM calendar_event_records ORDER BY id`).all()
    ).toEqual(original);
    expect(
      db.prepare("SELECT * FROM calendar_event_origins ORDER BY calendar_event_id").all()
    ).toEqual([
      { calendar_event_id: 10, kind: "manual" },
      { calendar_event_id: 11, kind: "legacy" },
      { calendar_event_id: 12, kind: "legacy" },
    ]);
    const changes = db.prepare("SELECT total_changes()").pluck().get();
    ensureMainSchema(db);
    expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
    db.exec("DROP TABLE calendar_event_records");
    expect(() => ensureMainSchema(db)).toThrow("日程规范存储缺失");
    expect(
      db.prepare("SELECT name FROM sqlite_schema WHERE name='calendar_event_records'").all()
    ).toEqual([]);
    expect(db.prepare(`SELECT ${projection} FROM calendar_event ORDER BY id`).all()).toEqual(
      original
    );
  } finally {
    db.close();
  }
});
