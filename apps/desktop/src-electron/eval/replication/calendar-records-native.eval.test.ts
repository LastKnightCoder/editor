// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
} from "../../main/modules/database-replication/native-endpoint";
import { calendarRecordProjection } from "@tau/database-replication/main/calendar-record-projection";
import { dateTime } from "../../main/modules/task-assistant/common";
import PomodoroSessionTable from "../../main/modules/tables/pomodoro-session";
import CalendarEventTable from "../../main/modules/tables/calendar-event";
import { binding } from "./fixture";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import {
  calendarRecordReplica,
  closeCalendarRecordReplicas,
  manualEvent,
  marker,
} from "./calendar-records-fixture";

const peers: Awaited<ReturnType<typeof openRustReplicaPeer>>[] = [],
  endpoints: NativeReplicaEndpoint[] = [];
afterEach(async () => {
  for (const endpoint of endpoints.splice(0)) await endpoint.close();
  for (const peer of peers.splice(0)) await peer.close();
  closeCalendarRecordReplicas();
});
it("Rust 持久端接收跨天历史日程与会话来源，修改后反向同步而不再次生成", async () => {
  const pc = await calendarRecordReplica("pc", undefined, ":memory:", {
    initialize(db) {
      db.exec(
        "INSERT INTO calendar(title,color,group_id,system_key,create_time,update_time)SELECT 'pomo','red',id,'pomodoro:calendar',1,1 FROM calendar_group WHERE system_key='calendar:system';INSERT INTO pomodoro_presets(id,name,mode,create_time,update_time)VALUES(1,'native history','countup',1,1)"
      );
    },
  });
  pc.db.transaction(() => {
    const start = new Date(2026, 1, 1, 23, 30).getTime(),
      end = new Date(2026, 1, 2, 0, 30).getTime();
    const id = pc.db
      .prepare(
        "INSERT INTO pomodoro_sessions(preset_id,start_time,end_time,status,create_time,update_time)VALUES(1,?,?,'completed',1,1)"
      )
      .run(start, end).lastInsertRowid;
    PomodoroSessionTable.writeCalendarEvents(pc.db, Number(id));
  })();
  const directory = mkdtempSync(join(tmpdir(), "tau-native-pomodoro-facts-")),
    peer = await openRustReplicaPeer(
      directory,
      MAIN_SQL +
        "INSERT INTO sqlite_sequence(name,seq)VALUES('calendar_event',10000);INSERT INTO sqlite_sequence(name,seq)VALUES('pomodoro_sessions',20000);"
    );
  peers.push(peer);
  let phone = await NativeReplicaEndpoint.open(
    peer.connection,
    { nativeBinding: binding },
    { source: "calendar-records", epoch: "epoch", actor: "native" },
    pc.policies,
    pc.store.checkpoint(),
    standardReplicaCodecs,
    { projector: calendarRecordProjection }
  );
  endpoints.push(phone);
  for (const frame of pc.store.frames()) await phone.receive(frame);
  await phone.reconcile();
  expect(
    await phone.rows(
      "SELECT e.title,o.kind,s.status FROM calendar_event e JOIN calendar_event_origins o ON o.calendar_event_id=e.id JOIN pomodoro_calendar_mapping m ON m.calendar_event_id=e.id JOIN pomodoro_sessions s ON s.id=m.pomodoro_session_id ORDER BY e.start_date"
    )
  ).toEqual([
    { title: "🍅 native history", kind: "pomodoro", status: "completed" },
    { title: "🍅 native history", kind: "pomodoro", status: "completed" },
  ]);
  await phone.write(db =>
    db.exec(
      "UPDATE calendar_event SET title='retained historical label' WHERE id=(SELECT e.id FROM calendar_event e JOIN pomodoro_calendar_mapping m ON m.calendar_event_id=e.id ORDER BY e.start_date,e.start_time LIMIT 1)"
    )
  );
  for (const frame of await phone.frames()) await pc.store.receive(frame);
  pc.store.reconcile();
  expect(
    pc.db.prepare("SELECT title FROM calendar_event_records ORDER BY start_date").pluck().all()
  ).toEqual(["retained historical label", "🍅 native history"]);
  expect(pc.db.prepare("SELECT count(*) FROM pomodoro_calendar_mapping").pluck().get()).toBe(2);
  const sessionId = pc.db.prepare("SELECT id FROM pomodoro_sessions").pluck().get() as number;
  PomodoroSessionTable.updateSession(pc.db, { sessionId, focusMs: 15 * 60000 });
  for (const frame of pc.store.frames()) await phone.receive(frame);
  await phone.reconcile();
  expect(await phone.rows("SELECT title,end_time FROM calendar_event")).toEqual([
    { title: "retained historical label", end_time: 1425n },
  ]);
  expect(await phone.rows("SELECT count(*) AS n FROM calendar_event_records")).toEqual([{ n: 2n }]);
  await phone.write(db => db.exec("UPDATE calendar_event SET title='native timeline label'"));
  for (const frame of await phone.frames()) await pc.store.receive(frame);
  pc.store.reconcile();
  PomodoroSessionTable.updateSession(pc.db, { sessionId, focusMs: 75 * 60000 });
  for (const frame of pc.store.frames()) await phone.receive(frame);
  await phone.reconcile();
  expect(await phone.rows("SELECT title,end_time FROM calendar_event ORDER BY start_date")).toEqual(
    [
      { title: "native timeline label", end_time: 1439n },
      { title: "🍅 native history", end_time: 45n },
    ]
  );
  const removed = pc.db
    .prepare("SELECT id FROM calendar_event ORDER BY start_date LIMIT 1")
    .pluck()
    .get() as number;
  CalendarEventTable.deleteEvent(pc.db, removed);
  for (const frame of pc.store.frames().reverse()) {
    await phone.receive(frame);
    await phone.receive(frame);
  }
  await phone.reconcile();
  await phone.close();
  phone = await NativeReplicaEndpoint.open(
    peer.connection,
    { nativeBinding: binding },
    { source: "calendar-records", epoch: "epoch", actor: "native" },
    pc.policies,
    undefined,
    standardReplicaCodecs,
    { projector: calendarRecordProjection }
  );
  endpoints.push(phone);
  await phone.reconcile();
  expect(await phone.rows("SELECT title,end_time FROM calendar_event")).toEqual([
    { title: "🍅 native history", end_time: 45n },
  ]);
  expect(await phone.rows("SELECT count(*) AS n FROM calendar_event_records")).toEqual([{ n: 1n }]);
  expect(await phone.rows("SELECT count(*) AS n FROM pomodoro_calendar_mapping")).toEqual([
    { n: 1n },
  ]);
  expect(await phone.rows("SELECT focus_ms FROM pomodoro_sessions")).toEqual([
    { focus_ms: 4500000n },
  ]);
  expect(await nativePeerRequest(peer.connection, { command: "snapshot" })).toHaveProperty(
    "connectionGeneration",
    1
  );
});
it("Rust 持久端安装规范记录与缓存不会重放来源触发器，双向用户日程及本机标记独立保留", async () => {
  const pc = await calendarRecordReplica("pc");
  manualEvent(pc);
  marker(pc);
  const directory = mkdtempSync(join(tmpdir(), "tau-native-calendar-records-")),
    peer = await openRustReplicaPeer(
      directory,
      MAIN_SQL + "INSERT INTO sqlite_sequence(name,seq)VALUES('calendar_event',10000);"
    );
  peers.push(peer);
  const configuration = { source: "calendar-records", epoch: "epoch", actor: "native" },
    options = { projector: calendarRecordProjection };
  let phone = await NativeReplicaEndpoint.open(
    peer.connection,
    { nativeBinding: binding },
    configuration,
    pc.policies,
    pc.store.checkpoint(),
    standardReplicaCodecs,
    options
  );
  endpoints.push(phone);
  for (const frame of pc.store.frames()) await phone.receive(frame);
  await phone.reconcile();
  expect(await phone.rows("SELECT title FROM calendar_event_records")).toEqual([
    { title: "manual" },
  ]);
  expect(await phone.rows("SELECT title FROM calendar_event")).toEqual([{ title: "manual" }]);
  await phone.write(db =>
    db.exec(
      "INSERT INTO calendar_event(calendar_id,title,start_date,all_day,create_time,update_time)SELECT id,'native manual',0,1,1000,1000 FROM calendar WHERE title='record-calendar'"
    )
  );
  const frames = (await phone.frames()).map(frame => Buffer.from(frame).toString("hex"));
  await phone.write(db => {
    const calendar = db
        .prepare("SELECT id FROM calendar WHERE system_key='todo:recurring'")
        .pluck()
        .get(),
      todo = db.prepare("SELECT id,title FROM todo_item WHERE title='record-task'").get() as {
        id: bigint;
        title: string;
      };
    const event = db
      .prepare(
        "INSERT INTO calendar_event(calendar_id,title,start_date,all_day,create_time,update_time)VALUES(?,?,?,1,1000,1000)"
      )
      .run(calendar, todo.title, dateTime("2026-02-01")).lastInsertRowid;
    db.prepare(
      "INSERT INTO todo_calendar_mapping(todo_item_id,calendar_event_id,sync_type,recurrence_date,create_time)VALUES(?,?,'recurring',?,1000)"
    ).run(todo.id, event, dateTime("2026-02-01"));
  });
  expect((await phone.frames()).map(frame => Buffer.from(frame).toString("hex"))).toEqual(frames);
  expect(await phone.rows("SELECT title FROM calendar_event_records ORDER BY title")).toEqual([
    { title: "manual" },
    { title: "native manual" },
  ]);
  expect(
    await phone.rows(
      "SELECT o.kind FROM calendar_event_origins o JOIN calendar_event e ON e.id=o.calendar_event_id WHERE e.title='record-task'"
    )
  ).toEqual([{ kind: "todo" }]);
  for (const frame of await phone.frames()) await pc.store.receive(frame);
  pc.store.reconcile();
  expect(pc.db.prepare("SELECT title FROM calendar_event_records ORDER BY title").all()).toEqual([
    { title: "manual" },
    { title: "native manual" },
  ]);
  expect(pc.db.prepare("SELECT title FROM calendar_event ORDER BY title").pluck().all()).toEqual([
    "manual",
    "native manual",
    "record-task",
  ]);
  await phone.close();
  phone = await NativeReplicaEndpoint.open(
    peer.connection,
    { nativeBinding: binding },
    configuration,
    pc.policies,
    undefined,
    standardReplicaCodecs,
    options
  );
  endpoints.push(phone);
  await phone.reconcile();
  expect(await phone.rows("SELECT title FROM calendar_event ORDER BY title")).toEqual([
    { title: "manual" },
    { title: "native manual" },
    { title: "record-task" },
  ]);
  expect(await nativePeerRequest(peer.connection, { command: "snapshot" })).toHaveProperty(
    "connectionGeneration",
    1
  );
});
