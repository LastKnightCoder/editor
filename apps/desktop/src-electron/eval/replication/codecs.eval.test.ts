// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  canonicalJson,
  decodeReplicaEvent,
  readSqlValue,
  sqlValue,
  nativeValue,
  readText,
} from "@tau/db-schema/replication";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { ReplicaStore } from "@tau/database-replication/store";
import { WasmReplicaRuntime } from "@tau/database-replication/wasm";
import { encodeUtf8, decodeUtf8 } from "@tau/database-replication/bytes";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { binding, namespace, exchange, visible } from "./fixture";
import type { ReplicaCheckpoint } from "@tau/db-schema/replication";

const stores: ReplicaStore[] = [];
it("共享UTF8编解码保留BOM和子视图，损坏字节的替代规则与原生Buffer一致", () => {
  const text = "\ufeff中文😀\0line\n",
    encoded = encodeUtf8(text),
    padded = new Uint8Array(encoded.length + 2);
  padded.set(encoded, 1);
  expect(Uint8Array.from(encoded)).toEqual(Uint8Array.from(Buffer.from(text)));
  expect(decodeUtf8(padded.subarray(1, padded.length - 1))).toBe(text);
  expect(decodeUtf8(new Uint8Array())).toBe("");
  for (const bytes of [
    [0xc0, 0xaf],
    [0xe0, 0x80, 0x80],
    [0xe1, 0x80],
    [0xf4, 0x90, 0x80, 0x80],
  ])
    expect(decodeUtf8(Uint8Array.from(bytes))).toBe(Buffer.from(bytes).toString("utf8"));
});
it("二进制规范编码与原生十六进制一致，子视图不包含外围字节且全部字节能往返", () => {
  const original = Uint8Array.from({ length: 256 }, (_, index) => index),
    padded = new Uint8Array(258);
  padded[0] = 123;
  padded.set(original, 1);
  padded[257] = 234;
  for (const value of [new Uint8Array(), original, padded.subarray(1, 257)]) {
    const encoded = sqlValue(value);
    expect(encoded.kind).toBe("blob");
    if (encoded.kind !== "blob") throw new Error("binary value was not encoded as blob");
    expect(encoded.value).toBe(Buffer.from(value).toString("hex"));
    expect(nativeValue(readSqlValue(encoded))).toEqual(value);
  }
  const encoded = sqlValue(original),
    decoded = nativeValue(encoded);
  if (!(decoded instanceof Uint8Array)) throw new Error("binary value did not decode as bytes");
  decoded.fill(99);
  expect(nativeValue(encoded)).toEqual(original);
});
it("历史压缩不制造业务事件，交换和重开保留原件，损坏与伪造长度拒绝进入复制", async () => {
  const raw = Buffer.from("原件与附件清单不能随物理压缩改变。".repeat(2000)),
    header = Buffer.alloc(36);
  header.writeUInt32LE(raw.length, 0);
  createHash("sha256").update(raw).digest().copy(header, 4);
  const encoded = Buffer.concat([header, gzipSync(raw)]),
    codec = standardReplicaCodecs["history-payload@1"],
    sql = [sqlValue(raw), sqlValue("raw")];
  expect(codec.normalizeSql?.([sqlValue(encoded), sqlValue("gzip-v1")])).toEqual(sql);
  // 原生编码允许多个 GZIP 成员，浏览器必须校验每个成员而不只校验最终原件。
  const multi = Buffer.concat([
    header,
    gzipSync(raw.subarray(0, 1000)),
    gzipSync(raw.subarray(1000)),
  ]);
  expect(codec.normalizeSql?.([sqlValue(multi), sqlValue("gzip-v1")])).toEqual(sql);
  for (const index of [4, 36, encoded.length - 8, encoded.length - 4]) {
    const damaged = Buffer.from(encoded);
    damaged[index] ^= 0xff;
    expect(() => codec.normalizeSql?.([sqlValue(damaged), sqlValue("gzip-v1")])).toThrow();
  }
  for (const size of [1, 8 * 1024 * 1024 + 1]) {
    const forged = Buffer.from(encoded);
    forged.writeUInt32LE(size, 0);
    expect(() => codec.normalizeSql?.([sqlValue(forged), sqlValue("gzip-v1")])).toThrow();
  }
  expect(() => codec.normalizeSql?.([sqlValue(encoded), sqlValue("future")])).toThrow();
  const directory = resolve(
    "../../output/replica-business/history-compression-codec",
    randomUUID()
  );
  mkdirSync(directory, { recursive: true });
  const wasm = await WasmReplicaRuntime.create();
  const make = async (actor: string, checkpoint?: ReplicaCheckpoint) => {
    const driver =
      actor === "right"
        ? wasm.open()
        : new ReplicaDriver({ nativeBinding: binding }, join(directory, actor + ".db"));
    driver.db.exec(
      "CREATE TABLE IF NOT EXISTS archive(id TEXT PRIMARY KEY NOT NULL,state BLOB,payload_codec TEXT NOT NULL DEFAULT 'raw')"
    );
    const store = await ReplicaStore.open(
      driver,
      { ...namespace, actor },
      {
        archive: {
          codecGroups: [{ columns: ["state", "payload_codec"], codec: "history-payload@1" }],
        },
      },
      checkpoint,
      undefined,
      standardReplicaCodecs
    );
    stores.push(store);
    return store;
  };
  const left = await make("left"),
    right = await make("right", left.checkpoint());
  left.write(db => db.prepare("INSERT INTO archive(id,state)VALUES('version',?)").run(raw));
  const events = left.frames();
  left.write(db => db.prepare("UPDATE archive SET state=?,payload_codec='gzip-v1'").run(encoded));
  expect(left.frames().map(bytes => createHash("sha256").update(bytes).digest("hex"))).toEqual(
    events.map(bytes => createHash("sha256").update(bytes).digest("hex"))
  );
  await exchange(left, right);
  expect(right.driver.db.prepare("SELECT state,payload_codec FROM archive").get()).toEqual({
    state: raw,
    payload_codec: "raw",
  });
  left.close();
  stores.splice(stores.indexOf(left), 1);
  const reopened = await make("left");
  expect(reopened.frames()).toEqual(events);
  expect(
    codec.normalizeSql?.([
      sqlValue(reopened.driver.db.prepare("SELECT state FROM archive").pluck().get() as Buffer),
      sqlValue(
        reopened.driver.db.prepare("SELECT payload_codec FROM archive").pluck().get() as string
      ),
    ])
  ).toEqual(sql);
});
it("自然槽位首次并发增加从零计数，共同基线的已有次数只计一次，时间按最大整数合并", async () => {
  const make = async (actor: string, checkpoint?: ReplicaCheckpoint, initial = 0n) => {
    const driver = new ReplicaDriver({ nativeBinding: binding });
    driver.db.exec(
      "CREATE TABLE visits(subject TEXT PRIMARY KEY NOT NULL,count INTEGER NOT NULL,time INTEGER NOT NULL)"
    );
    if (initial > 0n) driver.db.prepare("INSERT INTO visits VALUES('existing',?,100)").run(initial);
    const store = await ReplicaStore.open(
      driver,
      { ...namespace, actor },
      { visits: { codecs: { count: "counter-zero@1", time: "max-integer@1" } } },
      checkpoint,
      undefined,
      standardReplicaCodecs
    );
    stores.push(store);
    return store;
  };
  const left = await make("a", undefined, 7n),
    right = await make("b", left.checkpoint());
  for (const store of [left, right])
    store.write(db => {
      db.prepare("INSERT INTO visits VALUES('new',1,?)").run(
        store === left ? 9007199254740993n : 3n
      );
      db.exec("UPDATE visits SET count=count+1 WHERE subject='existing'");
    });
  left.write(db => db.exec("UPDATE visits SET time=9007199254740994 WHERE subject='new'"));
  right.write(db => db.exec("UPDATE visits SET time=4 WHERE subject='new'"));
  await exchange(left, right);
  await exchange(right, left);
  for (const store of [left, right])
    expect(
      store.driver.db.prepare("SELECT subject,count,time FROM visits ORDER BY subject").all()
    ).toEqual([
      { subject: "existing", count: 9n, time: 100n },
      { subject: "new", count: 2n, time: 9007199254740994n },
    ]);
});
it("番茄钟时间计划的格式往返保留空值和片段，拒绝重复身份、无效时间及额外数据", () => {
  const codec = standardReplicaCodecs["pomodoro-plan@1"];
  if (!codec) throw new Error("时间计划类型未装配");
  const span = {
    eventId: "9007199254740993",
    startDate: 0,
    endDate: null,
    startTime: 30,
    endTime: 45,
  };
  for (const sql of [
    sqlValue(null),
    sqlValue(JSON.stringify([])),
    sqlValue(JSON.stringify([span])),
  ]) {
    const encoded = codec.fromSql([sql], undefined, {
      actor: "a",
      event: "a#1",
      clock: "1",
      sequence: "1",
    });
    expect(codec.toSql(encoded)).toEqual(codec.normalizeSql?.([sql]));
  }
  for (const value of [
    [{ ...span, endTime: 1440 }],
    [{ ...span, startTime: 46 }],
    [span, { ...span, startDate: 86400000 }],
    [{ ...span, eventId: null }],
    [
      { ...span, eventId: 1 },
      { ...span, eventId: "1", startDate: 86400000 },
    ],
    [{ ...span, endDate: 86400000 }],
    [{ ...span, unknown: true }],
  ])
    expect(() =>
      codec.fromSql([sqlValue(JSON.stringify(value))], undefined, {
        actor: "a",
        event: "a#2",
        clock: "2",
        sequence: "2",
      })
    ).toThrow();
});
it.each(["\ud800", "\udc00", "left\ud800right"])(
  "未配对代理项 %j 不能通过标识或 SQLite TEXT 编码进入原生绑定",
  text => {
    expect(() => sqlValue(text)).toThrow("Unicode");
    expect(() => readSqlValue({ kind: "text", value: text })).toThrow("Unicode");
    expect(() => readText(text)).toThrow("Unicode");
  }
);
async function replica(
  checkpoint?: ReplicaCheckpoint,
  bodyCodec = "yjs-text@2",
  filename = ":memory:",
  actor: string = randomUUID()
) {
  const driver = new ReplicaDriver({ nativeBinding: binding }, filename);
  driver.db.exec(
    "CREATE TABLE IF NOT EXISTS data(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,body TEXT NOT NULL,visits INTEGER NOT NULL DEFAULT 0,tags TEXT NOT NULL DEFAULT '[]')"
  );
  const store = await ReplicaStore.open(
    driver,
    { ...namespace, actor },
    { data: { codecs: { body: bodyCodec, visits: "counter@1", tags: "set@1" } } },
    checkpoint,
    undefined,
    standardReplicaCodecs
  );
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

it.runIf(process.env.TAU_OBJECT_REGISTER_STRESS === "1")(
  "对象属性增量在128份状态并发、乱序、回滚和重开后保留完成与改期两个意图",
  async () => {
    const directory = resolve(
      "../../output/replica-business/object-register-pressure",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const left = await replica(undefined, "task-occurrence@1", join(directory, "left.db"), "left"),
      checkpoint = left.checkpoint();
    let right = await replica(
      checkpoint,
      "task-occurrence@1",
      join(directory, "right.db"),
      "right"
    );
    const third = await replica(
      checkpoint,
      "task-occurrence@1",
      join(directory, "third.db"),
      "third"
    );
    left.write(db => {
      const insert = db.prepare("INSERT INTO data(title,body)VALUES(?,?)");
      for (let at = 0; at < 128; at++)
        insert.run(`item-${at}`, JSON.stringify({ completedAt: null, skipped: false }));
    });
    await exchange(left, right);
    await exchange(left, third);
    for (let at = 0; at < 128; at++) {
      if (at % 16 === 0) await setImmediate();
      left.write(db =>
        db
          .prepare(
            "UPDATE data SET body=json_set(body,'$.completedAt',?,'$.skipped',json('false')) WHERE title=?"
          )
          .run(at + 1, `item-${at}`)
      );
      right.write(db =>
        db
          .prepare("UPDATE data SET body=json_set(body,'$.scheduledAt',?) WHERE title=?")
          .run(`2026-10-${String((at % 28) + 1).padStart(2, "0")}`, `item-${at}`)
      );
    }
    const actorFrames = (store: ReplicaStore, actor: string) =>
      store.frames().filter(bytes => {
        const event = decodeReplicaEvent(bytes, store.profile, {
          maxBytes: 16 * 1024 * 1024,
          maxMutations: 100000,
          maxDependencies: 100000,
        });
        return event.actor === actor && (actor !== "left" || event.sequence !== "1");
      });
    const leftFrames = actorFrames(left, "left"),
      rightFrames = actorFrames(right, "right");
    let rollbacks = 0,
      duplicates = 0;
    const transfer = async (target: ReplicaStore, frames: readonly Uint8Array[]) => {
      for (const [at, frame] of frames.entries()) {
        if (at % 8 === 0) await setImmediate();
        expect(await target.receive(frame)).toBe("known");
        if (at % 7 === 0) {
          expect(await target.receive(frame)).toBe("known");
          duplicates++;
        }
        if (at % 23 === 0) {
          const plan = target.prepare(),
            before = canonicalJson(target.logicalRows()),
            apply = target.driver.applyVerified.bind(target.driver);
          const fault = vi
            .spyOn(target.driver, "applyVerified")
            .mockImplementationOnce((...args) => {
              apply(...args);
              throw new Error("object-after-apply");
            });
          try {
            expect(() => target.commit(plan)).toThrow("object-after-apply");
            rollbacks++;
          } finally {
            fault.mockRestore();
          }
          expect(canonicalJson(target.logicalRows())).toBe(before);
        }
        target.reconcile();
      }
    };
    await transfer(left, [...rightFrames].reverse());
    await transfer(right, leftFrames);
    await transfer(third, [...leftFrames, ...rightFrames].reverse());
    right.close();
    right = await replica(undefined, "task-occurrence@1", join(directory, "right.db"), "right");
    right.reconcile();
    for (const store of [left, right, third]) {
      expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(left.logicalRows()));
      expect(store.outcomes()).toEqual(left.outcomes());
      for (let at = 0; at < 128; at++) {
        const state = JSON.parse(
          String(
            store.driver.db.prepare("SELECT body FROM data WHERE title=?").pluck().get(`item-${at}`)
          )
        );
        expect(state).toEqual({
          completedAt: at + 1,
          skipped: false,
          scheduledAt: `2026-10-${String((at % 28) + 1).padStart(2, "0")}`,
        });
      }
      expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
    }
    const summary = {
      directory,
      states: 128,
      independentConcurrentWrites: 256,
      postApplyRollbacks: rollbacks,
      duplicateReceipts: duplicates,
      restarts: 1,
      peers: 3,
      fullVersionsEqual: true,
      scope:
        "real SQLite object property delta codec and merge, synthetic occurrence states, no complete Tau library or phone activation",
      fullObjectiveComplete: false,
    };
    writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2));
    writeFileSync(
      "../../output/replica-business/object-register-pressure-latest.json",
      JSON.stringify(summary, null, 2)
    );
  },
  180000
);

