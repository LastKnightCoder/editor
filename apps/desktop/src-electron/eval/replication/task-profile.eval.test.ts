// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, createReadStream } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import taskDeclarations from "@tau/db-schema/schema/main/50_learning.replication";
import reminderDeclarations from "@tau/db-schema/schema/main/51_task_assistant.replication";
import recoveryDeclarations from "@tau/db-schema/schema/main/57_recovery_records.replication";
import { prepareLegacyPomodoroColumns } from "../../main/modules/database-replication/prepare-pomodoro-columns";
import {
  canonicalJson,
  compileReplicationProfile,
  type ReplicaCheckpoint,
  type TablePolicy,
} from "@tau/db-schema/replication";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import ItemReminderTable from "../../main/modules/tables/item-reminder";
import TodoItemTable from "../../main/modules/tables/todo-item";
import TodoGroupTable from "../../main/modules/tables/todo-group";
import TodoCalendarSyncTable from "../../main/modules/tables/todo-calendar-sync";
import { patchOccurrenceState, type TaskOccurrenceState } from "@tau/shared/task-assistant";
import {
  independentSegments,
  independentStates,
  storeSegments,
} from "../../main/modules/task-assistant/recurrence";
import {
  requireMainReplicationPolicies,
  MainReplicationNotReady,
} from "@tau/db-schema/main-replication";

const stores: ReplicaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
});
// 此夹具只验证旧待办／日程权威，不随同文件其他业务声明扩大资料范围。
const taskTables = new Set([
  "todo_group",
  "todo_item",
  "todo_note_link",
  "todo_recurrence",
  "todo_recurrence_completion",
  "todo_calendar_mapping",
  "calendar_group",
  "calendar",
  "calendar_event",
  "pomodoro_presets",
]);
const declarations = Object.fromEntries([
  ...Object.entries(taskDeclarations).filter(([name]) => taskTables.has(name)),
  ...Object.entries(reminderDeclarations),
  ...Object.entries(recoveryDeclarations),
]);
async function make(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  filename = ":memory:",
  tasks = 1,
  excluded: readonly string[] = []
) {
  const db = new Database(filename);
  ensureMainSchema(db);
  if (!db.prepare("SELECT 1 FROM replica_state LIMIT 1").get()) {
    let pages = 0;
    while (prepareLegacyPomodoroColumns(db, { source: "task-profile" }).hasMore)
      if (++pages > 10000) throw new Error("任务资料的退役列准备没有推进");
  }
  if (!checkpoint && !db.prepare("SELECT 1 FROM todo_item LIMIT 1").get()) {
    db.exec(`INSERT INTO todo_group(id,title,create_time,update_time)VALUES(10,'work',1,1);
    INSERT INTO todo_item(id,group_id,title,create_time,update_time)VALUES(20,10,'task',2,2);
    INSERT INTO calendar_group(id,name,create_time,update_time)VALUES(30,'calendars',3,3);
    INSERT INTO calendar(id,title,color,group_id,create_time,update_time)VALUES(40,'calendar','blue',30,4,4);
    INSERT INTO calendar_event(id,calendar_id,title,start_date,start_time,end_time,create_time,update_time)VALUES(50,40,'event',0,60,120,5,5);`);
    for (let at = 1; at < tasks; at++)
      db.prepare(
        "INSERT INTO todo_item(group_id,title,create_time,update_time)VALUES(10,?,2,2)"
      ).run(`task-${at}`);
  }
  const driver = new ReplicaDriver({}, db);
  const policies: Record<string, TablePolicy> = Object.fromEntries(
    readReplicationCatalog(db).map(table => [
      table.name,
      Object.hasOwn(declarations, table.name)
        ? declarations[table.name as keyof typeof declarations].policy
        : { scope: "local" },
    ])
  );
  policies.todo_note_link = { scope: "local" };
  for (const table of excluded) policies[table] = { scope: "local" };
  // 这里验证任务关系、状态与提醒；正文权威仍由单独的发布屏障接线，不能假装已覆盖。
  for (const [table, column] of [
    ["todo_item", "description_content_id"],
    ["calendar", "description_content_id"],
    ["calendar_event", "detail_content_id"],
  ]) {
    const policy = policies[table];
    if (!policy) throw new Error("任务声明缺失");
    policies[table] = {
      ...policy,
      columnScopes: { ...policy.columnScopes, [column]: "local" },
      references: policy.references?.filter(reference => !reference.columns.includes(column)),
    };
  }
  let store: ReplicaStore;
  try {
    store = await ReplicaStore.open(
      driver,
      { source: "task-profile", epoch: "epoch", actor },
      policies,
      checkpoint,
      undefined,
      standardReplicaCodecs
    );
  } catch (error) {
    driver.close();
    throw error;
  }
  stores.push(store);
  return { store, db: managedReplicaDatabase(store) };
}
async function receive(target: ReplicaStore, source: ReplicaStore, reverse = false) {
  const frames = source.frames();
  if (reverse) frames.reverse();
  for (const frame of frames) expect(await target.receive(frame)).toBe("known");
  target.reconcile();
}
function id(db: Database.Database, table: string, title: string) {
  const row = db.prepare(`SELECT id FROM ${table} WHERE title=?`).pluck().get(title);
  if (typeof row !== "number") throw new Error("测试目标不存在");
  return row;
}

