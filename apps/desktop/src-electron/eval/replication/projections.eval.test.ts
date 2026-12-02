import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { canonicalJson, type ReplicaCheckpoint } from "@tau/db-schema/replication";
import { peer, policies } from "./fixture";
import type { ReplicaStore } from "@tau/database-replication/store";

const stores: ReplicaStore[] = [],
  directories: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
async function make(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  path = ":memory:",
  control?: { fail?: boolean; factWrite?: boolean; async?: boolean }
) {
  const store = await peer(checkpoint, path, actor, {
    initialize: db =>
      db.exec(
        "CREATE TABLE IF NOT EXISTS note_projection(id INTEGER PRIMARY KEY,title TEXT NOT NULL)"
      ),
    policies: { ...policies, note_projection: { scope: "projection" } },
    storeOptions: {
      projector: db => ({
        tables: ["note_projection"],
        apply: () => {
          if (control?.async) return Promise.resolve([]) as never;
          if (control?.factWrite) db.exec("UPDATE notes SET body='unexpected' WHERE title='task'");
          let changed = db
            .prepare("DELETE FROM note_projection WHERE id NOT IN(SELECT id FROM notes)")
            .run().changes;
          changed += db
            .prepare(
              "INSERT INTO note_projection SELECT id,title FROM notes WHERE true ON CONFLICT(id) DO UPDATE SET title=excluded.title WHERE note_projection.title IS NOT excluded.title"
            )
            .run().changes;
          if (control?.fail) throw new Error("projection-failure");
          return changed ? ["note_projection"] : [];
        },
      }),
    },
  });
  stores.push(store);
  return store;
}
async function deliver(source: ReplicaStore, target: ReplicaStore) {
  for (const frame of source.frames()) expect(await target.receive(frame)).toBe("known");
  target.reconcile();
}

it("接收删除按 SQLite 级联清理本机从属行，失败整笔回滚且无关本机行保留", async () => {
  const local = async (actor: string, checkpoint?: ReplicaCheckpoint) => {
    const store = await peer(checkpoint, ":memory:", actor, {
      initialize: db =>
        db.exec(
          "CREATE TABLE device_cache(id INTEGER PRIMARY KEY,note INTEGER REFERENCES notes(id) ON DELETE CASCADE,value TEXT)"
        ),
      policies: { ...policies, device_cache: { scope: "local" } },
    });
    stores.push(store);
    return store;
  };
  const left = await local("a");
  left.write(db => db.exec("INSERT INTO notes(title,body)VALUES('remove','body'),('keep','body')"));
  const right = await local("b", left.checkpoint());
  await deliver(left, right);
  right.driver.db.exec(
    "INSERT INTO device_cache SELECT id,id,title FROM notes;CREATE TEMP TRIGGER fail_cascade BEFORE DELETE ON device_cache BEGIN SELECT RAISE(ABORT,'cascade-failure');END"
  );
  left.write(db => db.exec("DELETE FROM notes WHERE title='remove'"));
  for (const frame of left.frames()) await right.receive(frame);
  expect(() => right.reconcile()).toThrow("cascade-failure");
  expect(right.driver.db.prepare("SELECT title FROM notes ORDER BY title").pluck().all()).toEqual([
    "keep",
    "remove",
  ]);
  expect(
    right.driver.db.prepare("SELECT value FROM device_cache ORDER BY value").pluck().all()
  ).toEqual(["keep", "remove"]);
  right.driver.db.exec("DROP TRIGGER fail_cascade");
  right.reconcile();
  expect(right.driver.db.prepare("SELECT value FROM device_cache").pluck().all()).toEqual(["keep"]);
  expect(right.driver.db.pragma("foreign_key_check")).toEqual([]);
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
});

it("同表投影列随事实原子更新，重复双向增量保留缓存一致性且派生器不能改用户字段", async () => {
  const control = { corrupt: false };
  const hybrid = async (actor: string, checkpoint?: ReplicaCheckpoint) => {
    const store = await peer(checkpoint, ":memory:", actor, {
      initialize: db => db.exec("ALTER TABLE notes ADD COLUMN display TEXT NOT NULL DEFAULT ''"),
      policies: {
        ...policies,
        notes: { ...policies.notes, columnScopes: { display: "projection" } },
      },
      storeOptions: {
        projector: db => ({
          tables: ["notes"],
          apply() {
            if (control.corrupt) db.exec("UPDATE notes SET body='must-rollback'");
            const changed = db
              .prepare("UPDATE notes SET display=upper(title) WHERE display IS NOT upper(title)")
              .run().changes;
            return changed ? ["notes"] : [];
          },
        }),
      },
    });
    stores.push(store);
    return store;
  };
  const left = await hybrid("a"),
    right = await hybrid("b", left.checkpoint());
  left.write(db => db.exec("INSERT INTO notes(title,body)VALUES('first','user text')"));
  await deliver(left, right);
  right.write(db => db.exec("UPDATE notes SET title='second'"));
  await deliver(right, left);
  left.write(db => db.exec("UPDATE notes SET title='third'"));
  await deliver(left, right);
  for (const store of [left, right]) {
    expect(store.driver.db.prepare("SELECT title,display,body FROM notes").get()).toEqual({
      title: "third",
      display: "THIRD",
      body: "user text",
    });
    expect(store.frames()).toHaveLength(3);
  }
  control.corrupt = true;
  expect(() => left.write(db => db.exec("UPDATE notes SET title='failed'"))).toThrow(
    "派生更新意外修改事实"
  );
  expect(left.driver.db.prepare("SELECT title,display,body FROM notes").get()).toEqual({
    title: "third",
    display: "THIRD",
    body: "user text",
  });
  expect(left.frames()).toHaveLength(3);
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
});

