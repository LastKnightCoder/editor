// @vitest-environment node
import { DatabaseSync, constants } from "./native";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as Y from "yjs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { Replica } from "./replica";
import { createFixture, Evidence, fixtureSql, forward, migration, required } from "./fixtures";
import mainSchema from "@tau/db-schema/schema/main.sql?raw";
import { ByteTransport, relay } from "./transport";

const evidence = new Evidence("database-results.json");
const fixtures: ReturnType<typeof createFixture>[] = [];
const extra: Replica[] = [];
afterAll(() => evidence.save());
afterEach(() => {
  for (const replica of extra.splice(0).reverse()) replica.close();
  for (const fixture of fixtures.splice(0).reverse()) fixture.cleanup();
});
const fixture = (sql?: string) => {
  const value = createFixture(sql);
  fixtures.push(value);
  return value;
};
const plain = (replica: Replica) => replica.query("SELECT id,title,done FROM records ORDER BY id");
const wire = (value: unknown) => Buffer.from(JSON.stringify(value));

describe("原生通用增量与事务", () => {
  it("任意表、复合主键、BLOB、NULL 和大整数通过同一原生通道保真接收且不重连", () => {
    const { a, b } = fixture();
    const connection = b.db,
      token = b.connectionId;
    const bytes = required(
      a.write(db => {
        db.prepare("INSERT INTO bundles VALUES (?,?)").run("g", "集合");
        db.prepare("INSERT INTO records VALUES (?,?,?,?,?,?)").run(
          "new",
          "新增🙂",
          0,
          new Uint8Array([0, 255, 1, 0]),
          9007199254740993n,
          null
        );
        db.prepare("INSERT INTO links VALUES (?,?)").run("g", "new");
      })
    );
    const applied: unknown[] = [];
    const stop = b.subscribe(value =>
      applied.push({ value, rows: plain(b), links: b.query("SELECT * FROM links") })
    );
    forward(a, b, bytes);
    stop();
    expect(b.db).toBe(connection);
    expect(b.connectionId).toBe(token);
    expect(plain(b)).toEqual(plain(a));
    expect(b.query("SELECT * FROM links")).toEqual([{ bundle_id: "g", record_id: "new" }]);
    const statement = b.db.prepare("SELECT payload,amount,optional FROM records WHERE id='new'");
    statement.setReadBigInts(true);
    expect(statement.get()).toEqual({
      payload: new Uint8Array([0, 255, 1, 0]),
      amount: 9007199254740993n,
      optional: null,
    });
    expect(b.query("SELECT total FROM totals")).toEqual([{ total: 2 }]);
    expect(applied).toHaveLength(1);
    expect(b.pending()).toEqual([]);
    expect(a.pending()).toEqual([]);
    const update = required(
      a.write(db => {
        db.prepare("UPDATE records SET payload=NULL,done=1 WHERE id='new'").run();
      })
    );
    forward(a, b, update);
    expect(b.query("SELECT payload,done FROM records WHERE id='new'")).toEqual([
      { payload: null, done: 1 },
    ]);
    const removed = required(
      a.write(db => {
        db.exec("DELETE FROM links; DELETE FROM records WHERE id='new'; DELETE FROM bundles;");
      })
    );
    forward(a, b, removed);
    expect(plain(b)).toEqual([{ id: "base", title: "原有条目", done: 0 }]);
    expect(b.query("SELECT total FROM totals")).toEqual([{ total: 1 }]);
    expect(b.query("PRAGMA foreign_key_check")).toEqual([]);
    evidence.record("generic-types-transactions-open-connection", "verified", {
      binaryAndIntegerPreserved: true,
      compositeKey: true,
      triggerEffectsAppliedOnce: true,
      noEcho: true,
      connectionRetained: true,
    });
  });
  it("两端修改同一行的不同字段时原生 changeset 自动保留双方修改", () => {
    const { a, b } = fixture();
    const left = required(
      a.write(db => {
        db.exec("UPDATE records SET title='电脑改标题' WHERE id='base'");
      })
    );
    const right = required(
      b.write(db => {
        db.exec("UPDATE records SET done=1 WHERE id='base'");
      })
    );
    forward(a, b, left);
    forward(b, a, right);
    expect(plain(a)).toEqual([{ id: "base", title: "电脑改标题", done: 1 }]);
    expect(plain(a)).toEqual(plain(b));
    evidence.record("disjoint-column-convergence", "verified", {
      result: plain(a),
      businessAdapter: false,
    });
  });
  it("同字段并发会被保全为冲突，不能当作已有自动决策能力", () => {
    const { a, b } = fixture();
    const left = required(
      a.write(db => {
        db.exec("UPDATE records SET title='电脑决定' WHERE id='base'");
      })
    );
    const right = required(
      b.write(db => {
        db.exec("UPDATE records SET title='手机决定' WHERE id='base'");
      })
    );
    expect(a.receive(right)).toMatchObject({ applied: false, code: "CHANGESET_CONFLICT:1" });
    expect(b.receive(left)).toMatchObject({ applied: false, code: "CHANGESET_CONFLICT:1" });
    expect(plain(a)[0].title).toBe("电脑决定");
    expect(plain(b)[0].title).toBe("手机决定");
    expect(a.pending()).toEqual([left]);
    expect(b.pending()).toEqual([right]);
    expect(a.inbox()[0].status).toBe("blocked");
    evidence.record("same-column-policy", "observed-gap", {
      nativeConflict: constants.SQLITE_CHANGESET_DATA,
      bothBranchesPreserved: true,
      automaticWinnerImplemented: false,
    });
  });
  it("双端本机整数编号碰撞时拒绝覆盖另一对象，通用身份仍需补齐", () => {
    const { a, b } = fixture(
      fixtureSql +
        "CREATE TABLE integer_rows(id INTEGER PRIMARY KEY AUTOINCREMENT,value TEXT NOT NULL);"
    );
    const left = required(
      a.write(db => {
        db.exec("INSERT INTO integer_rows(value) VALUES('电脑对象')");
      })
    );
    const right = required(
      b.write(db => {
        db.exec("INSERT INTO integer_rows(value) VALUES('手机对象')");
      })
    );
    expect(a.receive(right)).toMatchObject({ applied: false, code: "CHANGESET_CONFLICT:3" });
    expect(b.receive(left)).toMatchObject({ applied: false, code: "CHANGESET_CONFLICT:3" });
    expect(a.query("SELECT value FROM integer_rows")).toEqual([{ value: "电脑对象" }]);
    expect(b.query("SELECT value FROM integer_rows")).toEqual([{ value: "手机对象" }]);
    evidence.record("integer-identity-collision", "observed-gap", {
      nativeConflict: constants.SQLITE_CHANGESET_CONFLICT,
      dataNotOverwritten: true,
    });
  });
  it("唯一约束冲突回滚整个接收批次并保留待处理包", () => {
    const { a, b } = fixture();
    b.write(db => {
      db.prepare("INSERT INTO records(id,title) VALUES (?,?)").run("local", "重复名称");
    });
    const bytes = required(
      a.write(db => {
        db.prepare("INSERT INTO bundles VALUES (?,?)").run("group", "同批依赖");
        db.prepare("INSERT INTO records(id,title) VALUES (?,?)").run("remote", "重复名称");
      })
    );
    expect(b.receive(bytes)).toMatchObject({ applied: false, code: "CHANGESET_CONFLICT:4" });
    expect(b.query("SELECT * FROM bundles")).toEqual([]);
    expect(b.query("SELECT id FROM records WHERE id='remote'")).toEqual([]);
    expect(b.inbox()[0]).toMatchObject({ status: "blocked" });
    evidence.record("constraint-atomicity", "verified", {
      blockedBatchRetained: true,
      noHalfAppliedRelations: true,
    });
  });
  it("原生回放会重复执行现有触发器，实验暂停触发器后才能精确应用一次", () => {
    const { a, b } = fixture();
    const bytes = required(
      a.write(db => {
        db.prepare("INSERT INTO records(id,title) VALUES (?,?)").run("x", "触发器样本");
      })
    );
    const value = JSON.parse(Buffer.from(bytes).toString()) as { changes: string };
    const native = b.db.applyChangeset(Buffer.from(value.changes, "base64"), {
      onConflict: () => constants.SQLITE_CHANGESET_ABORT,
    });
    const nativeCount = b.query("SELECT total FROM totals")[0].total;
    expect(native && nativeCount === 2).toBe(false);
    if (native) throw new Error("本机原生行为改变，需重新核对触发器实验");
    forward(a, b, bytes);
    expect(b.query("SELECT total FROM totals")).toEqual([{ total: 2 }]);
    expect(b.schema).toBe(a.schema);
    evidence.record("trigger-replay-driver-gap", "observed-gap", {
      nativeApplied: native,
      nativeCount,
      experimentAppliedExactlyOnce: true,
      temporaryDdlWorkaround: true,
      productionDriverControlMissing: true,
    });
  });
});

