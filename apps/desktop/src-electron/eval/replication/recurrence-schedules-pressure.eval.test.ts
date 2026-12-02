// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { canonicalJson } from "@tau/db-schema/replication";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { dateTime } from "../../main/modules/task-assistant/common";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import TodoRecurrenceCompletionTable from "../../main/modules/tables/todo-recurrence-completion";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  closeRecurrenceReplicas,
  deliver,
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

afterEach(closeRecurrenceReplicas);
function hashRows(db: Database.Database, sql: string) {
  const hash = createHash("sha256");
  for (const row of db.prepare(sql).iterate()) hash.update(canonicalJson(row));
  return hash.digest("hex");
}
async function checksum(filename: string) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(filename)) hash.update(bytes);
  return hash.digest("hex");
}
function shiftAddresses(db: Database.Database, seq: number) {
  for (const table of [
    "todo_group",
    "todo_item",
    "calendar_group",
    "calendar",
    "calendar_event",
    "todo_calendar_mapping",
  ]) {
    db.prepare("DELETE FROM sqlite_sequence WHERE name=?").run(table);
    db.prepare("INSERT INTO sqlite_sequence(name,seq)VALUES(?,?)").run(table, seq);
  }
}
function skipManual(
  replica: Awaited<ReturnType<typeof recurrenceReplica>>,
  at: number,
  time: number
) {
  const recurrence = replica.db
    .prepare("SELECT id FROM todo_recurrence WHERE todo_item_id=?")
    .pluck()
    .get(owner(replica, at).todoId) as number;
  const clock = vi.spyOn(Date, "now").mockReturnValue(time);
  try {
    TodoRecurrenceCompletionTable.skipRecurrence(replica.db, {
      recurrenceId: recurrence,
      scheduledDate: dateTime("2026-02-02"),
      originalOccurrence: true,
    });
  } finally {
    clock.mockRestore();
  }
}
function rescheduleAuto(replica: Awaited<ReturnType<typeof recurrenceReplica>>, at: number) {
  replica.store.write(() => {
    writeState(replica, { scheduledAt: "2026-02-12" }, at);
    replica.db
      .prepare("UPDATE calendar_event SET start_date=?,end_date=?,update_time=? WHERE title=?")
      .run(dateTime("2026-02-12"), dateTime("2026-02-12"), 1600 + at, `replica-auto-${at}`);
  });
}
function integrity(db: Database.Database) {
  expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
  expect(db.pragma("foreign_key_check")).toEqual([]);
}