it("待办与日历声明连同正文目标可编译，但未完成的全库契约仍明确拒绝正式启用", async () => {
  const db = new Database(":memory:");
  ensureMainSchema(db);
  try {
    const catalog = readReplicationCatalog(db),
      policies: Record<string, TablePolicy> = Object.fromEntries(
        catalog.map(table => [
          table.name,
          Object.hasOwn(declarations, table.name)
            ? declarations[table.name as keyof typeof declarations].policy
            : { scope: "local" },
        ])
      );
    const contents = catalog.find(table => table.name === "contents");
    if (!contents) throw new Error("正文目标缺失");
    // 这里只核验声明闭包，未把正文状态接收替换成标量同步。
    policies.contents = {
      triggerRoles: Object.fromEntries(
        contents.triggers.map(trigger => [trigger.name, "fact" as const])
      ),
    };
    const profile = await compileReplicationProfile(catalog, policies, async bytes =>
      createHash("sha256").update(bytes).digest("hex")
    );
    const reminder = profile.tables.find(table => table.name === "item_reminder"),
      task = profile.tables.find(table => table.name === "todo_item");
    expect(
      reminder?.fields.some(
        field =>
          field.reference?.variants?.event === "calendar_event" &&
          field.reference.variants.todo === "todo_item"
      )
    ).toBe(true);
    expect(task?.fields.some(field => field.reference?.table === "contents")).toBe(true);
    expect(() => requireMainReplicationPolicies(catalog)).toThrow(MainReplicationNotReady);
  } finally {
    db.close();
  }
});

it("两端首次创建同一任务的重复规则及同次完成槽位，按存储声明合成单一规则与状态", async () => {
  const left = await make("a"),
    right = await make("z", left.store.checkpoint());
  for (const endpoint of [left, right]) {
    const task = id(endpoint.db, "todo_item", "task");
    endpoint.store.write(db =>
      db
        .prepare(
          "INSERT INTO todo_recurrence(todo_item_id,type,interval,start_date,create_time,update_time)VALUES(?,'daily',?,0,6,6)"
        )
        .run(task, endpoint === left ? 1 : 2)
    );
    endpoint.store.write(db =>
      db
        .prepare(
          "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,skipped,create_time)VALUES((SELECT id FROM todo_recurrence WHERE todo_item_id=?),7,?, ?,8)"
        )
        .run(task, endpoint === left ? 9 : null, endpoint === left ? 0 : 1)
    );
  }
  await receive(left.store, right.store, true);
  await receive(right.store, left.store);
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
  expect(left.store.outcomes()).toEqual(right.store.outcomes());
  for (const endpoint of [left, right]) {
    expect(endpoint.db.prepare("SELECT type,interval FROM todo_recurrence").all()).toEqual([
      { type: "daily", interval: 2 },
    ]);
    expect(
      endpoint.db
        .prepare("SELECT scheduled_date,completed_at,skipped FROM todo_recurrence_completion")
        .all()
    ).toEqual([{ scheduled_date: 7, completed_at: null, skipped: 1 }]);
    expect(endpoint.db.pragma("foreign_key_check")).toEqual([]);
  }
});

