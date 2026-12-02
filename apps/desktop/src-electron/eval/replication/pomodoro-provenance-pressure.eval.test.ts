// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { canonicalJson } from "@tau/db-schema/replication";
import PomodoroSessionTable from "../../main/modules/tables/pomodoro-session";
import CalendarEventTable from "../../main/modules/tables/calendar-event";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import {
  calendarRecordReplica,
  closeCalendarRecordReplicas,
  marker,
  type CalendarRecordReplica,
} from "./calendar-records-fixture";

afterEach(closeCalendarRecordReplicas);
const view = (replica: CalendarRecordReplica) =>
  replica.db
    .prepare(
      `SELECT s.bound_title,e.title,e.color,e.create_time,e.update_time,e.start_date,e.end_date,e.start_time,e.end_time,s.start_time AS original_start,s.end_time AS original_end,o.kind FROM calendar_event_records e JOIN pomodoro_calendar_mapping m ON m.calendar_event_id=e.id JOIN pomodoro_sessions s ON s.id=m.pomodoro_session_id JOIN calendar_event_origins o ON o.calendar_event_id=e.id ORDER BY s.bound_title,e.start_date,e.start_time,e.end_time,e.title`
    )
    .all();
function create(replica: CalendarRecordReplica, prefix: string, index: number) {
  const start = new Date(2026, 1, 1 + index, 23, 30).getTime(),
    end = start + 3600000;
  return replica.db.transaction(() => {
    const id = Number(
      replica.db
        .prepare(
          "INSERT INTO pomodoro_sessions(preset_id,start_time,end_time,status,focus_ms,bound_title,create_time,update_time)SELECT id,?,?,'completed',?,?,1,1 FROM pomodoro_presets WHERE name='pressure-preset'"
        )
        .run(start, end, end - start, `${prefix}-${index}`).lastInsertRowid
    );
    const events = PomodoroSessionTable.writeCalendarEvents(replica.db, id);
    return { id, events };
  })();
}
function localOwner(replica: CalendarRecordReplica, name: string) {
  const id = replica.db
    .prepare("SELECT id FROM pomodoro_sessions WHERE bound_title=?")
    .pluck()
    .get(name) as number;
  const events = replica.db
    .prepare(
      "SELECT calendar_event_id FROM pomodoro_calendar_mapping WHERE pomodoro_session_id=? ORDER BY calendar_event_id"
    )
    .pluck()
    .all(id) as number[];
  if (!events.length) throw new Error("压力拥有者缺少真实日程");
  return { id, events };
}

