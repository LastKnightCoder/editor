import { afterEach, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalJson,
  decodeReplicaEvent,
  encodeReplicaEvent,
  type ReplicaCheckpoint,
  type ReplicaEvent,
} from "@tau/db-schema/replication";
import { peer, exchange, policies, binding, schema, namespace } from "./fixture";
import { ReplicaStore } from "@tau/database-replication/store";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
} from "../../main/modules/database-replication/native-endpoint";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import metadata from "@tau/db-schema/schema/main/54_replication.sql?raw";

const journal =
  "CREATE TABLE IF NOT EXISTS journal(id TEXT PRIMARY KEY NOT NULL,payload TEXT NOT NULL,local_cache TEXT NOT NULL DEFAULT 'empty')";
const declared = {
  ...policies,
  journal: { appendOnly: true, columnScopes: { local_cache: "local" as const } },
};
const stores: ReplicaStore[] = [],
  endpoints: NativeReplicaEndpoint[] = [],
  peers: Awaited<ReturnType<typeof openRustReplicaPeer>>[] = [];
afterEach(async () => {
  for (const endpoint of endpoints.splice(0)) await endpoint.close();
  for (const process of peers.splice(0)) await process.close();
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
});
async function make(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  filename = ":memory:",
  appendOnly = true
) {
  const store = await peer(checkpoint, filename, actor, {
    policies: { ...declared, journal: { ...declared.journal, appendOnly } },
    initialize: db => db.exec(journal),
  });
  stores.push(store);
  return store;
}

it("只追加记录的来源修改和删除回滚整笔事务，本机投影变化可保留且不产生事件", async () => {
  const store = await make("a");
  store.write(db => db.exec("INSERT INTO journal(id,payload)VALUES('first','original')"));
  const frames = store.frames(),
    before = canonicalJson(store.logicalRows());
  for (const sql of [
    "UPDATE journal SET payload='changed' WHERE id='first'",
    "DELETE FROM journal WHERE id='first'",
    "DELETE FROM journal WHERE id='first';INSERT INTO journal(id,payload)VALUES('first','replacement')",
  ]) {
    expect(() =>
      store.write(db => {
        db.exec("INSERT INTO folders(title)VALUES('must-roll-back')");
        db.exec(sql);
      })
    ).toThrow("只追加");
    expect(store.frames()).toEqual(frames);
    expect(canonicalJson(store.logicalRows())).toBe(before);
    expect(store.driver.db.prepare("SELECT count(*) FROM folders").pluck().get()).toBe(0n);
  }
  store.write(db => db.exec("UPDATE journal SET local_cache='device-only' WHERE id='first'"));
  expect(store.frames()).toEqual(frames);
  expect(store.driver.db.prepare("SELECT local_cache FROM journal").pluck().get()).toBe(
    "device-only"
  );
});

it("同一逻辑键的相同不可变记录合并，矛盾载荷规范隔离且独立事务继续", async () => {
  const seed = await make("seed"),
    checkpoint = seed.checkpoint();
  const left = await make("a", checkpoint),
    right = await make("b", checkpoint),
    reverse = await make("c", checkpoint);
  left.write(db => db.exec("INSERT INTO journal(id,payload)VALUES('same','same value')"));
  right.write(db => db.exec("INSERT INTO journal(id,payload)VALUES('same','same value')"));
  left.write(db => db.exec("INSERT INTO journal(id,payload)VALUES('disputed','left value')"));
  right.write(db => db.exec("INSERT INTO journal(id,payload)VALUES('disputed','right value')"));
  right.write(db => db.exec("INSERT INTO folders(title)VALUES('independent')"));
  for (const frame of [...right.frames(), ...left.frames()].reverse()) await reverse.receive(frame);
  reverse.reconcile();
  await exchange(left, right);
  await exchange(right, left);
  for (const store of [left, right, reverse]) {
    expect(store.driver.db.prepare("SELECT id,payload FROM journal ORDER BY id").all()).toEqual([
      { id: "disputed", payload: "left value" },
      { id: "same", payload: "same value" },
    ]);
    expect(store.outcomes().filter(result => result.status === "conflict")).toHaveLength(1);
    expect(store.outcomes()).toEqual(left.outcomes());
    expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(left.logicalRows()));
    expect(store.driver.db.prepare("SELECT title FROM folders").pluck().get()).toBe("independent");
  }
});