it.runIf(process.env.TAU_RECURRENCE_SCHEDULE_STRESS === "1")(
  "旧日程整理在映射阶段回滚重开后保全原件，三端不同地址经缺片乱序和真实 HTTP 补齐完成改期",
  async () => {
    const directory = resolve(
        "../../output/replica-business/recurrence-schedules-pressure",
        randomUUID()
      ),
      filename = join(directory, "left.db");
    mkdirSync(directory, { recursive: true });
    let raw = new Database(filename);
    ensureMainSchema(raw);
    raw
      .prepare(
        "INSERT INTO todo_group(id,title,create_time,update_time)VALUES(1,'legacy-schedules',1,2)"
      )
      .run();
    for (let at = 0; at < 48; at++) {
      raw
        .prepare(
          "INSERT INTO todo_item(group_id,title,type,create_time,update_time)VALUES(1,?,'recurring',?,?)"
        )
        .run(`replica-projection-${at}`, 100 + at, 200 + at);
      seedLegacySchedules(raw, at);
    }
    const originalEvents = hashRows(raw, "SELECT * FROM calendar_event ORDER BY id");
    raw.exec(
      "CREATE TRIGGER fail_mapping_stage BEFORE UPDATE OF recurrence_date ON todo_calendar_mapping WHEN OLD.id=17 BEGIN SELECT RAISE(ABORT,'mapping-pressure-failure'); END"
    );
    let cursor: bigint | undefined,
      pages = 0,
      preparationRollbacks = 0,
      preparationReopens = 0;
    try {
      for (;;) {
        let batch;
        try {
          batch = prepareSchedules(raw, cursor, 8);
        } catch (error) {
          expect(String(error)).toContain("mapping-pressure-failure");
          preparationRollbacks++;
          expect(
            raw
              .prepare("SELECT count(*) FROM recovery_records WHERE component_id='todo:17'")
              .pluck()
              .get()
          ).toBe(0);
          expect(
            raw
              .prepare("SELECT recurrence_date FROM todo_calendar_mapping WHERE id=17")
              .pluck()
              .get()
          ).toBe(dateTime("2026-02-01") + 17);
          raw.exec("DROP TRIGGER fail_mapping_stage");
          raw.close();
          raw = new Database(filename);
          preparationReopens++;
          continue;
        }
        expect(batch.unresolved).toEqual([]);
        cursor = batch.after;
        pages++;
        if (!batch.hasMore) break;
        if (pages % 2 === 0) {
          raw.close();
          raw = new Database(filename);
          preparationReopens++;
        }
      }
      expect(hashRows(raw, "SELECT * FROM calendar_event ORDER BY id")).toBe(originalEvents);
      expect(preparationRollbacks).toBeGreaterThan(0);
      const archive = new RecoveryRowStore(raw, "schedule-preparation", new Set());
      const records = raw.prepare("SELECT id FROM recovery_records").pluck().all() as string[];
      const originalMappings = new Map<number, bigint>();
      for (const id of records) {
        const read = archive.read(id);
        if (read.header.table !== "todo_calendar_mapping") continue;
        const ownerValue = read.values[1],
          date = read.values[4];
        if (ownerValue.type !== "integer" || date.type !== "integer")
          throw new Error("原始映射存储类型丢失");
        originalMappings.set(Number(ownerValue.value), BigInt(date.value));
      }
      expect(originalMappings.size).toBe(48);
      for (let at = 0; at < 48; at++)
        expect(originalMappings.get(at + 1)).toBe(BigInt(dateTime("2026-02-01") + at + 1));
    } finally {
      if (raw.open) raw.close();
    }
    const left = await recurrenceReplica("a", undefined, filename, {
        schedules: true,
        recoveryRecords: true,
      }),
      checkpoint = left.store.checkpoint();
    const right = await recurrenceReplica("z", checkpoint, join(directory, "right.db"), {
      schedules: true,
      recoveryRecords: true,
      initialize: db => shiftAddresses(db, 5000),
    });
    const fault = { afterProjection: false, tripped: 0 },
      thirdFile = join(directory, "third.db");
    let third = await recurrenceReplica("third", checkpoint, thirdFile, {
      schedules: true,
      recoveryRecords: true,
      fault,
      initialize: db => shiftAddresses(db, 10000),
    });
    for (let at = 0; at < 48; at++) {
      rescheduleAuto(left, at);
      skipManual(right, at, 1700 + at);
    }
    let duplicates = 0,
      receiveRollbacks = 0,
      receiveReopens = 0,
      notices = 0;
    const observe = () =>
      third.store.onCommitted(change => {
        if (change.origin === "remote") {
          notices++;
          expect(scheduleRows(third.db).length).toBe(96);
        }
      });
    let stop = observe();
    const frames = left.store.frames(),
      held = frames.filter((_frame, index) => index % 7 === 0),
      partial = frames.filter((_frame, index) => index % 7 !== 0).reverse();
    for (let index = 0; index < partial.length; index += 2) {
      for (const frame of partial.slice(index, index + 2)) {
        await third.store.receive(frame);
        if (index % 6 === 0) {
          await third.store.receive(frame);
          duplicates++;
        }
      }
      if (index % 8 === 0) {
        const before = canonicalJson(third.store.logicalRows()),
          rows = scheduleRows(third.db);
        fault.afterProjection = true;
        expect(() => third.store.reconcile()).toThrow("after-recurrence-projection");
        receiveRollbacks++;
        expect(canonicalJson(third.store.logicalRows())).toBe(before);
        expect(scheduleRows(third.db)).toEqual(rows);
      }
      fault.afterProjection = false;
      third.store.reconcile();
      if (index % 12 === 0) {
        stop();
        third.store.close();
        third = await recurrenceReplica("third", undefined, thirdFile, {
          schedules: true,
          recoveryRecords: true,
          fault,
        });
        receiveReopens++;
        stop = observe();
      }
    }
    const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") }),
      syncs: AutomaticReplicaSync[] = [];
    try {
      for (const replica of [left, right, third]) {
        const sync = new AutomaticReplicaSync(
          replica.store,
          new LoopbackReplicaProvider(relay.url, relay.token),
          1,
          100
        );
        syncs.push(sync);
        await sync.start();
      }
      await vi.waitFor(
        () => {
          const expected = canonicalJson(left.store.logicalRows());
          expect(canonicalJson(right.store.logicalRows())).toBe(expected);
          expect(canonicalJson(third.store.logicalRows())).toBe(expected);
          expect(scheduleRows(right.db)).toEqual(scheduleRows(left.db));
          expect(scheduleRows(third.db)).toEqual(scheduleRows(left.db));
          expect(scheduleStates(third.db)).toEqual(scheduleStates(left.db));
        },
        { timeout: 15000 }
      );
    } finally {
      for (const sync of syncs) await sync.stop();
      await relay.close();
      stop();
    }
    for (const replica of [left, right, third]) {
      integrity(replica.db);
      const archive = new RecoveryRowStore(replica.db, "schedule-preparation", new Set());
      for (const id of replica.db
        .prepare("SELECT id FROM recovery_records")
        .pluck()
        .all() as string[])
        archive.verify(id);
      expect(
        replica.db
          .prepare("SELECT DISTINCT recurrence_date FROM todo_calendar_mapping")
          .pluck()
          .all()
      ).toEqual([dateTime("2026-02-01")]);
    }
    expect(
      new Set(
        [left, right, third].map(replica =>
          replica.db
            .prepare("SELECT id FROM calendar_event WHERE title='replica-manual-0'")
            .pluck()
            .get()
        )
      ).size
    ).toBe(3);
    expect(receiveRollbacks).toBeGreaterThan(0);
    expect(notices).toBeGreaterThan(0);
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          tasks: 48,
          events: 96,
          preparationPages: pages,
          preparationRollbacks,
          preparationReopens,
          incrementalTransactions: 96,
          heldFramesRecoveredByHttp: held.length,
          duplicates,
          receiveRollbacks,
          receiveReopens,
          projectionFaults: fault.tripped,
          notices,
          logicalVersionsEqual: true,
          projectionEqual: true,
          originalDisplayRowsUnchangedByPreparation: true,
          originalMappingDatesVerified: 48,
          rawPacketsVerified: true,
          integrity: true,
          scope:
            "three desktop SQLite replicas with real HTTP and shifted addresses; automatic marker authority and actual phones remain pending",
        },
        null,
        2
      )
    );
  },
  240000
);

