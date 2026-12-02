// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import "../../../src/test-setup";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");

import schema from "@tau/db-schema/schema/main.sql?raw";
import { canonicalJson } from "@tau/db-schema/replication";
import type {
  ReplicaCheckpoint,
  ReplicaCheckpointSource,
  TablePolicy,
} from "@tau/db-schema/replication";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setImmediate } from "node:timers/promises";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import {
  ReplicaStore,
  type ReplicaStoreOptions,
} from "@tau/database-replication/store";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import TodoGroupTable from "../../main/modules/tables/todo-group";
import TodoItemTable from "../../main/modules/tables/todo-item";
import Database from "better-sqlite3";
import { namespace, exchange } from "./fixture";

const stores: ReplicaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

async function create(
  checkpoint?: ReplicaCheckpoint | ReplicaCheckpointSource,
  connection?: Database.Database,
  storeOptions?: ReplicaStoreOptions,
  reminders = false,
  actor: string = crypto.randomUUID()
) {
  const database = connection ?? new Database(":memory:");
  if (!connection) ensureMainSchema(database);
  const driver = new ReplicaDriver({}, database);
  const facts = new Set(["todo_group", "todo_item", ...(reminders ? ["item_reminder"] : [])]);
  // 本用例隔离基础待办流程；完整资料范围由生产 profile 单独接线。
  const policies: Record<string, TablePolicy> = Object.fromEntries(
    readReplicationCatalog(driver.db).map(table => [
      table.name,
      facts.has(table.name)
        ? {
            triggerRoles: Object.fromEntries(
              table.triggers.map(trigger => [trigger.name, "fact" as const])
            ),
          }
        : { scope: "local" as const },
    ])
  );
  policies.todo_item = {
    ...policies.todo_item,
    references: [
      { columns: ["group_id"], targetTable: "todo_group", targetColumns: ["id"] },
      { columns: ["parent_id"], targetTable: "todo_item", targetColumns: ["id"] },
    ],
    atomicGroups: [["is_completed", "completed_at"]],
    hierarchy: { parent: "parent_id", partition: ["group_id"] },
    columnScopes: { description_content_id: "local" },
    codecs: { tags: "set@1" },
  };
  if (reminders)
    policies.item_reminder = {
      ...policies.item_reminder,
      identity: "natural",
      references: [
        {
          columns: ["owner_id"],
          targetTable: "todo_item",
          targetColumns: ["id"],
          discriminator: "owner_type",
          variants: { todo: "todo_item" },
        },
      ],
    };
  const store = await ReplicaStore.open(
    driver,
    { ...namespace, actor },
    policies,
    checkpoint,
    undefined,
    standardReplicaCodecs,
    storeOptions
  );
  stores.push(store);
  return { store, database: managedReplicaDatabase(store) };
}

it("正式待办方法经受管连接创建分组与父子任务，并发改标题和完成状态后两端关系与数值契约保持", async () => {
  const left = await create(),
    right = await create(left.store.checkpoint());
  const group = left.database.transaction(() =>
    TodoGroupTable.createGroup(left.database, { title: "工作" })
  )();
  if (!group) throw new Error("分组创建失败");
  left.database.transaction(() =>
    TodoGroupTable.createGroup(left.database, { title: "后续分组" })
  )();
  const root = left.database.transaction(() =>
    TodoItemTable.createItem(left.database, { groupId: group.id, title: "父任务" })
  )();
  left.database.transaction(() =>
    TodoItemTable.createItem(left.database, {
      groupId: group.id,
      parentId: root.id,
      title: "子任务",
    })
  )();
  right.database.transaction(() =>
    TodoGroupTable.createGroup(right.database, { title: "离线分组" })
  )();
  expect(typeof root.id).toBe("number");
  expect(() => JSON.stringify(root)).not.toThrow();
  await exchange(left.store, right.store);
  await exchange(right.store, left.store);
  const received = right.database
    .prepare("SELECT id FROM todo_item WHERE title='父任务'")
    .pluck()
    .get() as number;
  right.database.transaction(() =>
    TodoItemTable.toggleCompleteCascade(right.database, { id: received, isCompleted: true })
  )();
  left.database.transaction(() =>
    TodoItemTable.updateItem(left.database, { id: root.id, title: "新的父任务" })
  )();
  await exchange(left.store, right.store);
  await exchange(right.store, left.store);
  for (const { database } of [left, right]) {
    const row = database
      .prepare(
        "SELECT child.title,parent.title AS parent,g.title AS group_name,parent.is_completed,parent.completed_at FROM todo_item child JOIN todo_item parent ON parent.id=child.parent_id JOIN todo_group g ON g.id=parent.group_id WHERE child.title='子任务'"
      )
      .get() as { parent: string; group_name: string; is_completed: number; completed_at: number };
    expect(row.parent).toBe("新的父任务");
    expect(row.group_name).toBe("工作");
    expect(row.is_completed).toBe(1);
    expect(row.completed_at).toBeGreaterThan(0);
  }
  const destination = left.database
    .prepare("SELECT id FROM todo_group WHERE title='后续分组'")
    .pluck()
    .get() as number;
  left.database.transaction(() =>
    TodoItemTable.moveAndReorder(left.database, {
      id: root.id,
      toGroupId: destination,
      toParentId: null,
    })
  )();
  await exchange(left.store, right.store);
  for (const { database } of [left, right])
    expect(
      database
        .prepare(
          "SELECT child_group.title AS child_group,parent_group.title AS parent_group FROM todo_item child JOIN todo_item parent ON parent.id=child.parent_id JOIN todo_group child_group ON child_group.id=child.group_id JOIN todo_group parent_group ON parent_group.id=parent.group_id WHERE child.title='子任务'"
        )
        .get()
    ).toEqual({ child_group: "后续分组", parent_group: "后续分组" });
});

