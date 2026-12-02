import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import {
  NodeTree,
  createKeyedNodeDocument,
  validateNodeDocument,
  readNodeDocument,
  createNodeDocument,
  readDocumentIdentity,
} from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import type { ReplicaCheckpoint, RowReference } from "@tau/db-schema/replication";
import { ReplicaStore } from "@tau/database-replication/store";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { namespace, exchange, visible } from "./fixture";

const stores: ReplicaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
});
async function replica(checkpoint?: ReplicaCheckpoint) {
  const driver = new ReplicaDriver({});
  driver.db.exec(
    "CREATE TABLE owners(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL); CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT,owner_id INTEGER NOT NULL REFERENCES owners(id),slot TEXT NOT NULL,state BLOB NOT NULL,UNIQUE(owner_id,slot))"
  );
  try {
    const store = await ReplicaStore.open(
      driver,
      { ...namespace, actor: randomUUID() },
      {
        documents: {
          identity: "keyed",
          identityKey: ["owner_id", "slot"],
          codecs: { state: "node-document@1" },
        },
      },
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
async function seed(owner: RowReference, slot = "description") {
  const { id, contract } = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  return createKeyedNodeDocument(owner, slot, id, { [id]: contract });
}
function writeDocument(store: ReplicaStore, owner: number, doc: Y.Doc) {
  store.write(db =>
    db
      .prepare("INSERT INTO documents(owner_id,slot,state)VALUES(?,'description',?)")
      .run(owner, Buffer.from(Y.encodeStateAsUpdate(doc)))
  );
}

it("离线首次创建同一描述槽位共享字节基线与节点，接收合成一条正文且两端输入都保留", async () => {
  const left = await replica(),
    right = await replica(left.checkpoint());
  left.write(db => db.exec("INSERT INTO owners(id,title)VALUES(42,'共同待办')"));
  right.write(db => db.exec("INSERT INTO owners(id,title)VALUES(42,'另一待办')"));
  await exchange(left, right);
  const owner = left.logicalRows().find(row => row.ref.table === "owners")?.ref;
  if (!owner) throw new Error("缺少拥有者身份");
  const a = await seed(owner),
    b = await seed(owner),
    ta = new NodeTree(a),
    tb = new NodeTree(b);
  try {
    expect(Buffer.from(Y.encodeStateAsUpdate(a))).toEqual(Buffer.from(Y.encodeStateAsUpdate(b)));
    expect(a.clientID).not.toBe(b.clientID);
    const node = String(ta.read()[0]?.collabId);
    expect(tb.read()[0]?.collabId).toBe(node);
    ta.insertText(node, 0, "电脑输入", null);
    tb.insertText(node, 0, "手机输入", null);
    writeDocument(left, 42, a);
    const remoteOwner = Number(
      right.driver.db.prepare("SELECT id FROM owners WHERE title='共同待办'").pluck().get()
    );
    expect(remoteOwner).not.toBe(42);
    writeDocument(right, remoteOwner, b);
    await exchange(right, left, true);
    await exchange(left, right, true);
    for (const store of [left, right]) {
      const states = store.driver.db
        .prepare("SELECT state FROM documents")
        .pluck()
        .all() as Buffer[];
      expect(states).toHaveLength(1);
      const current = new Y.Doc({ gc: false });
      const state = states[0];
      if (!state) throw new Error("缺少合并后的正文状态");
      Y.applyUpdate(current, state);
      try {
        await validateNodeDocument(current);
        const content = readNodeDocument(current);
        expect(content.content).toHaveLength(1);
        const text = JSON.stringify(content.content);
        expect(text).toContain("电脑输入");
        expect(text).toContain("手机输入");
      } finally {
        current.destroy();
      }
      expect(store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
    }
    expect(visible(left)).toEqual(visible(right));
    const joined = await replica(left.checkpoint());
    await exchange(left, joined);
    expect(visible(joined)).toEqual(visible(left));
  } finally {
    ta.dispose();
    tb.dispose();
    a.destroy();
    b.destroy();
  }
});

it("不同拥有者与槽位不会共用基线，逻辑槽位键不能通过普通更新改成另一对象", async () => {
  const left = await replica();
  left.write(db => db.exec("INSERT INTO owners(title)VALUES('原拥有者'),('另一拥有者')"));
  const owners = left
    .logicalRows()
    .filter(row => row.ref.table === "owners")
    .map(row => row.ref);
  if (!owners[0] || !owners[1]) throw new Error("缺少拥有者");
  const a = await seed(owners[0]),
    b = await seed(owners[1]),
    c = await seed(owners[0], "notes");
  try {
    expect(readNodeDocument(a).content[0]?.collabId).not.toBe(
      readNodeDocument(b).content[0]?.collabId
    );
    expect(readNodeDocument(a).content[0]?.collabId).not.toBe(
      readNodeDocument(c).content[0]?.collabId
    );
    writeDocument(left, 1, a);
    expect(() => left.write(db => db.exec("UPDATE documents SET owner_id=2"))).toThrow(
      "key-mutated"
    );
    expect(left.driver.db.prepare("SELECT owner_id FROM documents").pluck().get()).toBe(1n);
  } finally {
    a.destroy();
    b.destroy();
    c.destroy();
  }
});

it("相同 JSON 的独立正文不能重置已接纳的共享结构，失败保留原字节与待发记录", async () => {
  const store = await replica();
  store.write(db => db.exec("INSERT INTO owners(title)VALUES('拥有者')"));
  const owner = store.logicalRows()[0]?.ref;
  if (!owner) throw new Error("缺少拥有者");
  const original = await seed(owner),
    { id, contract } = await prepareContentContract("tau.paragraph", {
      type: "paragraph",
      dataVersion: 1,
      kind: "block",
    });
  let unrelated: Y.Doc | undefined;
  try {
    writeDocument(store, 1, original);
    const state = store.driver.db.prepare("SELECT state FROM documents").pluck().get(),
      before = store.frames().map(value => Buffer.from(value));
    const identity = readDocumentIdentity(original);
    unrelated = await createNodeDocument(identity, readNodeDocument(original), { [id]: contract });
    const bytes = Buffer.from(Y.encodeStateAsUpdate(unrelated));
    expect(() => store.write(db => db.prepare("UPDATE documents SET state=?").run(bytes))).toThrow(
      "身份元数据"
    );
    expect(store.driver.db.prepare("SELECT state FROM documents").pluck().get()).toEqual(state);
    expect(store.frames().map(value => Buffer.from(value))).toEqual(before);
  } finally {
    original.destroy();
    unrelated?.destroy();
  }
});
