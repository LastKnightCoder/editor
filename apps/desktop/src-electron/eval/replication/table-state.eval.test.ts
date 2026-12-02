// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { dataTableReplicationPolicy } from "@tau/db-schema/schema/main/20_content.replication";
import {
  canonicalJson,
  decodeReplicaEvent,
  type ReplicaCheckpoint,
  type TablePolicy,
} from "@tau/db-schema/replication";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { collectContentRefs, toFieldModelMap } from "@tau/database/model";
import { dataFieldModels } from "../../main/modules/tables/field-models";
import DataTableTable from "../../main/modules/tables/data-table";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { NativeReplicaEndpoint } from "../../main/modules/database-replication/native-endpoint";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { binding, exchange } from "./fixture";

const namespace = { source: "table-state", epoch: "epoch" };
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const columns = [
  { id: "name", title: "名称", type: "text" },
  { id: "amount", title: "数量", type: "number" },
  { id: "flag", title: "状态", type: "checkbox" },
];
function ordinary(db: Database.Database) {
  return new Proxy(db, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => target.prepare(sql).safeIntegers(false);
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
function policies(db: Database.Database): Record<string, TablePolicy> {
  return Object.fromEntries(
    readReplicationCatalog(db).map(table => [
      table.name,
      table.name === "data_tables"
        ? {
            ...dataTableReplicationPolicy,
            codecGroups: [{ columns: ["columns", "rows"], codec: "data-table@1" }],
          }
        : { scope: "local" },
    ])
  );
}
async function peer(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  path = ":memory:",
  fullReplay = false
) {
  const db = new Database(path);
  db.exec(schema);
  const store = await ReplicaStore.open(
    new ReplicaDriver({}, db),
    { ...namespace, actor },
    policies(db),
    checkpoint,
    undefined,
    standardReplicaCodecs,
    { eventWindow: fullReplay ? false : undefined }
  );
  cleanup.push(() => {
    if (store.driver.db.open) store.close();
  });
  store.reconcile();
  return store;
}
function create(db: Database.Database, key = "base", count = 8) {
  return DataTableTable.create(ordinary(db), {
    columns,
    rows: Array.from({ length: count }, (_, at) => ({
      id: `${key}-${at}`,
      name: `原始${at}`,
      amount: at,
      flag: false,
    })),
  });
}
function read(db: Database.Database, key = "base") {
  const id = Number(
    db
      .prepare(
        "SELECT id FROM data_tables WHERE EXISTS(SELECT 1 FROM json_each(rows) WHERE json_extract(value,'$.id')=?)"
      )
      .pluck()
      .get(`${key}-0`)
  );
  const value = DataTableTable.getById(ordinary(db), id);
  if (!value) throw new Error(`missing table ${key}`);
  return value;
}
function patch(db: Database.Database, key: string, at: number, field: string, value: unknown) {
  const table = read(db, key),
    row = table.rows.find(row => row.id === `${key}-${at}`);
  if (!row) throw new Error("missing row");
  if (
    !DataTableTable.patchRow(ordinary(db), {
      tableId: table.id,
      rowId: row.id,
      expected: { [field]: row[field] },
      patch: { [field]: value },
    })
  )
    throw new Error("table patch rejected");
}
function assertHealthy(store: ReplicaStore) {
  expect(store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
  expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
  expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
}

it("正式表格方法的独立单元格、类型和排序在同号实体碰撞及删除旧编辑后正确合并", async () => {
  const left = await peer("left"),
    right = await peer("right", left.checkpoint());
  left.write(db => create(db));
  right.write(db => create(db, "collision"));
  await exchange(left, right);
  left.write(db => {
    patch(db, "base", 1, "name", "左输入");
    const table = read(db);
    DataTableTable.applyChanges(ordinary(db), {
      id: table.id,
      rows: { upsert: [], remove: ["base-7"] },
    });
  });
  right.write(db => {
    patch(db, "base", 1, "amount", 42);
    patch(db, "base", 7, "name", "旧端不能复活");
    const table = read(db);
    DataTableTable.update(ordinary(db), { ...table, rows: [...table.rows].reverse() });
  });
  await exchange(right, left, true);
  await exchange(left, right, true);
  for (const store of [left, right]) {
    const table = read(store.driver.db);
    expect(table.rows.find(row => row.id === "base-1")).toEqual({
      id: "base-1",
      name: "左输入",
      amount: 42,
      flag: false,
    });
    expect(table.rows.map(row => row.id)).toEqual([
      "base-6",
      "base-5",
      "base-4",
      "base-3",
      "base-2",
      "base-1",
      "base-0",
    ]);
    expect(read(store.driver.db, "collision").rows[0]?.name).toBe("原始0");
    assertHealthy(store);
  }
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
  left.write(db => {
    const table = read(db);
    DataTableTable.update(ordinary(db), {
      ...table,
      columns: table.columns.map(column =>
        column.id === "amount" ? { ...column, type: "text" } : column
      ),
      rows: table.rows.map(row => ({ ...row, amount: String(row.amount) })),
    });
  });
  right.write(db => patch(db, "base", 1, "amount", 99));
  await exchange(right, left, true);
  await exchange(left, right, true);
  for (const store of [left, right]) {
    const table = read(store.driver.db);
    expect(table.columns.find(column => column.id === "amount")?.type).toBe("text");
    expect(table.rows.find(row => row.id === "base-1")?.amount).toBe("42");
    assertHealthy(store);
  }
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
});

it("实际增量捕获保留两端首次创建同一稳定行列的独立单元格", async () => {
  const left = await peer("left"),
    right = await peer("right", left.checkpoint());
  left.write(db => create(db));
  await exchange(left, right);
  const shared = { id: "shared", title: "共用列", type: "text" };
  left.write(db =>
    DataTableTable.applyChanges(ordinary(db), {
      id: read(db).id,
      columns: [...columns, shared],
      rows: {
        upsert: [
          { id: "new", name: "左输入" },
          { id: "base-0", shared: "原行左值" },
        ],
        remove: [],
        inserted: ["new"],
      },
    })
  );
  right.write(db =>
    DataTableTable.applyChanges(ordinary(db), {
      id: read(db).id,
      columns: [...columns, shared],
      rows: {
        upsert: [{ id: "new", amount: 7, shared: "新行右值" }],
        remove: [],
        inserted: ["new"],
      },
    })
  );
  await exchange(right, left, true);
  await exchange(left, right, true);
  for (const store of [left, right]) {
    const table = read(store.driver.db);
    expect(table.rows.filter(row => row.id === "new")).toEqual([
      { id: "new", name: "左输入", amount: 7, shared: "新行右值" },
    ]);
    expect(table.rows.find(row => row.id === "base-0")?.shared).toBe("原行左值");
    assertHealthy(store);
  }
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
});

it("复合存储声明拒绝半列原子组和重叠范围，失败写入不留下半份表格", async () => {
  const store = await peer("left");
  store.write(db => create(db));
  const before = canonicalJson(store.logicalRows()),
    frames = store.frames();
  expect(() =>
    store.write(db => {
      patch(db, "base", 1, "name", "须回滚");
      throw new Error("after-business");
    })
  ).toThrow("after-business");
  expect(canonicalJson(store.logicalRows())).toBe(before);
  expect(store.frames()).toEqual(frames);
  const statePolicy = policies(store.driver.db).data_tables;
  for (const [policy, message] of [
    [{ ...statePolicy, atomicGroups: [["columns"]] }, "原子组"],
    [
      {
        ...statePolicy,
        codecGroups: [
          { columns: ["columns", "rows"], codec: "data-table@1" },
          { columns: ["rows", "update_time"], codec: "data-table@1" },
        ],
      },
      "复合合并类型",
    ],
  ] as const) {
    const db = new Database(":memory:");
    db.exec(schema);
    const driver = new ReplicaDriver({}, db);
    try {
      await expect(
        ReplicaStore.open(
          driver,
          { ...namespace, actor: "bad" },
          { ...policies(db), data_tables: policy },
          undefined,
          undefined,
          standardReplicaCodecs
        )
      ).rejects.toThrow(message);
    } finally {
      if (db.open) driver.close();
    }
  }
});

it("真实 Rust 持久存储双向合并表格单元格，提交前退出后重开保留已确认增量", async () => {
  const path = resolve("../../output/replica-business/table-state-native", randomUUID());
  mkdirSync(path, { recursive: true });
  const left = await peer("desktop");
  let native = await openRustReplicaPeer(path, schema),
    phone: NativeReplicaEndpoint | undefined;
  const open = (checkpoint?: ReplicaCheckpoint) =>
    NativeReplicaEndpoint.open(
      native.connection,
      { nativeBinding: binding },
      { ...namespace, actor: "native" },
      policies(left.driver.db),
      checkpoint,
      standardReplicaCodecs
    );
  try {
    phone = await open(left.checkpoint());
    left.write(db => create(db));
    for (const frame of left.frames()) await phone.receive(frame);
    await phone.reconcile();
    left.write(db => patch(db, "base", 1, "name", "桌面"));
    await phone.write(db => patch(db, "base", 1, "amount", 73));
    for (const frame of await phone.frames()) await left.receive(frame);
    left.reconcile();
    for (const frame of left.frames().reverse()) {
      await phone.receive(frame);
      await phone.receive(frame);
    }
    await phone.reconcile();
    const confirmed = await phone.rows("SELECT columns,rows FROM data_tables");
    expect(confirmed).toEqual(left.driver.db.prepare("SELECT columns,rows FROM data_tables").all());
    await expect(
      phone.write(db => patch(db, "base", 1, "name", "不得提交"), true)
    ).rejects.toThrow();
    await phone.close();
    await native.close();
    native = await openRustReplicaPeer(path, schema);
    phone = await open();
    await phone.reconcile();
    expect(await phone.rows("SELECT columns,rows FROM data_tables")).toEqual(confirmed);
    await phone.write(db => patch(db, "base", 2, "amount", 88));
    for (const frame of await phone.frames()) await left.receive(frame);
    left.reconcile();
    expect(read(left.driver.db).rows.find(row => row.id === "base-1")).toEqual({
      id: "base-1",
      name: "桌面",
      amount: 73,
      flag: false,
    });
    expect(read(left.driver.db).rows.find(row => row.id === "base-2")?.amount).toBe(88);
    assertHealthy(left);
    writeFileSync(
      join(path, "summary.json"),
      JSON.stringify(
        {
          path,
          bidirectional: true,
          crashBeforeCommit: true,
          reopened: true,
          fullObjectiveComplete: false,
        },
        null,
        2
      )
    );
  } finally {
    await phone?.close();
    await native.close();
  }
}, 90000);

it.runIf(process.env.TAU_TABLE_STATE_STRESS === "1")(
  "多表离线并发、乱序缺包、重复、事务回滚和重开与完整重放一致",
  async () => {
    const path = resolve("../../output/replica-business/table-state-pressure", randomUUID());
    mkdirSync(path, { recursive: true });
    const left = await peer("left", undefined, join(path, "left.db")),
      checkpoint = left.checkpoint();
    let right = await peer("right", checkpoint, join(path, "right.db"));
    const third = await peer("third", checkpoint, join(path, "third.db")),
      oracle = await peer("oracle", checkpoint, join(path, "oracle.db"), true);
    const stores = [left, right, third];
    left.write(db => {
      for (let at = 0; at < 8; at++) create(db, `table-${at}`, 32);
    });
    await exchange(left, right);
    await exchange(left, third);
    let sourceRollbacks = 0,
      receiveRollbacks = 0,
      duplicates = 0;
    for (let round = 0; round < 24; round++) {
      await setImmediate();
      for (const [actor, store] of stores.entries()) {
        const write = (db: Database.Database) => {
          for (let at = 0; at < 8; at++)
            patch(
              db,
              `table-${at}`,
              round + 1,
              ["name", "amount", "flag"][actor] ?? "",
              actor === 0 ? `左${round}` : actor === 1 ? 1000 + round : true
            );
          if (actor === 0 && round === 4)
            for (let at = 0; at < 8; at++) {
              const table = read(db, `table-${at}`);
              DataTableTable.applyChanges(ordinary(db), {
                id: table.id,
                rows: { upsert: [], remove: [`table-${at}-31`] },
              });
            }
          if (actor === 1 && round === 8)
            for (let at = 0; at < 8; at++) {
              const table = read(db, `table-${at}`);
              DataTableTable.update(ordinary(db), { ...table, rows: [...table.rows].reverse() });
              patch(db, `table-${at}`, 31, "amount", 9999);
            }
        };
        if (round % 9 === 0) {
          const before = canonicalJson(store.logicalRows());
          expect(() =>
            store.write(db => {
              write(db);
              throw new Error("source interruption");
            })
          ).toThrow("source interruption");
          expect(canonicalJson(store.logicalRows())).toBe(before);
          sourceRollbacks++;
        }
        store.write(write);
      }
    }
    const frames = [
      ...new Map(
        stores
          .flatMap(store => store.frames())
          .map(frame => [Buffer.from(frame).toString("base64"), frame])
      ).values(),
    ];
    const transfer = async (store: ReplicaStore, frames: Uint8Array[]) => {
      for (const [at, frame] of frames.entries()) {
        expect(await store.receive(frame)).toBe("known");
        if (at % 11 === 0) {
          await store.receive(frame);
          duplicates++;
        }
        if (at === 0) store.reconcile();
        if (at % 8 === 0) await setImmediate();
      }
      const plan = store.prepare(),
        before = canonicalJson(store.logicalRows()),
        apply = store.driver.applyVerified.bind(store.driver);
      const fault = vi.spyOn(store.driver, "applyVerified").mockImplementationOnce((...args) => {
        apply(...args);
        throw new Error("receive interruption");
      });
      try {
        expect(() => store.commit(plan)).toThrow("receive interruption");
        receiveRollbacks++;
      } finally {
        fault.mockRestore();
      }
      expect(canonicalJson(store.logicalRows())).toBe(before);
      store.reconcile();
    };
    for (const store of [left, right, third]) await transfer(store, [...frames].reverse());
    for (const frame of frames) await oracle.receive(frame);
    oracle.reconcile();
    right.close();
    right = await peer("right", undefined, join(path, "right.db"));
    for (const store of [left, right, third, oracle]) {
      expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(oracle.logicalRows()));
      expect(store.outcomes()).toEqual(oracle.outcomes());
      for (let at = 0; at < 8; at++) {
        const table = read(store.driver.db, `table-${at}`);
        expect(table.rows).toHaveLength(31);
        expect(table.rows[0]?.id).toBe(`table-${at}-30`);
        for (let round = 0; round < 24; round++)
          expect(table.rows.find(row => row.id === `table-${at}-${round + 1}`)).toEqual({
            id: `table-${at}-${round + 1}`,
            name: `左${round}`,
            amount: 1000 + round,
            flag: true,
          });
      }
      assertHealthy(store);
    }
    const payloads = frames.flatMap(frame =>
      decodeReplicaEvent(frame, left.profile, {
        maxBytes: 16 * 1024 * 1024,
        maxMutations: 100000,
        maxDependencies: 100000,
      }).mutations.flatMap(mutation =>
        mutation.kind === "delete"
          ? []
          : Object.values(mutation.fields).flatMap(field =>
              field.kind === "values" && field.values[0]?.kind === "blob"
                ? [field.values[0].value.length / 2]
                : []
            )
      )
    );
    const report = {
      path,
      tables: 8,
      initialRows: 256,
      rounds: 24,
      businessCellWrites: 576,
      sourceRollbacks,
      receiveRollbacks,
      duplicates,
      frames: frames.length,
      peers: 3,
      completeReplayOracle: true,
      reopen: true,
      stateDeltaPayloads: payloads.length,
      stateDeltaBytes: payloads.reduce((a, b) => a + b, 0),
      smallestStateDelta: Math.min(...payloads),
      largestStateDelta: Math.max(...payloads),
      scope:
        "production data-table methods and generic SQLite incremental capture; full references, resources and application activation remain gated",
      fullObjectiveComplete: false,
    };
    writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      "../../output/replica-business/table-state-pressure-latest.json",
      JSON.stringify(report, null, 2)
    );
  },
  240000
);

it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "真实资料表格全部无损往返，可独立迁移的业务样本经双向离线编辑与重开保留原值",
  async () => {
    const filename = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!filename) throw new Error("缺少只读资料来源");
    const digest = async () => {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(filename)) hash.update(chunk);
      return hash.digest("hex");
    };
    const sourceHash = await digest(),
      source = new Database(filename, { readonly: true, fileMustExist: true }),
      path = resolve("../../output/replica-business/table-state-business", randomUUID());
    mkdirSync(path, { recursive: true });
    const codec = standardReplicaCodecs["data-table@1"];
    if (!codec) throw new Error("缺少表格类型");
    const sourceTables = source
      .prepare<[], { id: number; ref_count: number; columns: string; rows: string }>(
        "SELECT id,ref_count,columns,rows FROM data_tables ORDER BY id"
      )
      .all();
    source.close();
    expect(sourceTables.length).toBeGreaterThan(0);
    let sourceRows = 0;
    for (const original of sourceTables) {
      const sql = [
        { kind: "text" as const, value: original.columns },
        { kind: "text" as const, value: original.rows },
      ];
      const encoded = codec.fromSql(sql, undefined, {
        actor: "source",
        event: `source#${original.id}`,
      });
      expect(codec.toSql(encoded)).toEqual(codec.normalizeSql?.(sql));
      sourceRows += JSON.parse(original.rows).length;
    }
    const registry = toFieldModelMap(dataFieldModels),
      samples = sourceTables.flatMap(original => {
        const columns: import("@tau/shared/database-types").ColumnDef[] = JSON.parse(
            original.columns
          ),
          rows: import("@tau/shared/database-types").RowData[] = JSON.parse(original.rows);
        const plain =
          original.ref_count > 0 &&
          rows.length > 0 &&
          !rows.some(row => row.detailContentId) &&
          collectContentRefs(columns, rows, dataFieldModels).size === 0 &&
          columns.every(column => {
            const model = registry.get(column.type);
            return model && !model.resources?.length;
          });
        const text = columns.find(column => column.type === "text"),
          other = columns.find(column => column.type === "checkbox" || column.type === "link");
        return plain && text && other
          ? [{ originalId: original.id, columns, rows, text, other }]
          : [];
      });
    expect(samples.length).toBeGreaterThan(0);
    const left = await peer("left", undefined, join(path, "left.db")),
      checkpoint = left.checkpoint();
    let right = await peer("right", checkpoint, join(path, "right.db"));
    const oracle = await peer("oracle", checkpoint, join(path, "oracle.db"), true);
    left.write(db => {
      for (const sample of samples)
        DataTableTable.create(ordinary(db), { columns: sample.columns, rows: sample.rows });
    });
    await exchange(left, right);
    const find = (db: Database.Database, sample: (typeof samples)[number]) => {
      const id = Number(
        db
          .prepare(
            "SELECT id FROM data_tables WHERE EXISTS(SELECT 1 FROM json_each(rows) WHERE json_extract(value,'$.id')=?)"
          )
          .pluck()
          .get(sample.rows[0]?.id)
      );
      const table = DataTableTable.getById(ordinary(db), id);
      if (!table) throw new Error("真实表格样本缺失");
      return table;
    };
    const expected = samples.map(sample => structuredClone(sample.rows));
    for (let round = 0; round < 64; round++) {
      left.write(db => {
        for (const [at, sample] of samples.entries()) {
          const rowId = sample.rows[round % sample.rows.length]?.id,
            table = find(db, sample),
            row = table.rows.find(row => row.id === rowId),
            wanted = `增量验证-${round}`;
          if (!row) throw new Error("真实样本行缺失");
          expect(
            DataTableTable.patchRow(ordinary(db), {
              tableId: table.id,
              rowId: row.id,
              expected: { [sample.text.id]: row[sample.text.id] },
              patch: { [sample.text.id]: wanted },
            })
          ).toBe(true);
          const projected = expected[at]?.find(row => row.id === rowId);
          if (!projected) throw new Error("缺少预期行");
          projected[sample.text.id] = wanted;
        }
      });
      right.write(db => {
        for (const [at, sample] of samples.entries()) {
          const rowId = sample.rows[round % sample.rows.length]?.id,
            table = find(db, sample),
            row = table.rows.find(row => row.id === rowId),
            wanted =
              sample.other.type === "checkbox"
                ? round % 2 === 0
                : `https://tau.app/table-sync/${round}`;
          if (!row) throw new Error("真实样本行缺失");
          expect(
            DataTableTable.patchRow(ordinary(db), {
              tableId: table.id,
              rowId: row.id,
              expected: { [sample.other.id]: row[sample.other.id] },
              patch: { [sample.other.id]: wanted },
            })
          ).toBe(true);
          const projected = expected[at]?.find(row => row.id === rowId);
          if (!projected) throw new Error("缺少预期行");
          projected[sample.other.id] = wanted;
        }
      });
      if (round === 31) {
        await exchange(left, right, true);
        await exchange(right, left, true);
        right.close();
        right = await peer("right", undefined, join(path, "right.db"));
      }
      if (round % 8 === 0) await setImmediate();
    }
    await exchange(left, right, true);
    await exchange(right, left, true);
    for (const frame of left.frames().reverse()) await oracle.receive(frame);
    oracle.reconcile();
    for (const store of [left, right, oracle]) {
      expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(oracle.logicalRows()));
      for (const [at, sample] of samples.entries()) {
        const value = find(store.driver.db, sample);
        expect(value.columns).toEqual(sample.columns);
        expect(value.rows).toEqual(expected[at]);
      }
      assertHealthy(store);
    }
    expect(await digest()).toBe(sourceHash);
    const report = {
      path,
      sourceHash,
      sourceUnchanged: true,
      sourceTables: sourceTables.length,
      sourceRows,
      businessSamples: samples.map(sample => ({
        originalId: sample.originalId,
        rows: sample.rows.length,
      })),
      rounds: 64,
      inputActions: 128 * samples.length,
      persistentPeers: 2,
      completeReplayOracle: true,
      reopened: true,
      scope:
        "all original table values round-trip; real business transfer limited to live samples without body references or resources",
      fullObjectiveComplete: false,
    };
    writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      "../../output/replica-business/table-state-business-latest.json",
      JSON.stringify(report, null, 2)
    );
  },
  240000
);
