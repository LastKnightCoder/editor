// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { prepareLegacyPomodoroCalendars } from "../../main/modules/database-replication/prepare-pomodoro-calendars";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import PomodoroSessionTable from "../../main/modules/tables/pomodoro-session";
import { calendarRecordReplica, closeCalendarRecordReplicas } from "./calendar-records-fixture";

const databases: Database.Database[] = [];
afterEach(() => {
  closeCalendarRecordReplicas();
  for (const db of databases.splice(0)) if (db.open) db.close();
});
function database() {
  const db = new Database(":memory:");
  databases.push(db);
  ensureMainSchema(db);
  db.exec(
    "INSERT INTO calendar_group(id,name,create_time,update_time)VALUES(1,'system',1,1);INSERT INTO calendar(id,title,color,group_id,create_time,update_time)VALUES(1,'pomo','red',1,1,1);INSERT INTO pomodoro_presets(id,name,mode,create_time,update_time)VALUES(1,'current name','countup',1,1)"
  );
  return db;
}
function legacy(db: Database.Database, id: number) {
  db.prepare(
    "INSERT INTO pomodoro_sessions(id,preset_id,start_time,end_time,status,create_time,update_time)VALUES(?,1,1000,2000,'completed',10,20)"
  ).run(id);
  db.transaction(() => {
    db.prepare(
      "INSERT INTO calendar_event(id,calendar_id,title,start_date,all_day,create_time,update_time)VALUES(?,1,?,1000,0,30,40)"
    ).run(id, `historical-${id}`);
    db.prepare(
      "INSERT INTO pomodoro_calendar_mapping(id,pomodoro_session_id,calendar_event_id,create_time)VALUES(?,?,?,50)"
    ).run(id, id, id);
    db.prepare("UPDATE calendar_event_origins SET kind='legacy' WHERE calendar_event_id=?").run(id);
  })();
}
const prepare = (db: Database.Database, after?: bigint, limit = 16) =>
  prepareLegacyPomodoroCalendars(db, { source: "pomo-source", after, limit });
const material = (db: Database.Database) =>
  [
    "calendar_event",
    "calendar_event_records",
    "calendar_event_origins",
    "pomodoro_calendar_mapping",
    "pomodoro_sessions",
    "recovery_records",
    "recovery_record_parts",
  ].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all());

