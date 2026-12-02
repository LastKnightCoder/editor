import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { afterDatabaseCommit } from "../../main/modules/database-replication/driver";
import { onOperationRecorded } from "../../main/modules/operation-events";
import {
  bindContentWriteConnection,
  emitContentWritten,
  onContentWritten,
} from "../../main/modules/content-events";
import OperationTable from "../../main/modules/tables/operation";
import { binding, peer } from "./fixture";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
} from "../../main/modules/database-replication/native-endpoint";
import { operationCountReplica, closeOperationReplicas } from "./operation-counts-fixture";
import { operationCountProjection } from "../../main/modules/database-replication/operation-count-projection";

const databases: Database.Database[] = [],
  stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const db of databases.splice(0)) if (db.open) db.close();
});
function database() {
  const db = new Database(":memory:", { nativeBinding: binding });
  db.exec(MAIN_SQL);
  databases.push(db);
  return db;
}

it("来源活动和正文在外层提交前不通知，回滚的保存点不触发后台工作", async () => {
  const db = database(),
    events: string[] = [];
  stops.push(onOperationRecorded(event => events.push(`activity:${event.entityId}`)));
  stops.push(onContentWritten(event => events.push(`content:${event.contentId}`)));
  db.exec("BEGIN");
  OperationTable.insertOperation(db, "content", "update", 1, 1);
  emitContentWritten(db, 1, "update");
  expect(events).toEqual([]);
  db.exec("SAVEPOINT inner_change");
  OperationTable.insertOperation(db, "content", "update", 2, 2);
  emitContentWritten(db, 2, "update");
  db.exec("ROLLBACK TO inner_change; RELEASE inner_change");
  expect(events).toEqual([]);
  db.exec("COMMIT");
  await vi.waitFor(() => expect(events).toEqual(["activity:1", "content:1"]));
});

it("回滚后同号重建只通知真实新提交，延迟外层事务跨事件循环也不提前通知", async () => {
  const db = database(),
    events: string[] = [];
  stops.push(onOperationRecorded(event => events.push(event.action)));
  db.exec("BEGIN");
  OperationTable.insertOperation(db, "content", "rolled-back", 1, 1);
  db.exec("ROLLBACK; BEGIN");
  OperationTable.insertOperation(db, "content", "committed", 1, 1);
  db.exec("COMMIT; BEGIN");
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(events).toEqual([]);
  db.exec("ROLLBACK");
  await vi.waitFor(() => expect(events).toEqual(["committed"]));
  expect(db.prepare("SELECT operation_action FROM operation").pluck().all()).toEqual(["committed"]);
});

it("外键延迟检查拒绝提交时不通知，后续成功事务仍能通知", async () => {
  const db = database(),
    seen: string[] = [];
  db.pragma("foreign_keys=ON");
  db.exec(
    "CREATE TABLE parent(id INTEGER PRIMARY KEY);CREATE TABLE child(parent_id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)"
  );
  expect(() =>
    db.transaction(() => {
      db.exec("INSERT INTO child VALUES(42)");
      afterDatabaseCommit(db, () => seen.push("failed"));
    })()
  ).toThrow("FOREIGN KEY");
  db.transaction(() => {
    db.exec("INSERT INTO parent VALUES(42);INSERT INTO child VALUES(42)");
    afterDatabaseCommit(db, () => seen.push("committed"));
  })();
  await vi.waitFor(() => expect(seen).toEqual(["committed"]));
});

it("监听器重入产生的新事务独立通知，其他监听器失败不回滚已提交数据", async () => {
  const db = database(),
    seen: number[] = [];
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    db.transaction(() => {
      afterDatabaseCommit(db, () => {
        throw new Error("listener failed");
      });
      afterDatabaseCommit(db, () => {
        seen.push(1);
        db.transaction(() => afterDatabaseCommit(db, () => seen.push(2)))();
      });
    })();
    await vi.waitFor(() => expect(seen).toEqual([1, 2]));
    expect(db.inTransaction).toBe(false);
    expect(error).toHaveBeenCalled();
  } finally {
    error.mockRestore();
  }
});

