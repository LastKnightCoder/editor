import { afterEach, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeReplicaEvent,
  decodeReplicaEvent,
  sqlValue,
  nativeValue,
  compileReplicationProfile,
  type ReplicaValueCodec,
} from "@tau/db-schema/replication";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { CodecRowAdmissions } from "@tau/database-replication/codec-admissions";
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { peer, exchange, visible, binding, policies } from "./fixture";
import type { ReplicaStore } from "@tau/database-replication/store";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";

const stores: ReplicaStore[] = [];
const directories: string[] = [];

it("纯准入复用仍复核二进制与缺失依赖，回滚和替换校验器不能沿用旧依据", async () => {
  const driver = new ReplicaDriver({ nativeBinding: binding }),
    db = driver.db;
  try {
    db.exec(
      "CREATE TABLE originals(id TEXT PRIMARY KEY NOT NULL,bytes BLOB NOT NULL);CREATE TABLE receipts(id TEXT PRIMARY KEY NOT NULL,target TEXT NOT NULL,expected TEXT NOT NULL);INSERT INTO originals VALUES('source',X'0001');INSERT INTO receipts VALUES('receipt','source','\"0001\"')"
    );
    const profile = await compileReplicationProfile(
      readReplicationCatalog(db),
      { receipts: { codecs: { expected: "json-value@1" } } },
      async bytes => createHash("sha256").update(bytes).digest("hex")
    );
    const rule: NonNullable<ReplicaValueCodec["rowValidation"]> = {
      cacheable: true,
      reads: ["originals"],
      validate(row, read) {
        const original = read("originals", [row.target]),
          blocker = read("originals", [sqlValue("blocked")]);
        if (
          row.expected?.kind !== "text" ||
          original?.bytes.kind !== "blob" ||
          original.bytes.value !== JSON.parse(row.expected.value) ||
          blocker
        )
          throw new Error("原件或缺失依赖已经改变");
      },
    };
    const codecs = {
      "json-value@1": { ...standardReplicaCodecs["json-value@1"], rowValidation: rule },
    };
    const make = (validation = rule) =>
      new CodecRowAdmissions(
        db,
        profile,
        validation === rule
          ? codecs
          : {
              "json-value@1": {
                ...standardReplicaCodecs["json-value@1"],
                rowValidation: validation,
              },
            }
      );
    const admissions = make();
    admissions.prepare()();
    const equivalent = await compileReplicationProfile(
      readReplicationCatalog(db),
      { receipts: { codecs: { expected: "json-value@1" } } },
      async bytes => createHash("sha256").update(bytes).digest("hex")
    );
    const other = driver.fork(db.serialize());
    try {
      const isolated = new CodecRowAdmissions(other.db, equivalent, codecs);
      isolated.prepare()();
      other.db.exec("UPDATE originals SET bytes=X'0004' WHERE id='source'");
      expect(() => isolated.prepare([{ table: "originals", key: [sqlValue("source")] }])).toThrow(
        "原件或缺失依赖已经改变"
      );
      expect(() => new CodecRowAdmissions(other.db, equivalent, codecs).prepare()).toThrow(
        "原件或缺失依赖已经改变"
      );
      expect(() => admissions.prepare()()).not.toThrow();
    } finally {
      other.close();
    }
    expect(() => make().prepare()()).not.toThrow();
    expect(() =>
      db.transaction(() => {
        db.exec("UPDATE originals SET bytes=X'0002' WHERE id='source'");
        expect(() =>
          admissions.prepare([{ table: "originals", key: [sqlValue("source")] }])
        ).toThrow("原件或缺失依赖已经改变");
        expect(() => make().prepare()).toThrow("原件或缺失依赖已经改变");
        throw new Error("rollback");
      })()
    ).toThrow("rollback");
    expect(() => admissions.prepare()()).not.toThrow();
    db.exec("INSERT INTO originals VALUES('blocked',X'00')");
    expect(() => admissions.prepare([{ table: "originals", key: [sqlValue("blocked")] }])).toThrow(
      "原件或缺失依赖已经改变"
    );
    db.exec("DELETE FROM originals WHERE id='blocked';UPDATE receipts SET expected='\"0003\"'");
    expect(() => make().prepare()).toThrow("原件或缺失依赖已经改变");
    db.exec("UPDATE receipts SET expected='\"0001\"'");
    expect(() => make().prepare()()).not.toThrow();
    expect(() =>
      make({
        ...rule,
        validate() {
          throw new Error("新校验规则");
        },
      }).prepare()
    ).toThrow("新校验规则");
    expect(db.prepare("SELECT bytes FROM originals").pluck().get()).toEqual(Buffer.from([0, 1]));
  } finally {
    driver.close();
  }
});

