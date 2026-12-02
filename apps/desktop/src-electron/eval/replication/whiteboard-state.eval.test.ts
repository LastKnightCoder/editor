// @vitest-environment node
import { afterEach, expect, it } from "vitest";
import * as Y from "yjs";
import { createHash, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { WhiteboardModel } from "@tau/collaboration";
import {
  prepareWhiteboardContract,
  prepareContentContract,
} from "@tau/db-schema/content-contracts";
import {
  nativeValue,
  sqlValue,
  type FieldValue,
  type ReplicaCheckpoint,
  type TablePolicy,
} from "@tau/db-schema/replication";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { binding, namespace, exchange } from "./fixture";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { NativeReplicaEndpoint } from "../../main/modules/database-replication/native-endpoint";
import metadata from "@tau/db-schema/schema/main/54_replication.sql?raw";

const codec = desktopReplicaCodecs["whiteboard-state@1"];
if (!codec) throw new Error("白板存储类型未装配");
const resources: (() => void)[] = [];
afterEach(() => {
  for (const dispose of resources.splice(0).reverse()) dispose();
});
const encoded = (model: WhiteboardModel): Extract<FieldValue, { kind: "values" }> => ({
  kind: "values",
  values: [sqlValue(Y.encodeStateAsUpdate(model.doc))],
});
function model(state?: Uint8Array) {
  const doc = new Y.Doc({ gc: false });
  if (state) Y.applyUpdate(doc, state);
  const board = new WhiteboardModel(doc);
  resources.push(() => {
    board.dispose();
    doc.destroy();
  });
  return board;
}
function bytes(value: FieldValue) {
  const raw = nativeValue(codec.toSql(value)[0]);
  if (!(raw instanceof Uint8Array)) throw new Error("白板状态不是二进制");
  return raw;
}
const geometry = { x: 0, y: 0, width: 100, height: 80, rotation: 0 };
async function fixture() {
  const board = model(),
    shape = await prepareWhiteboardContract("replica-test", {
      type: "replica.shape",
      dataVersion: 1,
      structure: { text: "plain" },
      collaboration: { textFields: ["code"] },
    }),
    rich = await prepareWhiteboardContract("replica-test", {
      type: "replica.rich",
      dataVersion: 1,
      structure: { text: "richtext" },
    });
  await board.installContracts({ [shape.id]: shape.contract, [rich.id]: rich.contract });
  const [page, second] = board.submit(
    [
      { type: "create_page", title: "一" },
      { type: "create_page", title: "二" },
    ],
    "seed"
  ).createdIds;
  const id = board.submit(
    [
      {
        type: "create",
        parent: { kind: "page", id: page },
        contractId: shape.id,
        data: { code: "原始" },
        body: "文本",
        geometry,
      },
    ],
    "seed"
  ).createdIds[0];
  return { board, page, second, id, shape: shape.id, rich: rich.id };
}
it("白板存储类型往返原结构，字段并发和仅删除更新保留共同身份", async () => {
  const f = await fixture(),
    base = encoded(f.board),
    a = model(bytes(base)),
    b = model(bytes(base));
  a.submit(
    [
      { type: "set_node", id: f.id, patch: { geometry: { ...geometry, x: 20 } } },
      { type: "edit_title", edit: { offset: 0, remove: 0, text: "改名" } },
    ],
    "a"
  );
  b.submit(
    [
      {
        type: "edit_text",
        id: f.id,
        field: "code",
        edit: { offset: 2, remove: 0, text: "新增" },
      },
    ],
    "b"
  );
  const context = { actor: "a", event: "a#1", clock: "1", sequence: "1" };
  const deltaA = codec.fromSql(
      encoded(a).kind === "values" ? encoded(a).values : [],
      base,
      context
    ),
    deltaB = codec.fromSql(
      (encoded(b) as { kind: "values"; values: ReturnType<typeof sqlValue>[] }).values,
      base,
      { ...context, actor: "b", event: "b#1" }
    );
  const merged = model(bytes(codec.merge(codec.merge(base, deltaA), deltaB))),
    reverse = model(bytes(codec.merge(codec.merge(base, deltaB), deltaA)));
  expect(merged.read()).toEqual(reverse.read());
  expect(merged.read().title).toBe("改名");
  expect(merged.read().pages[0].children[0].geometry.x).toBe(20);
  expect(merged.read().pages[0].children[0].data.code).toBe("原始新增");
  const prior = encoded(merged);
  merged.submit([{ type: "remove_nodes", ids: [f.id] }], "delete");
  const removal = codec.fromSql(
    (encoded(merged) as { kind: "values"; values: ReturnType<typeof sqlValue>[] }).values,
    prior,
    { actor: "a", event: "a#2", clock: "2", sequence: "2" }
  );
  const final = model(bytes(codec.merge(prior, removal)));
  expect(final.read().pages[0].children).toEqual([]);
  expect(final.elements.has(f.id)).toBe(true);
});

it("坏白板契约、额外根与稳定记录重建拒绝，原模型及状态字节保留", async () => {
  const f = await fixture(),
    base = encoded(f.board),
    original = bytes(base);
  for (const corrupt of [
    (board: WhiteboardModel) => board.doc.getMap("unexpected").set("secret", "value"),
    (board: WhiteboardModel) => {
      const definition = board.contracts.get(f.shape);
      if (!definition) throw new Error("契约缺失");
      board.contracts.set(f.shape, { ...definition, owner: "forged" });
    },
    (board: WhiteboardModel) => {
      const record = board.elements.get(f.id);
      if (!record) throw new Error("元素缺失");
      const next = new Y.Map();
      record.forEach((value, key) =>
        next.set(key, value instanceof Y.AbstractType ? value.clone() : value)
      );
      board.elements.set(f.id, next);
    },
  ]) {
    const bad = model(original);
    corrupt(bad);
    expect(() => codec.merge(base, encoded(bad))).toThrow();
    expect(bytes(base)).toEqual(original);
  }
  const missing = model(original),
    vector = Y.encodeStateVector(missing.doc);
  missing.submit(
    [{ type: "edit_text", id: f.id, field: "code", edit: { offset: 0, remove: 0, text: "delta" } }],
    "a"
  );
  expect(() =>
    codec.toSql({ kind: "values", values: [sqlValue(Y.encodeStateAsUpdate(missing.doc, vector))] })
  ).toThrow();
});

it("白板富文本并发和共享信封保持原记录，坏段落及改换共享代次不能接纳", async () => {
  const f = await fixture(),
    paragraph = await prepareContentContract("host.paragraph", {
      type: "paragraph",
      dataVersion: 1,
      kind: "block",
    });
  await f.board.installContracts({ [paragraph.id]: paragraph.contract });
  const id = f.board.submit(
    [
      {
        type: "create",
        contractId: f.rich,
        parent: { kind: "page", id: f.page },
        data: {},
        geometry,
        body: [
          {
            type: "paragraph",
            collabId: "p",
            tauContract: paragraph.id,
            children: [{ text: "共同" }],
          },
        ],
      },
    ],
    "seed"
  ).createdIds[0];
  f.board.doc.getMap("meta").set("version", 3);
  f.board.doc.getMap("meta").set("kind", "whiteboard");
  f.board.doc.getMap("meta").set("documentId", "shared");
  f.board.doc.getMap("meta").set("baselineId", "base");
  f.board.doc.getMap("meta").set("epoch", 0);
  const base = encoded(f.board),
    left = model(bytes(base)),
    right = model(bytes(base));
  const paragraphId=String(left.richText(id).snapshot()[0]?.collabId);
  left.richText(id).insertText(paragraphId, 0, "电脑", null);
  right.richText(id).insertText(paragraphId, 2, "手机", null);
  const deltaA = codec.fromSql(encoded(left).values, base, {
      actor: "a",
      event: "a#1",
      clock: "1",
      sequence: "1",
    }),
    deltaB = codec.fromSql(encoded(right).values, base, {
      actor: "b",
      event: "b#1",
      clock: "1",
      sequence: "1",
    });
  const merged = model(bytes(codec.merge(codec.merge(base, deltaA), deltaB)));
  expect(merged.richText(id).nodeSnapshot(paragraphId).children?.[0].text).toBe("电脑共同手机");
  const changed = model(bytes(base));
  changed.doc.getMap("meta").set("epoch", 1);
  expect(() => codec.merge(base, encoded(changed))).toThrow("共享基线");
  const malformed = model(bytes(base));
  malformed.richText(id).properties(paragraphId).set("children", []);
  expect(() => codec.toSql(encoded(malformed))).toThrow();
});

const schema =
  "CREATE TABLE IF NOT EXISTS boards(document_id TEXT NOT NULL PRIMARY KEY,state BLOB NOT NULL);";
const policies: Record<string, TablePolicy> = {
  boards: { codecs: { state: "whiteboard-state@1" } },
};
async function peer(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  path = ":memory:",
  full = false
) {
  const driver = new ReplicaDriver({ nativeBinding: binding }, path);
  driver.db.exec(schema);
  const store = await ReplicaStore.open(
    driver,
    { ...namespace, actor },
    policies,
    checkpoint,
    undefined,
    desktopReplicaCodecs,
    { eventWindow: full ? false : undefined }
  );
  resources.push(() => {
    if (store.driver.db.open) store.close();
  });
  store.reconcile();
  return store;
}
function save(store: ReplicaStore, board: WhiteboardModel, id = "board") {
  store.write(db =>
    db
      .prepare(
        "INSERT INTO boards VALUES(?,?) ON CONFLICT(document_id)DO UPDATE SET state=excluded.state"
      )
      .run(id, Buffer.from(Y.encodeStateAsUpdate(board.doc)))
  );
}
function read(store: ReplicaStore, id = "board") {
  return model(
    store.driver.db
      .prepare("SELECT state FROM boards WHERE document_id=?")
      .pluck()
      .get(id) as Buffer
  );
}

it.runIf(process.env.TAU_WHITEBOARD_REPLICA_STRESS === "1")(
  "白板多文档离线编辑和页生命周期在失败、乱序及重开后与完整重放一致",
  async () => {
    const directory = resolve(
      "../../output/replica-business/whiteboard-state-pressure",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const seed = await peer("seed", undefined, join(directory, "seed.db")),
      fixtures = await Promise.all(Array.from({ length: 12 }, () => fixture()));
    for (const [index, f] of fixtures.entries()) save(seed, f.board, `board-${index}`);
    const baseline = seed.checkpoint(),
      devices = await Promise.all(
        [0, 1, 2].map(actor =>
          peer(`actor-${actor}`, baseline, join(directory, `peer-${actor}.db`))
        )
      ),
      oracle = await peer("oracle", baseline, join(directory, "oracle.db"), true);
    for (const store of [...devices, oracle]) await exchange(seed, store);
    let rollback = 0,
      delayed = 0,
      duplicates = 0;
    for (const [actor, store] of devices.entries())
      for (const [index, f] of fixtures.entries()) {
        const board = read(store, `board-${index}`);
        for (let round = 0; round < 8; round++) {
          const marker = `[${actor}:${round}]`;
          if (actor === 0)
            board.submit(
              [
                {
                  type: "edit_title",
                  edit: { offset: board.read().title.length, remove: 0, text: marker },
                },
              ],
              "local"
            );
          if (actor === 1)
            board.submit(
              [
                {
                  type: "edit_text",
                  id: f.id,
                  field: "code",
                  edit: {
                    offset: String(board.readElementData(f.id)?.data.code ?? "").length,
                    remove: 0,
                    text: marker,
                  },
                },
              ],
              "local"
            );
          if (actor === 2)
            board.submit(
              [
                {
                  type: "edit_text",
                  id: f.id,
                  field: null,
                  edit: {
                    offset: String(board.read().pages[0].children[0].body ?? "").length,
                    remove: 0,
                    text: marker,
                  },
                },
                {
                  type: "set_node",
                  id: f.id,
                  patch: { geometry: { ...geometry, x: round + index } },
                },
              ],
              "local"
            );
          if (round === 1)
            board.submit(
              [{ type: "create_page", id: `actor-${actor}-page-${index}`, title: `新增${actor}` }],
              "local"
            );
          if (round === 4)
            board.submit(
              [{ type: "remove_page", id: `actor-${actor}-page-${index}`, observedElementIds: [] }],
              "local"
            );
          if (round === 6 && actor === 1)
            board.submit([{ type: "remove_page", id: f.second, observedElementIds: [] }], "local");
          if (round === 3 && index % 3 === 0) {
            const original = store.driver.db
                .prepare("SELECT state FROM boards WHERE document_id=?")
                .pluck()
                .get(`board-${index}`),
              events = store.frames();
            store.driver.db.exec(
              `CREATE TEMP TRIGGER reject_board BEFORE UPDATE ON boards WHEN NEW.document_id='board-${index}' BEGIN SELECT RAISE(ABORT,'board write interrupted');END`
            );
            expect(() => save(store, board, `board-${index}`)).toThrow("board write interrupted");
            expect(store.frames()).toEqual(events);
            expect(
              store.driver.db
                .prepare("SELECT state FROM boards WHERE document_id=?")
                .pluck()
                .get(`board-${index}`)
            ).toEqual(original);
            store.driver.db.exec("DROP TRIGGER reject_board");
            rollback++;
          }
          save(store, board, `board-${index}`);
        }
      }
    const pending = new Map<ReplicaStore, Uint8Array[]>();
    for (const target of [...devices, oracle]) {
      const later: Uint8Array[] = [];
      for (const source of devices)
        for (const [index, frame] of source.frames().reverse().entries()) {
          if (index % 7 === 0) {
            later.push(frame);
            delayed++;
            continue;
          }
          await target.receive(frame);
          if (index % 9 === 0) {
            await target.receive(frame);
            duplicates++;
          }
        }
      target.reconcile();
      pending.set(target, later);
    }
    for (const store of [...devices, oracle]) {
      for (const frame of pending.get(store) ?? []) await store.receive(frame);
      store.reconcile();
    }
    const left = devices[0],
      before = left.driver.db
        .prepare("SELECT document_id,state FROM boards ORDER BY document_id")
        .all();
    const last = read(devices[1], "board-0");
    last.submit([{ type: "edit_title", edit: { offset: 0, remove: 0, text: "故障后" } }], "local");
    save(devices[1], last);
    for (const frame of devices[1].frames()) await left.receive(frame);
    for (const action of ["INSERT", "UPDATE", "DELETE"])
      left.driver.db.exec(
        `CREATE TEMP TRIGGER reject_board_receive_${action} BEFORE ${action} ON boards BEGIN SELECT RAISE(ABORT,'receive board interrupted');END`
      );
    expect(() => left.reconcile()).toThrow();
    expect(
      left.driver.db.prepare("SELECT document_id,state FROM boards ORDER BY document_id").all()
    ).toEqual(before);
    for (const action of ["INSERT", "UPDATE", "DELETE"])
      left.driver.db.exec(`DROP TRIGGER reject_board_receive_${action}`);
    left.reconcile();
    for (const target of [...devices, oracle])
      for (const source of devices) await exchange(source, target, true);
    const expected = oracle.logicalRows();
    for (const store of devices) {
      expect(store.logicalRows()).toEqual(expected);
      expect(store.backlog()).toEqual({
        waiting: false,
        invalid: false,
        incompatible: false,
        conflict: false,
      });
      for (const [index, f] of fixtures.entries()) {
        const snapshot = read(store, `board-${index}`).read(),
          shape = snapshot.pages[0].children.find(node => node.id === f.id);
        if (!shape) throw new Error("共同元素丢失");
        expect(snapshot.pages).toHaveLength(1);
        expect(shape.geometry.x).toBe(7 + index);
        for (let round = 0; round < 8; round++) {
          expect(snapshot.title.split(`[0:${round}]`).length - 1).toBe(1);
          expect(String(shape.data.code).split(`[1:${round}]`).length - 1).toBe(1);
          expect(String(shape.body).split(`[2:${round}]`).length - 1).toBe(1);
        }
      }
      expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
    }
    devices[0].close();
    const reopened = await peer("actor-0", undefined, join(directory, "peer-0.db"));
    expect(reopened.logicalRows()).toEqual(expected);
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          status: "passed",
          boards: fixtures.length,
          logicalDevices: 4,
          sourceWrites: fixtures.length * 3 * 8 + 1,
          sourceRollbacks: rollback,
          receiveRollbacks: 1,
          delayed,
          duplicates,
          reopen: true,
          fullReplayOracle: true,
          fullObjectiveComplete: false,
        },
        null,
        2
      )
    );
  },
  120000
);
it("白板双端离线改字、移动和页面删除在乱序重放与真实 Rust 中一致", async () => {
  const path = mkdtempSync(join(tmpdir(), "tau-whiteboard-state-"));
  resources.push(() => rmSync(path, { recursive: true, force: true }));
  const seed = await peer("seed"),
    f = await fixture();
  save(seed, f.board);
  const baseline = seed.checkpoint(),
    a = await peer("a", baseline, join(path, "a.db")),
    b = await peer("b", baseline, join(path, "b.db")),
    oracle = await peer("oracle", baseline, join(path, "oracle.db"), true);
  for (const store of [a, b, oracle]) await exchange(seed, store);
  const left = read(a),
    right = read(b);
  left.submit([{ type: "set_node", id: f.id, patch: { geometry: { ...geometry, x: 48 } } }], "a");
  save(a, left);
  right.submit(
    [
      {
        type: "edit_text",
        id: f.id,
        field: "code",
        edit: { offset: 2, remove: 0, text: "手机" },
      },
      { type: "remove_page", id: f.second, observedElementIds: [] },
    ],
    "b"
  );
  save(b, right);
  for (const target of [a, b, oracle])
    for (const source of [b, a]) await exchange(source, target, true);
  const expected = read(a).read();
  expect(read(b).read()).toEqual(expected);
  expect(read(oracle).read()).toEqual(expected);
  expect(expected.pages).toHaveLength(1);
  expect(expected.pages[0].children[0].data.code).toBe("原始手机");
  expect(expected.pages[0].children[0].geometry.x).toBe(48);
  a.close();
  const reopened = await peer("a", undefined, join(path, "a.db"));
  expect(read(reopened).read()).toEqual(expected);
  if (process.env.TAU_REPLICA_MOBILE_PEER === "1") {
    const nativePath = join(path, "native");
    mkdirSync(nativePath);
    const native = await openRustReplicaPeer(nativePath, schema + metadata);
    let phone: NativeReplicaEndpoint | undefined;
    try {
      phone = await NativeReplicaEndpoint.open(
        native.connection,
        { nativeBinding: binding },
        { ...namespace, actor: "phone" },
        policies,
        seed.checkpoint(),
        desktopReplicaCodecs
      );
      for (const frame of b.frames().reverse()) {
        await phone.receive(frame);
        await phone.receive(frame);
      }
      await phone.reconcile();
      const rows = await phone.rows("SELECT state FROM boards WHERE document_id='board'");
      expect(model(rows[0].state as Uint8Array).read()).toEqual(expected);
      expect(await phone.backlog()).toEqual({
        waiting: false,
        conflict: false,
        invalid: false,
        incompatible: false,
      });
    } finally {
      await phone?.close();
      await native.close();
    }
  }
}, 30000);

