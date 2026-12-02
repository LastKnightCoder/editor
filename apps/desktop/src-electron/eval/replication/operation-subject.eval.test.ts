import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { canonicalJson, decodeReplicaEvent, encodeReplicaEvent } from "@tau/db-schema/replication";
import { ReplicaStore } from "@tau/database-replication/store";
import { operationCountProjection } from "../../main/modules/database-replication/operation-count-projection";
import {
  prepareLegacyOperations,
  requirePreparedOperations,
} from "../../main/modules/database-replication/operation-preparation";
import { binding, exchange } from "./fixture";
import { validateOperationSubject } from "@tau/db-schema/src/operation-subject";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
} from "../../main/modules/database-replication/native-endpoint";
import OperationTable from "../../main/modules/tables/operation";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";

import {
  operationSubjectReplica as replica,
  operationSubjectPolicies,
  closeOperationSubjectReplicas,
} from "./operation-subject-fixture";
const databases: Database.Database[] = [];
afterEach(() => {
  closeOperationSubjectReplicas();
  for (const db of databases.splice(0)) if (db.open) db.close();
});
const subjects = (store: ReplicaStore) =>
  store.driver.db
    .prepare(
      "SELECT operation_action,operation_id,subject FROM operation ORDER BY operation_action"
    )
    .all() as { operation_action: string; operation_id: bigint; subject: string }[];

it("伪造或改写活动主体回滚来源事务，篡改的远端目标保全隔离，合法包可继续", async () => {
  const source = await replica("source"),
    target = await replica("target", source.checkpoint());
  source.write(db =>
    db.exec(
      "INSERT INTO custom_subject(id,title)VALUES(42,'original');INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(1,42,'custom_subject','first')"
    )
  );
  const before = canonicalJson(source.logicalRows()),
    frames = source.frames();
  for (const sql of [
    "UPDATE operation SET subject='{}'",
    "DELETE FROM operation",
    "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action,subject)VALUES(1,42,'custom_subject','bad','{\"v\":99,\"kind\":\"scope\"}')",
  ]) {
    expect(() =>
      source.write(db => {
        db.exec("UPDATE custom_subject SET title='must rollback'");
        db.exec(sql);
      })
    ).toThrow();
    expect(canonicalJson(source.logicalRows())).toBe(before);
    expect(source.frames()).toEqual(frames);
    expect(source.driver.db.prepare("SELECT title FROM custom_subject").pluck().get()).toBe(
      "original"
    );
  }
  const event = decodeReplicaEvent(frames[0], source.profile, source.limits);
  const mutations = event.mutations.map(mutation => {
    if (mutation.kind === "delete" || mutation.row.table !== "operation") return mutation;
    const field = mutation.fields.subject;
    if (field?.kind !== "values" || field.values[0]?.kind !== "text")
      throw new Error("主体编码缺失");
    const state = {
      v: 1,
      kind: "entity",
      table: "custom_subject",
      target: { $tauRef: { table: "operation", key: "wrong", birth: "wrong" }, $type: "string" },
    };
    return {
      ...mutation,
      fields: {
        ...mutation.fields,
        subject: { ...field, values: [{ kind: "text" as const, value: JSON.stringify(state) }] },
      },
    };
  });
  const forged = {
    ...event,
    id: "forged#1",
    actor: "forged",
    sequence: "1",
    clock: "2",
    dependencies: [event.id],
    mutations: mutations
      .filter(mutation => mutation.row.table === "operation")
      .map(mutation => ({
        ...mutation,
        row: { ...mutation.row, key: "forged-row", birth: "forged#1" },
      })),
  };
  const result = await target.receive(encodeReplicaEvent(forged));
  expect(result).toBe("known");
  expect(
    target.driver.db
      .prepare("SELECT count(*) FROM replica_events WHERE actor='forged'")
      .pluck()
      .get()
  ).toBe(1n);
  await exchange(source, target);
  expect(canonicalJson(target.logicalRows())).toBe(before);
  expect(target.outcomes().find(outcome => outcome.event === "forged#1")).toMatchObject({
    status: "conflict",
    reason: "invalid-codec:operation-subject@2",
  });
});

