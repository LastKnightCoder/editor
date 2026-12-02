import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import {
  canonicalJson,
  type ReplicaCheckpoint,
  type TablePolicy,
} from "@tau/db-schema/replication";
import { ReplicaStore } from "@tau/database-replication/store";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { binding, exchange, namespace, visible } from "./fixture";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
} from "../../main/modules/database-replication/native-endpoint";
import metadata from "@tau/db-schema/schema/main/54_replication.sql?raw";

const stores: ReplicaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
});

async function replica(
  policy: TablePolicy,
  checkpoint?: ReplicaCheckpoint,
  filename = ":memory:",
  actor = randomUUID()
) {
  const driver = new ReplicaDriver({ nativeBinding: binding }, filename);
  driver.db.exec(
    "CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL); CREATE TABLE IF NOT EXISTS folders(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL); CREATE TABLE IF NOT EXISTS records(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,payload TEXT NOT NULL)"
  );
  try {
    const store = await ReplicaStore.open(
      driver,
      { ...namespace, actor },
      { records: policy },
      checkpoint,
      undefined,
      standardReplicaCodecs
    );
    stores.push(store);
    return store;
  } catch (error) {
    driver.close();
    throw error;
  }
}
const payloads = (store: ReplicaStore) =>
  store.driver.db
    .prepare("SELECT payload FROM records ORDER BY id")
    .pluck()
    .all()
    .map(value => JSON.parse(String(value)));

it("不同设备的同号缺失历史目标保持独立，后续引用与检查点沿用各自身份", async () => {
  const policy: TablePolicy = {
    jsonReferences: {
      payload: [{ path: ["history"], targetTable: "notes", required: false }],
    },
  };
  const left = await replica(policy),
    right = await replica(policy, left.checkpoint());
  const append = (store: ReplicaStore, title: string, target: number) =>
    store.write(db =>
      db
        .prepare("INSERT INTO records(title,payload)VALUES(?,?)")
        .run(title, JSON.stringify({ history: target }))
    );
  append(left, "left", 123);
  append(right, "right", 123);
  const references = (store: ReplicaStore) =>
    store
      .logicalRows()
      .filter(row => row.ref.table === "records")
      .map(row => {
        const field = row.fields.payload.value;
        if (field.kind !== "values" || field.references?.length !== 1)
          throw new Error("历史引用缺失");
        return field.references[0].target;
      });
  expect(references(left)[0]).not.toEqual(references(right)[0]);
  const leftTarget = references(left)[0];
  await exchange(left, right, true);
  await exchange(right, left, true);
  for (const store of [left, right]) {
    const targets = payloads(store).map(payload => payload.history);
    expect(new Set(targets).size).toBe(2);
    for (const target of targets)
      expect(
        store.driver.db.prepare("SELECT title FROM notes WHERE id=?").get(target)
      ).toBeUndefined();
  }
  append(left, "left-again", 123);
  expect(
    references(left).filter(target => canonicalJson(target) === canonicalJson(leftTarget))
  ).toHaveLength(2);
  await exchange(left, right, true);
  const joined = await replica(policy, right.checkpoint());
  await exchange(right, joined, true);
  expect(visible(joined)).toEqual(visible(left));
  expect(visible(right)).toEqual(visible(left));
});

it("既有历史映射和旧事件原字节在重开及检查点加入后保持不变", async () => {
  const policy: TablePolicy = {
    jsonReferences: {
      payload: [{ path: ["history"], targetTable: "notes", required: false }],
    },
  };
  const filename = join(mkdtempSync(join(tmpdir(), "tau-retired-binding-")), "main.db");
  const actor = randomUUID();
  let source = await replica(policy, undefined, filename, actor);
  const oldKey = `retired:${canonicalJson([namespace.source, [{ kind: "integer", value: "123" }]])}`;
  source.driver.db
    .prepare(
      "INSERT INTO replica_identity(table_name,global_key,birth,local_key)VALUES('notes',?,'retired',?)"
    )
    .run(oldKey, canonicalJson([{ kind: "integer", value: "123" }]));
  source.write(db =>
    db.exec("INSERT INTO records(title,payload)VALUES('old','{\"history\":123}')")
  );
  const frames = source.frames(),
    before = canonicalJson(source.logicalRows());
  source.close();
  source = await replica(policy, undefined, filename, actor);
  expect(source.frames()).toEqual(frames);
  expect(canonicalJson(source.logicalRows())).toBe(before);
  source.write(db =>
    db.exec("INSERT INTO records(title,payload)VALUES('continued','{\"history\":123}')")
  );
  for (const row of source.logicalRows()) {
    const value = row.fields.payload?.value;
    if (value?.kind !== "values") throw new Error("历史字段缺失");
    expect(value.references?.[0].target.key).toBe(oldKey);
  }
  const joined = await replica(policy, source.checkpoint());
  await exchange(source, joined, true);
  expect(visible(joined)).toEqual(visible(source));
});