it("未声明纯校验的规则每次读取当前外部条件，异步校验不能冒充事务内通过", async () => {
  const driver = new ReplicaDriver({ nativeBinding: binding }),
    db = driver.db;
  try {
    db.exec(
      "CREATE TABLE facts(id TEXT PRIMARY KEY NOT NULL,value TEXT NOT NULL);INSERT INTO facts VALUES('one','1')"
    );
    const profile = await compileReplicationProfile(
      readReplicationCatalog(db),
      { facts: { codecs: { value: "json-value@1" } } },
      async bytes => createHash("sha256").update(bytes).digest("hex")
    );
    let permitted = true;
    const rule: NonNullable<ReplicaValueCodec["rowValidation"]> = {
      reads: [],
      validate() {
        if (!permitted) throw new Error("当前不允许接纳");
      },
    };
    const codecs = {
      "json-value@1": { ...standardReplicaCodecs["json-value@1"], rowValidation: rule },
    };
    const make = (validation = rule) =>
      new CodecRowAdmissions(
        db,
        profile,
        validation === rule
          ? codecs
          : {
              "json-value@1": {
                ...standardReplicaCodecs["json-value@1"],
                rowValidation: validation,
              },
            }
      );
    const original = make();
    original.prepare()();
    permitted = false;
    expect(() => make().prepare()).toThrow("当前不允许接纳");
    expect(() => make({ reads: [], async validate() {} }).prepare()).toThrow(
      "存储类型校验必须同步完成"
    );
    expect(() =>
      make({
        reads: [],
        async validate() {
          throw new Error("late validation rejection");
        },
      }).prepare()
    ).toThrow("存储类型校验必须同步完成");
    await setImmediate();
  } finally {
    driver.close();
  }
});

it("候选耗尽本机编号后回滚预留，后续独立事务仍可使用剩余编号", async () => {
  const initial = await peer(undefined, ":memory:", "seed", {
    initialize: db => db.exec("INSERT INTO opaque(id,wide)VALUES(1,1)"),
  });
  stores.push(initial);
  const checkpoint = initial.checkpoint(),
    left = await peer(checkpoint, ":memory:", "a"),
    right = await peer(checkpoint, ":memory:", "z"),
    target = await peer(checkpoint);
  stores.push(left, right, target);
  left.write(db => db.exec("INSERT INTO opaque(wide)VALUES(11),(12)"));
  right.write(db => db.exec("INSERT INTO opaque(wide)VALUES(99)"));
  target.driver.db.exec("UPDATE sqlite_sequence SET seq=9223372036854775806 WHERE name='opaque'");
  for (const frame of [...left.frames(), ...right.frames()]) await target.receive(frame);
  target.reconcile();
  expect(target.outcomes().find(outcome => outcome.event === "a#1")?.status).toBe("conflict");
  expect(target.outcomes().find(outcome => outcome.event === "z#1")?.status).toBe("applied");
  expect(
    target.driver.db.prepare("SELECT wide FROM opaque WHERE id=9223372036854775807").pluck().get()
  ).toBe(99n);
  expect(target.driver.db.prepare("SELECT count(*) FROM opaque").pluck().get()).toBe(2n);
});

