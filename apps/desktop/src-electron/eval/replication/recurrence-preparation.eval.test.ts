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
import { prepareLegacyRecurrences } from "../../main/modules/database-replication/prepare-task-recurrence";
import { prepareOrphanRecurrenceCompletions } from "../../main/modules/database-replication/prepare-task-completions";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import { dateTime } from "../../main/modules/task-assistant/common";
import {
  closeRecurrenceReplicas,
  recurrenceReplica,
  deliver,
  owner,
  writeState,
  projectionRows,
} from "./recurrence-projection-fixture";

const databases: Database.Database[] = [];
afterEach(() => {
  closeRecurrenceReplicas();
  for (const db of databases.splice(0)) if (db.open) db.close();
});
function database() {
  const db = new Database(":memory:");
  databases.push(db);
  ensureMainSchema(db);
  db.prepare("INSERT INTO todo_group(id,title,create_time,update_time)VALUES(1,'group',1,1)").run();
  return db;
}
function legacy(db: Database.Database, id: number, missing = false) {
  if (!missing)
    db.prepare(
      "INSERT INTO todo_item(id,group_id,title,type,create_time,update_time)VALUES(?,1,?,'recurring',?,?)"
    ).run(id, `task-${id}`, 100 + id, 200 + id);
  db.prepare(
    "INSERT INTO todo_recurrence(id,todo_item_id,type,interval,start_date,create_time,update_time)VALUES(?,?,'daily',1,?,400,500)"
  ).run(id, id, dateTime("2026-01-01") + 12345);
  db.prepare(
    "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,skipped,create_time)VALUES(?,?,800,0,700)"
  ).run(id, dateTime("2026-02-01") + 12345);
}
const prepare = (db: Database.Database, after?: bigint, limit = 16) =>
  prepareLegacyRecurrences(db, { source: "legacy-source", today: "2026-06-01", after, limit });
function material(db: Database.Database) {
  return [
    "todo_item",
    "todo_recurrence",
    "todo_recurrence_completion",
    "todo_recurrence_history",
    "todo_occurrence_override",
    "todo_schedule_occurrence",
    "recovery_records",
    "recovery_record_parts",
  ].map(name => db.prepare(`SELECT * FROM ${name} ORDER BY 1`).all());
}
function packet(db: Database.Database, id: string) {
  return new RecoveryRowStore(db, "legacy-source", new Set()).read(id);
}

it("首次整理保留规则和完成的原时间、原日期及未知属性，重复整理不再写入", () => {
  const db = database();
  legacy(db, 1);
  db.prepare(
    "INSERT INTO todo_occurrence_override VALUES(1,101,'native:1:400','2026-02-01',?,900)"
  ).run(JSON.stringify({ scheduledAt: "2026-02-05", future: { label: "原属性" } }));
  const result = prepare(db);
  expect(result.unresolved).toEqual([]);
  expect(result.prepared).toEqual([1n]);
  expect(
    db
      .prepare(
        "SELECT series_id,create_time,rule_create_time,rule_update_time FROM todo_recurrence_history"
      )
      .get()
  ).toEqual({
    series_id: "recurrence:1:400",
    create_time: 400,
    rule_create_time: 400,
    rule_update_time: 500,
  });
  const row = db
    .prepare(
      "SELECT series_id,occurrence_date,state_json,update_time FROM todo_occurrence_override"
    )
    .get() as { state_json: string };
  expect(row).toMatchObject({
    series_id: "recurrence:1:400",
    occurrence_date: "2026-02-01",
    update_time: 900,
  });
  expect(JSON.parse(row.state_json)).toEqual({
    scheduledAt: "2026-02-05",
    completedAt: 800,
    skipped: false,
    completionCreatedAt: 700,
    future: { label: "原属性" },
  });
  expect(
    db.prepare("SELECT scheduled_date,create_time FROM todo_recurrence_completion").get()
  ).toEqual({ scheduled_date: dateTime("2026-02-01"), create_time: 700 });
  const originalRule = result.recovered
    .map(id => packet(db, id))
    .find(record => record.header.table === "todo_recurrence");
  expect(originalRule?.values[9]).toEqual({
    type: "integer",
    value: String(dateTime("2026-01-01") + 12345),
  });
  const changes = db.prepare("SELECT total_changes()").pluck().get(),
    before = material(db);
  expect(prepare(db).unresolved).toEqual([]);
  expect(material(db)).toEqual(before);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});

