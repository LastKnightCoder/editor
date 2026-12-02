// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import { canonicalJson } from "@tau/db-schema/replication";
import { readTaskRecurrenceRule } from "@tau/shared/task-assistant";
import { dateTime, localDate } from "../../main/modules/task-assistant/common";
import TodoRecurrenceTable from "../../main/modules/tables/todo-recurrence";
import TodoRecurrenceCompletionTable from "../../main/modules/tables/todo-recurrence-completion";
import {
  independentSegments,
  independentStates,
  storeSegments,
} from "../../main/modules/task-assistant/recurrence";
import {
  closeRecurrenceReplicas,
  deliver,
  initialRule,
  owner,
  projectionRows,
  recurrenceReplica,
  writeRule,
  writeState,
} from "./recurrence-projection-fixture";

afterEach(closeRecurrenceReplicas);

it("原停止入口先删除读取规则时仍清理已接管完成缓存，历史完成时间继续保留", async () => {
  const source = await recurrenceReplica("a"),
    target = await recurrenceReplica("z", source.store.checkpoint());
  const id = source.db.prepare("SELECT id FROM todo_recurrence").pluck().get() as number;
  const now = Date.parse("2026-06-01T12:00:00Z"),
    clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    TodoRecurrenceCompletionTable.completeRecurrence(source.db, {
      recurrenceId: id,
      scheduledDate: dateTime("2026-02-01"),
      originalOccurrence: true,
    });
    source.store.write(() => TodoRecurrenceTable.deleteRecurrence(source.db, { id }));
    await deliver(source, target);
    for (const replica of [source, target]) {
      expect(replica.db.prepare("SELECT * FROM todo_recurrence").all()).toEqual([]);
      expect(replica.db.prepare("SELECT * FROM todo_recurrence_completion").all()).toEqual([]);
      expect(Object.values(independentStates(replica.db, owner(replica)))).toEqual([
        expect.objectContaining({ completedAt: now, completionCreatedAt: now }),
      ]);
    }
  } finally {
    clock.mockRestore();
  }
});

it("已接管的缺失或陈旧完成缓存不改写规范创建时间，也不能反向复活已取消状态", async () => {
  const source = await recurrenceReplica("a"),
    params = {
      recurrenceId: source.db.prepare("SELECT id FROM todo_recurrence").pluck().get() as number,
      scheduledDate: dateTime("2026-02-01"),
      originalOccurrence: true,
    };
  const clock = vi.spyOn(Date, "now").mockReturnValue(5000);
  try {
    TodoRecurrenceCompletionTable.completeRecurrence(source.db, params);
    source.store.driver.db.exec("DELETE FROM todo_recurrence_completion");
    clock.mockReturnValue(6000);
    expect(TodoRecurrenceCompletionTable.completeRecurrence(source.db, params).createTime).toBe(
      5000
    );
    TodoRecurrenceCompletionTable.uncompleteRecurrence(source.db, params);
    source.store.driver.db
      .prepare(
        "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,create_time)VALUES(?,?,1,1)"
      )
      .run(params.recurrenceId, params.scheduledDate);
    const key = `${independentSegments(source.db, owner(source))[0].seriesId}/2026-02-01`;
    expect(independentStates(source.db, owner(source))[key]).toMatchObject({
      completedAt: null,
      skipped: false,
      completionCreatedAt: 5000,
    });
    clock.mockReturnValue(3000);
    expect(TodoRecurrenceCompletionTable.completeRecurrence(source.db, params).createTime).toBe(
      3000
    );
    expect(independentStates(source.db, owner(source))[key]).toMatchObject({
      completedAt: 3000,
      completionCreatedAt: 3000,
    });
  } finally {
    clock.mockRestore();
  }
});