it("Rust 持久端的同号历史目标不与桌面合并，删除已知目标仍保留原引用且无需重连", async () => {
  const policy: TablePolicy = {
    jsonReferences: {
      payload: [{ path: ["history"], targetTable: "notes", required: false }],
    },
  };
  const source = await replica(policy),
    directory = mkdtempSync(join(tmpdir(), "tau-history-native-")),
    process = await openRustReplicaPeer(
      directory,
      "CREATE TABLE notes(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL); CREATE TABLE folders(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL); CREATE TABLE records(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,payload TEXT NOT NULL);" +
        metadata
    );
  let phone: NativeReplicaEndpoint | undefined;
  try {
    phone = await NativeReplicaEndpoint.open(
      process.connection,
      { nativeBinding: binding },
      { ...namespace, actor: "phone" },
      { records: policy },
      source.checkpoint(),
      standardReplicaCodecs
    );
    source.write(db =>
      db.exec("INSERT INTO records(title,payload)VALUES('desktop','{\"history\":123}')")
    );
    await phone.write(db =>
      db.exec("INSERT INTO records(title,payload)VALUES('phone','{\"history\":123}')")
    );
    for (const frame of source.frames()) await phone.receive(frame);
    await phone.reconcile();
    for (const frame of await phone.frames()) await source.receive(frame);
    source.reconcile();
    expect(new Set(payloads(source).map(payload => payload.history)).size).toBe(2);
    await phone.write(db =>
      db.exec(
        "INSERT INTO notes(title)VALUES('live');INSERT INTO records(title,payload)SELECT 'known',json_object('history',id) FROM notes WHERE title='live'"
      )
    );
    await phone.write(db => db.exec("DELETE FROM notes WHERE title='live'"));
    for (const frame of await phone.frames()) await source.receive(frame);
    source.reconcile();
    const before = await phone.rows("SELECT title,payload FROM records ORDER BY title");
    await expect(
      phone.write(db => {
        db.exec("INSERT INTO records(title,payload)VALUES('rollback','{\"history\":456}')");
        throw new Error("source rollback");
      })
    ).rejects.toThrow("source rollback");
    expect(await phone.rows("SELECT title,payload FROM records ORDER BY title")).toEqual(before);
    expect(await phone.rows("SELECT count(*) AS count FROM notes")).toEqual([{ count: 0n }]);
    expect(source.driver.db.prepare("SELECT count(*) FROM notes").pluck().get()).toBe(0n);
    expect(payloads(source)).toHaveLength(3);
    expect(await nativePeerRequest(process.connection, { command: "snapshot" })).toMatchObject({
      connectionGeneration: 1,
    });
  } finally {
    await phone?.close();
    await process.close();
  }
});

it("嵌套 JSON 引用按类型转换，普通数字和外部地址原样保留，历史空目标不串同号对象", async () => {
  const policy: TablePolicy = {
    jsonReferences: {
      payload: [
        {
          path: ["links", "*", "id"],
          targetTable: "notes",
          discriminator: "kind",
          variants: { note: "notes", folder: "folders", url: null },
        },
        { path: ["history", "*"], targetTable: "notes", required: false, emptyValues: [0, ""] },
      ],
    },
  };
  const left = await replica(policy),
    right = await replica(policy, left.checkpoint());
  right.write(db =>
    db.exec(
      "INSERT INTO notes(id,title)VALUES(42,'接收方无关对象');INSERT INTO folders(id,title)VALUES(42,'接收方无关分组')"
    )
  );
  left.write(db => {
    db.exec(
      "INSERT INTO notes(id,title)VALUES(42,'源正文'); INSERT INTO folders(id,title)VALUES(42,'源分组')"
    );
    db.prepare("INSERT INTO records(title,payload)VALUES('复合引用',?)").run(
      JSON.stringify(
        {
          links: [
            { kind: "note", id: 42, count: 42 },
            { kind: "folder", id: "42" },
            { kind: "url", id: "https://example.invalid/42" },
          ],
          history: [123, 0, ""],
          width: 42,
        },
        null,
        2
      )
    );
  });
  await exchange(left, right, true);
  const received = payloads(right)[0];
  expect(
    right.driver.db.prepare("SELECT title FROM notes WHERE id=?").pluck().get(received.links[0].id)
  ).toBe("源正文");
  expect(
    right.driver.db
      .prepare("SELECT title FROM folders WHERE id=?")
      .pluck()
      .get(received.links[1].id)
  ).toBe("源分组");
  expect(typeof received.links[1].id).toBe("string");
  expect(received.links[0].count).toBe(42);
  expect(received.width).toBe(42);
  expect(received.links[2].id).toBe("https://example.invalid/42");
  expect(received.history.slice(1)).toEqual([0, ""]);
  expect(
    right.driver.db.prepare("SELECT title FROM notes WHERE id=?").pluck().get(received.history[0])
  ).toBeUndefined();
  const joined = await replica(policy, left.checkpoint());
  await exchange(left, joined);
  expect(visible(joined)).toEqual(visible(left));
  expect(() => left.write(db => db.exec("DELETE FROM notes WHERE title='源正文'"))).toThrow(
    "引用目标不存在"
  );
  expect(left.driver.db.prepare("SELECT title FROM notes WHERE title='源正文'").pluck().get()).toBe(
    "源正文"
  );
});