it("原提醒 API 在待办与日程同号时通过全局引用区分拥有者，并发主提醒接收不再误删", async () => {
  const left = await make("a"),
    right = await make("z", left.store.checkpoint());
  const task = id(left.db, "todo_item", "task"),
    event = id(left.db, "calendar_event", "event");
  left.db.transaction(() => {
    ItemReminderTable.setTodoReminders(left.db, task, [60000, 120000]);
    ItemReminderTable.replace(left.db, "event", event, [300000]);
  })();
  await receive(right.store, left.store);
  const remoteTask = id(right.db, "todo_item", "task");
  left.store.write(db =>
    db.prepare("UPDATE todo_item SET remind_before=90000 WHERE id=?").run(task)
  );
  right.db.transaction(() => ItemReminderTable.replace(right.db, "todo", remoteTask, [180000]))();
  await receive(left.store, right.store, true);
  await receive(right.store, left.store);
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
  for (const endpoint of [left, right]) {
    const taskId = id(endpoint.db, "todo_item", "task"),
      eventId = id(endpoint.db, "calendar_event", "event");
    expect(ItemReminderTable.getTodoReminders(endpoint.db, taskId)).toEqual([90000, 180000]);
    expect(ItemReminderTable.list(endpoint.db, "event", eventId)).toEqual([300000]);
    expect(endpoint.db.prepare("SELECT active FROM replica_install_context").pluck().get()).toBe(0);
  }
});

it("并发改动日期与时段选择完整时间元组，普通标题仍独立合并", async () => {
  const left = await make("a"),
    right = await make("z", left.store.checkpoint());
  left.store.write(db =>
    db.exec(
      "UPDATE calendar_event SET start_date=86400000,end_date=86400000,start_time=120,end_time=180"
    )
  );
  right.store.write(db =>
    db.exec(
      "UPDATE calendar_event SET start_date=172800000,end_date=172800000,start_time=240,end_time=300"
    )
  );
  left.store.write(db => db.exec("UPDATE calendar_event SET title='renamed'"));
  await receive(left.store, right.store, true);
  await receive(right.store, left.store);
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
  for (const endpoint of [left, right])
    expect(
      endpoint.db
        .prepare("SELECT title,start_date,end_date,start_time,end_time FROM calendar_event")
        .get()
    ).toEqual({
      title: "renamed",
      start_date: 172800000,
      end_date: 172800000,
      start_time: 240,
      end_time: 300,
    });
});

it("原周期分段方法的离线同日创建合成同一逻辑历史，例外通过各端文本地址关联正确", async () => {
  const left = await make("a"),
    right = await make("z", left.store.checkpoint());
  const put = (endpoint: Awaited<ReturnType<typeof make>>, seriesId: string, interval: number) => {
    const task = id(endpoint.db, "todo_item", "task");
    endpoint.db.transaction(() =>
      storeSegments(endpoint.db, { kind: "todo", todoId: task, createdAt: 2 }, [
        {
          seriesId,
          effectiveDate: "2026-01-01",
          rule: { type: "daily", interval, startDate: "2026-01-01" },
        },
      ])
    )();
    endpoint.store.write(db =>
      db
        .prepare("INSERT INTO todo_occurrence_override VALUES(?,2,?,'2026-01-02',?,9)")
        .run(
          task,
          seriesId,
          JSON.stringify(
            interval === 1
              ? { completedAt: 8, skipped: false }
              : { completedAt: null, skipped: true }
          )
        )
    );
  };
  put(left, "left-series", 1);
  put(right, "right-series", 2);
  await receive(left.store, right.store, true);
  await receive(right.store, left.store);
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
  expect(left.store.outcomes()).toEqual(right.store.outcomes());
  for (const [endpoint, seriesId] of [
    [left, "left-series"],
    [right, "right-series"],
  ] as const) {
    const task = id(endpoint.db, "todo_item", "task"),
      ref = { kind: "todo" as const, todoId: task, createdAt: 2 };
    const segments = independentSegments(endpoint.db, ref);
    expect(segments).toEqual([
      {
        seriesId,
        effectiveDate: "2026-01-01",
        rule: { type: "daily", interval: 2, startDate: "2026-01-01" },
      },
    ]);
    expect(independentStates(endpoint.db, ref)).toEqual({
      [`${seriesId}/2026-01-02`]: { completedAt: null, skipped: true },
    });
    expect(
      endpoint.db.prepare("SELECT series_id FROM todo_occurrence_override").pluck().get()
    ).toBe(seriesId);
    expect(endpoint.db.pragma("foreign_key_check")).toEqual([]);
  }
});