it("别名日程只有在事件和映射证明同一拥有者时转换，原事件和原日程材料仍保留", () => {
  const db = database();
  legacy(db, 1);
  db.prepare(
    "INSERT INTO calendar_event(id,calendar_id,title,start_date,todo_item_id,create_time,update_time)VALUES(9,1,'event',?,1,2,3)"
  ).run(dateTime("2026-02-05"));
  db.prepare("INSERT INTO todo_schedule_occurrence VALUES(9,'native:1:400','2026-02-01')").run();
  db.prepare(
    "INSERT INTO todo_calendar_mapping(todo_item_id,calendar_event_id,sync_type,recurrence_date,create_time)VALUES(1,9,'recurring',?,4)"
  ).run(dateTime("2026-02-01"));
  const event = db.prepare("SELECT * FROM calendar_event").get();
  const result = prepare(db);
  expect(result.unresolved).toEqual([]);
  expect(
    db.prepare("SELECT series_id,occurrence_date FROM todo_schedule_occurrence").get()
  ).toEqual({ series_id: "recurrence:1:400", occurrence_date: "2026-02-01" });
  expect(db.prepare("SELECT * FROM calendar_event").get()).toEqual(event);
  expect(
    result.recovered
      .map(id => packet(db, id))
      .some(
        value =>
          value.header.table === "todo_schedule_occurrence" &&
          value.values[1]?.type === "text" &&
          new TextDecoder().decode(value.values[1].bytes) === "native:1:400"
      )
  ).toBe(true);
});

it.each(["birth", "history", "alias", "date", "owner", "document", "mapping"] as const)(
  "遇到 %s 歧义保留整个任务原件，独立任务仍能整理",
  kind => {
    const db = database();
    legacy(db, 1);
    legacy(db, 2);
    if (kind === "birth")
      db.prepare(
        "INSERT INTO todo_occurrence_override VALUES(1,999,'native:1:400','2026-02-01','{}',1)"
      ).run();
    if (kind === "alias" || kind === "date") {
      db.prepare("INSERT INTO todo_occurrence_override VALUES(1,101,'native:1:400',?,?,900)").run(
        kind === "date" ? "2026-02-30" : "2026-02-01",
        JSON.stringify({ completedAt: 999, skipped: false })
      );
    }
    if (kind === "history")
      db.prepare(
        "INSERT INTO todo_recurrence_history(series_id,todo_item_id,todo_created_at,effective_date,rule_json,create_time)VALUES('other',1,101,'2026-01-01',?,1)"
      ).run(
        JSON.stringify({ type: "weekly", interval: 1, startDate: "2026-01-01", weekdays: [2] })
      );
    if (kind === "owner") {
      db.prepare(
        "INSERT INTO calendar_event(id,calendar_id,title,start_date,todo_item_id,create_time,update_time)VALUES(9,1,'event',?,999,2,3)"
      ).run(dateTime("2026-02-05"));
      db.prepare(
        "INSERT INTO todo_schedule_occurrence VALUES(9,'native:1:400','2026-02-01')"
      ).run();
    }
    if (kind === "document")
      db.prepare(
        "INSERT INTO doc_task_calendar_link VALUES(9,8,7,'task','native:1:400','2026-02-01',1)"
      ).run();
    if (kind === "mapping")
      db.prepare(
        "INSERT INTO todo_calendar_mapping(todo_item_id,calendar_event_id,sync_type,recurrence_date,create_time)VALUES(1,9,'recurring',?,4)"
      ).run(dateTime("2026-02-01"));
    const original = material(db)
      .slice(1, 6)
      .map(rows =>
        (rows as Record<string, unknown>[]).filter(
          row => row.todo_item_id === 1 || row.recurrence_id === 1 || row.calendar_event_id === 9
        )
      );
    const result = prepare(db);
    expect(result.unresolved).toEqual([expect.objectContaining({ todo: 1n })]);
    expect(result.prepared).toEqual([2n]);
    expect(
      material(db)
        .slice(1, 6)
        .map(rows =>
          (rows as Record<string, unknown>[]).filter(
            row => row.todo_item_id === 1 || row.recurrence_id === 1 || row.calendar_event_id === 9
          )
        )
    ).toEqual(original);
    expect(db.prepare("SELECT DISTINCT component_id FROM recovery_records").pluck().all()).toEqual([
      "todo:2",
    ]);
  }
);