it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "真实旧库白板逐份经同一状态类型还原，修改不触碰原库",
  async () => {
    const filename = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!filename) throw new Error("缺少只读来源");
    const digest = async () => {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(filename)) hash.update(chunk);
      return hash.digest("hex");
    };
    const hash = await digest(),
      source = new Database(filename, { readonly: true, fileMustExist: true }),
      path = resolve("../../output/replica-business/whiteboard-state-actual", randomUUID());
    mkdirSync(path, { recursive: true });
    let count = 0;
    try {
      const rows = source
        .prepare(
          "SELECT document_id,state,contracts,snapshot FROM whiteboard_documents ORDER BY document_id"
        )
        .all() as { document_id: string; state: Buffer; contracts: string; snapshot: string }[];
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        const value: FieldValue = { kind: "values", values: [sqlValue(row.state)] },
          restored = model(bytes(value));
        expect(restored.contracts.toJSON()).toEqual(JSON.parse(row.contracts));
        const original = model(row.state).read();
        expect(restored.read()).toEqual(original);
        restored.submit(
          [{ type: "edit_title", edit: { offset: 0, remove: 0, text: "隔离验证" } }],
          "simulation"
        );
        const next = encoded(restored),
          delta = codec.fromSql(next.kind === "values" ? next.values : [], value, {
            actor: "pc",
            event: "pc#1",
            clock: "1",
            sequence: "1",
          });
        expect(model(bytes(codec.merge(value, delta))).read().title).toBe(
          `隔离验证${original.title}`
        );
        count++;
      }
      expect(await digest()).toBe(hash);
      writeFileSync(
        join(path, "summary.json"),
        JSON.stringify(
          {
            status: "passed",
            documents: count,
            originalHash: hash,
            sourceUnchanged: true,
            fullObjectiveComplete: false,
          },
          null,
          2
        )
      );
    } finally {
      source.close();
    }
  },
  120000
);