it("远端更新和删除不能改写只追加记录，原输入耐久保留，独立数据正常应用", async () => {
  const source = await make("source"),
    target = await make("target", source.checkpoint());
  source.write(db => db.exec("INSERT INTO journal(id,payload)VALUES('first','original')"));
  const frame = source.frames()[0];
  if (!frame) throw new Error("缺少创建事件");
  const original = decodeReplicaEvent(frame, source.profile, source.limits),
    create = original.mutations[0];
  if (!create || create.kind !== "create") throw new Error("缺少初始记录");
  const bad: ReplicaEvent[] = [
    {
      ...original,
      actor: "bad",
      id: "bad#1",
      sequence: "1",
      clock: "2",
      dependencies: [original.id],
      mutations: [
        {
          kind: "update",
          row: create.row,
          fields: { payload: { kind: "values", values: [{ kind: "text", value: "overwrite" }] } },
        },
      ],
    },
    {
      ...original,
      actor: "bad",
      id: "bad#2",
      sequence: "2",
      clock: "3",
      dependencies: [original.id],
      mutations: [{ kind: "delete", row: create.row }],
    },
  ];
  for (const event of bad) await target.receive(encodeReplicaEvent(event));
  await target.receive(frame);
  target.reconcile();
  source.write(db => db.exec("INSERT INTO folders(title)VALUES('independent')"));
  await exchange(source, target);
  expect(target.driver.db.prepare("SELECT payload FROM journal").pluck().get()).toBe("original");
  expect(
    target
      .outcomes()
      .filter(row => row.status === "conflict")
      .map(row => row.reason)
  ).toEqual(["append-only-mutation", "append-only-mutation"]);
  expect(
    target.driver.db.prepare("SELECT count(*) FROM replica_events WHERE actor='bad'").pluck().get()
  ).toBe(2n);
  expect(target.driver.db.prepare("SELECT title FROM folders").pluck().get()).toBe("independent");
});

it("只追加声明进入指纹，重开不能把既有日志按另一种写入规则解释", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-append-only-profile-")),
    filename = join(directory, "main.db");
  const source = await make("a", undefined, filename),
    normal = await make("normal", undefined, ":memory:", false);
  expect(source.profile.hash).not.toBe(normal.profile.hash);
  source.write(db => db.exec("INSERT INTO journal(id,payload)VALUES('first','original')"));
  source.close();
  await expect(make("a", undefined, filename, false)).rejects.toThrow();
  const reopened = await make("a", undefined, filename);
  expect(reopened.driver.db.prepare("SELECT payload FROM journal").pluck().get()).toBe("original");
  expect(reopened.frames()).toHaveLength(1);
});

it("Rust 持久端沿同一声明保留不可变事实，来源改写失败后连接和事件不变", async () => {
  const source = await make("pc"),
    directory = mkdtempSync(join(tmpdir(), "tau-append-only-native-")),
    process = await openRustReplicaPeer(directory, schema + ";" + journal + ";" + metadata);
  peers.push(process);
  const phone = await NativeReplicaEndpoint.open(
    process.connection,
    { nativeBinding: binding },
    { ...namespace, actor: "phone" },
    declared,
    source.checkpoint()
  );
  endpoints.push(phone);
  source.write(db => db.exec("INSERT INTO journal(id,payload)VALUES('first','original')"));
  for (const frame of source.frames()) await phone.receive(frame);
  await phone.reconcile();
  const frames = await phone.frames();
  await expect(
    phone.write(db => db.exec("UPDATE journal SET payload='bad' WHERE id='first'"))
  ).rejects.toThrow("只追加");
  expect(await phone.frames()).toEqual(frames);
  expect(await phone.rows("SELECT payload FROM journal")).toEqual([{ payload: "original" }]);
  await phone.write(db => db.exec("INSERT INTO journal(id,payload)VALUES('native','append')"));
  for (const frame of await phone.frames()) await source.receive(frame);
  source.reconcile();
  expect(
    source.driver.db.prepare("SELECT payload FROM journal WHERE id='native'").pluck().get()
  ).toBe("append");
  expect(await nativePeerRequest(process.connection, { command: "snapshot" })).toMatchObject({
    connectionGeneration: 1,
  });
});
