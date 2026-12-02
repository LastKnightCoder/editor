import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  canonicalJson,
  compileReplicationProfile,
  type TablePolicy,
  type ReplicaCheckpoint,
} from "@tau/db-schema/replication";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { readReplicationCatalog } from "@tau/database-replication/catalog";

const stores: ReplicaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
});
const schema = `CREATE TABLE folders(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL);
CREATE TABLE tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,folder_id INTEGER NOT NULL,parent_id INTEGER,title TEXT NOT NULL);
CREATE TABLE independent(id INTEGER PRIMARY KEY AUTOINCREMENT,value TEXT NOT NULL);`;
const policies: Record<string, TablePolicy> = {
  tasks: {
    references: [
      { columns: ["folder_id"], targetTable: "folders", targetColumns: ["id"] },
      { columns: ["parent_id"], targetTable: "tasks", targetColumns: ["id"] },
    ],
    atomicGroups: [["folder_id", "parent_id"]],
    hierarchy: { parent: "parent_id", partition: ["folder_id"] },
  },
};
async function make(actor: string, checkpoint?: ReplicaCheckpoint) {
  const driver = new ReplicaDriver({});
  driver.db.exec(schema);
  if (!checkpoint)
    driver.db.exec(`INSERT INTO folders(id,title) VALUES(1,'one'),(2,'two');
    INSERT INTO tasks(id,folder_id,parent_id,title) VALUES(1,1,NULL,'a'),(2,1,NULL,'b'),(3,1,1,'child');`);
  const store = await ReplicaStore.open(
    driver,
    { source: "hierarchy-source", epoch: "epoch", actor },
    policies,
    checkpoint
  );
  stores.push(store);
  return store;
}
async function deliver(target: ReplicaStore, source: ReplicaStore, reverse = false) {
  const frames = source.frames();
  if (reverse) frames.reverse();
  for (const frame of frames) expect(await target.receive(frame)).toBe("known");
  target.reconcile();
}
it("同事务迁移子树允许最终有效状态，单行跨目录与循环写入连同事件回滚", async () => {
  const source = await make("source");
  const before = canonicalJson(source.logicalRows());
  expect(() => source.write(db => db.exec("UPDATE tasks SET parent_id=3 WHERE id=1"))).toThrow(
    "循环"
  );
  expect(() => source.write(db => db.exec("UPDATE tasks SET folder_id=2 WHERE id=1"))).toThrow(
    "分区"
  );
  expect(source.frames()).toEqual([]);
  expect(canonicalJson(source.logicalRows())).toBe(before);
  source.write(db => db.exec("UPDATE tasks SET folder_id=2 WHERE id IN(1,3)"));
  expect(
    source.driver.db.prepare("SELECT folder_id FROM tasks WHERE id IN(1,3)").pluck().all()
  ).toEqual([2n, 2n]);
  expect(source.driver.db.pragma("foreign_key_check")).toEqual([]);
});
it("各端合法的并发父级修改合并成环时拒绝整个候选，双方到达顺序仍一致", async () => {
  const left = await make("a"),
    checkpoint = left.checkpoint(),
    right = await make("z", checkpoint);
  left.write(db => db.exec("UPDATE tasks SET parent_id=2 WHERE id=1"));
  right.write(db =>
    db.exec("UPDATE tasks SET parent_id=(SELECT id FROM tasks WHERE title='a') WHERE title='b'")
  );
  right.write(db => db.exec("INSERT INTO independent(value) VALUES('continues')"));
  const first = await make("first", checkpoint),
    second = await make("second", checkpoint);
  await deliver(first, left);
  await deliver(first, right, true);
  await deliver(second, right, true);
  await deliver(second, left);
  expect(canonicalJson(first.logicalRows())).toBe(canonicalJson(second.logicalRows()));
  expect(first.outcomes()).toEqual(second.outcomes());
  expect(first.outcomes()).toContainEqual(
    expect.objectContaining({ event: "z#1", status: "conflict" })
  );
  expect(first.driver.db.prepare("SELECT value FROM independent").pluck().get()).toBe("continues");
  expect(
    first.driver.db.prepare("SELECT parent_id FROM tasks WHERE title='b'").pluck().get()
  ).toBeNull();
  expect(first.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
});
it("并发迁目录与改父级不会合成跨目录父子，失败事件依赖者等待", async () => {
  const left = await make("a"),
    checkpoint = left.checkpoint(),
    right = await make("z", checkpoint);
  left.write(db => db.exec("UPDATE tasks SET folder_id=2 WHERE id=2"));
  right.write(db =>
    db.exec("UPDATE tasks SET parent_id=(SELECT id FROM tasks WHERE title='b') WHERE title='a'")
  );
  right.write(db => db.exec("UPDATE tasks SET title='dependent' WHERE title='a'"));
  await deliver(left, right, true);
  await deliver(right, left);
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
  expect(left.outcomes()).toEqual(right.outcomes());
  expect(left.outcomes()).toContainEqual(
    expect.objectContaining({ event: "z#1", status: "conflict" })
  );
  expect(left.outcomes()).toContainEqual(
    expect.objectContaining({ event: "z#2", status: "waiting" })
  );
});
it("树规则改变复制指纹，无父级引用或引用其他表的伪声明不能启用", async () => {
  const driver = new ReplicaDriver({});
  driver.db.exec(schema);
  const digest = async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  try {
    const catalog = readReplicationCatalog(driver.db),
      valid = await compileReplicationProfile(catalog, policies, digest);
    const free = await compileReplicationProfile(
      catalog,
      { tasks: { ...policies.tasks, hierarchy: undefined } },
      digest
    );
    expect(valid.hash).not.toBe(free.hash);
    await expect(
      compileReplicationProfile(catalog, { tasks: { hierarchy: { parent: "parent_id" } } }, digest)
    ).rejects.toThrow("树约束");
    await expect(
      compileReplicationProfile(
        catalog,
        { tasks: { ...policies.tasks, hierarchy: { parent: "folder_id" } } },
        digest
      )
    ).rejects.toThrow("树约束");
  } finally {
    driver.close();
  }
});

it("旧资料已有父链循环时不建立复制基线，原行保留以供修复", async () => {
  const driver = new ReplicaDriver({});
  driver.db.exec(schema);
  driver.db.exec(
    "INSERT INTO folders(id,title) VALUES(1,'existing'); INSERT INTO tasks(id,folder_id,parent_id,title) VALUES(1,1,2,'a'),(2,1,1,'b');"
  );
  try {
    const before = driver.db.prepare("SELECT * FROM tasks ORDER BY id").all();
    await expect(
      ReplicaStore.open(driver, { source: "source", epoch: "epoch", actor: "actor" }, policies)
    ).rejects.toThrow("循环");
    expect(driver.db.prepare("SELECT * FROM tasks ORDER BY id").all()).toEqual(before);
    expect(driver.db.prepare("SELECT id FROM replica_state").all()).toEqual([]);
    expect(driver.db.prepare("SELECT row_key FROM replica_rows").all()).toEqual([]);
  } finally {
    driver.close();
  }
});

it.runIf(process.env.TAU_HIERARCHY_STRESS === "1")(
  "多片离线父链并发、跨目录迁移、故障回滚和重开仍确定收敛",
  async () => {
    const directory = resolve(
      "../../output/replica-business/hierarchy-pressure",
      crypto.randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const init = new ReplicaDriver({});
    init.db.exec(schema);
    init.db.exec("INSERT INTO folders(id,title) VALUES(1,'one'),(2,'two');");
    for (let tree = 0; tree < 64; tree++)
      init.db
        .prepare(
          "INSERT INTO tasks(id,folder_id,parent_id,title) VALUES(?,1,NULL,?),(?,1,NULL,?),(?,1,?,?)"
        )
        .run(
          tree * 3 + 1,
          `a-${tree}`,
          tree * 3 + 2,
          `b-${tree}`,
          tree * 3 + 3,
          tree * 3 + 1,
          `child-${tree}`
        );
    const configuration = { source: "hierarchy-pressure", epoch: "epoch" };
    const source = await ReplicaStore.open(init, { ...configuration, actor: "base" }, policies);
    stores.push(source);
    const checkpoint = source.checkpoint();
    const open = async (actor: string, seed?: ReplicaCheckpoint) => {
      const driver = new ReplicaDriver({}, join(directory, `${actor}.db`));
      driver.db.exec(schema.replaceAll("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS "));
      const store = await ReplicaStore.open(driver, { ...configuration, actor }, policies, seed);
      stores.push(store);
      return store;
    };
    let left = await open("a", checkpoint),
      right = await open("z", checkpoint),
      rollbacks = 0,
      restarts = 0;
    for (let tree = 0; tree < 64; tree++) {
      if (tree % 8 === 0) await setImmediate();
      if (tree < 48) {
        left.write(db =>
          db
            .prepare(
              "UPDATE tasks SET parent_id=(SELECT id FROM tasks WHERE title=?) WHERE title=?"
            )
            .run(`b-${tree}`, `a-${tree}`)
        );
        right.write(db =>
          db
            .prepare(
              "UPDATE tasks SET parent_id=(SELECT id FROM tasks WHERE title=?) WHERE title=?"
            )
            .run(`a-${tree}`, `b-${tree}`)
        );
      } else {
        left.write(db =>
          db
            .prepare(
              "UPDATE tasks SET folder_id=(SELECT id FROM folders WHERE title='two') WHERE title IN(?,?)"
            )
            .run(`a-${tree}`, `child-${tree}`)
        );
        right.write(db =>
          db
            .prepare(
              "UPDATE tasks SET parent_id=(SELECT id FROM tasks WHERE title=?) WHERE title=?"
            )
            .run(`a-${tree}`, `b-${tree}`)
        );
      }
      right.write(db => db.prepare("INSERT INTO independent(value) VALUES(?)").run(`kept-${tree}`));
    }
    const transfer = async (target: ReplicaStore, frames: readonly Uint8Array[]) => {
      for (const [at, frame] of frames.entries()) {
        if (at % 8 === 0) await setImmediate();
        expect(await target.receive(frame)).toBe("known");
        if (at % 19 === 0) expect(await target.receive(frame)).toBe("known");
        if (at % 29 === 0) {
          const plan = target.prepare(),
            before = canonicalJson(target.logicalRows()),
            apply = target.driver.applyVerified.bind(target.driver);
          const fault = vi
            .spyOn(target.driver, "applyVerified")
            .mockImplementationOnce((...args) => {
              apply(...args);
              throw new Error("hierarchy-after-apply");
            });
          try {
            expect(() => target.commit(plan)).toThrow("hierarchy-after-apply");
            rollbacks++;
          } finally {
            fault.mockRestore();
          }
          expect(canonicalJson(target.logicalRows())).toBe(before);
        }
        target.reconcile();
      }
    };
    const leftFrames = left.frames(),
      rightFrames = right.frames();
    await transfer(left, [...rightFrames].reverse());
    left.close();
    left = await open("a");
    left.reconcile();
    restarts++;
    await transfer(right, leftFrames);
    right.close();
    right = await open("z");
    right.reconcile();
    restarts++;
    expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
    expect(left.outcomes()).toEqual(right.outcomes());
    expect(left.outcomes().filter(outcome => outcome.status === "conflict")).toHaveLength(64);
    expect(left.driver.db.prepare("SELECT count(*) FROM independent").pluck().get()).toBe(64n);
    for (const store of [left, right]) {
      expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
      expect(
        store.driver.db
          .prepare(
            "SELECT 1 FROM tasks c JOIN tasks p ON p.id=c.parent_id WHERE c.folder_id<>p.folder_id LIMIT 1"
          )
          .get()
      ).toBeUndefined();
    }
    const summary = {
      directory,
      trees: 64,
      tasks: 192,
      cycleConflicts: 48,
      partitionConflicts: 16,
      independentFacts: 64,
      postApplyRollbacks: rollbacks,
      restarts,
      fullVersionsEqual: true,
      scope:
        "real SQLite generic hierarchy and merge, synthetic tasks, no production activation or phone",
      fullObjectiveComplete: false,
    };
    writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2));
    writeFileSync(
      "../../output/replica-business/hierarchy-pressure-latest.json",
      JSON.stringify(summary, null, 2)
    );
  },
  120000
);