it("收到主提醒变化只安装来源事实，不重复删除并发新增提醒，通知仍由原触发器生成", async () => {
  const left = await create(undefined, undefined, undefined, true);
  const group = left.database.transaction(() =>
    TodoGroupTable.createGroup(left.database, { title: "提醒" })
  )();
  if (!group) throw new Error("待办分组丢失");
  const item = left.database.transaction(() =>
    TodoItemTable.createItem(left.database, { groupId: group.id, title: "待提醒" })
  )();
  const checkpoint = left.store.checkpoint();
  const right = await create(checkpoint, undefined, undefined, true);
  await exchange(left.store, right.store);
  const rightId = right.database
    .prepare("SELECT id FROM todo_item WHERE title='待提醒'")
    .pluck()
    .get() as number;
  left.database.transaction(() =>
    left.database.prepare("UPDATE todo_item SET remind_before=60000 WHERE id=?").run(item.id)
  )();
  right.database.transaction(() =>
    right.database
      .prepare("INSERT INTO item_reminder(owner_type,owner_id,offset_ms) VALUES('todo',?,120000)")
      .run(rightId)
  )();
  const notices = right.database
    .prepare("SELECT max(seq) FROM data_change_log")
    .pluck()
    .get() as number;
  for (const frame of left.store.frames()) await right.store.receive(frame);
  const plan = right.store.prepare(),
    before = canonicalJson(right.store.logicalRows()),
    apply = right.store.driver.applyVerified.bind(right.store.driver);
  const failure = vi
    .spyOn(right.store.driver, "applyVerified")
    .mockImplementationOnce((...args) => {
      apply(...args);
      throw new Error("reminder-after-apply");
    });
  try {
    expect(() => right.store.commit(plan)).toThrow("reminder-after-apply");
  } finally {
    failure.mockRestore();
  }
  expect(canonicalJson(right.store.logicalRows())).toBe(before);
  expect(right.database.prepare("SELECT active FROM replica_install_context").pluck().get()).toBe(
    0
  );
  right.store.reconcile();
  await exchange(right.store, left.store);
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
  for (const endpoint of [left, right]) {
    expect(endpoint.database.prepare("SELECT offset_ms FROM item_reminder").pluck().all()).toEqual([
      120000,
    ]);
    expect(
      endpoint.database
        .prepare("SELECT remind_before FROM todo_item WHERE title='待提醒'")
        .pluck()
        .get()
    ).toBe(60000);
    expect(
      endpoint.database.prepare("SELECT active FROM replica_install_context").pluck().get()
    ).toBe(0);
  }
  expect(
    right.database
      .prepare("SELECT 1 FROM data_change_log WHERE seq>? AND domain='todo'")
      .get(notices)
  ).toBeDefined();
  // 来源端的旧式单值写入仍执行删除，该删除和原修改一同进入下一事件。
  left.database.transaction(() =>
    left.database.prepare("UPDATE todo_item SET remind_before=300000 WHERE id=?").run(item.id)
  )();
  expect(left.database.prepare("SELECT * FROM item_reminder").all()).toEqual([]);
  await exchange(left.store, right.store);
  expect(right.database.prepare("SELECT * FROM item_reminder").all()).toEqual([]);
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
  expect(right.database.pragma("foreign_key_check")).toEqual([]);
});