it("未决旧完成行保留编号，不被新建读取规则串绑或随规范事实删除", async () => {
  const source = await recurrenceReplica("a", undefined, ":memory:", {
    initialize: db =>
      db
        .prepare(
          "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,create_time)VALUES(1,?,700,600)"
        )
        .run(dateTime("2026-02-01")),
  });
  const retained = source.db
    .prepare("SELECT * FROM todo_recurrence_completion WHERE recurrence_id=1")
    .get();
  expect(source.db.prepare("SELECT id FROM todo_recurrence").pluck().get()).not.toBe(1);
  writeState(source, { completed: true });
  expect(projectionRows(source)[0]).toMatchObject({
    completed_at: 1000,
    completion_created_at: 1000,
  });
  source.store.write(db =>
    db.exec("DELETE FROM todo_occurrence_override;DELETE FROM todo_recurrence_history")
  );
  expect(source.db.prepare("SELECT * FROM todo_recurrence_completion").all()).toEqual([retained]);
});

it("完成、跳过、取消和再次完成保留各自记录生命期，取消不会在接收端生成空行", async () => {
  const left = await recurrenceReplica("a"),
    right = await recurrenceReplica("z", left.store.checkpoint());
  const observed: unknown[] = [];
  left.store.onCommitted(change => {
    if (change.tables.includes("todo_recurrence_completion"))
      observed.push(
        left.db.prepare("SELECT create_time FROM todo_recurrence_completion").pluck().get() ?? null
      );
  });
  const params = {
    recurrenceId: left.db.prepare("SELECT id FROM todo_recurrence").pluck().get() as number,
    scheduledDate: dateTime("2026-02-01"),
    originalOccurrence: true,
  };
  const clock = vi.spyOn(Date, "now").mockReturnValue(5000);
  try {
    TodoRecurrenceCompletionTable.completeRecurrence(left.db, params);
    clock.mockReturnValue(6000);
    TodoRecurrenceCompletionTable.skipRecurrence(left.db, params);
    await deliver(left, right);
    expect(projectionRows(right)[0]).toMatchObject({ skipped: 1, completion_created_at: 5000 });
    clock.mockReturnValue(7000);
    TodoRecurrenceCompletionTable.uncompleteRecurrence(left.db, params);
    await deliver(left, right);
    expect(right.db.prepare("SELECT * FROM todo_recurrence_completion").all()).toEqual([]);
    expect(independentStates(right.db, owner(right))).toEqual(
      expect.objectContaining({
        [`${independentSegments(right.db, owner(right))[0].seriesId}/2026-02-01`]:
          expect.objectContaining({ completedAt: null, skipped: false, completionCreatedAt: 5000 }),
      })
    );
    clock.mockReturnValue(8000);
    TodoRecurrenceCompletionTable.completeRecurrence(left.db, params);
    await deliver(left, right, true);
    expect(projectionRows(right)[0]).toMatchObject({
      completed_at: 8000,
      completion_created_at: 8000,
    });
    TodoRecurrenceCompletionTable.deleteByRecurrenceId(left.db, {
      recurrenceId: params.recurrenceId,
    });
    await deliver(left, right, true);
    expect(right.db.prepare("SELECT * FROM todo_recurrence_completion").all()).toEqual([]);
    expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
    expect(observed).toEqual([5000, 5000, null, 8000, null]);
  } finally {
    clock.mockRestore();
  }
});

it("旧完成行的创建时间经基线提取和缓存重建保留，不使用更新或接收时间代替", async () => {
  const left = await recurrenceReplica("a", undefined, ":memory:", {
      initialize: db => {
        db.exec("DELETE FROM todo_recurrence_history");
        const item = db.prepare("SELECT id,create_time FROM todo_item LIMIT 1").get() as {
          id: number;
          create_time: number;
        };
        db.prepare(
          "INSERT INTO todo_recurrence(id,todo_item_id,type,interval,start_date,create_time,update_time) VALUES(4000,?,'daily',1,?,400,500)"
        ).run(item.id, dateTime("2026-01-01"));
        db.prepare(
          "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,create_time)VALUES(4000,?,700,600)"
        ).run(dateTime("2026-02-01"));
        db.transaction(() =>
          storeSegments(
            db,
            { kind: "todo", todoId: item.id, createdAt: item.create_time },
            independentSegments(db, { kind: "todo", todoId: item.id, createdAt: item.create_time })
          )
        )();
      },
    }),
    right = await recurrenceReplica("z", left.store.checkpoint());
  expect(projectionRows(right)[0]).toMatchObject({ completed_at: 700, completion_created_at: 600 });
  const frames = right.store.frames();
  right.store.driver.db.exec("DELETE FROM todo_recurrence_completion");
  right.store.refreshProjections();
  expect(projectionRows(right)[0]).toMatchObject({ completed_at: 700, completion_created_at: 600 });
  expect(right.store.frames()).toEqual(frames);
});