it("普通 SQL 文本修改在同一共享结构上保留两端插入与删除", async () => {
  const left = await replica(),
    right = await replica(left.checkpoint());
  left.write(db => db.prepare("INSERT INTO data(title,body)VALUES('文档','共同底稿')").run());
  await exchange(left, right);
  left.write(db => db.prepare("UPDATE data SET body='左共同底稿' WHERE id=1").run());
  right.write(db => db.prepare("UPDATE data SET body='共同底稿右' WHERE id=1").run());
  await exchange(left, right, true);
  await exchange(right, left, true);
  for (const store of [left, right])
    expect(store.driver.db.prepare("SELECT body FROM data").get()).toEqual({
      body: "左共同底稿右",
    });
  expect(visible(left)).toEqual(visible(right));
  left.write(db => db.prepare("UPDATE data SET body='共同底稿右' WHERE id=1").run());
  await exchange(left, right);
  expect(right.driver.db.prepare("SELECT body FROM data").pluck().get()).toBe("共同底稿右");
});

it("并发计数增减保留双方贡献且不会把绝对值覆盖为单端结果", async () => {
  const left = await replica(),
    right = await replica(left.checkpoint());
  left.write(db => db.prepare("INSERT INTO data(title,body,visits)VALUES('计数','',10)").run());
  await exchange(left, right);
  left.write(db => db.prepare("UPDATE data SET visits=visits+3 WHERE id=1").run());
  right.write(db => db.prepare("UPDATE data SET visits=visits-2 WHERE id=1").run());
  await exchange(left, right);
  await exchange(right, left);
  for (const store of [left, right])
    expect(store.driver.db.prepare("SELECT visits FROM data").pluck().get()).toBe(11n);
  expect(visible(left)).toEqual(visible(right));
});

