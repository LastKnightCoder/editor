// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { canonicalJson } from "@tau/db-schema/replication";
import { dateTime, localDate } from "../../main/modules/task-assistant/common";
import TodoRecurrenceCompletionTable from "../../main/modules/tables/todo-recurrence-completion";
import {
  closeRecurrenceReplicas,
  deliver,
  initialRule,
  owner,
  projectionRows,
  recurrenceReplica,
  writeRule,
  writeState,
  type RecurrenceReplica,
} from "./recurrence-projection-fixture";

afterEach(closeRecurrenceReplicas);
function assertIntegrity(replica: RecurrenceReplica) {
  expect(replica.store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
  expect(replica.store.driver.db.pragma("foreign_key_check")).toEqual([]);
}
async function checksum(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
function digestRows(db: Database.Database, sql: string) {
  const hash = createHash("sha256");
  for (const row of db.prepare(sql).iterate()) hash.update(canonicalJson(row));
  return hash.digest("hex");
}

it.runIf(process.env.TAU_RECURRENCE_PROJECTION_STRESS === "1")(
  "规范周期事实经三端并发、倒序缺依赖、投影后回滚和重开仍一致且可重建读取行",
  async () => {
    const directory = resolve(
      "../../output/replica-business/recurrence-projection-pressure",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const left = await recurrenceReplica("left", undefined, join(directory, "left.db"), {
      count: 64,
    });
    const checkpoint = left.store.checkpoint(),
      rightPath = join(directory, "right.db"),
      thirdPath = join(directory, "third.db");
    let right = await recurrenceReplica("right", checkpoint, rightPath);
    const fault = { afterProjection: false, tripped: 0 };
    let third = await recurrenceReplica("third", checkpoint, thirdPath, { fault });
    for (let at = 0; at < 64; at++) {
      if (at % 8 === 0) await setImmediate();
      writeRule(left, "2026-03-01", { ...initialRule, type: "weekly", weekdays: [1, 3] }, at);
      writeState(left, { completed: true }, at);
      writeRule(
        right,
        at % 5 === 0 ? "2026-03-01" : "2026-04-01",
        { ...initialRule, type: "monthly", monthDay: 12 },
        at
      );
      writeState(
        right,
        { scheduledAt: "2026-02-05", ...(at % 4 === 0 ? { skipped: true } : {}) },
        at,
        "2026-02-01",
        3000 + at
      );
    }
    const leftFrames = left.store.frames(),
      rightFrames = right.store.frames();
    let duplicates = 0,
      restarts = 0,
      notices = 0;
    const observe = () =>
      third.store.onCommitted(change => {
        if (change.origin !== "remote") return;
        notices++;
        const mismatches = third.db
          .prepare(`SELECT i.title FROM todo_item i JOIN todo_recurrence r ON r.todo_item_id=i.id
        WHERE r.type IS NOT json_extract((SELECT h.rule_json FROM todo_recurrence_history h WHERE h.todo_item_id=i.id AND h.todo_created_at=i.create_time AND h.effective_date<='2026-06-01' ORDER BY h.effective_date DESC LIMIT 1),'$.type')`)
          .all();
        expect(mismatches).toEqual([]);
      });
    let stop = observe();
    for (const frames of [leftFrames, rightFrames]) {
      for (let at = 0; at < frames.length; at += 2) {
        if (at % 16 === 0) await setImmediate();
        const pair = frames.slice(at, at + 2).reverse();
        for (const frame of pair) {
          expect(await third.store.receive(frame)).toBe("known");
          if (at % 10 === 0) {
            expect(await third.store.receive(frame)).toBe("known");
            duplicates++;
          }
        }
        if (at % 16 === 0) {
          const before = canonicalJson(third.store.logicalRows()),
            projection = projectionRows(third),
            beforeNotices = notices;
          fault.afterProjection = true;
          expect(() => third.store.reconcile()).toThrow("after-recurrence-projection");
          expect(canonicalJson(third.store.logicalRows())).toBe(before);
          expect(projectionRows(third)).toEqual(projection);
          expect(notices).toBe(beforeNotices);
          fault.afterProjection = false;
        }
        third.store.reconcile();
        if (at % 32 === 30) {
          stop();
          third.store.close();
          third = await recurrenceReplica("third", undefined, thirdPath, { fault });
          stop = observe();
          restarts++;
        }
      }
    }
    for (const frame of [...rightFrames].reverse()) await left.store.receive(frame);
    left.store.reconcile();
    for (const frame of [...leftFrames].reverse()) await right.store.receive(frame);
    right.store.reconcile();
    right.store.close();
    right = await recurrenceReplica("right", undefined, rightPath);
    restarts++;
    const lifecycleStart = left.store.frames().length,
      renewed = new Set<number>();
    for (let at = 0; at < 64; at += 8) {
      const params = {
        recurrenceId: left.db
          .prepare("SELECT id FROM todo_recurrence WHERE todo_item_id=?")
          .pluck()
          .get(owner(left, at).todoId) as number,
        scheduledDate: dateTime("2026-02-01"),
        originalOccurrence: true,
      };
      if (at === 0)
        TodoRecurrenceCompletionTable.deleteByRecurrenceId(left.db, {
          recurrenceId: params.recurrenceId,
        });
      else TodoRecurrenceCompletionTable.uncompleteRecurrence(left.db, params);
      await deliver(left, right);
      await deliver(left, third);
      for (const replica of [right, third])
        expect(
          replica.db.prepare("SELECT COUNT(*) FROM todo_recurrence_completion").pluck().get()
        ).toBe(63);
      const clock = vi.spyOn(Date, "now").mockReturnValue(9000 + at);
      try {
        TodoRecurrenceCompletionTable.completeRecurrence(left.db, params);
      } finally {
        clock.mockRestore();
      }
      await deliver(left, right, true);
      await deliver(left, third, true);
      renewed.add(at);
    }
    stop();
    const framesBefore = third.store.frames(),
      factsBefore = canonicalJson(third.store.logicalRows());
    third.store.close();
    const raw = new Database(thirdPath);
    raw.exec(
      "DELETE FROM todo_recurrence_completion; DELETE FROM todo_recurrence; DELETE FROM todo_recurrence_projection_state"
    );
    raw.close();
    third = await recurrenceReplica("third", undefined, thirdPath, { fault });
    restarts++;
    expect(third.store.frames()).toEqual(framesBefore);
    expect(canonicalJson(third.store.logicalRows())).toBe(factsBefore);
    for (const replica of [left, right, third]) {
      expect(canonicalJson(replica.store.logicalRows())).toBe(
        canonicalJson(left.store.logicalRows())
      );
      expect(replica.store.outcomes()).toEqual(left.store.outcomes());
      expect(projectionRows(replica)).toEqual(projectionRows(left));
      const rows = projectionRows(replica) as {
        title: string;
        type: string;
        month_day: number;
        scheduled_date: number;
        completed_at: number | null;
        skipped: number;
      }[];
      expect(rows).toHaveLength(64);
      for (const row of rows) {
        const at = Number(row.title.slice("replica-projection-".length));
        expect(row).toMatchObject({
          type: "monthly",
          month_day: 12,
          completed_at: renewed.has(at) ? 9000 + at : at % 4 === 0 ? null : 1000 + at,
          skipped: !renewed.has(at) && at % 4 === 0 ? 1 : 0,
          completion_created_at: renewed.has(at) ? 9000 + at : at % 4 === 0 ? 3000 + at : 1000 + at,
        });
        expect(localDate(row.scheduled_date)).toBe("2026-02-01");
      }
      const states = replica.db
        .prepare("SELECT state_json FROM todo_occurrence_override")
        .pluck()
        .all() as string[];
      expect(states).toHaveLength(64);
      for (const text of states) expect(JSON.parse(text).scheduledAt).toBe("2026-02-05");
      assertIntegrity(replica);
    }
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          tasks: 64,
          concurrentTransactions: leftFrames.length + rightFrames.length,
          recordLifecycleTransactions: left.store.frames().length - lifecycleStart,
          recordLifecycleCases: renewed.size,
          duplicates,
          projectionAfterWriteRollbacks: fault.tripped,
          restarts,
          notifications: notices,
          projectionRebuilt: true,
          logicalVersionsEqual: true,
          receiptsEqual: true,
          integrity: true,
          scope:
            "actual shared task SQL and desktop canonical projection; not production activation or actual phone pressure",
        },
        null,
        2
      )
    );
  },
  240000
);

