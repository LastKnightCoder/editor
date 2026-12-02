import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { OperationPreparationService } from "../../main/modules/database-replication/operation-preparation-service";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { nativePeerRequest } from "../../main/modules/database-replication/native-endpoint";

const databases: Database.Database[] = [],
  services: OperationPreparationService[] = [];
afterEach(() => {
  for (const service of services.splice(0)) service.stop();
  for (const db of databases.splice(0)) if (db.open) db.close();
  vi.useRealTimers();
});
function database(filename = ":memory:") {
  const db = new Database(filename);
  db.exec(MAIN_SQL);
  db.exec("DROP TRIGGER trg_operation_subject");
  databases.push(db);
  return db;
}
function source(db: Database.Database, ids: readonly (number | bigint)[]) {
  const insert = db.prepare(
    "INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(?,1,42,'old-kind','update')"
  );
  for (const id of ids) insert.run(id);
}
function service(libraries: Map<string, Database.Database>, limit = 2) {
  const worker = new OperationPreparationService(() => libraries, limit);
  services.push(worker);
  return worker;
}
const pending = (db: Database.Database) =>
  db.prepare("SELECT count(*) FROM operation WHERE subject IS NULL").pluck().get();

it("后台游标保留有符号整数，末页后能发现更小编号的新待准备行，空闲不写入", () => {
  const db = database();
  source(db, [-9223372036854775808n, -7, 1, 9223372036854775807n]);
  const worker = service(new Map([["library", db]]));
  expect(worker.flush()).toMatchObject({
    phase: "prepared",
    afterId: "-7",
    hasMore: true,
    prepared: 2,
  });
  source(db, [-8]);
  expect(worker.flush()).toMatchObject({
    afterId: "9223372036854775807",
    hasMore: false,
    prepared: 2,
  });
  expect(pending(db)).toBe(1);
  expect(worker.flush()).toMatchObject({ afterId: "-8", prepared: 1 });
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  expect(worker.flush()?.phase).toBe("idle");
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});

it("恢复分片失败保留整页和游标，其他库继续，故障解除后原处重试", () => {
  const bad = database(),
    good = database();
  source(bad, [1]);
  bad
    .prepare(
      "INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(2,1,42,'old-kind',?)"
    )
    .run("a".repeat(70000));
  source(good, [1]);
  const worker = service(
    new Map([
      ["bad", bad],
      ["good", good],
    ])
  );
  bad.exec(
    "CREATE TEMP TRIGGER reject_background_part BEFORE INSERT ON recovery_record_parts WHEN NEW.part_index=1 BEGIN SELECT RAISE(ABORT,'background-part-failure');END"
  );
  expect(() => worker.flush()).toThrow("background-part-failure");
  expect(pending(bad)).toBe(2);
  expect(bad.prepare("SELECT count(*) FROM recovery_records").pluck().get()).toBe(0);
  expect(worker.flush()).toMatchObject({ databaseName: "good", prepared: 1 });
  bad.exec("DROP TRIGGER reject_background_part");
  expect(worker.flush()).toMatchObject({ databaseName: "bad", prepared: 1, recovered: 1 });
  const id = bad.prepare("SELECT id FROM recovery_records").pluck().get() as string;
  new RecoveryRowStore(bad, "reader", new Set(["operation"])).verify(id);
});

it("已存在日志的旧活动不被自动转换，其他库和普通读取继续", () => {
  const held = database(),
    other = database();
  source(held, [1]);
  source(other, [2]);
  held.exec(
    "INSERT INTO replica_state(id,source_id,epoch,profile_hash,actor_id,next_sequence,lamport,revision,checkpoint,materialized)VALUES('main','s','e','p','a',0,0,0,x'CAFE',x'BEEF')"
  );
  const changes = held.prepare("SELECT total_changes()").pluck().get(),
    worker = service(
      new Map([
        ["held", held],
        ["other", other],
      ])
    );
  expect(worker.flush()?.phase).toBe("migration-required");
  expect(held.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
  expect(worker.flush()).toMatchObject({ databaseName: "other", prepared: 1 });
  expect(
    held.prepare("SELECT hex(checkpoint)||hex(materialized) FROM replica_state").pluck().get()
  ).toBe("CAFEBEEF");
  expect(pending(held)).toBe(1);
});

it("正式定时生命周期在换连接及重开后从耐久索引继续，停止后不再安排写入", async () => {
  vi.useFakeTimers();
  const file = join(mkdtempSync(join(tmpdir(), "tau-operation-background-")), "main.db"),
    db = database(file);
  source(db, [1, 2, 3, 4, 5]);
  const libraries = new Map([["library", db]]),
    worker = service(libraries, 1);
  worker.start();
  await vi.advanceTimersToNextTimerAsync();
  expect(pending(db)).toBe(4);
  libraries.clear();
  db.close();
  const reopened = new Database(file);
  databases.push(reopened);
  libraries.set("library", reopened);
  await vi.advanceTimersByTimeAsync(1000);
  expect(pending(reopened)).toBe(0);
  worker.stop();
  source(reopened, [-1]);
  await vi.advanceTimersByTimeAsync(2000);
  expect(pending(reopened)).toBe(1);
});

it("持久 Rust 后台端口分批恢复并保留连接，空闲及错误代次不产生写入", async () => {
  const peer = await openRustReplicaPeer(
    mkdtempSync(join(tmpdir(), "tau-native-background-")),
    MAIN_SQL +
      ";DROP TRIGGER trg_operation_subject;INSERT INTO schema_meta(key,value,updated_at)VALUES('local_generation','g',1);INSERT INTO operation(id,operation_time,operation_content_type,operation_action)VALUES(-8,1,'old-kind','update'),(1,1,CAST(x'61FF' AS TEXT),'update')"
  );
  try {
    await expect(
      nativePeerRequest(peer.connection, {
        command: "prepareOperationsBackground",
        expectedGeneration: "stale",
        limit: 1,
      })
    ).rejects.toThrow("DATABASE_REPLACED");
    expect(
      await nativePeerRequest(peer.connection, {
        command: "prepareOperationsBackground",
        expectedGeneration: "g",
        limit: 1,
      })
    ).toMatchObject({ phase: "prepared", afterId: "-8", prepared: 1, hasMore: true });
    expect(
      await nativePeerRequest(peer.connection, {
        command: "prepareOperationsBackground",
        expectedGeneration: "g",
        afterId: "-8",
        limit: 1,
      })
    ).toMatchObject({ phase: "prepared", recovered: 1, hasMore: false });
    const before = await nativePeerRequest(peer.connection, { command: "stamp" });
    expect(
      await nativePeerRequest(peer.connection, {
        command: "prepareOperationsBackground",
        expectedGeneration: "g",
        limit: 1,
      })
    ).toMatchObject({ phase: "idle", prepared: 0, recovered: 0 });
    expect(await nativePeerRequest(peer.connection, { command: "stamp" })).toEqual(before);
    expect(await nativePeerRequest(peer.connection, { command: "snapshot" })).toMatchObject({
      connectionGeneration: 1,
    });
  } finally {
    await peer.close();
  }
}, 30000);