it("保全后插入历史或移除原件失败，整个拥有者回滚，重试不产生半份材料", () => {
  const db = database();
  legacy(db, 1);
  const before = material(db);
  db.exec(
    "CREATE TRIGGER preparation_fail BEFORE INSERT ON todo_recurrence_history BEGIN SELECT RAISE(ABORT,'after-archive-fault'); END"
  );
  expect(() => prepare(db)).toThrow("after-archive-fault");
  expect(material(db)).toEqual(before);
  db.exec("DROP TRIGGER preparation_fail");
  expect(prepare(db).unresolved).toEqual([]);
  legacy(db, 220, true);
  const beforeExit = material(db);
  db.exec(
    "CREATE TRIGGER exit_fail BEFORE DELETE ON todo_recurrence BEGIN SELECT RAISE(ABORT,'after-archive-exit-fault'); END"
  );
  expect(() => prepare(db, 219n)).toThrow("after-archive-exit-fault");
  expect(material(db)).toEqual(beforeExit);
  db.exec("DROP TRIGGER exit_fail");
  const result = prepare(db, 219n);
  expect(result.unresolved).toEqual([]);
  expect(db.prepare("SELECT * FROM todo_recurrence WHERE todo_item_id=220").all()).toEqual([]);
  expect(result.recovered.map(id => packet(db, id).header.table).sort()).toEqual([
    "todo_recurrence",
    "todo_recurrence_completion",
  ]);
});

it("分页游标不隐瞒前页问题，孤立周期有日程引用时仍拒绝删除", () => {
  const db = database();
  legacy(db, 1, true);
  legacy(db, 2);
  db.prepare(
    "INSERT INTO calendar_event(calendar_id,title,start_date,todo_item_id,create_time,update_time)VALUES(1,'event',?,1,2,3)"
  ).run(dateTime("2026-02-01"));
  const first = prepare(db, undefined, 1),
    second = prepare(db, first.after, 1);
  expect(first).toMatchObject({
    hasMore: true,
    prepared: [],
    unresolved: [{ todo: 1n, reason: expect.any(String) }],
  });
  expect(second).toMatchObject({ hasMore: false, prepared: [2n], unresolved: [] });
  expect(db.prepare("SELECT todo_item_id FROM todo_recurrence WHERE id=1").pluck().get()).toBe(1);
  expect(db.prepare("SELECT * FROM recovery_records WHERE component_id='todo:1'").all()).toEqual(
    []
  );
});

it("首次规范材料和孤立原件通过同一检查点进入另一端，后续完成改期仍是真实增量", async () => {
  let recovered: readonly string[] = [];
  const left = await recurrenceReplica("left", undefined, ":memory:", {
    recoveryRecords: true,
    initialize: db => {
      const id = db
        .prepare("SELECT id FROM todo_item WHERE title='replica-projection-0'")
        .pluck()
        .get() as number;
      db.exec("DELETE FROM todo_recurrence_history");
      db.prepare(
        "INSERT INTO todo_recurrence(id,todo_item_id,type,start_date,create_time,update_time)VALUES(1,?,'daily',?,400,500)"
      ).run(id, dateTime("2026-01-01"));
      db.prepare(
        "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,create_time)VALUES(1,?,800,700)"
      ).run(dateTime("2026-02-01"));
      legacy(db, 220, true);
      const result = prepare(db);
      expect(result.unresolved).toEqual([]);
      recovered = result.recovered;
    },
  });
  const right = await recurrenceReplica("right", left.store.checkpoint(), ":memory:", {
    recoveryRecords: true,
  });
  for (const id of recovered) expect(packet(right.db, id)).toEqual(packet(left.db, id));
  expect(right.db.prepare("SELECT * FROM todo_item WHERE id=220").all()).toEqual([]);
  expect(projectionRows(left)).toEqual(projectionRows(right));
  const originalConnection = right.store.driver.db;
  writeState(left, { scheduledAt: "2026-02-05" }, 0, "2026-02-01", 1000);
  await deliver(left, right, true);
  writeState(right, { skipped: true }, 0, "2026-02-01", 2000);
  await deliver(right, left);
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
  expect(projectionRows(left)).toEqual(projectionRows(right));
  expect(projectionRows(right)[0]).toMatchObject({ skipped: 1, completion_created_at: 700 });
  expect(right.store.driver.db).toBe(originalConnection);
  expect(() => prepare(right.db)).toThrow("已有复制会话");
});