it("普通完成入口在读取行写入失败时回滚规范状态与发件，不留下半条完成记录", async () => {
  const source = await recurrenceReplica("a"),
    notices: unknown[] = [];
  source.store.onCommitted(change => notices.push(change));
  const params = {
    recurrenceId: source.db.prepare("SELECT id FROM todo_recurrence").pluck().get() as number,
    scheduledDate: dateTime("2026-02-01"),
    originalOccurrence: true,
  };
  source.store.driver.db.exec(
    "CREATE TRIGGER reject_completion BEFORE INSERT ON todo_recurrence_completion BEGIN SELECT RAISE(ABORT,'completion-write-failure'); END;"
  );
  expect(() =>
    TodoRecurrenceCompletionTable.completeRecurrence(source.db, {
      ...params,
      recurrenceId: params.recurrenceId + 1000,
    })
  ).toThrow("地址已变化");
  expect(() => TodoRecurrenceCompletionTable.completeRecurrence(source.db, params)).toThrow(
    "completion-write-failure"
  );
  expect(source.db.prepare("SELECT * FROM todo_occurrence_override").all()).toEqual([]);
  expect(source.store.frames()).toEqual([]);
  expect(notices).toEqual([]);
  source.store.driver.db.exec("DROP TRIGGER reject_completion");
  TodoRecurrenceCompletionTable.completeRecurrence(source.db, params);
  expect(source.db.prepare("SELECT COUNT(*) FROM todo_recurrence_completion").pluck().get()).toBe(
    1
  );
  source.store.driver.db.exec("UPDATE todo_occurrence_override SET state_json='[]'");
  expect(() => independentStates(source.db, owner(source))).toThrow("原资料保留");
  expect(source.db.prepare("SELECT state_json FROM todo_occurrence_override").pluck().get()).toBe(
    "[]"
  );
});

it("原规则更新和停止入口同事务保存来源时间，异地停止不丢失历史元数据", async () => {
  const context = { day: "2026-06-01" },
    left = await recurrenceReplica("a", undefined, ":memory:", { context }),
    right = await recurrenceReplica("z", left.store.checkpoint(), ":memory:", { context });
  const id = left.db.prepare("SELECT id FROM todo_recurrence").pluck().get() as number;
  const now = Date.parse("2026-06-01T12:00:00Z"),
    clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    left.store.write(() => TodoRecurrenceTable.updateRecurrence(left.db, { id, interval: 2 }));
    expect(
      left.db
        .prepare(
          "SELECT rule_create_time,rule_update_time FROM todo_recurrence_history WHERE effective_date='2026-06-01'"
        )
        .get()
    ).toEqual({ rule_create_time: 100, rule_update_time: now });
    context.day = "2026-06-02";
    clock.mockReturnValue(now + 86400000);
    left.store.write(() => TodoRecurrenceTable.deleteRecurrence(left.db, { id }));
    expect(
      left.db
        .prepare(
          "SELECT rule_json,rule_create_time,rule_update_time FROM todo_recurrence_history WHERE effective_date='2026-06-02'"
        )
        .get()
    ).toEqual({ rule_json: null, rule_create_time: 100, rule_update_time: now + 86400000 });
  } finally {
    clock.mockRestore();
  }
  await deliver(left, right, true);
  expect(right.db.prepare("SELECT * FROM todo_recurrence").all()).toEqual([]);
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
});

