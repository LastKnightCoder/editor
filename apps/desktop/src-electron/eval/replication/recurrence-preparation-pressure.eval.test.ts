// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { canonicalJson } from "@tau/db-schema/replication";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { prepareLegacyRecurrences } from "../../main/modules/database-replication/prepare-task-recurrence";
import { prepareOrphanRecurrenceCompletions } from "../../main/modules/database-replication/prepare-task-completions";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import { dateTime } from "../../main/modules/task-assistant/common";
import {
  closeRecurrenceReplicas,
  deliver,
  projectionRows,
  recurrenceReplica,
  writeState,
} from "./recurrence-projection-fixture";

afterEach(closeRecurrenceReplicas);
it.runIf(process.env.TAU_ORPHAN_COMPLETION_STRESS === "1")(
  "无规则完成行的分页保全在回滚与重开后无缺件，超预算分量保留完整原件",
  () => {
    const directory = resolve(
        "../../output/replica-business/orphan-completion-pressure",
        randomUUID()
      ),
      filename = join(directory, "source.db");
    mkdirSync(directory, { recursive: true });
    let db = new Database(filename),
      cursor: bigint | undefined,
      rollbacks = 0,
      reopens = 0,
      pages = 0;
    ensureMainSchema(db);
    for (let id = 300; id < 332; id++)
      for (let row = 0; row < 24; row++)
        db.prepare(
          "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,skipped,create_time)VALUES(?,?,?,0,?)"
        ).run(id, 100000 + row, 200000 + row, 300000 + row);
    db.exec(
      "WITH RECURSIVE n(x) AS(VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<4097) INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,skipped,create_time)SELECT 99999,x,NULL,1,x FROM n"
    );
    const original = db
      .prepare(
        "SELECT recurrence_id,scheduled_date,completed_at,skipped,create_time FROM todo_recurrence_completion WHERE recurrence_id<99999 ORDER BY recurrence_id,scheduled_date"
      )
      .all();
    let finalIssues: readonly { recurrence: bigint; reason: string }[] = [];
    try {
      for (;;) {
        const next = db
          .prepare(
            "SELECT min(recurrence_id) FROM todo_recurrence_completion WHERE recurrence_id<99999"
          )
          .pluck()
          .get();
        const inject = typeof next === "number" && next % 3 === 0;
        if (inject)
          db.exec(
            `CREATE TEMP TRIGGER fail_orphan_exit BEFORE DELETE ON main.todo_recurrence_completion WHEN OLD.recurrence_id=${next} BEGIN SELECT RAISE(ABORT,'orphan-pressure-failure'); END`
          );
        const prepare = () =>
          prepareOrphanRecurrenceCompletions(db, {
            source: "orphan-pressure",
            after: cursor,
            limit: 3,
          });
        if (inject) {
          expect(() => prepare()).toThrow("orphan-pressure-failure");
          rollbacks++;
          expect(
            db
              .prepare("SELECT count(*) FROM recovery_records WHERE component_id=?")
              .pluck()
              .get(`recurrence:${next}`)
          ).toBe(0);
          expect(
            db
              .prepare("SELECT count(*) FROM todo_recurrence_completion WHERE recurrence_id=?")
              .pluck()
              .get(next)
          ).toBe(24);
          db.close();
          db = new Database(filename);
          reopens++;
        }
        const result = prepare();
        cursor = result.after;
        pages++;
        finalIssues = result.unresolved;
        if (!result.hasMore) break;
      }
      expect(finalIssues).toEqual([{ recurrence: 99999n, reason: expect.any(String) }]);
      expect(
        db
          .prepare("SELECT count(*) FROM todo_recurrence_completion WHERE recurrence_id=99999")
          .pluck()
          .get()
      ).toBe(4097);
      expect(
        db.prepare("SELECT * FROM recovery_records WHERE component_id='recurrence:99999'").all()
      ).toEqual([]);
      const archive = new RecoveryRowStore(db, "orphan-pressure", new Set());
      const recovered = (db.prepare("SELECT id FROM recovery_records").pluck().all() as string[])
        .map(id => {
          const record = archive.read(id);
          return Object.fromEntries(
            record.header.columns.map((column, index) => {
              const value = record.values[index];
              return [
                column.name,
                value.type === "integer"
                  ? Number(value.value)
                  : value.type === "null"
                    ? null
                    : value,
              ];
            })
          );
        })
        .sort(
          (a, b) =>
            Number(a.recurrence_id) - Number(b.recurrence_id) ||
            Number(a.scheduled_date) - Number(b.scheduled_date)
        )
        .map(({ id, ...row }) => {
          void id;
          return row;
        });
      expect(recovered).toEqual(original);
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(db.pragma("foreign_key_check")).toEqual([]);
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            orphanRuleAddresses: 32,
            originalRowsVerified: 768,
            rollbacks,
            reopens,
            pages,
            overBudgetRowsPreserved: 4097,
            recoveryPacketsVerified: true,
            integrity: true,
            activationAllowed: false,
            scope: "durable raw preparation only; oversized component remains unresolved",
          },
          null,
          2
        )
      );
    } finally {
      if (db.open) db.close();
    }
  },
  240000
);
it.runIf(process.env.TAU_RECURRENCE_PREPARATION_STRESS === "1")(
  "旧资料分页整理经故障回滚和重开后仍保全全部原件，三副本乱序增量与恢复材料一致",
  async () => {
    const directory = resolve(
        "../../output/replica-business/recurrence-preparation-pressure",
        randomUUID()
      ),
      filename = join(directory, "left.db");
    mkdirSync(directory, { recursive: true });
    let raw = new Database(filename);
    ensureMainSchema(raw);
    raw
      .prepare(
        "INSERT INTO todo_group(id,title,create_time,update_time)VALUES(1,'legacy-pressure',1,1)"
      )
      .run();
    const originals = new Map<string, unknown[]>();
    for (let at = 0; at < 60; at++) {
      const orphan = at >= 48,
        id = orphan ? 1000 + at : at + 1;
      if (!orphan)
        raw
          .prepare(
            "INSERT INTO todo_item(id,group_id,title,type,create_time,update_time)VALUES(?,1,?,'recurring',?,?)"
          )
          .run(id, `replica-projection-${at}`, 100 + at, 200 + at);
      raw
        .prepare(
          "INSERT INTO todo_recurrence(id,todo_item_id,type,interval,start_date,create_time,update_time)VALUES(?,?,'daily',1,?,?,?)"
        )
        .run(id, id, dateTime("2026-01-01") + at + 1, 400 + at, 500 + at);
      for (let date = 1; date <= 2; date++)
        raw
          .prepare(
            "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,skipped,create_time)VALUES(?,?,?,?,?)"
          )
          .run(
            id,
            dateTime(`2026-02-0${date}`) + at + 1,
            date === 1 ? 800 + at : null,
            date === 1 ? 0 : 1,
            700 + at
          );
      if (!orphan)
        raw
          .prepare("INSERT INTO todo_occurrence_override VALUES(?,?,?,'2026-02-01',?,?)")
          .run(
            id,
            100 + at,
            `native:${id}:${400 + at}`,
            JSON.stringify({ scheduledAt: "2026-02-05", unknown: { preserved: at } }),
            900 + at
          );
    }
    for (const table of [
      "todo_recurrence",
      "todo_recurrence_completion",
      "todo_occurrence_override",
    ])
      for (const row of raw.prepare(`SELECT * FROM ${table}`).safeIntegers(true).all() as Record<
        string,
        unknown
      >[]) {
        const key =
          table === "todo_occurrence_override"
            ? [row.todo_item_id, row.todo_created_at, row.series_id, row.occurrence_date]
                .map(String)
                .join("|")
            : String(row.id);
        originals.set(
          `${table}:${key}`,
          Object.values(row).map(value => (typeof value === "bigint" ? String(value) : value))
        );
      }
    raw.exec(
      "CREATE TRIGGER fail_preparation BEFORE INSERT ON todo_recurrence_history WHEN NEW.todo_item_id=11 BEGIN SELECT RAISE(ABORT,'preparation-injected-failure'); END"
    );
    let cursor: bigint | undefined,
      preparationRollbacks = 0,
      preparationReopens = 0,
      pages = 0;
    const prepare = () =>
      prepareLegacyRecurrences(raw, {
        source: "preparation-pressure",
        after: cursor,
        limit: 7,
        today: "2026-06-01",
      });
    try {
      for (;;) {
        let batch;
        try {
          batch = prepare();
        } catch (error) {
          expect(String(error)).toContain("preparation-injected-failure");
          preparationRollbacks++;
          expect(
            raw.prepare("SELECT * FROM recovery_records WHERE component_id='todo:11'").all()
          ).toEqual([]);
          expect(
            raw.prepare("SELECT start_date FROM todo_recurrence WHERE id=11").pluck().get()
          ).toBe(dateTime("2026-01-01") + 11);
          raw.exec("DROP TRIGGER fail_preparation");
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
      const changes = raw.prepare("SELECT total_changes()").pluck().get();
      cursor = undefined;
      for (;;) {
        const batch = prepare();
        expect(batch.unresolved).toEqual([]);
        cursor = batch.after;
        if (!batch.hasMore) break;
      }
      expect(raw.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
      const archive = new RecoveryRowStore(raw, "preparation-pressure", new Set());
      const ids = raw
        .prepare("SELECT id FROM recovery_records ORDER BY id")
        .pluck()
        .all() as string[];
      expect(ids.length).toBe(originals.size);
      for (const id of ids) {
        const read = archive.read(id),
          values = read.values.map(value =>
            value.type === "integer"
              ? value.value
              : value.type === "null"
                ? null
                : value.type === "text"
                  ? new TextDecoder().decode(value.bytes)
                  : value
          );
        const columns = Object.fromEntries(
          read.header.columns.map((column, index) => [column.name, values[index]])
        );
        const key =
          read.header.table === "todo_occurrence_override"
            ? [
                columns.todo_item_id,
                columns.todo_created_at,
                columns.series_id,
                columns.occurrence_date,
              ].join("|")
            : String(columns.id);
        expect(values).toEqual(originals.get(`${read.header.table}:${key}`));
      }
    } finally {
      if (raw.open) raw.close();
    }
    const left = await recurrenceReplica("left", undefined, filename, { recoveryRecords: true }),
      checkpoint = left.store.checkpoint(),
      right = await recurrenceReplica("right", checkpoint, join(directory, "right.db"), {
        recoveryRecords: true,
      }),
      fault = { afterProjection: false, tripped: 0 },
      thirdFile = join(directory, "third.db");
    let third = await recurrenceReplica("third", checkpoint, thirdFile, {
      recoveryRecords: true,
      fault,
    });
    for (let at = 0; at < 48; at++) {
      writeState(left, { skipped: true }, at, "2026-02-01", 3000 + at);
      writeState(right, { scheduledAt: "2026-02-09" }, at, "2026-02-01", 4000 + at);
    }
    let duplicates = 0,
      receiveRollbacks = 0,
      receiveReopens = 0;
    const sourceFrames = left.store.frames();
    for (let index = 0; index < sourceFrames.length; index += 2) {
      const pair = sourceFrames.slice(index, index + 2).reverse();
      for (const frame of pair) {
        await third.store.receive(frame);
        if (index % 6 === 0) {
          await third.store.receive(frame);
          duplicates++;
        }
      }
      if (index % 8 === 0) {
        const facts = canonicalJson(third.store.logicalRows()),
          projection = projectionRows(third);
        fault.afterProjection = true;
        expect(() => third.store.reconcile()).toThrow("after-recurrence-projection");
        expect(canonicalJson(third.store.logicalRows())).toBe(facts);
        expect(projectionRows(third)).toEqual(projection);
        receiveRollbacks++;
      }
      fault.afterProjection = false;
      third.store.reconcile();
      if (index % 12 === 0) {
        third.store.close();
        third = await recurrenceReplica("third", undefined, thirdFile, {
          recoveryRecords: true,
          fault,
        });
        receiveReopens++;
      }
    }
    for (const frame of right.store.frames().reverse()) await third.store.receive(frame);
    third.store.reconcile();
    await deliver(third, left, true);
    await deliver(third, right, true);
    for (const replica of [left, right, third]) {
      expect(canonicalJson(replica.store.logicalRows())).toBe(
        canonicalJson(left.store.logicalRows())
      );
      expect(projectionRows(replica)).toEqual(projectionRows(left));
      const archive = new RecoveryRowStore(replica.db, "preparation-pressure", new Set());
      for (const id of replica.db
        .prepare("SELECT id FROM recovery_records")
        .pluck()
        .all() as string[])
        archive.verify(id);
      expect(
        replica.db.prepare("SELECT * FROM todo_recurrence WHERE todo_item_id>=1000").all()
      ).toEqual([]);
      expect(replica.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(replica.db.pragma("foreign_key_check")).toEqual([]);
    }
    expect(
      projectionRows(third).every((row: unknown) => (row as { skipped: number }).skipped === 1)
    ).toBe(true);
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          healthyTasks: 48,
          orphanTasks: 12,
          originalRowsVerified: originals.size,
          preparationPages: pages,
          preparationRollbacks,
          preparationReopens,
          incrementalTransactions: 96,
          duplicates,
          receiveRollbacks,
          receiveReopens,
          projectionFaults: fault.tripped,
          logicalVersionsEqual: true,
          projectionEqual: true,
          originalPacketsEqual: true,
          integrity: true,
          scope:
            "real SQLite legacy preparation and three desktop replicas; not native or actual phone pressure",
        },
        null,
        2
      )
    );
  },
  240000
);