it("原生业务方法在两端离线首次创建系统目录和日历时共用逻辑槽位，子关系和偏好保留", async () => {
  const left = await make("a"),
    right = await make("z", left.store.checkpoint());
  const ensure = (endpoint: Awaited<ReturnType<typeof make>>) =>
    endpoint.db.transaction(() => {
      TodoGroupTable.ensureSystemGroups(endpoint.db);
      return TodoCalendarSyncTable.ensureTodoCalendars(endpoint.db);
    })();
  const a = ensure(left),
    b = ensure(right);
  left.store.write(db =>
    db.prepare("UPDATE calendar SET color='purple',visible=0,pinned=1 WHERE id=?").run(a.deadline)
  );
  right.store.write(db =>
    db.prepare("UPDATE calendar SET title='自定义截止标题' WHERE id=?").run(b.deadline)
  );
  await receive(left.store, right.store, true);
  await receive(right.store, left.store);
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
  expect(left.store.outcomes()).toEqual(right.store.outcomes());
  for (const endpoint of [left, right]) {
    expect(
      endpoint.db
        .prepare("SELECT system_type FROM todo_group WHERE is_system=1 ORDER BY system_type")
        .pluck()
        .all()
    ).toEqual(["all", "deadline", "normal", "recurring"]);
    expect(
      endpoint.db
        .prepare(
          "SELECT child.system_key,parent.system_key AS parent_key FROM calendar_group child JOIN calendar_group parent ON parent.id=child.parent_group_id WHERE child.system_key='calendar:todos'"
        )
        .get()
    ).toEqual({ system_key: "calendar:todos", parent_key: "calendar:system" });
    const current = ensure(endpoint);
    expect(
      endpoint.db
        .prepare("SELECT title,color,visible,pinned FROM calendar WHERE id=?")
        .get(current.deadline)
    ).toEqual({ title: "自定义截止标题", color: "purple", visible: 0, pinned: 1 });
    expect(
      endpoint.db
        .prepare("SELECT count(*) FROM calendar WHERE system_key='todo:deadline'")
        .pluck()
        .get()
    ).toBe(1);
    expect(endpoint.db.pragma("foreign_key_check")).toEqual([]);
  }
});

it("同一周期例外并发完成与改期均保留，删除改期不被另一端未改过的旧值复活", async () => {
  const left = await make("a"),
    task = id(left.db, "todo_item", "task");
  left.db.transaction(() => {
    storeSegments(left.db, { kind: "todo", todoId: task, createdAt: 2 }, [
      {
        seriesId: "initial",
        effectiveDate: "2026-01-01",
        rule: { type: "daily", interval: 1, startDate: "2026-01-01" },
      },
    ]);
    left.db
      .prepare("INSERT INTO todo_occurrence_override VALUES(?,2,'initial','2026-01-02',?,1)")
      .run(task, JSON.stringify({ completedAt: null, skipped: false }));
  })();
  const right = await make("z", left.store.checkpoint());
  await receive(right.store, left.store);
  const state = (endpoint: Awaited<ReturnType<typeof make>>) =>
    JSON.parse(
      endpoint.db.prepare("SELECT state_json FROM todo_occurrence_override").pluck().get() as string
    ) as TaskOccurrenceState;
  const write = (endpoint: Awaited<ReturnType<typeof make>>, value: TaskOccurrenceState) =>
    endpoint.store.write(db =>
      db.prepare("UPDATE todo_occurrence_override SET state_json=?").run(JSON.stringify(value))
    );
  write(left, patchOccurrenceState(state(left), { completed: true }, 10));
  write(right, patchOccurrenceState(state(right), { scheduledAt: "2026-01-06" }, 10));
  await receive(left.store, right.store, true);
  await receive(right.store, left.store);
  for (const endpoint of [left, right])
    expect(state(endpoint)).toEqual({
      completedAt: 10,
      skipped: false,
      completionCreatedAt: 10,
      scheduledAt: "2026-01-06",
    });
  const { scheduledAt, ...withoutSchedule } = state(left);
  expect(scheduledAt).toBe("2026-01-06");
  write(left, withoutSchedule);
  write(right, patchOccurrenceState(state(right), { skipped: true }, 11));
  await receive(left.store, right.store);
  await receive(right.store, left.store, true);
  for (const endpoint of [left, right])
    expect(state(endpoint)).toEqual({ completedAt: null, skipped: true, completionCreatedAt: 10 });
  const before = canonicalJson(left.store.logicalRows()),
    events = left.store.frames();
  expect(() => write(left, { completedAt: 10, skipped: true })).toThrow("周期发生状态无效");
  expect(canonicalJson(left.store.logicalRows())).toBe(before);
  expect(left.store.frames()).toEqual(events);
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
});