it("只安排未来变更时，首次提取的当前旧基线不被准备时钟改写", async () => {
  const source = await recurrenceReplica("a", undefined, ":memory:", {
    initialize: db => {
      db.exec("DELETE FROM todo_recurrence_history");
      db.prepare(
        "INSERT INTO todo_recurrence(todo_item_id,type,interval,start_date,create_time,update_time) SELECT id,'daily',1,?,400,500 FROM todo_item LIMIT 1"
      ).run(dateTime("2026-01-01"));
    },
  });
  writeRule(source, "9999-01-01", { ...initialRule, type: "monthly", monthDay: 12 });
  expect(
    source.db
      .prepare(
        "SELECT rule_create_time,rule_update_time FROM todo_recurrence_history WHERE effective_date='2026-01-01'"
      )
      .get()
  ).toEqual({ rule_create_time: 400, rule_update_time: 500 });
  expect(source.db.prepare("SELECT create_time,update_time FROM todo_recurrence").get()).toEqual({
    create_time: 400,
    update_time: 500,
  });
});

it("旧规则抽出的基线保留原创建修改时间，后续规则及仅时间增量在异地准确还原", async () => {
  const left = await recurrenceReplica("a", undefined, ":memory:", {
      initialize: db => {
        db.exec("DELETE FROM todo_recurrence_history");
        db.prepare(
          "INSERT INTO todo_recurrence(todo_item_id,type,interval,start_date,create_time,update_time) SELECT id,'daily',1,?,400,500 FROM todo_item LIMIT 1"
        ).run(dateTime("2026-01-01"));
      },
    }),
    right = await recurrenceReplica("z", left.store.checkpoint());
  const now = Date.parse("2026-06-01T12:00:00Z"),
    clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    writeRule(left, "2026-03-01", { ...initialRule, type: "weekly", weekdays: [1] });
  } finally {
    clock.mockRestore();
  }
  expect(
    left.db
      .prepare(
        "SELECT rule_create_time,rule_update_time FROM todo_recurrence_history WHERE effective_date='2026-01-01'"
      )
      .get()
  ).toEqual({ rule_create_time: 400, rule_update_time: 500 });
  await deliver(left, right);
  expect(right.db.prepare("SELECT create_time,update_time FROM todo_recurrence").get()).toEqual({
    create_time: 400,
    update_time: now,
  });
  left.store.write(db =>
    db
      .prepare(
        "UPDATE todo_recurrence_history SET rule_update_time=? WHERE effective_date='2026-03-01'"
      )
      .run(now + 100)
  );
  await deliver(left, right);
  expect(
    right.db.prepare("SELECT type,create_time,update_time FROM todo_recurrence").get()
  ).toEqual({ type: "weekly", create_time: 400, update_time: now + 100 });
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
});

it("不同日期的离线规则和完成改期统一成一份历史，接收通知已经能读到对应投影", async () => {
  const left = await recurrenceReplica("a"),
    right = await recurrenceReplica("z", left.store.checkpoint());
  writeRule(left, "2026-03-01", { ...initialRule, type: "weekly", interval: 2, weekdays: [1, 3] });
  writeRule(right, "2026-04-01", { ...initialRule, type: "monthly", monthDay: 12 });
  writeState(left, { completed: true });
  writeState(right, { scheduledAt: "2026-02-05" });
  const seen: unknown[] = [];
  right.store.onCommitted(change => {
    if (change.origin === "remote")
      seen.push({ tables: change.tables, rows: projectionRows(right) });
  });
  await deliver(left, right, true);
  await deliver(right, left);
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
  expect(projectionRows(left)).toEqual(projectionRows(right));
  const row = projectionRows(right)[0];
  expect(row).toMatchObject({ type: "monthly", month_day: 12, completed_at: 1000, skipped: 0 });
  const dates = right.db
    .prepare(
      "SELECT c.scheduled_date FROM todo_recurrence_completion c JOIN todo_recurrence r ON r.id=c.recurrence_id WHERE r.todo_item_id=?"
    )
    .pluck()
    .all(owner(right).todoId) as number[];
  expect(dates.map(localDate)).toEqual(["2026-02-01"]);
  expect(seen).toEqual([
    expect.objectContaining({
      rows: projectionRows(right),
      tables: expect.arrayContaining(["todo_recurrence_completion", "todo_occurrence_override"]),
    }),
  ]);
  const facts = canonicalJson(right.store.logicalRows()),
    frames = right.store.frames(),
    stamp = right.store.driver.stamp();
  right.store.reconcile();
  expect(right.store.driver.stamp()).toBe(stamp);
  expect(canonicalJson(right.store.logicalRows())).toBe(facts);
  expect(right.store.frames()).toEqual(frames);
});