it("通知按连接隔离，关库取消未分发效果，另一连接继续提交", async () => {
  const closed = database(),
    live = database(),
    seen: string[] = [];
  closed.transaction(() => afterDatabaseCommit(closed, () => seen.push("closed")))();
  closed.close();
  live.transaction(() => afterDatabaseCommit(live, () => seen.push("live")))();
  await vi.waitFor(() => expect(seen).toEqual(["live"]));
});

it("受管与原生连接别名共用回执，通知清理不使已经准备的事实计划过期", async () => {
  const store = await peer(),
    target = await peer(store.checkpoint()),
    events: string[] = [];
  try {
    bindContentWriteConnection(target.driver.db, "registered-library");
    const names: string[] = [];
    stops.push(onContentWritten(event => names.push(event.dbName)));
    store.write(db => db.exec("INSERT INTO folders(title)VALUES('committed fact')"));
    for (const frame of store.frames()) await target.receive(frame);
    const plan = target.prepare(),
      stamp = target.driver.stamp(),
      managed = managedReplicaDatabase(target);
    target.driver.db.transaction(() => {
      afterDatabaseCommit(managed, () => events.push("managed"));
      afterDatabaseCommit(target.driver.db, () => events.push("raw"));
      emitContentWritten(managed, 1, "update");
      emitContentWritten(target.driver.db, 1, "update");
    })();
    await vi.waitFor(() => expect(events).toEqual(["managed", "raw"]));
    expect(names).toEqual(["registered-library", "registered-library"]);
    expect(target.driver.stamp()).toBe(stamp);
    expect(target.commit(plan)).toBe("applied");
    target.write(db => db.exec("INSERT INTO folders(title)VALUES('next fact')"));
    expect(
      target.driver.db.prepare("SELECT title FROM folders ORDER BY title").pluck().all()
    ).toEqual(["committed fact", "next fact"]);
  } finally {
    store.close();
    target.close();
  }
});

it("Rust 主库确认后才分发来源通知，真实进程在提交前退出时不通知，重开仍可提交", async () => {
  const source = await operationCountReplica("pc"),
    directory = mkdtempSync(join(tmpdir(), "tau-commit-effects-native-"));
  let process = await openRustReplicaPeer(directory, MAIN_SQL),
    phone: NativeReplicaEndpoint | undefined,
    acknowledged = false;
  const seen: { id: number; acknowledged: boolean }[] = [];
  const stop = onOperationRecorded(event => seen.push({ id: event.entityId, acknowledged }));
  try {
    const open = () =>
      NativeReplicaEndpoint.open(
        process.connection,
        { nativeBinding: binding },
        { source: "operation-counts", epoch: "epoch", actor: "phone" },
        source.policies,
        undefined,
        undefined,
        { projector: operationCountProjection }
      );
    phone = await NativeReplicaEndpoint.open(
      process.connection,
      { nativeBinding: binding },
      { source: "operation-counts", epoch: "epoch", actor: "phone" },
      source.policies,
      source.store.checkpoint(),
      undefined,
      { projector: operationCountProjection }
    );
    await phone.write(db => OperationTable.insertOperation(db, "content", "update", 10, 10));
    acknowledged = true;
    await vi.waitFor(() => expect(seen).toEqual([{ id: 10, acknowledged: true }]));
    acknowledged = false;
    await expect(
      phone.write(db => OperationTable.insertOperation(db, "content", "update", 20, 20), true)
    ).rejects.toThrow();
    await phone.close();
    phone = undefined;
    await process.close();
    process = await openRustReplicaPeer(directory, MAIN_SQL);
    phone = await open();
    expect(seen).toEqual([{ id: 10, acknowledged: true }]);
    expect(await phone.rows("SELECT operation_id FROM operation ORDER BY id")).toEqual([
      { operation_id: 10n },
    ]);
    await phone.write(db => OperationTable.insertOperation(db, "content", "update", 30, 30));
    acknowledged = true;
    await vi.waitFor(() =>
      expect(seen).toEqual([
        { id: 10, acknowledged: true },
        { id: 30, acknowledged: true },
      ])
    );
    expect(await nativePeerRequest(process.connection, { command: "snapshot" })).toMatchObject({
      connectionGeneration: 1,
    });
  } finally {
    stop();
    await phone?.close();
    await process.close();
    closeOperationReplicas();
  }
}, 30000);
