import { afterEach, expect, it } from "vitest";
import {
  canonicalJson,
  referenceKey,
  entityKey,
  type ReplicaCheckpoint,
} from "@tau/db-schema/replication";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
const stores: ReplicaStore[] = [];

it("复用身份对象时当前字段决定地址，改变生命期不会串入另一个实体", () => {
  const ref = { table: "groups", key: "group", birth: "first" };
  const original = referenceKey(ref),
    entity = entityKey(ref);
  ref.birth = "second";
  expect(referenceKey(ref)).not.toBe(original);
  expect(entityKey(ref)).toBe(entity);
  ref.key = "another";
  expect(referenceKey(ref)).toBe(
    referenceKey({ table: "groups", key: "another", birth: "second" })
  );
  expect(entityKey(ref)).not.toBe(entity);
  ref.table = "other_groups";
  expect(entityKey(ref)).toBe(
    entityKey({ table: "other_groups", key: "another", birth: "second" })
  );
});
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
});
async function make(actor: string, checkpoint?: ReplicaCheckpoint) {
  const driver = new ReplicaDriver({});
  driver.db.exec(
    `CREATE TABLE groups(id INTEGER PRIMARY KEY AUTOINCREMENT,slot TEXT,title TEXT NOT NULL);CREATE TABLE items(id INTEGER PRIMARY KEY AUTOINCREMENT,group_id INTEGER NOT NULL REFERENCES groups(id),title TEXT NOT NULL);`
  );
  const store = await ReplicaStore.open(
    driver,
    { source: "optional-slot", epoch: "epoch", actor },
    { groups: { slotKey: "slot" } },
    checkpoint
  );
  stores.push(store);
  return store;
}
async function exchange(target: ReplicaStore, source: ReplicaStore) {
  for (const frame of source.frames().reverse()) expect(await target.receive(frame)).toBe("known");
  target.reconcile();
}
it("同表用户目录互相独立，离线首次内置目录合成同一槽位且子项引用正确", async () => {
  const left = await make("a"),
    right = await make("z", left.checkpoint());
  for (const store of [left, right])
    store.write(db => {
      db.prepare("INSERT INTO groups(id,slot,title)VALUES(42,NULL,?)").run(
        store === left ? "left" : "right"
      );
      db.prepare("INSERT INTO groups(id,slot,title)VALUES(43,'system:all',?)").run(
        store === left ? "all" : "全部"
      );
      db.prepare("INSERT INTO items(group_id,title)VALUES(43,?)").run(
        store === left ? "left-child" : "right-child"
      );
    });
  await exchange(left, right);
  await exchange(right, left);
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
  for (const store of [left, right]) {
    expect(
      store.driver.db
        .prepare("SELECT title FROM groups WHERE slot IS NULL ORDER BY title")
        .pluck()
        .all()
    ).toEqual(["left", "right"]);
    expect(
      store.driver.db.prepare("SELECT title FROM groups WHERE slot='system:all'").pluck().all()
    ).toEqual(["全部"]);
    expect(
      store.driver.db
        .prepare(
          "SELECT g.slot,i.title FROM items i JOIN groups g ON g.id=i.group_id ORDER BY i.title"
        )
        .all()
    ).toEqual([
      { slot: "system:all", title: "left-child" },
      { slot: "system:all", title: "right-child" },
    ]);
    expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
  }
});
it("目录不能通过更新切换身份种类或改成另一槽位，回滚后原映射与事件保留", async () => {
  const store = await make("actor");
  store.write(db =>
    db.exec("INSERT INTO groups(slot,title)VALUES(NULL,'user'),('system:all','all')")
  );
  const before = canonicalJson(store.logicalRows()),
    frames = store.frames();
  for (const [sql, reason] of [
    ["UPDATE groups SET slot='system:other' WHERE title='all'", "key-mutated"],
    ["UPDATE groups SET slot=NULL WHERE title='all'", "key-mutated"],
    ["UPDATE groups SET slot='system:all' WHERE title='user'", "逻辑槽位重复"],
  ])
    expect(() => store.write(db => db.exec(sql))).toThrow(reason);
  expect(canonicalJson(store.logicalRows())).toBe(before);
  expect(store.frames()).toEqual(frames);
});
it("系统槽位删除后可按同一逻辑身份重建，普通目录删除不被迟到输入复活", async () => {
  const left = await make("a"),
    right = await make("z", left.checkpoint());
  left.write(db =>
    db.exec("INSERT INTO groups(slot,title)VALUES('system:all','all'),(NULL,'user')")
  );
  await exchange(right, left);
  left.write(db => db.exec("DELETE FROM groups"));
  right.write(db => db.exec("UPDATE groups SET title=title||'-offline'"));
  await exchange(left, right);
  await exchange(right, left);
  expect(left.driver.db.prepare("SELECT title FROM groups").all()).toEqual([]);
  left.write(db => db.exec("INSERT INTO groups(slot,title)VALUES('system:all','recreated')"));
  await exchange(right, left);
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
  expect(right.driver.db.prepare("SELECT slot,title FROM groups").all()).toEqual([
    { slot: "system:all", title: "recreated" },
  ]);
});

it("重复系统槽位在初始化和本机创建时拒绝，已有重复原行不被覆盖", async () => {
  const driver = new ReplicaDriver({});
  driver.db.exec(
    "CREATE TABLE groups(id INTEGER PRIMARY KEY AUTOINCREMENT,slot TEXT,title TEXT NOT NULL);INSERT INTO groups(slot,title)VALUES('system:all','first'),('system:all','second');"
  );
  try {
    await expect(
      ReplicaStore.open(
        driver,
        { source: "s", epoch: "e", actor: "a" },
        { groups: { slotKey: "slot" } }
      )
    ).rejects.toThrow("逻辑槽位重复");
    expect(driver.db.prepare("SELECT title FROM groups ORDER BY id").pluck().all()).toEqual([
      "first",
      "second",
    ]);
    expect(driver.db.prepare("SELECT id FROM replica_state").all()).toEqual([]);
  } finally {
    driver.close();
  }
  const store = await make("actor");
  store.write(db => db.exec("INSERT INTO groups(slot,title)VALUES('system:all','one')"));
  const frames = store.frames();
  expect(() =>
    store.write(db => db.exec("INSERT INTO groups(slot,title)VALUES('system:all','two')"))
  ).toThrow("逻辑槽位重复");
  expect(store.driver.db.prepare("SELECT title FROM groups").pluck().all()).toEqual(["one"]);
  expect(store.frames()).toEqual(frames);
});

it("引用字段不能伪装成可选文本槽位，空库也在编译准入时拒绝", async () => {
  const driver = new ReplicaDriver({});
  driver.db.exec(
    "CREATE TABLE parents(id TEXT PRIMARY KEY NOT NULL);CREATE TABLE children(id INTEGER PRIMARY KEY AUTOINCREMENT,parent TEXT REFERENCES parents(id));"
  );
  try {
    await expect(
      ReplicaStore.open(
        driver,
        { source: "s", epoch: "e", actor: "a" },
        { children: { slotKey: "parent" } }
      )
    ).rejects.toThrow("逻辑槽位不能是引用列");
    expect(driver.db.prepare("SELECT id FROM replica_state").all()).toEqual([]);
  } finally {
    driver.close();
  }
});