it("停用和本机日期变化只改变读取行，历史例外保留且未来规则可在原连接恢复", async () => {
  const context = { day: "2026-06-01" },
    source = await recurrenceReplica("a", undefined, ":memory:", { context });
  writeState(source, { completed: true });
  writeRule(source, "2026-06-01", null);
  expect(projectionRows(source)[0]).toMatchObject({ type: null, completed_at: null });
  writeRule(source, "2026-07-01", { ...initialRule, type: "monthly", monthDay: 9 });
  expect(projectionRows(source)[0]).toMatchObject({ type: "monthly", month_day: 9 });
  const facts = canonicalJson(source.store.logicalRows()),
    frames = source.store.frames();
  context.day = "2026-02-01";
  source.store.refreshProjections();
  expect(projectionRows(source)[0]).toMatchObject({ type: "daily", completed_at: 1000 });
  expect(canonicalJson(source.store.logicalRows())).toBe(facts);
  expect(source.store.frames()).toEqual(frames);
  const handle = source.store.driver.db;
  context.day = "2026-06-01";
  source.store.refreshProjections();
  expect(source.store.driver.db).toBe(handle);
  expect(source.db.prepare("SELECT COUNT(*) FROM todo_occurrence_override").pluck().get()).toBe(1);
});

it("派生写入故障整体回滚并保留收件，重试后一次通知且只更新相关待办", async () => {
  const left = await recurrenceReplica("a", undefined, ":memory:", { count: 2 }),
    right = await recurrenceReplica("z", left.store.checkpoint());
  const untouched = owner(right, 1);
  right.store.driver.db.exec(
    `CREATE TRIGGER reject_unrelated_projection BEFORE UPDATE ON todo_recurrence WHEN OLD.todo_item_id=${untouched.todoId} BEGIN SELECT RAISE(ABORT,'unrelated-projection'); END; CREATE TRIGGER reject_current_projection BEFORE UPDATE ON todo_recurrence WHEN NEW.type='weekly' BEGIN SELECT RAISE(ABORT,'projection-write-failure'); END;`
  );
  const before = projectionRows(right),
    facts = canonicalJson(right.store.logicalRows()),
    notices: unknown[] = [];
  right.store.onCommitted(change => notices.push(change));
  writeRule(left, "2026-03-01", { ...initialRule, type: "weekly", weekdays: [2] });
  for (const frame of left.store.frames()) await right.store.receive(frame);
  expect(() => right.store.reconcile()).toThrow("projection-write-failure");
  expect(projectionRows(right)).toEqual(before);
  expect(canonicalJson(right.store.logicalRows())).toBe(facts);
  expect(notices).toEqual([]);
  expect(right.db.prepare("SELECT status FROM replica_inbox").pluck().get()).toBe("received");
  right.store.driver.db.exec("DROP TRIGGER reject_current_projection");
  right.store.reconcile();
  expect(projectionRows(right)[0]).toMatchObject({ type: "weekly", weekdays: "[2]" });
  expect(notices).toHaveLength(1);
});