it("集合并发添加与观察删除合并，不依赖 JSON 数组顺序", async () => {
  const left = await replica(),
    right = await replica(left.checkpoint());
  left.write(db =>
    db.prepare("INSERT INTO data(title,body,tags)VALUES('标签','',?)").run('["基础","旧"]')
  );
  await exchange(left, right);
  left.write(db => db.prepare("UPDATE data SET tags=? WHERE id=1").run('["基础","左"]'));
  right.write(db => db.prepare("UPDATE data SET tags=? WHERE id=1").run('["右","基础","旧"]'));
  await exchange(left, right);
  await exchange(right, left);
  for (const store of [left, right])
    expect(
      JSON.parse(String(store.driver.db.prepare("SELECT tags FROM data").pluck().get())).sort()
    ).toEqual(["右", "基础", "左"].sort());
  expect(visible(left)).toEqual(visible(right));
});

it("已有长正文的单字修改只发送新结构，乱序先收到增量时等待原始基线", async () => {
  const left = await replica(),
    right = await replica(left.checkpoint());
  const baseline = Array.from({ length: 6000 }, (_, index) =>
    String.fromCharCode(0x4e00 + (index % 20000))
  ).join("");
  left.write(db => db.prepare("INSERT INTO data(title,body)VALUES('长正文',?)").run(baseline));
  left.write(db => db.prepare("UPDATE data SET body=?").run(baseline + "增"));
  const [creation, edit] = left.frames();
  if (!creation || !edit) throw new Error("缺少正文增量");
  expect(edit.byteLength).toBeLessThan(Buffer.byteLength(baseline));
  await right.receive(edit);
  right.reconcile();
  expect(right.driver.db.prepare("SELECT count(*) FROM data").pluck().get()).toBe(0n);
  expect(right.outcomes().map(outcome => outcome.status)).toEqual(["waiting"]);
  await right.receive(creation);
  right.reconcile();
  expect(right.driver.db.prepare("SELECT body FROM data").pluck().get()).toBe(baseline + "增");
});