it.runIf(process.env.TAU_POMODORO_PROVENANCE_STRESS === "1")(
  "历史日程和会话在三端离线并发、缺包、重复、投影失败、重开及删除旧编辑相遇后收敛",
  async () => {
    const directory = resolve(
      "../../output/replica-business/pomodoro-provenance-pressure",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const count = 40;
    const left = await calendarRecordReplica("a", undefined, join(directory, "left.db"), {
      initialize(db) {
        db.exec(
          "INSERT INTO calendar(title,color,group_id,system_key,create_time,update_time)SELECT 'pomo','red',id,'pomodoro:calendar',1,1 FROM calendar_group WHERE system_key='calendar:system';INSERT INTO pomodoro_presets(id,name,mode,create_time,update_time)VALUES(1,'pressure-preset','countup',1,1)"
        );
      },
    });
    const checkpoint = left.store.checkpoint(),
      right = await calendarRecordReplica("b", checkpoint, join(directory, "right.db"), {
        initialize(db) {
          db.exec(
            "INSERT INTO sqlite_sequence(name,seq)VALUES('calendar_event',10000);INSERT INTO sqlite_sequence(name,seq)VALUES('pomodoro_sessions',20000)"
          );
        },
      }),
      fault = { fail: false };
    const thirdFile = join(directory, "third.db");
    let third = await calendarRecordReplica("c", checkpoint, thirdFile, {
      fault,
      initialize(db) {
        db.exec(
          "INSERT INTO sqlite_sequence(name,seq)VALUES('calendar_event',30000);INSERT INTO sqlite_sequence(name,seq)VALUES('pomodoro_sessions',40000)"
        );
      },
    });
    for (let at = 0; at < count; at++) {
      for (const [replica, prefix] of [
        [left, "a"],
        [right, "b"],
      ] as const) {
        const created = create(replica, prefix, at),
          frames = replica.store.frames();
        expect(created.events).toHaveLength(2);
        expect(PomodoroSessionTable.writeCalendarEvents(replica.db, created.id)).toEqual(
          created.events
        );
        expect(replica.store.frames()).toEqual(frames);
      }
      if (at % 4 === 3) await setImmediate();
    }
    for (const replica of [left, right, third]) marker(replica);
    const inputs = [...left.store.frames(), ...right.store.frames()].reverse(),
      held = inputs.filter((_value, index) => index % 11 === 0),
      available = inputs.filter((_value, index) => index % 11 !== 0);
    let duplicates = 0,
      rollbacks = 0,
      reopens = 0;
    for (let at = 0; at < available.length; at++) {
      await third.store.receive(available[at]);
      if (at % 5 === 0) {
        await third.store.receive(available[at]);
        duplicates++;
      }
      if (at % 13 === 0) {
        const before = canonicalJson(third.store.logicalRows()),
          visible = view(third);
        fault.fail = true;
        expect(() => third.store.reconcile()).toThrow("after-calendar-projection");
        rollbacks++;
        expect(canonicalJson(third.store.logicalRows())).toBe(before);
        expect(view(third)).toEqual(visible);
      }
      fault.fail = false;
      third.store.reconcile();
      if (at % 19 === 0) {
        third.store.close();
        third = await calendarRecordReplica("c", undefined, thirdFile, { fault });
        reopens++;
      }
    }
    const replicas = [left, right, third],
      relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") }),
      syncs: AutomaticReplicaSync[] = [];
    const converged = () =>
      vi.waitFor(
        () => {
          const expected = canonicalJson(left.store.logicalRows());
          for (const replica of [right, third]) {
            expect(canonicalJson(replica.store.logicalRows())).toBe(expected);
            expect(view(replica)).toEqual(view(left));
          }
        },
        { timeout: 40000 }
      );
    let deleted = 0;
    try {
      for (const replica of replicas) {
        const sync = new AutomaticReplicaSync(
          replica.store,
          new LoopbackReplicaProvider(relay.url, relay.token),
          1,
          100
        );
        syncs.push(sync);
        await sync.start();
      }
      await converged();
      // 同一同步版本上完成两侧同步 SQL，再让网络运行，制造真实的并发输入。
      for (let at = 0; at < count; at++) {
        const a = localOwner(left, `b-${at}`),
          b = localOwner(right, `b-${at}`);
        left.db.transaction(() => {
          if (at % 5 === 0) {
            PomodoroSessionTable.deleteSession(left.db, a.id);
            deleted++;
          } else
            for (const id of a.events)
              left.db
                .prepare("UPDATE calendar_event SET title=title||' changed' WHERE id=?")
                .run(id);
        })();
        right.db.transaction(() => {
          for (const id of b.events)
            right.db.prepare("UPDATE calendar_event SET color='green' WHERE id=?").run(id);
        })();
      }
      await converged();
      for (const replica of replicas) {
        expect(replica.db.prepare("SELECT count(*) FROM pomodoro_sessions").pluck().get()).toBe(
          count * 2 - deleted
        );
        expect(
          replica.db.prepare("SELECT count(*) FROM calendar_event_records").pluck().get()
        ).toBe((count * 2 - deleted) * 2);
        expect(
          replica.db
            .prepare("SELECT count(*) FROM calendar_event_origins WHERE kind='todo'")
            .pluck()
            .get()
        ).toBe(1);
        for (let at = 0; at < count; at++) {
          const rows = replica.db
            .prepare(
              "SELECT e.title,e.color FROM calendar_event_records e JOIN pomodoro_calendar_mapping m ON m.calendar_event_id=e.id JOIN pomodoro_sessions s ON s.id=m.pomodoro_session_id WHERE s.bound_title=? ORDER BY e.start_date"
            )
            .all(`b-${at}`);
          expect(rows).toEqual(
            at % 5
              ? [
                  { title: `🍅 b-${at} changed`, color: "green" },
                  { title: `🍅 b-${at} changed`, color: "green" },
                ]
              : []
          );
        }
        const frames = replica.store.frames();
        marker(replica);
        expect(replica.store.frames()).toEqual(frames);
        expect(
          replica.db
            .prepare("SELECT count(*) FROM replica_applications WHERE status<>'applied'")
            .pluck()
            .get()
        ).toBe(0);
        expect(
          replica.db
            .prepare("SELECT active FROM replica_install_context WHERE id='main'")
            .pluck()
            .get()
        ).toBe(0);
        expect(replica.db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(replica.db.pragma("foreign_key_check")).toEqual([]);
      }
      const snapshots = replicas.map(replica =>
        replica.db
          .prepare(
            "SELECT id,title,detail_content_id,start_date,end_date,start_time,end_time,create_time FROM calendar_event_records ORDER BY id"
          )
          .all()
      );
      for (const sync of syncs) await sync.stop();
      for (let at = 0; at < count; at++) {
        PomodoroSessionTable.updateSession(left.db, {
          sessionId: localOwner(left, `a-${at}`).id,
          focusMs: 26 * 3600000,
        });
        PomodoroSessionTable.updateSession(right.db, {
          sessionId: localOwner(right, `a-${at}`).id,
          focusMs: 27 * 3600000,
        });
        if (at % 4 === 3) await setImmediate();
      }
      for (const sync of syncs) await sync.start();
      await converged();
      for (const [index, replica] of replicas.entries()) {
        const rows = replica.db
          .prepare(
            "SELECT id,title,detail_content_id,start_date,end_date,start_time,end_time,create_time FROM calendar_event_records ORDER BY id"
          )
          .all();
        const known = new Map(rows.map(row => [(row as { id: number }).id, row]));
        for (const old of snapshots[index])
          expect(known.get((old as { id: number }).id)).toEqual(old);
        expect(
          replica.db.prepare("SELECT count(*) FROM calendar_event_records").pluck().get()
        ).toBe((count * 2 - deleted) * 2 + count * 2);
        for (let at = 0; at < count; at++) {
          const current = replica.db
            .prepare("SELECT id,focus_ms,calendar_plan FROM pomodoro_sessions WHERE bound_title=?")
            .get(`a-${at}`) as { id: number; focus_ms: number; calendar_plan: string };
          expect(current.focus_ms).toBe(27 * 3600000);
          const plan = JSON.parse(current.calendar_plan) as {
            eventId: string;
            startDate: number;
            endTime: number;
          }[];
          expect(plan).toHaveLength(3);
          const visible = replica.db
            .prepare(
              "SELECT e.id,e.start_date,e.end_time FROM calendar_event e JOIN pomodoro_calendar_mapping m ON m.calendar_event_id=e.id WHERE m.pomodoro_session_id=? ORDER BY e.start_date"
            )
            .all(current.id);
          expect(visible).toEqual(
            plan.map(span => ({
              id: Number(span.eventId),
              start_date: span.startDate,
              end_time: span.endTime,
            }))
          );
        }
      }
      for (const sync of syncs) await sync.stop();
      for (let at = 0; at < count; at++) {
        PomodoroSessionTable.updateSession(left.db, {
          sessionId: localOwner(left, `a-${at}`).id,
          focusMs: 15 * 60000,
        });
        if (at % 4 === 3) await setImmediate();
      }
      for (const sync of syncs) await sync.start();
      await converged();
      for (const replica of replicas) {
        expect(replica.db.prepare("SELECT count(*) FROM calendar_event").pluck().get()).toBe(
          count + (count - deleted) * 2 + 1
        );
        expect(
          replica.db.prepare("SELECT count(*) FROM calendar_event_records").pluck().get()
        ).toBe((count * 2 - deleted) * 2 + count * 2);
        expect(
          replica.db
            .prepare("SELECT count(*) FROM replica_applications WHERE status<>'applied'")
            .pluck()
            .get()
        ).toBe(0);
        expect(replica.db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(replica.db.pragma("foreign_key_check")).toEqual([]);
      }
      for (const sync of syncs) await sync.stop();
      let standaloneDeleted = 0,
        deletionRollbacks = 0;
      for (let at = 0; at < count / 2; at++) {
        const owner = localOwner(left, `a-${at}`),
          record = left.db
            .prepare(
              "SELECT r.id,r.start_date FROM calendar_event_records r JOIN pomodoro_calendar_mapping m ON m.calendar_event_id=r.id WHERE m.pomodoro_session_id=? ORDER BY r.start_date,r.id LIMIT 1 OFFSET ?"
            )
            .get(owner.id, at % 2) as { id: number; start_date: number },
          remote = localOwner(right, `a-${at}`),
          remoteId = right.db
            .prepare(
              "SELECT r.id FROM calendar_event_records r JOIN pomodoro_calendar_mapping m ON m.calendar_event_id=r.id WHERE m.pomodoro_session_id=? AND r.start_date=? ORDER BY r.id LIMIT 1"
            )
            .pluck()
            .get(remote.id, record.start_date);
        if (at % 5 === 0) {
          const before = canonicalJson(left.store.logicalRows()),
            frames = left.store.frames();
          left.store.driver.db.exec(
            "CREATE TEMP TRIGGER fail_standalone_delete BEFORE DELETE ON main.calendar_event_records BEGIN SELECT RAISE(ABORT,'standalone-delete-pressure');END"
          );
          try {
            expect(() => CalendarEventTable.deleteEvent(left.db, record.id)).toThrow(
              "standalone-delete-pressure"
            );
          } finally {
            left.store.driver.db.exec("DROP TRIGGER fail_standalone_delete");
          }
          expect(canonicalJson(left.store.logicalRows())).toBe(before);
          expect(left.store.frames()).toEqual(frames);
          deletionRollbacks++;
        }
        CalendarEventTable.deleteEvent(left.db, record.id);
        standaloneDeleted++;
        right.db
          .prepare("UPDATE calendar_event_records SET title=? WHERE id=?")
          .run(`late standalone edit-${at}`, remoteId);
        if (at % 4 === 3) await setImmediate();
      }
      for (const sync of syncs) await sync.start();
      await converged();
      for (const replica of replicas) {
        expect(
          replica.db.prepare("SELECT count(*) FROM calendar_event_records").pluck().get()
        ).toBe((count * 2 - deleted) * 2 + count * 2 - standaloneDeleted);
        expect(
          replica.db.prepare("SELECT count(*) FROM pomodoro_calendar_mapping").pluck().get()
        ).toBe((count * 2 - deleted) * 2 + count * 2 - standaloneDeleted);
        expect(replica.db.prepare("SELECT count(*) FROM pomodoro_sessions").pluck().get()).toBe(
          count * 2 - deleted
        );
        expect(replica.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
        expect(replica.db.pragma("foreign_key_check")).toEqual([]);
      }
      for (const sync of syncs) await sync.stop();
      const oracle = await calendarRecordReplica(
        "oracle",
        checkpoint,
        join(directory, "oracle.db"),
        { eventWindow: false }
      );
      for (const frame of [...left.store.frames()].reverse()) await oracle.store.receive(frame);
      oracle.store.reconcile();
      expect(canonicalJson(oracle.store.logicalRows())).toBe(
        canonicalJson(left.store.logicalRows())
      );
      expect(oracle.store.outcomes()).toEqual(left.store.outcomes());
      expect(view(oracle)).toEqual(view(left));
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            initialSessions: count * 2,
            initialHistoricalEvents: count * 4,
            sourceTransactions: count * 7 + standaloneDeleted * 2,
            deletedSessions: deleted,
            finalHistoricalEvents: (count * 2 - deleted) * 2 + count * 2 - standaloneDeleted,
            finalVisibleHistoricalEvents: count + (count - deleted) * 2 - standaloneDeleted / 2,
            concurrentTimelineEdits: count * 2,
            subsequentShortenings: count,
            standaloneDeleted,
            deletionRollbacks,
            fullReplayOracleEqual: true,
            originalSnapshotTimesAndMetadataPreserved: true,
            localTodoMarkersPerDevice: 1,
            duplicateGenerationAttempts: count * 2,
            heldFramesRecoveredByHttp: held.length,
            duplicates,
            projectionRollbacks: rollbacks,
            reopens,
            logicalVersionsEqual: true,
            originsAndVisibleFieldsEqual: true,
            integrity: true,
            scope:
              "three desktop SQLite replicas with actual session/event source methods and HTTP; body/resource/operation facts and actual mobile pressure remain outside this profile",
          },
          null,
          2
        )
      );
    } finally {
      for (const sync of syncs) await sync.stop();
      await relay.close();
    }
  },
  240000
);