it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "实际资料只读备份经规范周期并发和读取投影保留全部原业务材料及未决孤立规则",
  async () => {
    const sourcePath = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!sourcePath) throw new Error("只读备份来源未指定");
    const sourceChecksum = await checksum(sourcePath),
      directory = resolve(
        "../../output/replica-business/recurrence-projection-business",
        randomUUID()
      );
    mkdirSync(directory, { recursive: true });
    const filename = join(directory, "left.db"),
      backup = new Database(sourcePath, { readonly: true, fileMustExist: true });
    try {
      await backup.backup(filename);
    } finally {
      backup.close();
    }
    const before = new Database(filename),
      legacy = digestRows(before, "SELECT * FROM todo_recurrence ORDER BY id"),
      legacyCompletions = digestRows(
        before,
        "SELECT * FROM todo_recurrence_completion ORDER BY id"
      ),
      content = digestRows(before, "SELECT * FROM contents ORDER BY id"),
      tasks = digestRows(before, "SELECT * FROM todo_item ORDER BY id");
    const originalIds = before
      .prepare("SELECT id FROM todo_item ORDER BY id")
      .pluck()
      .all() as number[];
    before.close();
    const left = await recurrenceReplica("left", undefined, filename, { count: 3 }),
      right = await recurrenceReplica(
        "right",
        left.store.checkpoint(),
        join(directory, "right.db")
      );
    for (let at = 0; at < 3; at++) {
      writeRule(left, "2026-03-01", { ...initialRule, type: "weekly", weekdays: [1, 4] }, at);
      writeState(left, { completed: true }, at);
      writeRule(right, "2026-04-01", { ...initialRule, type: "monthly", monthDay: 20 }, at);
      writeState(right, { scheduledAt: "2026-02-08" }, at);
    }
    await deliver(left, right, true);
    await deliver(right, left);
    const params = {
      recurrenceId: left.db
        .prepare("SELECT id FROM todo_recurrence WHERE todo_item_id=?")
        .pluck()
        .get(owner(left).todoId) as number,
      scheduledDate: dateTime("2026-02-01"),
      originalOccurrence: true,
    };
    TodoRecurrenceCompletionTable.uncompleteRecurrence(left.db, params);
    await deliver(left, right);
    expect(right.db.prepare("SELECT COUNT(*) FROM todo_recurrence_completion").pluck().get()).toBe(
      2
    );
    const clock = vi.spyOn(Date, "now").mockReturnValue(12345);
    try {
      TodoRecurrenceCompletionTable.completeRecurrence(left.db, params);
    } finally {
      clock.mockRestore();
    }
    await deliver(left, right);
    expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
    expect(projectionRows(left)).toEqual(projectionRows(right));
    expect(projectionRows(right)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "monthly",
          month_day: 20,
          completed_at: 12345,
          completion_created_at: 12345,
        }),
      ])
    );
    expect(digestRows(left.db, "SELECT * FROM contents ORDER BY id")).toBe(content);
    expect(
      digestRows(
        left.db,
        "SELECT * FROM todo_recurrence WHERE todo_item_id NOT IN(SELECT todo_item_id FROM todo_recurrence_projection_state) ORDER BY id"
      )
    ).toBe(legacy);
    expect(
      digestRows(
        left.db,
        "SELECT * FROM todo_recurrence_completion WHERE recurrence_id NOT IN(SELECT recurrence_id FROM todo_recurrence_projection_state WHERE recurrence_id IS NOT NULL) ORDER BY id"
      )
    ).toBe(legacyCompletions);
    expect(
      digestRows(
        left.db,
        `SELECT * FROM todo_item WHERE id IN(${originalIds.length ? originalIds.join(",") : "NULL"}) ORDER BY id`
      )
    ).toBe(tasks);
    for (const replica of [left, right]) assertIntegrity(replica);
    expect(await checksum(sourcePath)).toBe(sourceChecksum);
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          sourcePath,
          sourceChecksum,
          sourceUnchanged: true,
          originalContentUnchanged: true,
          originalTasksUnchanged: true,
          originalLegacyRulesUnchanged: true,
          originalLegacyCompletionsUnchanged: true,
          newCanonicalTasks: 3,
          concurrentRuleAndStateTransactions: 12,
          recordLifecycleTransactions: 2,
          logicalVersionsEqual: true,
          projectionEqual: true,
          integrity: true,
          scope:
            "isolated real-library copy; original tasks and content kept; new canonical scenarios only; content references local and unresolved legacy source rule not activated",
        },
        null,
        2
      )
    );
  },
  90000
);