it.runIf(process.env.TAU_REMINDER_INSTALL_STRESS === "1")(
  "提醒并发接收、原生应用后回滚与多次重开不重复执行来源删除",
  async () => {
    const directory = resolve(
      "../../output/replica-business/install-context-pressure",
      crypto.randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const open = async (name: string, seed?: ReplicaCheckpoint) => {
      const raw = new Database(join(directory, `${name}.db`));
      ensureMainSchema(raw);
      return create(seed, raw, undefined, true, `reminder-${name}`);
    };
    const left = await open("left"),
      group = left.database.transaction(() =>
        TodoGroupTable.createGroup(left.database, { title: "pressure" })
      )();
    if (!group) throw new Error("待办分组丢失");
    const item = left.database.transaction(() =>
      TodoItemTable.createItem(left.database, { groupId: group.id, title: "pressure-task" })
    )();
    let right = await open("right", left.store.checkpoint()),
      rollbacks = 0,
      restarts = 0;
    await exchange(left.store, right.store);
    for (let round = 0; round < 128; round++) {
      if (round % 8 === 0) await setImmediate();
      const id = right.database
        .prepare("SELECT id FROM todo_item WHERE title='pressure-task'")
        .pluck()
        .get() as number;
      left.database.transaction(() =>
        left.database
          .prepare("UPDATE todo_item SET remind_before=? WHERE id=?")
          .run(60000 + round, item.id)
      )();
      right.database.transaction(() =>
        right.database
          .prepare("INSERT INTO item_reminder VALUES('todo',?,?)")
          .run(id, 120000 + round)
      )();
      for (const frame of left.store.frames()) await right.store.receive(frame);
      if (round % 11 === 0) {
        const plan = right.store.prepare(),
          before = canonicalJson(right.store.logicalRows()),
          apply = right.store.driver.applyVerified.bind(right.store.driver);
        const fault = vi
          .spyOn(right.store.driver, "applyVerified")
          .mockImplementationOnce((...args) => {
            apply(...args);
            throw new Error("reminder-pressure-after-apply");
          });
        try {
          expect(() => right.store.commit(plan)).toThrow("reminder-pressure-after-apply");
          rollbacks++;
        } finally {
          fault.mockRestore();
        }
        expect(canonicalJson(right.store.logicalRows())).toBe(before);
        expect(
          right.database.prepare("SELECT active FROM replica_install_context").pluck().get()
        ).toBe(0);
      }
      right.store.reconcile();
      await exchange(right.store, left.store);
      for (const endpoint of [left, right]) {
        expect(
          endpoint.database.prepare("SELECT offset_ms FROM item_reminder").pluck().all()
        ).toEqual([120000 + round]);
        expect(
          endpoint.database.prepare("SELECT active FROM replica_install_context").pluck().get()
        ).toBe(0);
      }
      expect(canonicalJson(left.store.logicalRows())).toBe(
        canonicalJson(right.store.logicalRows())
      );
      left.database.transaction(() =>
        left.database
          .prepare("UPDATE todo_item SET remind_before=? WHERE id=?")
          .run(300000 + round, item.id)
      )();
      await exchange(left.store, right.store);
      expect(right.database.prepare("SELECT * FROM item_reminder").all()).toEqual([]);
      expect(canonicalJson(left.store.logicalRows())).toBe(
        canonicalJson(right.store.logicalRows())
      );
      if ((round + 1) % 16 === 0) {
        right.store.close();
        right = await open("right");
        right.store.reconcile();
        restarts++;
      }
    }
    expect(left.store.outcomes()).toEqual(right.store.outcomes());
    for (const endpoint of [left, right]) {
      expect(endpoint.database.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(endpoint.database.pragma("foreign_key_check")).toEqual([]);
    }
    const summary = {
      directory,
      rounds: 128,
      concurrentReminderAdds: 128,
      sourceCleanups: 128,
      postApplyRollbacks: rollbacks,
      restarts,
      fullVersionsEqual: true,
      scope:
        "actual Tau reminder triggers and managed SQLite transactions; synthetic task, no phone or complete library activation",
      fullObjectiveComplete: false,
    };
    writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2));
    writeFileSync(
      "../../output/replica-business/install-context-pressure-latest.json",
      JSON.stringify(summary, null, 2)
    );
  },
  180000
);