it("已有会话和未确认事件的 v1 存储不能通过缓存补写绕过日志迁移", async () => {
  const replica = await calendarRecordReplica("a");
  replica.db.prepare("UPDATE todo_item SET title='unconfirmed change'").run();
  replica.store.driver.db
    .prepare("UPDATE schema_meta SET value='1' WHERE key='calendar_records_storage'")
    .run();
  const before = replica.store.frames();
  const changes = replica.store.driver.db.prepare("SELECT total_changes()").pluck().get();
  expect(() => ensureMainSchema(replica.store.driver.db)).toThrow("显式日志迁移");
  expect(replica.store.frames()).toEqual(before);
  expect(replica.store.driver.db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});

it("初次证明保留原标题和全部日程值，原始来源材料可校验，重复运行不写入", () => {
  const db = database();
  legacy(db, 1);
  const before = db.prepare("SELECT * FROM calendar_event").all();
  const result = prepare(db);
  expect(result.unresolved).toEqual([]);
  expect(result.prepared).toEqual([1n]);
  expect(db.prepare("SELECT * FROM calendar_event_records").all()).toEqual(before);
  expect(db.prepare("SELECT * FROM calendar_event").all()).toEqual(before);
  expect(db.prepare("SELECT kind FROM calendar_event_origins").pluck().get()).toBe("pomodoro");
  const recovery = new RecoveryRowStore(db, "pomo-source", new Set());
  const originals = result.recovered.map(id => {
    recovery.verify(id);
    return recovery.read(id);
  });
  expect(new Set(originals.map(record => record.header.table))).toEqual(
    new Set(["calendar_event", "calendar_event_origins", "pomodoro_calendar_mapping"])
  );
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  expect(prepare(db).prepared).toEqual([]);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});
it("同一会话任何历史日程来源有冲突时保留整组，独立会话继续准备", () => {
  const db = database();
  legacy(db, 1);
  legacy(db, 2);
  db.prepare(
    "INSERT INTO todo_calendar_mapping(todo_item_id,calendar_event_id,sync_type,create_time)VALUES(999,1,'deadline',1)"
  ).run();
  const before = db.prepare("SELECT * FROM calendar_event ORDER BY id").all();
  const result = prepare(db);
  expect(result.prepared).toEqual([2n]);
  expect(result.unresolved.map(issue => issue.session)).toEqual([1n]);
  expect(
    db.prepare("SELECT kind FROM calendar_event_origins WHERE calendar_event_id=1").pluck().get()
  ).toBe("legacy");
  expect(db.prepare("SELECT * FROM calendar_event ORDER BY id").all()).toEqual(before);
  db.prepare("DELETE FROM todo_calendar_mapping").run();
  expect(prepare(db).prepared).toEqual([1n]);
});
it("保全后的来源回执更新失败时整笔回滚，重新打开可原处重试", () => {
  const db = database();
  legacy(db, 1);
  db.exec(
    "CREATE TRIGGER fail_pomo_origin BEFORE UPDATE OF kind ON calendar_event_origins WHEN NEW.kind='pomodoro' BEGIN SELECT RAISE(ABORT,'after-originals');END"
  );
  const before = material(db);
  expect(() => prepare(db)).toThrow("after-originals");
  expect(material(db)).toEqual(before);
  db.exec("DROP TRIGGER fail_pomo_origin");
  expect(prepare(db).unresolved).toEqual([]);
});
it("v1 番茄钟缓存通过显式升级保留为待证明快照，失败后原结构和材料一起保留", () => {
  const db = database();
  legacy(db, 1);
  db.exec(
    "UPDATE calendar_event_origins SET kind='pomodoro';DELETE FROM calendar_event_records;UPDATE schema_meta SET value='1' WHERE key='calendar_records_storage';CREATE TRIGGER fail_pomo_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'upgrade-pomo-failure');END"
  );
  const original = db.prepare("SELECT * FROM calendar_event").all();
  expect(() => ensureMainSchema(db)).toThrow("upgrade-pomo-failure");
  expect(
    db.prepare("SELECT value FROM schema_meta WHERE key='calendar_records_storage'").pluck().get()
  ).toBe("1");
  expect(db.prepare("SELECT * FROM calendar_event_records").all()).toEqual([]);
  db.exec("DROP TRIGGER fail_pomo_upgrade");
  ensureMainSchema(db);
  expect(db.prepare("SELECT * FROM calendar_event_records").all()).toEqual(original);
  expect(db.prepare("SELECT kind FROM calendar_event_origins").pluck().get()).toBe("legacy");
  expect(prepare(db).unresolved).toEqual([]);
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  ensureMainSchema(db);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
  db.exec("DELETE FROM calendar_event_records");
  expect(() => ensureMainSchema(db)).toThrow("规范记录缺失");
});
it("跨天历史映射写入失败时日程、规范记录、来源和发件一起回滚", async () => {
  const start = new Date(2026, 1, 1, 23, 30).getTime(),
    end = new Date(2026, 1, 2, 0, 30).getTime();
  const replica = await calendarRecordReplica("a", undefined, ":memory:", {
    initialize(db) {
      db.exec(
        "INSERT INTO calendar(title,color,group_id,system_key,create_time,update_time)SELECT 'pomo','red',id,'pomodoro:calendar',1,1 FROM calendar_group WHERE system_key='calendar:system';INSERT INTO pomodoro_presets(id,name,mode,create_time,update_time)VALUES(1,'focus','countup',1,1)"
      );
      db.prepare(
        "INSERT INTO pomodoro_sessions(id,preset_id,start_time,end_time,status,create_time,update_time)VALUES(1,1,?,?,'completed',1,1)"
      ).run(start, end);
    },
  });
  const before = material(replica.store.driver.db),
    frames = replica.store.frames();
  replica.store.driver.db.exec(
    "CREATE TRIGGER fail_pomo_mapping BEFORE INSERT ON pomodoro_calendar_mapping WHEN EXISTS(SELECT 1 FROM pomodoro_calendar_mapping) BEGIN SELECT RAISE(ABORT,'second-mapping');END"
  );
  expect(() => PomodoroSessionTable.writeCalendarEvents(replica.db, 1)).toThrow("second-mapping");
  expect(material(replica.store.driver.db)).toEqual(before);
  expect(replica.store.frames()).toEqual(frames);
  replica.store.driver.db.exec("DROP TRIGGER fail_pomo_mapping");
  expect(PomodoroSessionTable.writeCalendarEvents(replica.db, 1)).toHaveLength(2);
  const saved = material(replica.store.driver.db),
    published = replica.store.frames();
  replica.store.driver.db.exec(
    "CREATE TRIGGER fail_pomo_delete BEFORE DELETE ON calendar_event WHEN (SELECT count(*) FROM calendar_event)=1 BEGIN SELECT RAISE(ABORT,'last-history-delete');END"
  );
  expect(() => PomodoroSessionTable.deleteSession(replica.db, 1)).toThrow("last-history-delete");
  expect(material(replica.store.driver.db)).toEqual(saved);
  expect(replica.store.frames()).toEqual(published);
  replica.store.driver.db.exec("DROP TRIGGER fail_pomo_delete");
  expect(PomodoroSessionTable.deleteSession(replica.db, 1)).toBe(1);
  for (const table of [
    "calendar_event",
    "calendar_event_records",
    "calendar_event_origins",
    "pomodoro_calendar_mapping",
    "pomodoro_sessions",
  ])
    expect(replica.db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
});