it("活动原地址保留为来源证据，目标引用跨设备重映射且新增表无需传输适配", async () => {
  const left = await replica("left"),
    right = await replica("right", left.checkpoint());
  left.write(db => {
    db.exec(
      "INSERT INTO custom_subject(id,title)VALUES(42,'left');INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(1,42,'custom_subject','left')"
    );
  });
  right.write(db =>
    db.exec(
      "INSERT INTO custom_subject(id,title)VALUES(42,'right');INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(1,42,'custom_subject','right')"
    )
  );
  await exchange(left, right, true);
  await exchange(right, left, true);
  for (const store of [left, right]) {
    const rows = subjects(store);
    expect(rows.map(row => row.operation_id)).toEqual([42n, 42n]);
    const targets = rows.map(row => {
      const subject = JSON.parse(row.subject);
      validateOperationSubject(subject);
      expect(subject).toMatchObject({ kind: "entity", table: "custom_subject" });
      expect(
        store.driver.db
          .prepare("SELECT title FROM custom_subject WHERE id=?")
          .pluck()
          .get(BigInt(subject.target))
      ).toBe(row.operation_action);
      return subject.target;
    });
    expect(new Set(targets).size).toBe(2);
  }
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
  left.write(db => db.exec("DELETE FROM custom_subject WHERE title='left'"));
  await exchange(left, right);
  for (const store of [left, right]) {
    const deleted = JSON.parse(
      subjects(store).find(row => row.operation_action === "left")?.subject ?? "null"
    );
    expect(
      store.driver.db.prepare("SELECT 1 FROM custom_subject WHERE id=?").get(BigInt(deleted.target))
    ).toBeUndefined();
  }
});

it("Rust 持久连接接收活动主体时保留来源原编号，新活动按本机目标反向同步且不重连", async () => {
  const source = await replica("pc"),
    directory = mkdtempSync(join(tmpdir(), "tau-operation-subject-native-")),
    process = await openRustReplicaPeer(
      directory,
      MAIN_SQL +
        ";CREATE TABLE IF NOT EXISTS custom_subject(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL)"
    );
  let phone: NativeReplicaEndpoint | undefined;
  try {
    const policies = operationSubjectPolicies(source.driver);
    phone = await NativeReplicaEndpoint.open(
      process.connection,
      { nativeBinding: binding },
      { source: "operation-subject", epoch: "epoch", actor: "phone" },
      policies,
      source.checkpoint(),
      standardReplicaCodecs,
      { projector: operationCountProjection }
    );
    await phone.write(db =>
      db.exec("INSERT INTO custom_subject(id,title)VALUES(42,'unrelated phone')")
    );
    source.write(db =>
      db.exec(
        "INSERT INTO custom_subject(id,title)VALUES(42,'source');INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(1,42,'custom_subject','pc')"
      )
    );
    for (const frame of source.frames()) await phone.receive(frame);
    await phone.reconcile();
    const rows = await phone.rows("SELECT operation_id,subject FROM operation"),
      row = rows[0];
    expect(row.operation_id).toBe(42n);
    const subject = JSON.parse(String(row.subject));
    expect(subject.target).not.toBe("42");
    await phone.write(db =>
      db
        .prepare(
          "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(1,?,'custom_subject','phone')"
        )
        .run(BigInt(subject.target))
    );
    for (const frame of await phone.frames()) await source.receive(frame);
    source.reconcile();
    const pc = subjects(source);
    expect(pc).toHaveLength(2);
    expect(new Set(pc.map(value => JSON.parse(value.subject).target)).size).toBe(1);
    expect(new Set(pc.map(value => String(value.operation_id))).size).toBe(2);
    source.write(db => db.exec("DELETE FROM custom_subject WHERE title='source'"));
    for (const frame of source.frames()) await phone.receive(frame);
    await phone.reconcile();
    expect(await phone.rows("SELECT title FROM custom_subject")).toEqual([
      { title: "unrelated phone" },
    ]);
    expect(await nativePeerRequest(process.connection, { command: "snapshot" })).toMatchObject({
      connectionGeneration: 1,
    });
  } finally {
    await phone?.close();
    await process.close();
  }
});

it("旧活动分页处理负主键与超预算，保全和原行退出随准备事务一起回滚", () => {
  const db = new Database(":memory:");
  databases.push(db);
  db.exec(MAIN_SQL);
  db.exec(
    "DROP TRIGGER trg_operation_subject;INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(-7,1,42,'content','update'),(1,1,42,'card',CAST(zeroblob(70000) AS TEXT)),(2,1,42,'todo','update');CREATE TRIGGER reject_preparation BEFORE UPDATE OF subject ON operation WHEN NEW.id=2 BEGIN SELECT RAISE(ABORT,'preparation-failure');END"
  );
  const first = prepareLegacyOperations(db, undefined, 1);
  expect(first.afterId).toBe("-7");
  expect(first.prepared).toBe(1);
  expect(() => prepareLegacyOperations(db, first.afterId, 2)).toThrow("preparation-failure");
  expect(db.prepare("SELECT subject FROM operation WHERE id=2").pluck().get()).toBeNull();
  expect(db.prepare("SELECT count(*) FROM recovery_records").pluck().get()).toBe(0);
  expect(
    db.prepare("SELECT length(operation_action) FROM operation WHERE id=1").pluck().get()
  ).toBe(0);
  db.exec("DROP TRIGGER reject_preparation");
  const second = prepareLegacyOperations(db, first.afterId, 2);
  expect(second.prepared).toBe(1);
  expect(second.recovered).toBe(1);
  expect(second.issues).toEqual([]);
  expect(prepareLegacyOperations(db, second.afterId, 2).issues).toEqual([]);
  expect(() => requirePreparedOperations(db)).not.toThrow();
  const record = db.prepare("SELECT record_id FROM operation_recovery").pluck().get() as string;
  expect(
    new RecoveryRowStore(db, "read-only", new Set(["operation"])).read(record).values[4]
  ).toEqual({ type: "text", bytes: new Uint8Array(70000) });
});