it("存量结构升级后基础待办并发状态与关闭尾段缓存的对照一致，活动历史保全且仅操作副本", async () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../..");
  const directory = join(root, "output/replica-business/real-business", crypto.randomUUID());
  mkdirSync(directory, { recursive: true });
  const filename = join(directory, "source.db"),
    sourceFile = process.env.TAU_REPLICA_BUSINESS_SOURCE;
  if (sourceFile) {
    const input = new Database(sourceFile, { readonly: true, fileMustExist: true });
    try {
      await input.backup(filename);
    } finally {
      input.close();
    }
  }
  const raw = new Database(filename);
  if (!sourceFile) {
    raw.exec(
      schema.replace(
        /(CREATE TABLE IF NOT EXISTS todo_(?:group|item)\s*\(\s*id INTEGER PRIMARY KEY) AUTOINCREMENT/g,
        "$1"
      )
    );
    raw.exec(
      "INSERT INTO todo_group(id,title,create_time,update_time) VALUES(42,'旧分组',1,1); INSERT INTO todo_item(id,group_id,title,create_time,update_time)VALUES(42,42,'旧任务',1,1),(43,42,'旧子任务',1,1); UPDATE todo_item SET parent_id=42 WHERE id=43"
    );
  }
  const operationColumns = (raw.pragma("table_info(operation)") as { name: string }[]).map(
    column => `"${column.name.replaceAll('"', '""')}"`
  );
  const activityDigest = (database: Database.Database) => {
    const hash = createHash("sha256");
    for (const row of database
      .prepare(`SELECT ${operationColumns.join(",")} FROM operation ORDER BY id`)
      .safeIntegers()
      .raw()
      .iterate())
      hash.update(
        JSON.stringify(row, (_, value) => (typeof value === "bigint" ? String(value) : value)) +
          "\n"
      );
    return hash.digest("hex");
  };
  const before = activityDigest(raw);
  ensureMainSchema(raw);
  expect(activityDigest(raw)).toBe(before);
  const left = await create(undefined, raw),
    right = await create(left.store.checkpointSource()),
    cold = await create(left.store.checkpointSource(), undefined, { eventWindow: false });
  const sourceId = left.database
    .prepare(
      "SELECT id FROM todo_item WHERE parent_id IS NULL AND type='normal' AND is_archived=0 ORDER BY id LIMIT 1"
    )
    .pluck()
    .get() as number | undefined;
  if (sourceId === undefined) throw new Error("源资料缺少可验证的普通任务");
  left.database.transaction(() =>
    TodoItemTable.updateItem(left.database, { id: sourceId, title: "资料副本增量验证" })
  )();
  await exchange(left.store, right.store);
  await exchange(left.store, cold.store);
  const targetId = right.database
    .prepare("SELECT id FROM todo_item WHERE title='资料副本增量验证'")
    .pluck()
    .get() as number;
  right.database.transaction(() =>
    TodoItemTable.toggleCompleteCascade(right.database, { id: targetId, isCompleted: true })
  )();
  left.database.transaction(() =>
    TodoItemTable.updateItem(left.database, { id: sourceId, title: "资料副本并发标题" })
  )();
  left.database.transaction(() =>
    TodoItemTable.updateItem(left.database, { id: sourceId, title: "资料副本最终标题" })
  )();
  await exchange(left.store, cold.store);
  await exchange(right.store, left.store);
  await exchange(right.store, cold.store);
  await exchange(left.store, right.store);
  expect(left.store.replayDiagnostics.windowCommits).toBeGreaterThan(0);
  const logicalDigest = (store: ReplicaStore) =>
    createHash("sha256").update(canonicalJson(store.logicalRows())).digest("hex");
  expect(logicalDigest(left.store)).toBe(logicalDigest(cold.store));
  expect(left.store.outcomes()).toEqual(cold.store.outcomes());
  for (const { database } of [left, right, cold])
    expect(
      database
        .prepare("SELECT is_completed FROM todo_item WHERE title='资料副本最终标题'")
        .pluck()
        .get()
    ).toBe(1);
  expect(activityDigest(left.database)).toBe(before);
  const count = left.database.prepare("SELECT count(*) FROM todo_item").pluck().get() as number;
  writeFileSync(
    join(directory, "summary.json"),
    JSON.stringify(
      {
        passed: true,
        sourceReadOnly: true,
        realSource: Boolean(sourceFile),
        scope: "basic-todo-state-only",
        tasks: count,
        operationDigestPreserved: true,
        recentWindowVerified: true,
        coldReplayEquivalent: true,
      },
      null,
      2
    )
  );
});