it("无规则完成行保全后进入异地检查点，原编号不变成新规则的完成状态", async () => {
  let records: readonly string[] = [];
  const left = await recurrenceReplica("left", undefined, ":memory:", {
      recoveryRecords: true,
      initialize: db => {
        db.prepare(
          "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,skipped,create_time)VALUES(99,?,800,0,700)"
        ).run(dateTime("2026-02-01"));
        const result = prepareOrphanRecurrenceCompletions(db, { source: "legacy-source" });
        expect(result.unresolved).toEqual([]);
        records = result.recovered;
      },
    }),
    right = await recurrenceReplica("right", left.store.checkpoint(), ":memory:", {
      recoveryRecords: true,
    });
  expect(records.length).toBeGreaterThan(0);
  expect(right.db.prepare("SELECT * FROM todo_recurrence_completion").all()).toEqual([]);
  for (const id of records) {
    const read = packet(right.db, id);
    expect(read).toEqual(packet(left.db, id));
    expect(read.header).toMatchObject({
      reason: "recurrence-missing-rule",
      component: "recurrence:99",
    });
    expect(read.values[1]).toEqual({ type: "integer", value: "99" });
    expect(read.values[3]).toEqual({ type: "integer", value: "800" });
  }
  writeState(left, { skipped: true });
  await deliver(left, right);
  expect(projectionRows(left)).toEqual(projectionRows(right));
  expect(projectionRows(right)[0]).toMatchObject({ completed_at: null, skipped: 1 });
  expect(() => prepareOrphanRecurrenceCompletions(right.db, { source: "legacy-source" })).toThrow(
    "已有复制会话"
  );
});

it("无规则完成行的退出失败整体回滚，旧规则别名仍被引用时保持原记录", () => {
  const db = database();
  db.prepare(
    "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,skipped,create_time)VALUES(99,?,800,0,700),(100,?,NULL,1,701)"
  ).run(dateTime("2026-02-01"), dateTime("2026-02-02"));
  const before = material(db);
  db.exec(
    "CREATE TRIGGER orphan_exit_fail BEFORE DELETE ON todo_recurrence_completion WHEN OLD.recurrence_id=99 BEGIN SELECT RAISE(ABORT,'orphan-exit-failure'); END"
  );
  expect(() => prepareOrphanRecurrenceCompletions(db, { source: "legacy-source" })).toThrow(
    "orphan-exit-failure"
  );
  expect(material(db)).toEqual(before);
  db.exec("DROP TRIGGER orphan_exit_fail");
  db.prepare("INSERT INTO todo_schedule_occurrence VALUES(9,'native:99:1','2026-02-01')").run();
  const result = prepareOrphanRecurrenceCompletions(db, { source: "legacy-source" });
  expect(result.unresolved).toEqual([{ recurrence: 99n, reason: expect.any(String) }]);
  expect(db.prepare("SELECT recurrence_id FROM todo_recurrence_completion").pluck().all()).toEqual([
    99,
  ]);
  expect(result.recovered.map(id => packet(db, id).values[1])).toEqual([
    { type: "integer", value: "100" },
  ]);
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  expect(prepareOrphanRecurrenceCompletions(db, { source: "legacy-source" }).unresolved).toEqual(
    result.unresolved
  );
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});

it.each(["owner", "recurrence"] as const)(
  "坏 SQLite %s 地址不能被类型断言当作有效游标或编号",
  kind => {
    const db = database();
    if (kind === "owner") {
      legacy(db, 1);
      db.prepare("UPDATE todo_recurrence SET todo_item_id='invalid-address'").run();
    } else
      db.prepare(
        "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,create_time)VALUES('invalid-address',1,2,3)"
      ).run();
    const before = material(db);
    expect(() =>
      kind === "owner"
        ? prepare(db)
        : prepareOrphanRecurrenceCompletions(db, { source: "legacy-source" })
    ).toThrow("不是整数");
    expect(material(db)).toEqual(before);
  }
);