it("本机事实和派生表一起提交，接收通知只能看到两者已经一致且不制造新事件", async () => {
  const left = await make("a"),
    right = await make("z", left.checkpoint()),
    seen: unknown[] = [];
  right.onCommitted(change => {
    if (change.origin === "remote")
      seen.push({
        tables: change.tables,
        row: right.driver.db
          .prepare(
            "SELECT n.title,p.title AS projected FROM notes n JOIN note_projection p ON p.id=n.id"
          )
          .get(),
      });
  });
  left.write(db => db.exec("INSERT INTO notes(title,body)VALUES('task','body')"));
  expect(left.driver.db.prepare("SELECT title FROM note_projection").pluck().get()).toBe("task");
  await deliver(left, right);
  expect(seen).toEqual([
    { tables: ["note_projection", "notes"], row: { title: "task", projected: "task" } },
  ]);
  expect(right.frames()).toEqual(left.frames());
  expect(right.driver.db.prepare("SELECT actor FROM replica_events").pluck().all()).toEqual(["a"]);
  left.write(db => db.exec("UPDATE notes SET title='renamed'"));
  await deliver(left, right);
  expect(right.driver.db.prepare("SELECT title FROM note_projection").pluck().get()).toBe(
    "renamed"
  );
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
});

it("来源派生失败使事实和发件一起回滚，接收派生失败则保留原件且可安全重试", async () => {
  const control = { fail: false },
    left = await make("a", undefined, ":memory:", control),
    rightControl = { fail: false },
    right = await make("z", left.checkpoint(), ":memory:", rightControl);
  left.reconcile();
  right.reconcile();
  control.fail = true;
  expect(() =>
    left.write(db => db.exec("INSERT INTO notes(title,body)VALUES('task','body')"))
  ).toThrow("projection-failure");
  expect(left.driver.db.prepare("SELECT * FROM notes").all()).toEqual([]);
  expect(left.frames()).toEqual([]);
  control.fail = false;
  left.write(db => db.exec("INSERT INTO notes(title,body)VALUES('task','body')"));
  for (const frame of left.frames()) await right.receive(frame);
  const notices: unknown[] = [];
  right.onCommitted(change => notices.push(change));
  rightControl.fail = true;
  expect(() => right.reconcile()).toThrow("projection-failure");
  expect(right.driver.db.prepare("SELECT * FROM notes").all()).toEqual([]);
  expect(right.driver.db.prepare("SELECT * FROM note_projection").all()).toEqual([]);
  expect(right.driver.db.prepare("SELECT status FROM replica_inbox").pluck().get()).toBe(
    "received"
  );
  expect(notices).toEqual([]);
  rightControl.fail = false;
  right.reconcile();
  expect(right.driver.db.prepare("SELECT title FROM note_projection").pluck().get()).toBe("task");
  expect(notices).toHaveLength(1);
});

it("重开后无新事件也能按事实恢复丢失投影，重复核验不重复写入或通知", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-projections-"));
  directories.push(directory);
  const path = join(directory, "main.db");
  let store = await make("actor", undefined, path);
  store.write(db => db.exec("INSERT INTO notes(title,body)VALUES('task','body')"));
  const frames = store.frames();
  store.driver.db.exec("DELETE FROM note_projection");
  store.close();
  store = await make("actor", undefined, path);
  const seen: unknown[] = [];
  store.onCommitted(change => seen.push(change));
  store.reconcile();
  expect(store.driver.db.prepare("SELECT title FROM note_projection").pluck().get()).toBe("task");
  expect(store.frames()).toEqual(frames);
  expect(seen).toHaveLength(1);
  const before = store.driver.stamp();
  store.reconcile();
  expect(store.driver.stamp()).toBe(before);
  expect(seen).toHaveLength(1);
});

