// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { ensureMainSchema } from "../../main/modules/main-schema";
import PomodoroSessionTable from "../../main/modules/tables/pomodoro-session";
import CalendarEventTable from "../../main/modules/tables/calendar-event";
import {
  canonicalJson,
  decodeReplicaEvent,
  readReplicaPublicationFrame,
} from "@tau/db-schema/replication";
import { referenceKey, type ReplicaEvent } from "@tau/db-schema/replication";
import {
  calendarRecordReplica,
  closeCalendarRecordReplicas,
  exchangeCalendarRecords,
} from "./calendar-records-fixture";

afterEach(closeCalendarRecordReplicas);
const minute = 60000;
const durationCases: Array<{
  name: string;
  zone: string;
  start: string;
  focusMinutes: number;
  pauses: Array<{ startMinutes: number; endMinutes: number }>;
  endMinutes: number;
  pauseMinutes: number;
  segments: Array<{ day: string; endDate: boolean; from: number; to: number }>;
}> = JSON.parse(
  readFileSync(resolve("../../packages/db-schema/fixtures/pomodoro-duration-v1.json"), "utf8")
);
it.each(durationCases)(
  "桌面时长契约：$name",
  ({ zone, start, focusMinutes, pauses, endMinutes, pauseMinutes, segments }) => {
    const previousZone = process.env.TZ;
    process.env.TZ = zone;
    const db = new Database(":memory:");
    try {
      ensureMainSchema(db);
      db.exec(
        "INSERT INTO calendar_group(id,name,is_system,system_key,create_time,update_time)VALUES(99,'system',1,'calendar:system',1,1);INSERT INTO calendar(id,title,color,group_id,system_key,create_time,update_time)VALUES(99,'pomo','red',99,'pomodoro:calendar',1,1)"
      );
      const at = Date.parse(start);
      db.prepare(
        "INSERT INTO pomodoro_sessions(id,preset_id,start_time,end_time,status,pauses,create_time,update_time)VALUES(1,1,?,?,'completed',?,1,1)"
      ).run(
        at,
        at + 60 * minute,
        JSON.stringify(
          pauses.map(pause => ({
            start: at + pause.startMinutes * minute,
            end: at + pause.endMinutes * minute,
          }))
        )
      );
      const result = PomodoroSessionTable.updateSession(db, {
        sessionId: 1,
        focusMs: focusMinutes * minute,
      });
      expect(result).toMatchObject({
        endTime: at + endMinutes * minute,
        focusMs: focusMinutes * minute,
        pauseTotalMs: pauseMinutes * minute,
      });
      expect(
        db
          .prepare(
            "SELECT start_date,end_date,start_time,end_time FROM calendar_event ORDER BY start_date"
          )
          .all()
      ).toEqual(
        segments.map(span => ({
          start_date: Date.parse(span.day),
          end_date: span.endDate ? Date.parse(span.day) : null,
          start_time: span.from,
          end_time: span.to,
        }))
      );
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.close();
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    }
  }
);
async function source() {
  const start = new Date(2026, 1, 1, 23, 30).getTime();
  const replica = await calendarRecordReplica("a", undefined, ":memory:", {
    initialize(db) {
      db.exec(
        "INSERT INTO calendar(title,color,group_id,system_key,create_time,update_time)SELECT 'pomo','red',id,'pomodoro:calendar',1,1 FROM calendar_group WHERE system_key='calendar:system';INSERT INTO pomodoro_presets(id,name,mode,create_time,update_time)VALUES(1,'original preset','countup',1,1);INSERT INTO contents(id,content,ref_count,create_time,update_time)VALUES(500,'first note',1,1,1),(501,'second note',1,1,1)"
      );
      db.prepare(
        "INSERT INTO pomodoro_sessions(id,preset_id,start_time,end_time,focus_ms,status,create_time,update_time)VALUES(1,1,?,?,?,'completed',1,1)"
      ).run(start, start + 60 * minute, 60 * minute);
    },
  });
  const ids = PomodoroSessionTable.writeCalendarEvents(replica.db, 1);
  replica.db.transaction(() => {
    for (const [index, id] of ids.entries())
      replica.db
        .prepare("UPDATE calendar_event SET title=?,detail_content_id=? WHERE id=?")
        .run(`historical-${index}`, 500 + index, id);
  })();
  return { replica, ids, start };
}
it("专注备注分页包含撤下的历史，只返回当前会话且读取不物化日历", async () => {
  const { replica, ids } = await source();
  PomodoroSessionTable.updateSession(replica.db, { sessionId: 1, focusMs: 5 * minute });
  const before = replica.db.prepare("SELECT * FROM calendar_event").all();
  const frames = replica.store.frames();
  const first = PomodoroSessionTable.listNotes(replica.db, { sessionId: 1, limit: 1 });
  const second = PomodoroSessionTable.listNotes(replica.db, {
    sessionId: 1,
    after: first.nextAfter ?? 0,
    limit: 1,
  });
  expect(
    first.items.map(row => ({ id: row.eventId, content: row.contentId, hidden: row.hidden }))
  ).toEqual([{ id: ids[0], content: 500, hidden: false }]);
  expect(
    second.items.map(row => ({ id: row.eventId, content: row.contentId, hidden: row.hidden }))
  ).toEqual([{ id: ids[1], content: 501, hidden: true }]);
  expect(second.nextAfter).toBeNull();
  expect(replica.db.prepare("SELECT * FROM calendar_event").all()).toEqual(before);
  expect(replica.store.frames()).toEqual(frames);
  replica.db
    .prepare(
      "INSERT INTO pomodoro_sessions(id,preset_id,start_time,end_time,status,create_time,update_time)VALUES(2,1,0,1,'completed',1,1)"
    )
    .run();
  expect(PomodoroSessionTable.listNotes(replica.db, { sessionId: 2 }).items).toEqual([]);
  expect(() => PomodoroSessionTable.listNotes(replica.db, { sessionId: 999 })).toThrow();
  for (const limit of [0, 101, 0.5])
    expect(() => PomodoroSessionTable.listNotes(replica.db, { sessionId: 1, limit })).toThrow();
});
it("缩短跨天专注只撤下多余显示，历史身份、两份备注和已有链接保留，延长后原编号恢复", async () => {
  const { replica, ids, start } = await source(),
    target = await calendarRecordReplica("z", replica.store.checkpoint(), ":memory:", {
      initialize(db) {
        db.exec(
          "INSERT INTO sqlite_sequence(name,seq)VALUES('calendar_event',50000);INSERT INTO sqlite_sequence(name,seq)VALUES('pomodoro_sessions',60000)"
        );
      },
    });
  await exchangeCalendarRecords(replica, target);
  const history = replica.db.prepare("SELECT * FROM calendar_event_records ORDER BY id").all(),
    notes = replica.db.prepare("SELECT id,content,ref_count FROM contents ORDER BY id").all();
  replica.db.prepare("UPDATE pomodoro_presets SET name='renamed preset' WHERE id=1").run();
  PomodoroSessionTable.updateSession(replica.db, { sessionId: 1, focusMs: 15 * minute });
  expect(replica.db.prepare("SELECT * FROM calendar_event_records ORDER BY id").all()).toEqual(
    history
  );
  expect(replica.db.prepare("SELECT id,content,ref_count FROM contents ORDER BY id").all()).toEqual(
    notes
  );
  expect(replica.db.prepare("SELECT id,end_time FROM calendar_event").all()).toEqual([
    { id: ids[0], end_time: 23 * 60 + 45 },
  ]);
  expect(PomodoroSessionTable.getById(replica.db, 1)?.endTime).toBe(start + 15 * minute);
  expect(CalendarEventTable.getEventById(replica.db, ids[1]).detailContentId).toBe(501);
  expect(PomodoroSessionTable.writeCalendarEvents(replica.db, 1)).toEqual([ids[0]]);
  await exchangeCalendarRecords(replica, target);
  expect(target.db.prepare("SELECT title,end_time FROM calendar_event").all()).toEqual([
    { title: "historical-0", end_time: 23 * 60 + 45 },
  ]);
  expect(target.db.prepare("SELECT count(*) FROM calendar_event_records").pluck().get()).toBe(2);
  const targetId = target.db
    .prepare("SELECT id FROM calendar_event WHERE title='historical-0'")
    .pluck()
    .get();
  target.db
    .prepare("UPDATE calendar_event SET title='concurrent title',color='blue' WHERE id=?")
    .run(targetId);
  PomodoroSessionTable.updateSession(replica.db, { sessionId: 1, focusMs: 75 * minute });
  await exchangeCalendarRecords(target, replica);
  await exchangeCalendarRecords(replica, target);
  expect(canonicalJson(replica.store.logicalRows())).toBe(
    canonicalJson(target.store.logicalRows())
  );
  expect(
    replica.db
      .prepare("SELECT id,title,color,end_time FROM calendar_event ORDER BY start_date")
      .all()
  ).toEqual([
    { id: ids[0], title: "concurrent title", color: "blue", end_time: 1439 },
    { id: ids[1], title: "historical-1", color: null, end_time: 45 },
  ]);
  expect(replica.db.prepare("SELECT id,content,ref_count FROM contents ORDER BY id").all()).toEqual(
    notes
  );
  PomodoroSessionTable.updateSession(replica.db, { sessionId: 1, focusMs: 10 * minute });
  expect(PomodoroSessionTable.deleteSession(replica.db, 1)).toBe(1);
  expect(replica.db.prepare("SELECT count(*) FROM calendar_event_records").pluck().get()).toBe(0);
});
it("延长与缩短并发时整份时间计划竞争，未被选中的新片段保留而不重复显示", async () => {
  const { replica } = await source(),
    right = await calendarRecordReplica("z", replica.store.checkpoint());
  await exchangeCalendarRecords(replica, right);
  const rightSession = right.db.prepare("SELECT id FROM pomodoro_sessions").pluck().get() as number;
  PomodoroSessionTable.updateSession(replica.db, { sessionId: 1, focusMs: 26 * 60 * minute });
  PomodoroSessionTable.updateSession(right.db, {
    sessionId: rightSession,
    focusMs: 27 * 60 * minute,
  });
  await exchangeCalendarRecords(replica, right);
  await exchangeCalendarRecords(right, replica);
  expect(canonicalJson(replica.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
  for (const peer of [replica, right]) {
    const session = peer.db
      .prepare("SELECT focus_ms,calendar_plan FROM pomodoro_sessions")
      .get() as { focus_ms: number; calendar_plan: string };
    expect(session.focus_ms).toBe(27 * 60 * minute);
    const plan = JSON.parse(session.calendar_plan);
    expect(peer.db.prepare("SELECT count(*) FROM calendar_event").pluck().get()).toBe(plan.length);
    expect(
      peer.db.prepare("SELECT count(*) FROM calendar_event_records").pluck().get()
    ).toBeGreaterThan(plan.length);
    expect(peer.db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(peer.db.pragma("foreign_key_check")).toEqual([]);
  }
});
it("修改计划的投影失败时会话、历史和备注一起回滚，重试仍复用原片段", async () => {
  const { replica, ids } = await source();
  const snapshot = () =>
    [
      "pomodoro_sessions",
      "pomodoro_calendar_mapping",
      "calendar_event",
      "calendar_event_records",
      "contents",
    ].map(table => replica.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all());
  const before = snapshot(),
    frames = replica.store.frames();
  replica.store.driver.db.exec(
    "CREATE TRIGGER fail_timeline BEFORE DELETE ON calendar_event WHEN OLD.id=" +
      ids[1] +
      " BEGIN SELECT RAISE(ABORT,'timeline-projection-failure');END"
  );
  expect(() =>
    PomodoroSessionTable.updateSession(replica.db, { sessionId: 1, focusMs: 10 * minute })
  ).toThrow("timeline-projection-failure");
  expect(snapshot()).toEqual(before);
  expect(replica.store.frames()).toEqual(frames);
  replica.store.driver.db.exec("DROP TRIGGER fail_timeline");
  PomodoroSessionTable.updateSession(replica.db, { sessionId: 1, focusMs: 10 * minute });
  expect(replica.db.prepare("SELECT id FROM calendar_event").pluck().all()).toEqual([ids[0]]);
});
it("时长落入暂停区间时保留完整暂停，异常输入不修改会话", async () => {
  const { replica, start } = await source();
  replica.db
    .prepare("UPDATE pomodoro_sessions SET pauses=? WHERE id=1")
    .run(JSON.stringify([{ start: start + 10 * minute, end: start + 20 * minute }]));
  expect(
    PomodoroSessionTable.updateSession(replica.db, { sessionId: 1, focusMs: 15 * minute })
  ).toMatchObject({
    endTime: start + 25 * minute,
    pauseTotalMs: 10 * minute,
    focusMs: 15 * minute,
  });
  const before = replica.db.prepare("SELECT * FROM pomodoro_sessions").all();
  for (const value of [-1, NaN, Infinity, 0.1, Number.MAX_SAFE_INTEGER])
    expect(() =>
      PomodoroSessionTable.updateSession(replica.db, { sessionId: 1, focusMs: value })
    ).toThrow();
  expect(replica.db.prepare("SELECT * FROM pomodoro_sessions").all()).toEqual(before);
});
it("旧会话升级只补空计划，失败时列和旧数据共同回滚", () => {
  const db = new Database(":memory:");
  try {
    const old = MAIN_SQL.replace(/,\s*calendar_plan TEXT\b/, "");
    expect(old).not.toBe(MAIN_SQL);
    db.exec(old);
    db.exec(
      "INSERT INTO pomodoro_sessions(id,preset_id,start_time,end_time,focus_ms,status,create_time,update_time)VALUES(1,1,100,500,400,'completed',10,20);CREATE TRIGGER fail_timeline_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'timeline-upgrade-failure');END"
    );
    const original = db.prepare("SELECT * FROM pomodoro_sessions").get();
    expect(() => ensureMainSchema(db)).toThrow("timeline-upgrade-failure");
    expect(
      (db.pragma("table_info(pomodoro_sessions)") as { name: string }[]).some(
        column => column.name === "calendar_plan"
      )
    ).toBe(false);
    expect(db.prepare("SELECT * FROM pomodoro_sessions").get()).toEqual(original);
    db.exec("DROP TRIGGER fail_timeline_upgrade");
    ensureMainSchema(db);
    expect(db.prepare("SELECT * FROM pomodoro_sessions").get()).toEqual({
      ...(original as object),
      calendar_plan: null,
    });
    const changes = db.prepare("SELECT total_changes()").pluck().get();
    ensureMainSchema(db);
    expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
  } finally {
    db.close();
  }
});
it("时间计划不能认领另一会话的日程，远端坏归属隔离后独立修改仍接收", async () => {
  const { replica } = await source();
  replica.db
    .prepare(
      "INSERT INTO pomodoro_sessions(id,preset_id,start_time,end_time,status,create_time,update_time)SELECT 2,preset_id,start_time,end_time,status,1,1 FROM pomodoro_sessions WHERE id=1"
    )
    .run();
  const target = await calendarRecordReplica("z", replica.store.checkpoint());
  await exchangeCalendarRecords(replica, target);
  PomodoroSessionTable.updateSession(replica.db, { sessionId: 1, focusMs: 10 * minute });
  const plan = replica.db
    .prepare("SELECT calendar_plan FROM pomodoro_sessions WHERE id=1")
    .pluck()
    .get();
  const before = replica.store.frames();
  expect(() =>
    replica.db.prepare("UPDATE pomodoro_sessions SET calendar_plan=? WHERE id=2").run(plan)
  ).toThrow("不属于当前拥有者");
  expect(replica.store.frames()).toEqual(before);
  const frame = replica.store.frames().at(-1);
  if (!frame) throw new Error("实际时间计划没有复制增量");
  const event =
    readReplicaPublicationFrame(frame, replica.store.profile, replica.store.limits)?.event ??
    decodeReplicaEvent(frame, replica.store.profile, replica.store.limits);
  const original = event.mutations.find(mutation => mutation.row.table === "pomodoro_sessions");
  if (!original || original.kind === "delete") throw new Error("实际时间计划没有事实变化");
  const session = replica.store
    .logicalRows()
    .find(
      row =>
        row.ref.table === "pomodoro_sessions" &&
        replica.db
          .prepare(
            "SELECT local_key FROM replica_identity WHERE table_name=? AND global_key=? AND birth=?"
          )
          .pluck()
          .get(row.ref.table, row.ref.key, row.ref.birth) ===
          JSON.stringify([{ kind: "integer", value: "2" }])
    );
  if (!session) throw new Error("目标会话身份缺失");
  const forged: ReplicaEvent = {
    ...event,
    id: "forged#1",
    actor: "forged",
    sequence: "1",
    clock: "100",
    mutations: [{ ...original, row: session.ref }],
  };
  expect(await target.store.receive(Buffer.from(canonicalJson(forged)))).toBe("known");
  target.store.reconcile();
  expect(target.store.outcomes().find(outcome => outcome.event === "forged#1")?.status).toBe(
    "conflict"
  );
  expect(
    target.store.logicalRows().find(row => referenceKey(row.ref) === referenceKey(session.ref))
      ?.fields.calendar_plan.value
  ).toEqual(session.fields.calendar_plan.value);
  replica.db.prepare("UPDATE todo_item SET title='independent timeline input'").run();
  await exchangeCalendarRecords(replica, target);
  expect(target.db.prepare("SELECT title FROM todo_item").pluck().get()).toBe(
    "independent timeline input"
  );
});
it("初次基线的错误计划归属也会阻止建立会话", async () => {
  await expect(
    calendarRecordReplica("invalid", undefined, ":memory:", {
      initialize(db) {
        db.exec(`INSERT INTO pomodoro_presets(id,name,mode,create_time,update_time)VALUES(1,'preset','countup',1,1);
      INSERT INTO pomodoro_sessions(id,preset_id,start_time,end_time,status,create_time,update_time,calendar_plan)VALUES(1,1,0,100,'completed',1,1,'[{"eventId":"10","startDate":0,"endDate":null,"startTime":0,"endTime":1}]'),(2,1,0,100,'completed',1,1,NULL);
      INSERT INTO calendar_event(id,calendar_id,title,start_date,create_time,update_time)VALUES(10,1,'another owner',0,1,1);
      INSERT INTO pomodoro_calendar_mapping(pomodoro_session_id,calendar_event_id,create_time)VALUES(2,10,1)`);
      },
    })
  ).rejects.toThrow("不属于当前拥有者");
});

it.each([false, true])(
  "单独删除番茄钟日程连同计划引用和映射一起提交，撤下片段=%s",
  async hidden => {
    const { replica, ids } = await source();
    replica.db.exec("UPDATE contents SET content='[]'");
    PomodoroSessionTable.updateSession(replica.db, {
      sessionId: 1,
      focusMs: (hidden ? 5 : 60) * minute,
    });
    const target = await calendarRecordReplica("z", replica.store.checkpoint());
    await exchangeCalendarRecords(replica, target);
    const deleted = ids[hidden ? 1 : 0],
      retained = ids[hidden ? 0 : 1];
    expect(CalendarEventTable.deleteEvent(replica.db, deleted)).toBe(1);
    expect(PomodoroSessionTable.getById(replica.db, 1)?.focusMs).toBe((hidden ? 5 : 60) * minute);
    expect(
      replica.db
        .prepare(
          "SELECT calendar_event_id FROM pomodoro_calendar_mapping ORDER BY calendar_event_id"
        )
        .pluck()
        .all()
    ).toEqual([retained]);
    expect(() => CalendarEventTable.getEventById(replica.db, deleted)).toThrow();
    expect(
      PomodoroSessionTable.listNotes(replica.db, { sessionId: 1 }).items.map(row => row.eventId)
    ).toEqual([retained]);
    expect(
      replica.db
        .prepare("SELECT ref_count FROM contents WHERE id=?")
        .pluck()
        .get(hidden ? 501 : 500)
    ).toBeUndefined();
    const session = replica.db
      .prepare("SELECT calendar_plan FROM pomodoro_sessions WHERE id=1")
      .get() as { calendar_plan: string | null };
    if (session.calendar_plan === null) throw new Error("来源显示计划缺失");
    expect(
      (JSON.parse(session.calendar_plan) as { eventId: string }[]).map(span => span.eventId)
    ).not.toContain(String(deleted));
    await exchangeCalendarRecords(replica, target);
    expect(target.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
    expect(canonicalJson(target.store.logicalRows())).toBe(
      canonicalJson(replica.store.logicalRows())
    );
    for (const peer of [replica, target]) {
      expect(peer.db.prepare("SELECT count(*) FROM calendar_event_records").pluck().get()).toBe(1);
      expect(peer.db.prepare("SELECT count(*) FROM pomodoro_calendar_mapping").pluck().get()).toBe(
        1
      );
      expect(peer.db.pragma("foreign_key_check")).toEqual([]);
    }
  }
);

it("单独删除日程失败时计划、备注持有、映射和发件一起保留，原处可重试", async () => {
  const { replica, ids } = await source();
  replica.db.exec("UPDATE contents SET content='[]'");
  PomodoroSessionTable.updateSession(replica.db, { sessionId: 1, focusMs: 60 * minute });
  const before = canonicalJson(replica.store.logicalRows()),
    frames = replica.store.frames(),
    notes = replica.db.prepare("SELECT id,ref_count FROM contents ORDER BY id").all();
  replica.store.driver.db.exec(
    "CREATE TEMP TRIGGER fail_standalone_calendar_delete BEFORE DELETE ON main.calendar_event_records BEGIN SELECT RAISE(ABORT,'standalone-calendar-delete-failure');END"
  );
  expect(() => CalendarEventTable.deleteEvent(replica.db, ids[0])).toThrow(
    "standalone-calendar-delete-failure"
  );
  expect(canonicalJson(replica.store.logicalRows())).toBe(before);
  expect(replica.store.frames()).toEqual(frames);
  expect(replica.db.prepare("SELECT id,ref_count FROM contents ORDER BY id").all()).toEqual(notes);
  replica.store.driver.db.exec("DROP TRIGGER fail_standalone_calendar_delete");
  expect(CalendarEventTable.deleteEvent(replica.db, ids[0])).toBe(1);
  expect(replica.db.prepare("SELECT count(*) FROM pomodoro_calendar_mapping").pluck().get()).toBe(
    1
  );
});