async function checksum(filename: string) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(filename)) hash.update(bytes);
  return hash.digest("hex");
}
function digest(db: Database.Database, sql: string) {
  const hash = createHash("sha256");
  for (const row of db.prepare(sql).iterate()) hash.update(canonicalJson(row));
  return hash.digest("hex");
}
it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "实际资料只读备份中的孤立原规则保全后同步到异地，健康任务继续增量且原资料库不变",
  async () => {
    const sourcePath = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!sourcePath) throw new Error("只读资料来源未指定");
    const beforeChecksum = await checksum(sourcePath),
      directory = resolve(
        "../../output/replica-business/recurrence-preparation-business",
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
    const raw = new Database(filename);
    const beforeContent = digest(raw, "SELECT * FROM contents ORDER BY id"),
      beforeEvents = digest(raw, "SELECT * FROM calendar_event ORDER BY id"),
      beforeTasks = digest(raw, "SELECT * FROM todo_item ORDER BY id"),
      originalTaskIds = raw.prepare("SELECT id FROM todo_item").pluck().all() as number[];
    const orphanRows = raw
      .prepare(
        "SELECT r.* FROM todo_recurrence r LEFT JOIN todo_item i ON i.id=r.todo_item_id WHERE i.id IS NULL ORDER BY r.id"
      )
      .safeIntegers(true)
      .all();
    raw.close();
    expect(orphanRows.length).toBeGreaterThan(0);
    let recovered: readonly string[] = [];
    const left = await recurrenceReplica("left", undefined, filename, {
        count: 3,
        recoveryRecords: true,
        initialize: db => {
          const result = prepare(db);
          const completions = prepareOrphanRecurrenceCompletions(db, { source: "legacy-source" });
          expect(result.unresolved).toEqual([]);
          expect(result.hasMore).toBe(false);
          expect(completions.unresolved).toEqual([]);
          expect(completions.hasMore).toBe(false);
          recovered = [...result.recovered, ...completions.recovered];
        },
      }),
      right = await recurrenceReplica(
        "right",
        left.store.checkpoint(),
        join(directory, "right.db"),
        { recoveryRecords: true }
      );
    const originalPackets = recovered.map(id => packet(right.db, id));
    for (const row of orphanRows as Record<string, unknown>[]) {
      const recovered = originalPackets.find(
        record =>
          record.header.table === "todo_recurrence" &&
          record.values[0]?.type === "integer" &&
          record.values[0].value === String(row.id)
      );
      if (!recovered) throw new Error("原孤立规则未保全到接收方");
      expect(
        Object.fromEntries(
          recovered.header.columns.map((column, index) => {
            const value = recovered.values[index];
            return [
              column.name,
              value.type === "integer"
                ? BigInt(value.value)
                : value.type === "null"
                  ? null
                  : value.type === "text"
                    ? new TextDecoder("utf-8", { fatal: true }).decode(value.bytes)
                    : value,
            ];
          })
        )
      ).toEqual(row);
    }
    for (let at = 0; at < 3; at++) {
      writeState(left, { completed: true }, at);
      writeState(right, { scheduledAt: "2026-02-07" }, at);
    }
    await deliver(left, right, true);
    await deliver(right, left);
    for (const id of recovered) expect(packet(right.db, id)).toEqual(packet(left.db, id));
    expect(projectionRows(left)).toEqual(projectionRows(right));
    expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
    expect(digest(left.db, "SELECT * FROM contents ORDER BY id")).toBe(beforeContent);
    expect(digest(left.db, "SELECT * FROM calendar_event ORDER BY id")).toBe(beforeEvents);
    expect(
      digest(
        left.db,
        `SELECT * FROM todo_item WHERE id IN(${originalTaskIds.join(",")}) ORDER BY id`
      )
    ).toBe(beforeTasks);
    for (const replica of [left, right]) {
      expect(replica.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(replica.db.pragma("foreign_key_check")).toEqual([]);
    }
    expect(await checksum(sourcePath)).toBe(beforeChecksum);
    expect(owner(left).todoId).not.toBe(220);
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          sourcePath,
          sourceChecksum: beforeChecksum,
          sourceUnchanged: true,
          originalContentUnchanged: true,
          originalTasksUnchanged: true,
          originalEventsUnchanged: true,
          orphanRulesPreserved: orphanRows.length,
          recoveryRecords: recovered.length,
          newCanonicalTasks: 3,
          incrementalTransactions: 6,
          logicalVersionsEqual: true,
          projectionEqual: true,
          integrity: true,
          scope:
            "isolated real-library recurrence facts and recovery records; not full-library or production activation",
        },
        null,
        2
      )
    );
  },
  90000
);