describe("结构门禁与可靠状态", () => {
  it("不同记录的并发插入仍会在共享派生计数上冲突，不能将全部表无差别当作事实复制", () => {
    const { a, b } = fixture();
    const left = required(
      a.write(db => {
        db.exec("INSERT INTO records(id,title) VALUES('left','电脑独立条目')");
      })
    );
    const right = required(
      b.write(db => {
        db.exec("INSERT INTO records(id,title) VALUES('right','手机独立条目')");
      })
    );
    expect(a.receive(right)).toMatchObject({ applied: false, code: "CHANGESET_CONFLICT:1" });
    expect(b.receive(left)).toMatchObject({ applied: false, code: "CHANGESET_CONFLICT:1" });
    expect(a.query("SELECT total FROM totals")).toEqual([{ total: 2 }]);
    expect(b.query("SELECT total FROM totals")).toEqual([{ total: 2 }]);
    evidence.record("materialized-derived-state-conflict", "observed-gap", {
      independentFactsBlockedBySharedCounter: true,
      factsAndDerivedDataPolicyMissing: true,
      bothQueuesPreserved: true,
    });
  });
  it("相同通用引擎只复制事实、以 SQL 视图派生计数时，独立插入可合并且计数正确", () => {
    const sql = fixtureSql
      .replace(
        "CREATE TABLE totals(id INTEGER PRIMARY KEY,total INTEGER NOT NULL);",
        "CREATE VIEW totals AS SELECT 1 AS id,count(*) AS total FROM records;"
      )
      .replace("INSERT INTO totals VALUES(1,0);", "")
      .replace(/CREATE TRIGGER records_(insert|delete)[\s\S]*? END;/g, "");
    const { a, b } = fixture(sql);
    const left = required(
      a.write(db => {
        db.exec("INSERT INTO records(id,title) VALUES('left','电脑独立条目')");
      })
    );
    const right = required(
      b.write(db => {
        db.exec("INSERT INTO records(id,title) VALUES('right','手机独立条目')");
      })
    );
    forward(a, b, left);
    forward(b, a, right);
    expect(plain(a)).toEqual(plain(b));
    expect(a.query("SELECT total FROM totals")).toEqual([{ total: 3 }]);
    expect(b.query("SELECT total FROM totals")).toEqual([{ total: 3 }]);
    evidence.record("facts-and-derived-view", "verified", {
      sharedEngineUnchanged: true,
      independentFactsConverged: true,
      derivedCount: 3,
    });
  });
  it("原生级联回放缺少控制时重复删除，实验抑制级联后完整提交并恢复连接约束", () => {
    const { a, b } = fixture(
      fixtureSql +
        "CREATE TABLE parent(id TEXT PRIMARY KEY NOT NULL); CREATE TABLE child(id TEXT PRIMARY KEY NOT NULL,parent_id TEXT REFERENCES parent(id) ON DELETE CASCADE); INSERT INTO parent VALUES('p'); INSERT INTO child VALUES('c','p');"
    );
    const bytes = required(
      a.write(db => {
        db.exec("DELETE FROM parent WHERE id='p'");
      })
    );
    const value = JSON.parse(Buffer.from(bytes).toString()) as { changes: string };
    let conflict = 0;
    expect(
      b.db.applyChangeset(Buffer.from(value.changes, "base64"), {
        onConflict: reason => {
          conflict = reason;
          return constants.SQLITE_CHANGESET_ABORT;
        },
      })
    ).toBe(false);
    forward(a, b, bytes);
    expect(b.query("SELECT * FROM parent")).toEqual([]);
    expect(b.query("SELECT * FROM child")).toEqual([]);
    expect(b.query("PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
    evidence.record("cascade-driver-control", "observed-gap", {
      nativeConflict: conflict,
      experimentAppliedFullCascadeOnce: true,
      driverLevelApplyControlRequired: true,
    });
  });
  it("并发删除父项与新增引用时接收不能制造悬空关系，失败仍恢复外键约束", () => {
    const { a, b } = fixture(fixtureSql + "INSERT INTO bundles VALUES('parent','共同父项');");
    const reference = required(
      a.write(db => {
        db.exec("INSERT INTO links VALUES('parent','base')");
      })
    );
    const deletion = required(
      b.write(db => {
        db.exec("DELETE FROM bundles WHERE id='parent'");
      })
    );
    expect(b.receive(reference)).toMatchObject({ applied: false, code: "FOREIGN_KEY_VIOLATION" });
    expect(a.receive(deletion)).toMatchObject({ applied: false, code: "FOREIGN_KEY_VIOLATION" });
    expect(a.query("PRAGMA foreign_key_check")).toEqual([]);
    expect(b.query("PRAGMA foreign_key_check")).toEqual([]);
    expect(b.query("PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
    evidence.record("cross-row-referential-conflict", "verified", {
      noOrphansCommitted: true,
      bothOperationsRetained: true,
      receiverConstraintRestored: true,
    });
  });
  it("并发已落库的协同 BLOB 需要宿主类型合并，原生行列复制不能自行解释", () => {
    const { a, b } = fixture(
      fixtureSql + "CREATE TABLE documents(id TEXT PRIMARY KEY NOT NULL,body BLOB NOT NULL);"
    );
    const base = new Y.Doc(),
      left = new Y.Doc(),
      right = new Y.Doc();
    try {
      base.getText("body").insert(0, "原文");
      const state = Y.encodeStateAsUpdate(base);
      forward(
        a,
        b,
        required(
          a.write(db => {
            db.prepare("INSERT INTO documents VALUES('doc',?)").run(state);
          })
        )
      );
      Y.applyUpdate(left, state);
      Y.applyUpdate(right, state);
      left.getText("body").insert(0, "电脑");
      right.getText("body").insert(2, "手机");
      const leftState = Y.encodeStateAsUpdate(left),
        rightState = Y.encodeStateAsUpdate(right);
      const local = required(
        a.write(db => {
          db.prepare("UPDATE documents SET body=? WHERE id='doc'").run(leftState);
        })
      );
      const remote = required(
        b.write(db => {
          db.prepare("UPDATE documents SET body=? WHERE id='doc'").run(rightState);
        })
      );
      expect(a.receive(remote)).toMatchObject({ applied: false, code: "CHANGESET_CONFLICT:1" });
      expect(b.receive(local)).toMatchObject({ applied: false, code: "CHANGESET_CONFLICT:1" });
      Y.applyUpdate(left, rightState);
      expect(left.getText("body").toString()).toBe("电脑原文手机");
      evidence.record("concurrent-collaborative-blob-policy", "observed-gap", {
        sqlitePreservesBlockedBranches: true,
        yjsCanMergeWhenExplicitlyApplied: true,
        genericTypedMergeNotInstalled: true,
      });
    } finally {
      base.destroy();
      left.destroy();
      right.destroy();
    }
  });
  it("未进入宿主事务协调器的裸写入和另一连接写入不会自动产生实验待发包", () => {
    const { a, pathA } = fixture();
    a.db.exec("UPDATE records SET done=1 WHERE id='base'");
    expect(a.pending()).toEqual([]);
    expect(plain(a)[0].done).toBe(1);
    const session = a.db.createSession(),
      other = new DatabaseSync(pathA);
    try {
      other.exec("UPDATE records SET title='另一连接' WHERE id='base'");
      expect(session.changeset()).toHaveLength(0);
    } finally {
      session.close();
      other.close();
    }
    evidence.record("transaction-boundary-integration", "observed-gap", {
      rawWritesOutsideCoordinatorUncaptured: true,
      productionWritePathsMustBeIntegrated: true,
      separateConnectionCannotObserveWriterSession: true,
    });
  });
  it("同版本升级后新表新字段自动进入同一通道，旧端保留阻塞增量", () => {
    const { a, b } = fixture();
    const first = required(
      a.write(db => {
        db.exec("UPDATE records SET done=1 WHERE id='base'");
      })
    );
    expect(() => a.migrate(migration, 2)).toThrow("UNACKNOWLEDGED_LOCAL_CHANGES");
    expect(a.version).toBe(1);
    expect(a.pending()).toEqual([first]);
    forward(a, b, first);
    a.migrate(migration, 2);
    const bytes = required(
      a.write(db => {
        db.exec(
          "INSERT INTO additions VALUES('key','新功能'); UPDATE records SET priority='high' WHERE id='base';"
        );
      })
    );
    const connection = b.db,
      token = b.connectionId;
    expect(b.receive(bytes)).toMatchObject({ applied: false, code: "SCHEMA_MISMATCH" });
    expect(b.query("SELECT name FROM sqlite_master WHERE name='additions'")).toEqual([]);
    expect(b.inbox().at(-1)).toMatchObject({ status: "blocked" });
    b.migrate(migration, 2);
    const replies = b.retryInbox();
    expect(replies).toHaveLength(1);
    expect(replies[0].applied).toBe(true);
    a.acknowledge(wire(replies[0]));
    expect(b.query("SELECT * FROM additions")).toEqual([{ key: "key", value: "新功能" }]);
    expect(b.query("SELECT priority FROM records")).toEqual([{ priority: "high" }]);
    expect(b.db).toBe(connection);
    expect(b.connectionId).toBe(token);
    expect(b.pending()).toEqual([]);
    evidence.record("schema-upgrade-automatic-coverage", "verified", {
      oldReceiverHeldPacket: true,
      migrationGuardPreservedUnsent: true,
      newTablesAndColumnsAutomatic: true,
      noReconnect: true,
    });
  });
  it("相同版本号但结构不同或协议不同时不接纳，也不确认应用成功", () => {
    const { a, b } = fixture();
    a.migrate("ALTER TABLE records ADD COLUMN extra TEXT", 2);
    b.migrate("ALTER TABLE records ADD COLUMN other TEXT", 2);
    const bytes = required(
      a.write(db => {
        db.exec("UPDATE records SET done=1 WHERE id='base'");
      })
    );
    expect(b.receive(bytes)).toMatchObject({ applied: false, code: "SCHEMA_MISMATCH" });
    const protocol = JSON.parse(Buffer.from(bytes).toString()) as Record<string, unknown>;
    protocol.id = "other:1";
    protocol.device = "other";
    protocol.protocol = 2;
    expect(b.receive(wire(protocol))).toMatchObject({ applied: false, code: "PROTOCOL_MISMATCH" });
    expect(plain(b)[0].done).toBe(0);
    expect(a.pending()).toEqual([bytes]);
    evidence.record("schema-fingerprint-and-protocol-gates", "verified", {
      sameVersionIsInsufficient: true,
      queueRetained: true,
    });
  });
  it("乱序先持久等待，补齐前序后按原身份恢复，重放不再次通知或回传", () => {
    const { a, b } = fixture();
    const first = required(
      a.write(db => {
        db.exec("INSERT INTO records(id,title) VALUES('new','先创建')");
      })
    );
    const second = required(
      a.write(db => {
        db.exec("UPDATE records SET done=1 WHERE id='new'");
      })
    );
    expect(b.receive(second)).toMatchObject({ applied: false, code: "MISSING_PREDECESSOR" });
    expect(b.query("SELECT id FROM records WHERE id='new'")).toEqual([]);
    forward(a, b, first);
    const resumed = b.retryInbox();
    expect(resumed[0].applied).toBe(true);
    a.acknowledge(wire(resumed[0]));
    expect(b.query("SELECT done FROM records WHERE id='new'")).toEqual([{ done: 1 }]);
    const events: unknown[] = [];
    const stop = b.subscribe(value => events.push(value));
    expect(b.receive(second)).toMatchObject({ applied: true, code: "DUPLICATE" });
    stop();
    expect(events).toEqual([]);
    expect(b.pending()).toEqual([]);
    const changed = JSON.parse(Buffer.from(second).toString()) as Record<string, unknown>;
    changed.version = 999;
    expect(() => b.receive(wire(changed))).toThrow("BATCH_IDENTITY_CONFLICT");
    evidence.record("out-of-order-and-replay", "verified", {
      durableWaiting: true,
      appliedOnce: true,
      noEcho: true,
    });
  });
  it("SQL 失败、NULL 主键与事务内 DDL 不产生半份业务数据或待发日志", () => {
    const { a } = fixture(
      fixtureSql + "CREATE TABLE nullable_keys(id TEXT PRIMARY KEY,value TEXT);"
    );
    expect(() =>
      a.write(db => {
        db.exec("INSERT INTO records(id,title) VALUES('x','先写入')");
        throw new Error("ABORT_LOCAL");
      })
    ).toThrow("ABORT_LOCAL");
    expect(() =>
      a.write(db => {
        db.exec("INSERT INTO nullable_keys VALUES(NULL,'不可丢的行')");
      })
    ).toThrow("NULL_PRIMARY_KEY");
    expect(() =>
      a.write(db => {
        db.exec("ALTER TABLE records ADD COLUMN accidental TEXT");
      })
    ).toThrow("DDL_REQUIRES_MIGRATION");
    expect(a.pending()).toEqual([]);
    expect(a.query("SELECT * FROM nullable_keys")).toEqual([]);
    expect(plain(a)).toEqual([{ id: "base", title: "原有条目", done: 0 }]);
    evidence.record("capture-transaction-contract", "verified", {
      writesAndOutboxRollbackTogether: true,
      nullKeyCannotDisappearSilently: true,
    });
  });
  it("进程在本地提交及远端接纳事务中直接退出后可以完整恢复", () => {
    const f = fixture();
    f.a.close();
    f.b.close();
    const script = fileURLToPath(new URL("./crash.mjs", import.meta.url));
    const sql = join(f.root, "source.sql");
    writeFileSync(sql, "INSERT INTO records(id,title) VALUES('crash','不可半提交')");
    const crashA = spawnSync(process.execPath, [script, f.pathA, "source", sql], {
      encoding: "utf8",
    });
    expect(crashA.status, crashA.stderr).toBe(73);
    const a = new Replica(f.pathA, { device: "a", library: "shared-library" });
    extra.push(a);
    expect(a.query("SELECT id FROM records WHERE id='crash'")).toEqual([]);
    expect(a.pending()).toEqual([]);
    const bytes = required(
      a.write(db => {
        db.exec("INSERT INTO records(id,title) VALUES('survives','正式重试')");
      })
    );
    const batch = join(f.root, "batch.bin");
    writeFileSync(batch, bytes);
    const crashB = spawnSync(process.execPath, [script, f.pathB, "receiver", batch], {
      encoding: "utf8",
    });
    expect(crashB.status, crashB.stderr).toBe(74);
    const b = new Replica(f.pathB, { device: "b", library: "shared-library" });
    extra.push(b);
    expect(b.query("SELECT id FROM records WHERE id='survives'")).toEqual([]);
    expect(b.inbox()[0].status).toBe("pending");
    forward(a, b, bytes);
    expect(b.query("SELECT title FROM records WHERE id='survives'")).toEqual([
      { title: "正式重试" },
    ]);
    expect(b.query("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
    evidence.record("real-process-crash-recovery", "verified", {
      localExit: crashA.status,
      receivingExit: crashB.status,
      packetRecoveredFromInbox: true,
    });
  });
  it("Tau 当前 schema 不能不经盘点直接开启 Session 全库复制", () => {
    const root = mkdtempSync(join(tmpdir(), "tau-generic-db-spike-audit-")),
      path = join(root, "tau.db");
    const db = new DatabaseSync(path);
    db.exec(mainSchema);
    db.close();
    try {
      expect(() => new Replica(path, { device: "audit", library: "audit" })).toThrow(
        "PRIMARY_KEY_REQUIRED:content_links"
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    evidence.record("existing-schema-admission", "observed-gap", {
      tableWithoutPrimaryKey: "content_links",
      productionSchemaUnchanged: true,
    });
  });
});

it("真实 WebSocket 确认丢失后重发只确认一次，升级后传输对象无需改变", async () => {
  const f = fixture(),
    server = await relay();
  const left = new ByteTransport(server.url, bytes => f.a.receiveBytes(bytes));
  const right = new ByteTransport(server.url, bytes => f.b.receiveBytes(bytes));
  try {
    await Promise.all([left.ready, right.ready]);
    const bytes = required(
      f.a.write(db => {
        db.exec("INSERT INTO records(id,title) VALUES('network','网络条目')");
      })
    );
    const dropped = server.dropReply(),
      controller = new AbortController();
    const lost = left.send(bytes, controller.signal);
    const rejected = expect(lost).rejects.toThrow("CANCELED");
    await dropped;
    controller.abort();
    await rejected;
    expect(f.a.pending()).toEqual([bytes]);
    f.a.acknowledge(await left.send(bytes));
    expect(f.b.query("SELECT total FROM totals")).toEqual([{ total: 2 }]);
    f.a.migrate(migration, 2);
    f.b.migrate(migration, 2);
    const next = required(
      f.a.write(db => {
        db.exec("INSERT INTO additions VALUES('network','新增表也通过原连接')");
      })
    );
    f.a.acknowledge(await left.send(next));
    expect(f.b.query("SELECT value FROM additions")).toEqual([{ value: "新增表也通过原连接" }]);
    evidence.record("opaque-websocket-plugin", "verified", {
      realLoopbackWebSocket: true,
      lostAckRetried: true,
      sameTransportAfterMigration: true,
      domainAdapter: false,
    });
  } finally {
    left.close();
    right.close();
    await server.close();
  }
});