it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "实际资料的孤立周期规则阻止完整基线，保全后局部任务与提醒仍正确同步",
  async () => {
    const sourceFile = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!sourceFile) throw new Error("只读来源缺失");
    const directory = resolve(
      "../../output/replica-business/task-profile-business",
      crypto.randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const digest = async () => {
      const hash = createHash("sha256");
      for await (const bytes of createReadStream(sourceFile)) hash.update(bytes);
      return hash.digest("hex");
    };
    const sourceHash = await digest(),
      original = new Database(sourceFile, { readonly: true, fileMustExist: true });
    try {
      await original.backup(join(directory, "a.db"));
    } finally {
      original.close();
    }
    await expect(make("a", undefined, join(directory, "a.db"))).rejects.toThrow(
      "复制外键目标不存在"
    );
    const excluded = [
      "todo_recurrence",
      "todo_recurrence_completion",
      "todo_recurrence_history",
      "todo_occurrence_override",
      "todo_schedule_occurrence",
    ];
    const left = await make("a", undefined, join(directory, "a.db"), 1, excluded),
      right = await make("z", left.store.checkpoint(), join(directory, "z.db"), 1, excluded);
    const source = left.db
      .prepare(
        "SELECT id,title FROM todo_item WHERE type='normal' AND parent_id IS NULL AND is_archived=0 ORDER BY id LIMIT 1"
      )
      .get() as { id: number; title: string } | undefined;
    if (!source) throw new Error("实际资料缺少普通待办");
    const stateDigest = (db: Database.Database) => {
      const hash = createHash("sha256");
      for (const table of ["contents", "operation", ...excluded]) {
        for (const row of db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).raw().iterate())
          hash.update(canonicalJson(row));
      }
      return hash.digest("hex");
    };
    const retained = stateDigest(left.db);
    left.db.transaction(() =>
      TodoItemTable.updateItem(left.db, { id: source.id, title: "isolated-task-profile" })
    )();
    await receive(right.store, left.store);
    const target = id(right.db, "todo_item", "isolated-task-profile");
    right.db.transaction(() => {
      TodoItemTable.toggleCompleteCascade(right.db, { id: target, isCompleted: true });
      ItemReminderTable.replace(right.db, "todo", target, [180000]);
    })();
    left.store.write(db =>
      db.prepare("UPDATE todo_item SET remind_before=90000 WHERE id=?").run(source.id)
    );
    await receive(left.store, right.store, true);
    await receive(right.store, left.store);
    expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
    expect(left.store.outcomes()).toEqual(right.store.outcomes());
    for (const endpoint of [left, right]) {
      const task = id(endpoint.db, "todo_item", "isolated-task-profile");
      expect(ItemReminderTable.getTodoReminders(endpoint.db, task)).toEqual([90000, 180000]);
      expect(
        endpoint.db.prepare("SELECT is_completed FROM todo_item WHERE id=?").pluck().get(task)
      ).toBe(1);
      expect(endpoint.db.pragma("foreign_key_check")).toEqual([]);
      expect(endpoint.db.pragma("integrity_check", { simple: true })).toBe("ok");
    }
    expect(stateDigest(left.db)).toBe(retained);
    expect(await digest()).toBe(sourceHash);
    const summary = {
      directory,
      sourceChecksumUnchanged: true,
      retainedContentAndActivityUnchanged: true,
      unresolvedRecurrenceRowsRetained: true,
      fullProfileRejected: true,
      excludedTables: excluded,
      fullVersionsEqual: true,
      scope:
        "actual user-backup task/calendar rows with task state and reminder API; orphan recurrence and completion plus content references explicitly device-local in fixture; full profile refused, no production activation",
      fullObjectiveComplete: false,
    };
    writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2));
    writeFileSync(
      "../../output/replica-business/task-profile-business-latest.json",
      JSON.stringify(summary, null, 2)
    );
  },
  120000
);