it("二进制规范编码往返保留每种字节，损坏或截断的十六进制明确拒绝", () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
  expect(nativeValue(sqlValue(bytes))).toEqual(bytes);
  expect(nativeValue(sqlValue(new Uint8Array()))).toEqual(new Uint8Array());
  expect(() => nativeValue({ kind: "blob", value: "0g" })).toThrow();
  expect(() => nativeValue({ kind: "blob", value: "0" })).toThrow();
});

it("设备事务捕获与内部事实捕获可重叠，内部停止和保存点回滚不丢外层增量", () => {
  const source = new ReplicaDriver({}),
    target = new ReplicaDriver({});
  const schema =
    "CREATE TABLE facts(id INTEGER PRIMARY KEY,value TEXT);CREATE TABLE bookkeeping(id INTEGER PRIMARY KEY,value TEXT)";
  try {
    source.db.exec(schema);
    target.db.exec(schema);
    source.startDelta(["facts", "bookkeeping"]);
    source.start(["facts"]);
    source.db.transaction(() => {
      source.db.exec(
        "INSERT INTO facts VALUES(1,'提交事实');INSERT INTO bookkeeping VALUES(1,'第一次')"
      );
      expect(() =>
        source.db.transaction(() => {
          source.db.exec("INSERT INTO facts VALUES(2,'应回滚')");
          throw new Error("rollback");
        })()
      ).toThrow("rollback");
    })();
    expect(source.inspect(source.take()).map(row => row.table)).toEqual(["facts"]);
    source.stop();
    source.db.exec("UPDATE bookkeeping SET value='后续元数据'");
    const delta = source.takeDelta();
    source.stopDelta();
    target.db.transaction(() => target.applyVerified(delta, ["facts", "bookkeeping"]))();
    expect(target.db.prepare("SELECT * FROM facts").all()).toEqual([{ id: 1n, value: "提交事实" }]);
    expect(target.db.prepare("SELECT value FROM bookkeeping").pluck().get()).toBe("后续元数据");
    source.start(["facts"]);
    source.db.exec("UPDATE facts SET value='新事实'");
    expect(source.inspect(source.take())[0]?.operation).toBe("update");
    source.stop();
  } finally {
    source.close();
    target.close();
  }
});
async function create(checkpoint?: ReturnType<ReplicaStore["checkpoint"]>) {
  const store = await peer(checkpoint);
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

it("旧规划不能覆盖规划期间产生的本机修改", async () => {
  const left = await create(),
    right = await create(left.checkpoint());
  left.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('源','原文')").run());
  const frame = left.frames()[0];
  if (!frame) throw new Error("缺少增量");
  await right.receive(frame);
  const old = right.prepare();
  right.write(db => db.prepare("INSERT INTO folders(title)VALUES('新本机数据')").run());
  expect(right.commit(old)).toBe("stale");
  expect(right.driver.db.prepare("SELECT title FROM folders").all()).toEqual([
    { title: "新本机数据" },
  ]);
});

it("较早序号携带更高时钟迟到时重新核验已有顺序，不把旧的时钟回退事件留为成功", async () => {
  const source = await create(),
    target = await create(source.checkpoint());
  source.write(db => db.prepare("INSERT INTO folders(title)VALUES('早序号')").run());
  source.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('后序号','原文')").run());
  const [first, second] = source.frames();
  if (!first || !second) throw new Error("缺少时钟验证增量");
  await target.receive(second);
  target.reconcile();
  expect(target.driver.db.prepare("SELECT title FROM notes").all()).toEqual([{ title: "后序号" }]);
  const earlier = decodeReplicaEvent(first, source.profile, source.limits);
  await target.receive(encodeReplicaEvent({ ...earlier, clock: "3" }));
  target.reconcile();
  expect(target.driver.db.prepare("SELECT count(*) FROM notes").pluck().get()).toBe(0n);
  expect(target.driver.db.prepare("SELECT title FROM folders").all()).toEqual([
    { title: "早序号" },
  ]);
  const later = decodeReplicaEvent(second, source.profile, source.limits);
  expect(target.outcomes().find(outcome => outcome.event === later.id)?.status).toBe("conflict");
});

it("读取依赖包含已缓存语句，失败的读取作用域不会污染后续采集", async () => {
  const store = await create();
  store.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('条目','正文')").run());
  const statement = store.driver.db.prepare("SELECT body FROM notes WHERE title=?");
  const first = store.driver.readTables(() => statement.get("条目"));
  expect(first.value).toEqual({ body: "正文" });
  expect(first.tables).toContain("main.notes");
  expect(() =>
    store.driver.readTables(() => {
      statement.get("条目");
      throw new Error("读取失败");
    })
  ).toThrow("读取失败");
  const next = store.driver.readTables(() =>
    store.driver.db.prepare("SELECT count(*) AS n FROM folders").get()
  );
  expect(next.tables).toContain("main.folders");
  expect(next.tables).not.toContain("main.notes");
});

it("一次补拉中已经创建又删除的行仍推进分配器，之后本机创建不复用其保留地址", async () => {
  const source = await create(),
    target = await create(source.checkpoint());
  source.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('短暂存在','原文')").run());
  source.write(db => db.prepare("DELETE FROM notes").run());
  for (const frame of source.frames()) await target.receive(frame);
  target.reconcile();
  expect(visible(target)).toEqual([]);
  target.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('随后新建','新文')").run());
  expect(target.driver.db.prepare("SELECT id FROM notes").pluck().get()).toBeGreaterThan(1n);
});

it.each(["当前连接", "独立连接"])("已核验的库仍保留并阻止覆盖来自%s的未受管写入", async origin => {
  const directory = mkdtempSync(join(tmpdir(), "tau-replica-guard-"));
  directories.push(directory);
  const filename = join(directory, "db.sqlite");
  const store = await peer(undefined, filename);
  stores.push(store);
  store.reconcile();
  const external =
    origin === "独立连接" ? new Database(filename, { nativeBinding: binding }) : undefined;
  try {
    (external ?? store.driver.db)
      .prepare("INSERT INTO notes(title,body)VALUES('外部写入','必须保留')")
      .run();
  } finally {
    external?.close();
  }
  expect(() => store.reconcile()).toThrow("未进入复制事务");
  expect(store.driver.db.prepare("SELECT body FROM notes").pluck().get()).toBe("必须保留");
  expect(store.frames()).toHaveLength(0);
});

it("相同事件身份的不同载荷整体隔离且依赖状态不受先到版本影响", async () => {
  const source = await create(),
    left = await create(source.checkpoint()),
    right = await create(source.checkpoint());
  source.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('来源','原文')").run());
  source.write(db => db.prepare("UPDATE notes SET body='依赖修改'").run());
  const [creation, update] = source.frames();
  if (!creation || !update) throw new Error("缺少测试增量");
  const event = decodeReplicaEvent(creation, source.profile, source.limits),
    forged = encodeReplicaEvent({ ...event, clock: "100" });
  for (const frame of [creation, update, forged]) await left.receive(frame);
  for (const frame of [forged, update, creation]) await right.receive(frame);
  left.reconcile();
  right.reconcile();
  expect(visible(left)).toEqual([]);
  expect(visible(right)).toEqual([]);
  expect(left.outcomes()).toEqual(right.outcomes());
  expect(
    left
      .outcomes()
      .map(row => row.status)
      .sort()
  ).toEqual(["conflict", "waiting"]);
  expect(left.driver.db.prepare("SELECT count(*) AS n FROM replica_inbox").get()).toEqual({
    n: 3n,
  });
  const late = await create(source.checkpoint());
  await exchange(left, late);
  expect(visible(late)).toEqual([]);
  expect(late.outcomes()).toEqual(left.outcomes());
});

it("提交通知期间出现的未受管写入不能混入已核验水位", async () => {
  const source = await create(),
    target = await create(source.checkpoint());
  source.write(db => db.prepare("INSERT INTO folders(title)VALUES('远端提交')").run());
  const stop = target.onCommitted(change => {
    if (change.origin === "remote")
      target.driver.db.prepare("INSERT INTO notes(title,body)VALUES('回调写入','保留')").run();
  });
  await exchange(source, target);
  stop();
  expect(() => target.reconcile()).toThrow("未进入复制事务");
  expect(target.driver.db.prepare("SELECT body FROM notes").pluck().get()).toBe("保留");
});

it("不兼容结构的原字节保持耐久且不污染业务或事件账", async () => {
  const source = await create(),
    target = await create(source.checkpoint());
  source.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('离线输入','原文')").run());
  const original = source.frames()[0];
  if (!original) throw new Error("缺少测试增量");
  const event = decodeReplicaEvent(original, source.profile, source.limits),
    future = encodeReplicaEvent({ ...event, profile: "f".repeat(64) });
  expect(await target.receive(future)).toBe("incompatible");
  target.reconcile();
  expect(target.frames()).toHaveLength(0);
  expect(visible(target)).toEqual([]);
  expect(
    target.driver.db
      .prepare("SELECT payload FROM replica_inbox WHERE status='incompatible'")
      .pluck()
      .get()
  ).toEqual(Buffer.from(future));
  await exchange(source, target);
  expect(visible(target)).toEqual(visible(source));
});

it("未参与重算的基线行仍参与唯一约束，较早删除迟到后重新接纳创建", async () => {
  const source = await peer(undefined, ":memory:", undefined, {
    initialize: db => {
      db.prepare("INSERT INTO folders(title)VALUES('基线占用')").run();
    },
  });
  stores.push(source);
  const target = await create(source.checkpoint());
  source.write(db => db.prepare("DELETE FROM folders").run());
  source.write(db => db.prepare("INSERT INTO folders(title)VALUES('基线占用')").run());
  const [deletion, creation] = source.frames();
  if (!deletion || !creation) throw new Error("缺少乱序增量");
  await target.receive(creation);
  target.reconcile();
  expect(target.outcomes().map(outcome => outcome.status)).toEqual(["conflict"]);
  expect(target.driver.db.prepare("SELECT title FROM folders").all()).toEqual([
    { title: "基线占用" },
  ]);
  await target.receive(deletion);
  target.reconcile();
  expect(target.outcomes().map(outcome => outcome.status)).toEqual(["applied", "applied"]);
  expect(visible(target)).toEqual(visible(source));
});

it("接收触发器意外改动未参与重算的事实时整个安装回滚并保留输入", async () => {
  const make = async (checkpoint?: ReturnType<ReplicaStore["checkpoint"]>) => {
    const store = await peer(checkpoint, ":memory:", undefined, {
      initialize: db => {
        db.exec(
          "CREATE TRIGGER unexpected_remote_fact AFTER INSERT ON notes WHEN tau_replica_mode()=1 BEGIN UPDATE folders SET title='意外覆盖'; END;"
        );
        if (!checkpoint) db.prepare("INSERT INTO folders(title)VALUES('基线保留')").run();
      },
      policies: {
        ...policies,
        notes: { ...policies.notes, triggerRoles: { unexpected_remote_fact: "fact" } },
      },
    });
    stores.push(store);
    return store;
  };
  const source = await make(),
    target = await make(source.checkpoint());
  source.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('来源新增','正文')").run());
  const frame = source.frames()[0];
  if (!frame) throw new Error("缺少来源增量");
  await target.receive(frame);
  expect(() => target.reconcile()).toThrow("未计划的事实副作用");
  expect(target.driver.db.prepare("SELECT title FROM folders").all()).toEqual([
    { title: "基线保留" },
  ]);
  expect(target.driver.db.prepare("SELECT count(*) FROM notes").pluck().get()).toBe(0n);
  expect(target.frames()).toEqual([frame]);
});