it("同日统计按实际主体区分同号来源，并合并同一对象从另一个设备追加的活动", async () => {
  const left = await replica("left"),
    right = await replica("right", left.checkpoint()),
    at = new Date(2026, 1, 1).getTime();
  for (const [store, title] of [
    [left, "left"],
    [right, "right"],
  ] as const)
    store.write(db => {
      db.prepare("INSERT INTO custom_subject(id,title)VALUES(42,?)").run(title);
      db.prepare(
        "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(?,42,'custom_subject',?)"
      ).run(at, title);
    });
  await exchange(left, right);
  await exchange(right, left);
  const target = JSON.parse(
    subjects(right).find(row => row.operation_action === "left")?.subject ?? "null"
  ).target;
  right.write(db =>
    db
      .prepare(
        "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(?,?,'custom_subject','again')"
      )
      .run(at, BigInt(target))
  );
  await exchange(right, left);
  for (const store of [left, right])
    expect(OperationTable.getOperationDailyCounts(store.driver.db, 2026)).toEqual([
      { time: "2026-02-01", count: 2 },
    ]);
});

it("同一来源缺失 i64 目标的文本与整数地址归一映射，别的设备同号保持独立", async () => {
  const left = await replica("left"),
    right = await replica("right", left.checkpoint()),
    wide = 9223372036854775800n;
  const append = (store: ReplicaStore, action: string) =>
    store.write(db =>
      db
        .prepare(
          "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(1,?,'custom_subject',?)"
        )
        .run(wide, action)
    );
  append(left, "first");
  append(left, "again");
  append(right, "right");
  await exchange(left, right);
  await exchange(right, left);
  for (const store of [left, right]) {
    const values = new Map(
      subjects(store).map(row => [row.operation_action, JSON.parse(row.subject).target])
    );
    expect(values.get("first")).toBe(values.get("again"));
    expect(values.get("first")).not.toBe(values.get("right"));
    expect(subjects(store).every(row => row.operation_id === wide)).toBe(true);
  }
});

it("旧流水按有界页保留原地址类型和字节，坏文本进入原始恢复包而不误连同号对象", () => {
  const db = new Database(":memory:");
  databases.push(db);
  db.exec(MAIN_SQL);
  db.exec(
    "DROP TRIGGER trg_operation_subject;INSERT INTO contents(id,create_time,update_time,ref_count)VALUES(42,1,1,1);INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(1,1,42,'content','update'),(2,1,9223372036854775800,'card','update'),(3,1,42,CAST(x'61FF0062' AS TEXT),'update'),(4,1,42,'other','update')"
  );
  const raw = () =>
    db
      .prepare(
        "SELECT id,typeof(operation_id) AS kind,hex(CAST(operation_id AS BLOB)) AS address,hex(CAST(operation_content_type AS BLOB)) AS type,hex(CAST(operation_action AS BLOB)) AS action FROM operation ORDER BY id"
      )
      .all();
  const before = raw();
  const first = prepareLegacyOperations(db, "0", 2);
  expect(first).toMatchObject({ prepared: 2, hasMore: true, afterId: "2", issues: [] });
  const second = prepareLegacyOperations(db, first.afterId, 2);
  expect(second).toMatchObject({
    prepared: 1,
    hasMore: false,
    afterId: "4",
    recovered: 1,
    issues: [],
  });
  expect(raw()).toEqual(before.filter(row => (row as { id: number }).id !== 3));
  const record = db.prepare("SELECT record_id FROM operation_recovery").pluck().get() as string;
  expect(
    new RecoveryRowStore(db, "read-only", new Set(["operation"])).read(record).values[3]
  ).toEqual({ type: "text", bytes: Uint8Array.from([97, 255, 0, 98]) });
  const subject = JSON.parse(
    db.prepare("SELECT subject FROM operation WHERE id=1").pluck().get() as string
  );
  expect(subject).toMatchObject({
    kind: "legacy",
    key: ["text", "636F6E74656E74", "integer", "3432"],
  });
  expect(subject.target).toBeUndefined();
  expect(() => requirePreparedOperations(db)).not.toThrow();
  expect(prepareLegacyOperations(db, "0", 2).prepared).toBe(0);
  db.exec(
    "INSERT INTO replica_state(id,source_id,epoch,profile_hash,actor_id,next_sequence,lamport,revision,checkpoint,materialized)VALUES('main','s','e','p','a',0,0,0,x'00',x'00')"
  );
  expect(() => prepareLegacyOperations(db)).toThrow("显式迁移");
});