it("引用集合在本机编号不同的设备上合并并发成员，观察删除不删除另一端新增", async () => {
  const policy: TablePolicy = {
    codecs: { payload: "set@1" },
    jsonReferences: { payload: [{ path: ["*"], targetTable: "notes" }] },
  };
  const left = await replica(policy),
    right = await replica(policy, left.checkpoint());
  left.write(db =>
    db.exec(
      "INSERT INTO notes(id,title)VALUES(42,'共同对象'); INSERT INTO records(title,payload)VALUES('成员','[42]')"
    )
  );
  right.write(db => db.exec("INSERT INTO notes(id,title)VALUES(42,'无关对象')"));
  await exchange(left, right);
  left.write(db =>
    db.exec("INSERT INTO notes(id,title)VALUES(43,'左新增'); UPDATE records SET payload='[43]'")
  );
  const original = payloads(right)[0];
  right.write(db => {
    const inserted = db.prepare("INSERT INTO notes(title)VALUES('右新增')").run();
    db.prepare("UPDATE records SET payload=?").run(
      JSON.stringify([...original, Number(inserted.lastInsertRowid)])
    );
  });
  await exchange(left, right, true);
  await exchange(right, left, true);
  const names = (store: ReplicaStore) =>
    (payloads(store)[0] as number[])
      .map(id =>
        String(store.driver.db.prepare("SELECT title FROM notes WHERE id=?").pluck().get(id))
      )
      .sort();
  expect(names(left)).toEqual(["左新增", "右新增"].sort());
  expect(names(right)).toEqual(names(left));
  expect(visible(left)).toEqual(visible(right));
  for (const store of [left, right])
    expect(store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
});

it("表格引用与其他单元格并发修改都保留，删除记录后引用清单随真实内容消失", async () => {
  const policy: TablePolicy = {
    codecs: { payload: "record-list@1" },
    jsonReferences: { payload: [{ path: ["*", "detailContentId"], targetTable: "notes" }] },
  };
  const left = await replica(policy),
    right = await replica(policy, left.checkpoint());
  right.write(db => db.exec("INSERT INTO notes(id,title)VALUES(42,'无关对象')"));
  left.write(db => {
    db.exec("INSERT INTO notes(id,title)VALUES(42,'共同正文'),(43,'替换正文')");
    db.prepare("INSERT INTO records(title,payload)VALUES('表格',?)").run(
      JSON.stringify([{ id: "row", detailContentId: 42, count: 42 }])
    );
  });
  await exchange(left, right);
  left.write(db =>
    db
      .prepare("UPDATE records SET payload=?")
      .run(JSON.stringify([{ id: "row", detailContentId: 43, count: 42 }]))
  );
  right.write(db =>
    db
      .prepare("UPDATE records SET payload=?")
      .run(JSON.stringify([{ ...payloads(right)[0][0], count: 99 }]))
  );
  await exchange(right, left, true);
  await exchange(left, right, true);
  for (const store of [left, right]) {
    const row = payloads(store)[0][0];
    expect(row.count).toBe(99);
    expect(
      store.driver.db.prepare("SELECT title FROM notes WHERE id=?").pluck().get(row.detailContentId)
    ).toBe("替换正文");
  }
  left.write(db => db.exec("UPDATE records SET payload='[]'"));
  await exchange(left, right);
  left.write(db => db.exec("DELETE FROM notes WHERE title='替换正文'"));
  await exchange(left, right);
  expect(payloads(left)).toEqual([[]]);
  expect(visible(left)).toEqual(visible(right));
});

it("未声明类型、无效目标和被篡改的 JSON 引用不进入事实，原事务回滚且收件原件保留", async () => {
  const policy: TablePolicy = {
    jsonReferences: { payload: [{ path: ["target"], targetTable: "notes" }] },
  };
  const left = await replica(policy),
    right = await replica(policy, left.checkpoint());
  expect(() =>
    left.write(db =>
      db.exec("INSERT INTO records(title,payload)VALUES('坏引用','{\"target\":42}')")
    )
  ).toThrow("目标不存在");
  expect(left.driver.db.prepare("SELECT count(*) FROM records").pluck().get()).toBe(0n);
  left.write(db =>
    db.exec(
      "INSERT INTO notes(id,title)VALUES(42,'合法');INSERT INTO records(title,payload)VALUES('合法引用','{\"target\":42}')"
    )
  );
  const source = left.frames()[0];
  if (!source) throw new Error("缺少增量");
  const input = JSON.parse(new TextDecoder().decode(source));
  const mutation = input.mutations.find(
    (item: { row: { table: string } }) => item.row.table === "records"
  );
  mutation.fields.payload.references = [];
  const outcome = await right.receive(new TextEncoder().encode(canonicalJson(input)));
  expect(outcome).toBe("invalid");
  expect(right.driver.db.prepare("SELECT count(*) FROM records").pluck().get()).toBe(0n);
  expect(
    right.driver.db
      .prepare("SELECT count(*) FROM replica_inbox WHERE status='invalid'")
      .pluck()
      .get()
  ).toBe(1n);
  await exchange(left, right);
  expect(visible(left)).toEqual(visible(right));
});