it("派生回调意外改事实或异步工作时拒绝并保全原事实，旧计划在变化后失效", async () => {
  const control = { factWrite: false, async: false },
    store = await make("actor", undefined, ":memory:", control);
  store.write(db => db.exec("INSERT INTO notes(title,body)VALUES('task','body')"));
  const before = canonicalJson(store.logicalRows()),
    frames = store.frames();
  control.factWrite = true;
  expect(() => store.write(db => db.exec("UPDATE notes SET done=1,completed_at=42"))).toThrow(
    "派生更新意外修改事实"
  );
  expect(canonicalJson(store.logicalRows())).toBe(before);
  expect(store.frames()).toEqual(frames);
  control.factWrite = false;
  control.async = true;
  expect(() => store.write(db => db.exec("UPDATE notes SET done=1,completed_at=42"))).toThrow(
    "变更表"
  );
  control.async = false;
  const plan = store.prepare();
  store.write(db => db.exec("UPDATE notes SET title='changed'"));
  expect(store.commit(plan)).toBe("stale");
});

it("初次重建回滚后仍保留重建需求，不以空事实计划跳过恢复", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-projection-init-"));
  directories.push(directory);
  const path = join(directory, "main.db");
  let store = await make("actor", undefined, path);
  store.write(db => db.exec("INSERT INTO notes(title,body)VALUES('task','body')"));
  store.driver.db.exec("DELETE FROM note_projection");
  store.close();
  const control = { fail: true };
  store = await make("actor", undefined, path, control);
  expect(() => store.reconcile()).toThrow("projection-failure");
  expect(store.driver.db.prepare("SELECT * FROM note_projection").all()).toEqual([]);
  control.fail = false;
  store.reconcile();
  expect(store.driver.db.prepare("SELECT title FROM note_projection").pluck().get()).toBe("task");
});

it("本机读取上下文改变时显式刷新派生值，不改事实版本也不制造同步事件", async () => {
  let suffix = "day-one";
  const store = await peer(undefined, ":memory:", "actor", {
    initialize: db =>
      db.exec("CREATE TABLE presentation(id INTEGER PRIMARY KEY,title TEXT NOT NULL)"),
    policies: { ...policies, presentation: { scope: "projection" } },
    storeOptions: {
      projector: db => ({
        tables: ["presentation"],
        apply: () => {
          const result = db
            .prepare(
              "INSERT INTO presentation SELECT id,title||? FROM notes WHERE true ON CONFLICT(id) DO UPDATE SET title=excluded.title WHERE presentation.title IS NOT excluded.title"
            )
            .run(suffix);
          return result.changes ? ["presentation"] : [];
        },
      }),
    },
  });
  stores.push(store);
  store.write(db => db.exec("INSERT INTO notes(title,body)VALUES('task','body')"));
  const facts = canonicalJson(store.logicalRows()),
    frames = store.frames(),
    notices: unknown[] = [];
  store.onCommitted(change => notices.push(change));
  suffix = "day-two";
  store.refreshProjections();
  expect(store.driver.db.prepare("SELECT title FROM presentation").pluck().get()).toBe(
    "taskday-two"
  );
  expect(canonicalJson(store.logicalRows())).toBe(facts);
  expect(store.frames()).toEqual(frames);
  expect(notices).toEqual([expect.objectContaining({ origin: "local", tables: ["presentation"] })]);
  const before = store.driver.stamp();
  store.refreshProjections();
  expect(store.driver.stamp()).toBe(before);
  expect(notices).toHaveLength(1);
});

it("事实表或没有主键的本机表不能冒充投影端口，遗漏回执使原业务回滚", async () => {
  await expect(
    peer(undefined, ":memory:", "bad", {
      storeOptions: { projector: () => ({ tables: ["notes"], apply: () => [] }) },
    })
  ).rejects.toThrow("只能更新已声明的投影表");
  await expect(
    peer(undefined, ":memory:", "bad", {
      policies: { ...policies, replica_rows: { scope: "projection" } },
      storeOptions: { projector: () => ({ tables: ["replica_rows"], apply: () => [] }) },
    })
  ).rejects.toThrow("只能更新已声明的投影表");
  await expect(
    peer(undefined, ":memory:", "bad", {
      initialize: db => db.exec("CREATE TABLE no_key(value TEXT)"),
      policies: { ...policies, no_key: { scope: "projection" } },
      storeOptions: { projector: () => ({ tables: ["no_key"], apply: () => [] }) },
    })
  ).rejects.toThrow("缺少主键");
  const store = await peer(undefined, ":memory:", "actor", {
    initialize: db => db.exec("CREATE TABLE projection(id INTEGER PRIMARY KEY,value TEXT)"),
    policies: { ...policies, projection: { scope: "projection" } },
    storeOptions: {
      projector: db => ({
        tables: ["projection"],
        apply: () => {
          db.exec("INSERT OR REPLACE INTO projection SELECT id,title FROM notes");
          return [];
        },
      }),
    },
  });
  stores.push(store);
  expect(() =>
    store.write(db => db.exec("INSERT INTO notes(title,body)VALUES('task','body')"))
  ).toThrow("遗漏变更表回执");
  expect(store.driver.db.prepare("SELECT * FROM notes").all()).toEqual([]);
  expect(store.driver.db.prepare("SELECT * FROM projection").all()).toEqual([]);
  expect(store.frames()).toEqual([]);
});