it("表格记录按稳定行和字段合并，并发单元格都保留，删除不被旧编辑复活且可明确重新添加", async () => {
  const left = await replica(undefined, "record-list@1"),
    right = await replica(left.checkpoint(), "record-list@1");
  const initial = [
    { id: "r1", a: "原文", b: 1 },
    { id: "r2", a: "第二行", b: 2 },
  ];
  left.write(db =>
    db.prepare("INSERT INTO data(title,body)VALUES('表格',?)").run(JSON.stringify(initial))
  );
  await exchange(left, right);
  left.write(db =>
    db
      .prepare("UPDATE data SET body=?")
      .run(JSON.stringify([{ ...initial[0], a: "左侧单元格" }, initial[1]]))
  );
  right.write(db =>
    db.prepare("UPDATE data SET body=?").run(JSON.stringify([{ ...initial[0], b: 9 }, initial[1]]))
  );
  await exchange(left, right);
  await exchange(right, left);
  const read = (store: ReplicaStore) =>
    JSON.parse(
      String(store.driver.db.prepare("SELECT body FROM data").pluck().get())
    ) as typeof initial;
  expect(read(left).find(row => row.id === "r1")).toEqual({ id: "r1", a: "左侧单元格", b: 9 });
  const common = read(left);
  left.write(db =>
    db.prepare("UPDATE data SET body=?").run(JSON.stringify(common.filter(row => row.id !== "r2")))
  );
  right.write(db =>
    db
      .prepare("UPDATE data SET body=?")
      .run(JSON.stringify(common.map(row => (row.id === "r2" ? { ...row, a: "离线旧编辑" } : row))))
  );
  await exchange(left, right);
  await exchange(right, left);
  expect(read(left).map(row => row.id)).toEqual(["r1"]);
  expect(read(right)).toEqual(read(left));
  right.write(db =>
    db
      .prepare("UPDATE data SET body=?")
      .run(JSON.stringify([{ id: "r2", a: "明确恢复", b: 3 }, ...read(right)]))
  );
  await exchange(right, left);
  expect(read(left)).toEqual(read(right));
  expect(read(left)[0]).toEqual({ id: "r2", a: "明确恢复", b: 3 });
});

it("表格记录同时移动和新增后顺序收敛，记录标识不重复也不丢失", async () => {
  const left = await replica(undefined, "record-list@1"),
    right = await replica(left.checkpoint(), "record-list@1");
  const initial = [
    { id: "a", value: 1 },
    { id: "b", value: 2 },
    { id: "c", value: 3 },
  ];
  left.write(db =>
    db.prepare("INSERT INTO data(title,body)VALUES('排序',?)").run(JSON.stringify(initial))
  );
  await exchange(left, right);
  left.write(db =>
    db
      .prepare("UPDATE data SET body=?")
      .run(JSON.stringify([initial[2], initial[0], initial[1], { id: "left", value: 4 }]))
  );
  right.write(db =>
    db
      .prepare("UPDATE data SET body=?")
      .run(JSON.stringify([initial[1], initial[2], initial[0], { id: "right", value: 5 }]))
  );
  await exchange(left, right);
  await exchange(right, left);
  const read = (store: ReplicaStore) =>
    JSON.parse(String(store.driver.db.prepare("SELECT body FROM data").pluck().get())) as {
      id: string;
    }[];
  expect(read(left)).toEqual(read(right));
  const ids = read(left).map(row => row.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual(["a", "b", "c", "left", "right"].sort());
});