it("删除最后的规范事实清理已接管投影，未接管的孤立旧规则原样保全", async () => {
  const source = await recurrenceReplica("a", undefined, ":memory:", {
    initialize: db =>
      db.exec(
        "INSERT INTO todo_recurrence(id,todo_item_id,type,interval,start_date,create_time,update_time) VALUES(9000,999999,'daily',1,0,3,4)"
      ),
  });
  const before = source.db.prepare("SELECT * FROM todo_recurrence WHERE id=9000").get(),
    target = await recurrenceReplica("z", source.store.checkpoint());
  writeState(source, { completed: true });
  await deliver(source, target);
  source.store.write(db =>
    db.exec("DELETE FROM todo_occurrence_override;DELETE FROM todo_recurrence_history")
  );
  await deliver(source, target);
  expect(source.db.prepare("SELECT * FROM todo_recurrence WHERE id=9000").get()).toEqual(before);
  expect(target.db.prepare("SELECT * FROM todo_recurrence").all()).toEqual([]);
  expect(target.db.prepare("SELECT * FROM todo_recurrence_completion").all()).toEqual([]);
  expect(target.db.prepare("SELECT * FROM todo_recurrence_projection_state").all()).toEqual([]);
  expect(canonicalJson(source.store.logicalRows())).toBe(canonicalJson(target.store.logicalRows()));
});

it("非法规则在事实准入时隔离，独立待办编辑继续同步且不触发投影崩溃", async () => {
  const source = await recurrenceReplica("bad", undefined, ":memory:", { permissive: true }),
    target = await recurrenceReplica("z", source.store.checkpoint());
  source.store.write(db => db.exec("UPDATE todo_recurrence_history SET rule_json='[]'"));
  source.store.write(db => db.exec("UPDATE todo_item SET title='independent-edit'"));
  await deliver(source, target, true);
  expect(target.db.prepare("SELECT title FROM todo_item").pluck().get()).toBe("independent-edit");
  expect(target.db.prepare("SELECT type FROM todo_recurrence").pluck().get()).toBe("daily");
  expect(target.store.outcomes()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        event: "bad#1",
        status: "conflict",
        reason: "invalid-codec:task-recurrence@1",
      }),
      expect.objectContaining({ event: "bad#2", status: "applied" }),
    ])
  );
  for (const value of [
    { ...initialRule, interval: 0 },
    { ...initialRule, startDate: "2026-02-30" },
    { ...initialRule, endDate: "2025-01-01" },
  ])
    expect(() => readTaskRecurrenceRule(value)).toThrow();
});

it("尚未转成事实的遗留完成材料明确拒绝接管，来源行不被静默重建抹掉", async () => {
  await expect(
    recurrenceReplica("a", undefined, ":memory:", {
      initialize: db => {
        db.exec(
          "INSERT INTO todo_recurrence(id,todo_item_id,type,interval,start_date,create_time,update_time) SELECT 8000,id,'daily',1,0,1,1 FROM todo_item LIMIT 1"
        );
      },
    })
  ).rejects.toThrow("遗留周期规则尚未完成事实准备");
  await expect(
    recurrenceReplica("b", undefined, ":memory:", {
      initialize: db =>
        db
          .prepare(
            "INSERT INTO todo_recurrence(id,todo_item_id,type,interval,start_date,create_time,update_time) SELECT 8000,id,'daily',1,?,400,500 FROM todo_item LIMIT 1"
          )
          .run(dateTime("2026-01-01")),
    })
  ).rejects.toThrow("遗留周期规则尚未完成事实准备");
  await expect(
    recurrenceReplica("c", undefined, ":memory:", {
      initialize: db => {
        db.prepare(
          "INSERT INTO todo_recurrence(id,todo_item_id,type,interval,start_date,create_time,update_time) SELECT 8000,id,'daily',1,?,400,500 FROM todo_item LIMIT 1"
        ).run(dateTime("2026-01-01"));
        db.exec(
          "UPDATE todo_recurrence_history SET rule_create_time=400,rule_update_time=500; INSERT INTO todo_occurrence_override SELECT todo_item_id,todo_created_at,series_id,'2026-02-01','{\"completedAt\":700,\"skipped\":false}',900 FROM todo_recurrence_history;"
        );
        db.prepare(
          "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,create_time) VALUES(8000,?,700,600)"
        ).run(dateTime("2026-02-01"));
      },
    })
  ).rejects.toThrow("遗留周期完成行尚未完成事实准备");
});