it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "实际任务副本的例外状态保留并发完成和改期，原孤立规则与正文活动不变",
  async () => {
    const sourceFile = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!sourceFile) throw new Error("只读来源缺失");
    const directory = resolve(
      "../../output/replica-business/object-register-business",
      crypto.randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const digest = async () => {
      const hash = createHash("sha256");
      for await (const bytes of createReadStream(sourceFile)) hash.update(bytes);
      return hash.digest("hex");
    };
    const sourceHash = await digest(),
      original = new Database(sourceFile, { readonly: true, fileMustExist: true });
    try {
      await original.backup(join(directory, "left.db"));
    } finally {
      original.close();
    }
    const excluded = ["todo_recurrence", "todo_recurrence_completion"],
      left = await make("a", undefined, join(directory, "left.db"), 1, excluded);
    const source = left.db
      .prepare(
        "SELECT id,create_time FROM todo_item WHERE type='normal' AND parent_id IS NULL AND is_archived=0 ORDER BY id LIMIT 1"
      )
      .get() as { id: number; create_time: number } | undefined;
    if (!source) throw new Error("实际资料缺少普通任务");
    const oldRules = left.db.prepare("SELECT * FROM todo_recurrence ORDER BY id").all() as Record<
      string,
      unknown
    >[];
    const retained = (db: Database.Database) => {
      const hash = createHash("sha256");
      for (const table of ["contents", "operation"])
        for (const row of db.prepare(`SELECT * FROM ${table} ORDER BY id`).raw().iterate())
          hash.update(canonicalJson(row));
      return hash.digest("hex");
    };
    const retainedHash = retained(left.db);
    left.db.transaction(() => {
      TodoItemTable.updateItem(left.db, { id: source.id, title: "isolated-object-register" });
      storeSegments(left.db, { kind: "todo", todoId: source.id, createdAt: source.create_time }, [
        {
          seriesId: "isolated-history",
          effectiveDate: "2026-11-01",
          rule: { type: "daily", interval: 1, startDate: "2026-11-01" },
        },
      ]);
      left.db
        .prepare("INSERT INTO todo_occurrence_override VALUES(?,?,?,'2026-11-29',?,1)")
        .run(
          source.id,
          source.create_time,
          "isolated-history",
          JSON.stringify({ completedAt: null, skipped: false })
        );
    })();
    const right = await make(
      "z",
      left.store.checkpoint(),
      join(directory, "right.db"),
      1,
      excluded
    );
    await receive(right.store, left.store);
    const state = (endpoint: Awaited<ReturnType<typeof make>>) =>
      JSON.parse(
        endpoint.db
          .prepare(
            "SELECT state_json FROM todo_occurrence_override WHERE occurrence_date='2026-11-29'"
          )
          .pluck()
          .get() as string
      ) as TaskOccurrenceState;
    const completedAt = Date.UTC(2026, 10, 29, 12);
    left.store.write(db =>
      db
        .prepare(
          "UPDATE todo_occurrence_override SET state_json=? WHERE occurrence_date='2026-11-29'"
        )
        .run(JSON.stringify(patchOccurrenceState(state(left), { completed: true }, completedAt)))
    );
    right.store.write(db =>
      db
        .prepare(
          "UPDATE todo_occurrence_override SET state_json=? WHERE occurrence_date='2026-11-29'"
        )
        .run(
          JSON.stringify(
            patchOccurrenceState(state(right), { scheduledAt: "2026-12-01" }, completedAt)
          )
        )
    );
    await receive(left.store, right.store, true);
    await receive(right.store, left.store);
    for (const endpoint of [left, right]) {
      expect(state(endpoint)).toEqual({
        completedAt,
        completionCreatedAt: completedAt,
        skipped: false,
        scheduledAt: "2026-12-01",
      });
      expect(endpoint.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(endpoint.db.pragma("foreign_key_check")).toEqual([]);
    }
    expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
    expect(left.store.outcomes()).toEqual(right.store.outcomes());
    for (const row of oldRules)
      expect(
        left.db.prepare("SELECT * FROM todo_recurrence WHERE id=?").get(row.id as number)
      ).toEqual(row);
    expect(retained(left.db)).toBe(retainedHash);
    expect(await digest()).toBe(sourceHash);
    const summary = {
      directory,
      sourceChecksumUnchanged: true,
      originalLegacyRulesPreserved: true,
      contentAndActivityPreserved: true,
      completionAndRescheduleBothPreserved: true,
      fullVersionsEqual: true,
      excludedTables: excluded,
      scope:
        "actual user-backup task with new history and exception on explicit partial profile; current recurrence/completion projections and content references excluded, no full library activation",
      fullObjectiveComplete: false,
    };
    writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2));
    writeFileSync(
      "../../output/replica-business/object-register-business-latest.json",
      JSON.stringify(summary, null, 2)
    );
  },
  120000
);