it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "实际资料隔离副本保留原日历并整理旧映射与安排，完成和改期经异地不同编号仍一致",
  async () => {
    const sourcePath = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!sourcePath) throw new Error("安全只读来源未指定");
    const beforeChecksum = await checksum(sourcePath),
      directory = resolve(
        "../../output/replica-business/recurrence-schedules-business",
        randomUUID()
      ),
      filename = join(directory, "left.db");
    mkdirSync(directory, { recursive: true });
    const backup = new Database(sourcePath, { readonly: true, fileMustExist: true });
    try {
      await backup.backup(filename);
    } finally {
      backup.close();
    }
    const raw = new Database(filename),
      originalEvents = hashRows(raw, "SELECT * FROM calendar_event ORDER BY id"),
      originalTasks = hashRows(raw, "SELECT * FROM todo_item ORDER BY id"),
      originalContents = hashRows(raw, "SELECT * FROM contents ORDER BY id");
    const originalEventIds = raw
        .prepare("SELECT id FROM calendar_event ORDER BY id")
        .pluck()
        .all() as number[],
      originalTaskIds = raw
        .prepare("SELECT id FROM todo_item ORDER BY id")
        .pluck()
        .all() as number[];
    raw.close();
    const left = await recurrenceReplica("a", undefined, filename, {
        count: 3,
        schedules: true,
        recoveryRecords: true,
        initialize: db => {
          for (let at = 0; at < 3; at++) seedLegacySchedules(db, at);
          let cursor: bigint | undefined;
          for (;;) {
            const batch = prepareSchedules(db, cursor);
            expect(batch.unresolved).toEqual([]);
            cursor = batch.after;
            if (!batch.hasMore) break;
          }
        },
      }),
      right = await recurrenceReplica("z", left.store.checkpoint(), join(directory, "right.db"), {
        schedules: true,
        recoveryRecords: true,
        initialize: db => shiftAddresses(db, 10000),
      });
    for (let at = 0; at < 3; at++) {
      rescheduleAuto(left, at);
      skipManual(right, at, 1700 + at);
    }
    await deliver(left, right, true);
    await deliver(right, left);
    expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
    expect(scheduleRows(left.db)).toEqual(scheduleRows(right.db));
    expect(scheduleStates(left.db)).toEqual(scheduleStates(right.db));
    expect(
      hashRows(
        left.db,
        `SELECT * FROM calendar_event WHERE id IN(${originalEventIds.join(",")}) ORDER BY id`
      )
    ).toBe(originalEvents);
    expect(
      hashRows(
        left.db,
        `SELECT * FROM todo_item WHERE id IN(${originalTaskIds.join(",")}) ORDER BY id`
      )
    ).toBe(originalTasks);
    expect(hashRows(left.db, "SELECT * FROM contents ORDER BY id")).toBe(originalContents);
    for (const replica of [left, right]) integrity(replica.db);
    expect(await checksum(sourcePath)).toBe(beforeChecksum);
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          sourcePath,
          sourceChecksum: beforeChecksum,
          sourceUnchanged: true,
          originalEventsUnchanged: true,
          originalTasksUnchanged: true,
          originalContentsUnchanged: true,
          originalEvents: originalEventIds.length,
          newLegacyTasks: 3,
          newEvents: 6,
          incrementalTransactions: 6,
          logicalVersionsEqual: true,
          readingStatesEqual: true,
          integrity: true,
          scope:
            "isolated real-library calendars/tasks and new legacy scenarios; content references local, not full-library activation",
        },
        null,
        2
      )
    );
  },
  90000
);
