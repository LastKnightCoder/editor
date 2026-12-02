import { afterEach, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { canonicalJson } from "@tau/db-schema/replication";
import OperationTable from "../../main/modules/tables/operation";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
} from "../../main/modules/database-replication/native-endpoint";
import { operationCountProjection } from "../../main/modules/database-replication/operation-count-projection";
import { operationCountReplica, closeOperationReplicas } from "./operation-counts-fixture";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { binding, exchange } from "./fixture";
const endpoints: NativeReplicaEndpoint[] = [],
  peers: Awaited<ReturnType<typeof openRustReplicaPeer>>[] = [];
afterEach(async () => {
  for (const endpoint of endpoints.splice(0)) await endpoint.close();
  for (const peer of peers.splice(0)) await peer.close();
  closeOperationReplicas();
});
it("接收补回旧日期后缓存失效，应用后失败则事实、缓存和通知整笔回滚", async () => {
  const source = await operationCountReplica("a"),
    target = await operationCountReplica("z", source.store.checkpoint());
  const at = new Date(2026, 1, 1).getTime();
  source.store.write(db =>
    db
      .prepare(
        "INSERT INTO operation(operation_time,operation_id,operation_content_type)VALUES(?,1,'card')"
      )
      .run(at)
  );
  await exchange(source.store, target.store);
  expect(OperationTable.getOperationDailyCounts(target.db, 2026)).toContainEqual({
    time: "2026-02-01",
    count: 1,
  });
  source.store.write(db =>
    db
      .prepare(
        "INSERT INTO operation(operation_time,operation_id,operation_content_type)VALUES(?,1,'article')"
      )
      .run(at)
  );
  for (const frame of source.store.frames()) await target.store.receive(frame);
  const before = target.db.prepare("SELECT * FROM operation_daily_counts ORDER BY date").all(),
    rows = canonicalJson(target.store.logicalRows());
  const notices: unknown[] = [];
  target.store.onCommitted(change => notices.push(change));
  const apply = target.store.driver.apply.bind(target.store.driver);
  target.store.driver.apply = bytes => {
    apply(bytes);
    throw new Error("counts-after-native-apply");
  };
  expect(() => target.store.reconcile()).toThrow("counts-after-native-apply");
  expect(target.db.prepare("SELECT * FROM operation_daily_counts ORDER BY date").all()).toEqual(
    before
  );
  expect(canonicalJson(target.store.logicalRows())).toBe(rows);
  expect(notices).toEqual([]);
  target.store.driver.apply = apply;
  target.store.reconcile();
  expect(
    target.db
      .prepare("SELECT count(*) FROM operation_daily_counts WHERE date='2026-02-01'")
      .pluck()
      .get()
  ).toBe(0);
  expect(notices).toContainEqual(
    expect.objectContaining({
      tables: expect.arrayContaining(["operation", "operation_daily_counts"]),
    })
  );
  expect(OperationTable.getOperationDailyCounts(target.db, 2026)).toContainEqual({
    time: "2026-02-01",
    count: 2,
  });
});
it("Rust 持久连接应用历史活动与缓存删除不重复触发，原生水位和反向增量保持一致", async () => {
  const source = await operationCountReplica("pc"),
    directory = mkdtempSync(join(tmpdir(), "tau-operation-counts-native-"));
  const peer = await openRustReplicaPeer(directory, MAIN_SQL);
  peers.push(peer);
  const phone = await NativeReplicaEndpoint.open(
    peer.connection,
    { nativeBinding: binding },
    { source: "operation-counts", epoch: "epoch", actor: "phone" },
    source.policies,
    source.store.checkpoint(),
    undefined,
    { projector: operationCountProjection }
  );
  endpoints.push(phone);
  const at = new Date(2026, 1, 1).getTime();
  await phone.write(db => OperationTable.getOperationDailyCounts(db, 2026));
  expect(await phone.write(db => OperationTable.getOperationDailyCounts(db, 2026))).toEqual([]);
  source.store.write(db =>
    db
      .prepare(
        "INSERT INTO operation(operation_time,operation_id,operation_content_type)VALUES(?,1,'card')"
      )
      .run(at)
  );
  for (const frame of source.store.frames()) await phone.receive(frame);
  await phone.reconcile();
  expect(
    await phone.rows("SELECT count(*) AS c FROM operation_daily_counts WHERE date='2026-02-01'")
  ).toEqual([{ c: 0n }]);
  await phone.write(db =>
    db
      .prepare(
        "INSERT INTO operation(operation_time,operation_id,operation_content_type)VALUES(?,1,'article')"
      )
      .run(BigInt(at))
  );
  for (const frame of await phone.frames()) await source.store.receive(frame);
  source.store.reconcile();
  expect(OperationTable.getOperationDailyCounts(source.db, 2026)).toContainEqual({
    time: "2026-02-01",
    count: 2,
  });
  expect(await nativePeerRequest(peer.connection, { command: "snapshot" })).toMatchObject({
    connectionGeneration: 1,
  });
});