it.runIf(process.env.TAU_TASK_PROFILE_STRESS === "1")(
  "声明驱动的并发周期槽位、完成状态和提醒在重复乱序与重开后保持一致",
  async () => {
    const directory = resolve(
      "../../output/replica-business/task-profile-pressure",
      crypto.randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const left = await make("a", undefined, join(directory, "a.db"), 64),
      checkpoint = left.store.checkpoint();
    let right = await make("z", checkpoint, join(directory, "z.db")),
      restarts = 0;
    const incoming = await make("third", checkpoint, join(directory, "third.db"));
    for (const endpoint of [left, right])
      endpoint.db.transaction(() => {
        TodoGroupTable.ensureSystemGroups(endpoint.db);
        TodoCalendarSyncTable.ensureTodoCalendars(endpoint.db);
      })();
    for (let at = 0; at < 64; at++) {
      if (at % 8 === 0) await setImmediate();
      const title = at ? `task-${at}` : "task";
      for (const [endpoint, skip] of [
        [left, false],
        [right, true],
      ] as const) {
        const task = id(endpoint.db, "todo_item", title);
        endpoint.db.transaction(() => {
          const seriesId = `${skip ? "phone" : "pc"}-series-${at}`;
          storeSegments(endpoint.db, { kind: "todo", todoId: task, createdAt: 2 }, [
            {
              seriesId,
              effectiveDate: "2026-01-01",
              rule: { type: "daily", interval: skip ? 2 : 1, startDate: "2026-01-01" },
            },
          ]);
          endpoint.db
            .prepare(
              "INSERT INTO todo_recurrence_completion(recurrence_id,scheduled_date,completed_at,skipped,create_time)VALUES((SELECT id FROM todo_recurrence WHERE todo_item_id=?),?,?,?,8)"
            )
            .run(task, new Date(2026, 0, 2).getTime(), skip ? null : 9, skip ? 1 : 0);
          endpoint.db
            .prepare("INSERT INTO todo_occurrence_override VALUES(?,2,?,'2026-01-02',?,9)")
            .run(task, seriesId, JSON.stringify({ completedAt: skip ? null : 9, skipped: skip }));
          ItemReminderTable.setTodoReminders(
            endpoint.db,
            task,
            skip ? [90000, 180000] : [60000, 120000]
          );
        })();
      }
    }
    const leftFrames = left.store.frames(),
      rightFrames = right.store.frames();
    let duplicateReceipts = 0,
      rollbacks = 0;
    const transfer = async (target: ReplicaStore, frames: readonly Uint8Array[], each: boolean) => {
      for (const [at, frame] of frames.entries()) {
        if (at % 8 === 0) await setImmediate();
        expect(await target.receive(frame)).toBe("known");
        if (at % 7 === 0) {
          expect(await target.receive(frame)).toBe("known");
          duplicateReceipts++;
        }
        if (each) {
          if (at % 19 === 0) {
            const plan = target.prepare(),
              before = canonicalJson(target.logicalRows()),
              apply = target.driver.applyVerified.bind(target.driver);
            const fault = vi
              .spyOn(target.driver, "applyVerified")
              .mockImplementationOnce((...args) => {
                apply(...args);
                throw new Error("series-after-apply");
              });
            try {
              expect(() => target.commit(plan)).toThrow("series-after-apply");
              rollbacks++;
            } finally {
              fault.mockRestore();
            }
            expect(canonicalJson(target.logicalRows())).toBe(before);
          }
          target.reconcile();
        }
      }
      target.reconcile();
    };
    await transfer(left.store, [...rightFrames].reverse(), true);
    await transfer(right.store, leftFrames, true);
    await transfer(incoming.store, [...rightFrames, ...leftFrames].reverse(), true);
    right.store.close();
    right = await make("z", undefined, join(directory, "z.db"));
    right.store.reconcile();
    restarts++;
    for (const endpoint of [left, right, incoming]) {
      expect(canonicalJson(endpoint.store.logicalRows())).toBe(
        canonicalJson(left.store.logicalRows())
      );
      expect(endpoint.store.outcomes()).toEqual(left.store.outcomes());
      expect(endpoint.db.prepare("SELECT count(*) FROM todo_recurrence").pluck().get()).toBe(64);
      expect(
        endpoint.db.prepare("SELECT 1 FROM todo_recurrence WHERE interval<>2 LIMIT 1").get()
      ).toBeUndefined();
      expect(
        endpoint.db.prepare("SELECT count(*) FROM todo_recurrence_completion").pluck().get()
      ).toBe(64);
      expect(
        endpoint.db.prepare("SELECT count(*) FROM todo_recurrence_history").pluck().get()
      ).toBe(64);
      expect(
        endpoint.db.prepare("SELECT count(*) FROM todo_occurrence_override").pluck().get()
      ).toBe(64);
      for (let at = 0; at < 64; at++) {
        const task = id(endpoint.db, "todo_item", at ? `task-${at}` : "task"),
          ref = { kind: "todo" as const, todoId: task, createdAt: 2 };
        const series = independentSegments(endpoint.db, ref)[0];
        if (!series) throw new Error("历史分段缺失");
        expect(series.rule?.interval).toBe(2);
        expect(independentStates(endpoint.db, ref)).toEqual({
          [`${series.seriesId}/2026-01-02`]: {
            completedAt: null,
            skipped: true,
            completionCreatedAt: 8,
          },
        });
      }
      expect(
        endpoint.db
          .prepare("SELECT count(*) FROM calendar WHERE system_key='todo:deadline'")
          .pluck()
          .get()
      ).toBe(1);
      expect(
        endpoint.db
          .prepare(
            "SELECT 1 FROM todo_recurrence_completion WHERE completed_at IS NOT NULL OR skipped<>1 LIMIT 1"
          )
          .get()
      ).toBeUndefined();
      expect(endpoint.db.prepare("SELECT active FROM replica_install_context").pluck().get()).toBe(
        0
      );
      expect(endpoint.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(endpoint.db.pragma("foreign_key_check")).toEqual([]);
    }
    const summary = {
      directory,
      tasks: 64,
      concurrentRecurrencePairs: 64,
      completionPairs: 64,
      reminderWrites: 128,
      historyPairs: 64,
      exceptionPairs: 64,
      postApplyRollbacks: rollbacks,
      duplicateReceipts,
      restarts,
      peers: 3,
      fullVersionsEqual: true,
      scope:
        "actual shared task declarations with content references explicitly excluded in fixture; SQLite and reminder API, no complete production activation or phone",
      fullObjectiveComplete: false,
    };
    writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2));
    writeFileSync(
      "../../output/replica-business/task-profile-pressure-latest.json",
      JSON.stringify(summary, null, 2)
    );
  },
  180000
);
