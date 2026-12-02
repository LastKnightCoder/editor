import { afterEach, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  canonicalJson,
  decodeReplicaEvent,
  encodeReplicaEvent,
  readReplicaPublicationFrame,
  wrapReplicaPublicationFrame,
  type ReplicaCheckpoint,
} from "@tau/db-schema/replication";
import type {
  ReplicaStore,
  ReplicaStoreOptions,
} from "@tau/database-replication/store";
import { peer } from "./fixture";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";

it("本机捕获直接还原来源触发器结果，失败后仍恢复触发器并保留正常安装的副作用检查", () => {
  const schema = `CREATE TABLE raw_records(id INTEGER PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE raw_receipts(id INTEGER PRIMARY KEY,retired INTEGER NOT NULL);
    CREATE TABLE raw_effects(id INTEGER PRIMARY KEY AUTOINCREMENT,record_id INTEGER NOT NULL);
    CREATE TRIGGER retire_source AFTER DELETE ON raw_records BEGIN UPDATE raw_receipts SET retired=1 WHERE id=OLD.id;END;
    CREATE TRIGGER receipt_effect AFTER UPDATE ON raw_receipts BEGIN INSERT INTO raw_effects(record_id)VALUES(NEW.id);END;
    INSERT INTO raw_records VALUES(1,'original');INSERT INTO raw_receipts VALUES(1,0);`;
  const source = new ReplicaDriver({}),
    target = new ReplicaDriver({});
  try {
    source.db.exec(schema);
    target.db.exec(schema);
    const tables = ["raw_records", "raw_receipts", "raw_effects"];
    source.start(tables);
    source.db.transaction(() => source.db.prepare("DELETE FROM raw_records WHERE id=1").run())();
    const bytes = source.take();
    source.stop();
    expect(() => target.db.transaction(() => target.applyVerified(bytes, tables))()).toThrow();
    expect(target.db.prepare("SELECT retired FROM raw_receipts").pluck().get()).toBe(0n);
    target.db.transaction(() =>
      target.runVerified(target.inspect(bytes), tables, () => target.applyCaptured(bytes))
    )();
    for (const table of tables)
      expect(target.db.prepare(`SELECT * FROM ${table}`).all()).toEqual(
        source.db.prepare(`SELECT * FROM ${table}`).all()
      );
    expect(() => target.db.transaction(() => target.applyCaptured(bytes))()).toThrow();
    expect(() => target.db.transaction(() => target.applyCaptured(Buffer.from([255])))()).toThrow();
    target.db.exec(
      "INSERT INTO raw_records VALUES(2,'after failure');INSERT INTO raw_receipts VALUES(2,0);DELETE FROM raw_records WHERE id=2;"
    );
    expect(target.db.prepare("SELECT retired FROM raw_receipts WHERE id=2").pluck().get()).toBe(1n);
    expect(
      target.db.prepare("SELECT record_id FROM raw_effects ORDER BY id").pluck().all()
    ).toEqual([1n, 2n]);
  } finally {
    source.close();
    target.close();
  }
});

const stores: ReplicaStore[] = [];
const limits = { maxBytes: 16 * 1024 * 1024, maxDependencies: 100000, maxMutations: 100000 };
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
});
async function receive(store: ReplicaStore, frames: readonly Uint8Array[]) {
  for (const frame of frames) expect(await store.receive(frame)).toBe("known");
  store.reconcile();
}
async function missing(options?: ReplicaStoreOptions, directory?: string) {
  const source = await peer(
    undefined,
    directory ? join(directory, "source.db") : ":memory:",
    "source",
    {
      initialize: db => db.exec("INSERT INTO notes(title,body) VALUES('original','original')"),
    }
  );
  stores.push(source);
  const checkpoint = source.checkpoint();
  source.write(db => db.exec("UPDATE notes SET title='prepared'"));
  source.write(db => db.exec("UPDATE notes SET body='prepared'"));
  source.write(db => db.exec("INSERT INTO folders(title) VALUES('independent')"));
  source.write(db => db.exec("UPDATE notes SET done=1,completed_at=42"));
  source.registerPublication({ id: "document", events: ["source#1", "source#2"] });
  const target = await peer(
    checkpoint,
    directory ? join(directory, "target.db") : ":memory:",
    "receiver",
    { storeOptions: options }
  );
  stores.push(target);
  const page = await source.framesPage(),
    observed: Uint8Array[] = [];
  let last: Uint8Array | undefined;
  for (const frame of page.frames) {
    const event =
      readReplicaPublicationFrame(frame, source.profile, limits)?.event ??
      decodeReplicaEvent(frame, source.profile, limits);
    if (event.id === "source#2") last = frame;
    else observed.push(frame);
  }
  if (!last) throw new Error("缺片夹具不完整");
  await receive(target, observed);
  return { source, target, checkpoint, observed, last, cursor: page.cursor };
}
async function equalFull(
  target: ReplicaStore,
  checkpoint: ReplicaCheckpoint,
  frames: readonly Uint8Array[]
) {
  const oracle = await peer(checkpoint, ":memory:", "oracle");
  stores.push(oracle);
  await receive(oracle, frames);
  expect(oracle.replayDiagnostics.mode).toBe("full");
  expect(canonicalJson(target.logicalRows())).toBe(canonicalJson(oracle.logicalRows()));
  expect(target.outcomes()).toEqual(oracle.outcomes());
  expect(target.driver.db.pragma("foreign_key_check")).toEqual([]);
  expect(target.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
  oracle.close();
}

it("旧发布组仍缺片时，独立完整新组只追加新增事务且与全量结果逐轮一致", async () => {
  const stress = process.env.TAU_WAITING_APPEND_STRESS === "1";
  const directory = stress
    ? resolve("../../output/replica-business/waiting-append-pressure", crypto.randomUUID())
    : undefined;
  if (directory) mkdirSync(directory, { recursive: true });
  const f = await missing(undefined, directory),
    rounds = stress ? 256 : 16;
  let rollbacks = 0,
    restarts = 0;
  const waiting = f.target.outcomes().filter(outcome => outcome.status === "waiting");
  expect(waiting.map(outcome => outcome.event)).toEqual(["source#1", "source#4"]);
  for (let round = 0; round < rounds; round++) {
    if (stress && round % 16 === 0) await setImmediate();
    f.source.write(db => db.prepare("INSERT INTO folders(title) VALUES(?)").run(`new-${round}`));
    f.source.registerPublication({ id: `new-${round}`, events: [`source#${round + 5}`] });
    const page = await f.source.framesPage(f.cursor);
    f.cursor = page.cursor;
    f.observed.push(...page.frames);
    if (stress && round % 23 === 0) {
      for (const frame of page.frames) expect(await f.target.receive(frame)).toBe("known");
      const plan = f.target.prepare(),
        before = canonicalJson({ rows: f.target.logicalRows(), outcomes: f.target.outcomes() });
      expect(f.target.replayDiagnostics.mode).toBe("append");
      expect(f.target.replayDiagnostics.events).toBe(1);
      const apply = f.target.driver.applyVerified.bind(f.target.driver);
      const fault = vi.spyOn(f.target.driver, "applyVerified").mockImplementationOnce((...args) => {
        apply(...args);
        throw new Error("waiting-append-after-apply");
      });
      try {
        expect(() => f.target.commit(plan)).toThrow("waiting-append-after-apply");
        rollbacks++;
      } finally {
        fault.mockRestore();
      }
      expect(canonicalJson({ rows: f.target.logicalRows(), outcomes: f.target.outcomes() })).toBe(
        before
      );
      f.target.reconcile();
    } else {
      await receive(f.target, page.frames);
      expect(f.target.replayDiagnostics.mode).toBe("append");
      expect(f.target.replayDiagnostics.events).toBe(1);
    }
    expect(f.target.driver.db.prepare("SELECT title,body,done FROM notes").get()).toEqual({
      title: "original",
      body: "original",
      done: 0n,
    });
    expect(f.target.outcomes().filter(outcome => outcome.status === "waiting")).toEqual(waiting);
    if (!stress || round % 16 === 0 || round === rounds - 1)
      await equalFull(f.target, f.checkpoint, f.observed);
    if (directory && (round + 1) % 31 === 0) {
      f.target.close();
      f.target = await peer(undefined, join(directory, "target.db"), "receiver");
      stores.push(f.target);
      f.target.reconcile();
      restarts++;
      expect(f.target.outcomes().filter(outcome => outcome.status === "waiting")).toEqual(waiting);
    }
  }
  f.observed.push(f.last);
  await receive(f.target, [f.last]);
  expect(f.target.replayDiagnostics.mode).toBe("full");
  expect(f.target.driver.db.prepare("SELECT title,body,done FROM notes").get()).toEqual({
    title: "prepared",
    body: "prepared",
    done: 1n,
  });
  await equalFull(f.target, f.checkpoint, f.observed);
  expect(canonicalJson(f.target.logicalRows())).toBe(canonicalJson(f.source.logicalRows()));
  if (directory) {
    const summary = {
      directory,
      independentGroups: rounds,
      incrementalEventsPerPlan: 1,
      heldFragments: 1,
      oldWaiting: waiting.length,
      postApplyRollbacks: rollbacks,
      restarts,
      sourceTargetVersionsEqual: true,
      scope:
        "real SQLite durable missing publication plus independent append; periodic full oracle, no Tau content runtime, network or phone",
      fullObjectiveComplete: false,
    };
    writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2));
    writeFileSync(
      "../../output/replica-business/waiting-append-pressure-latest.json",
      JSON.stringify(summary, null, 2)
    );
  }
}, 120000);

it("新清单纳入既有等待成员时重新规划整组，不留下旧回执或提前安装独立成员", async () => {
  const f = await missing();
  f.source.write(db => db.exec("INSERT INTO folders(title) VALUES('new-group-member')"));
  f.source.registerPublication({ id: "dependent-group", events: ["source#4", "source#5"] });
  const page = await f.source.framesPage(f.cursor);
  f.observed.push(...page.frames);
  await receive(f.target, page.frames);
  expect(f.target.replayDiagnostics.mode).toBe("full");
  expect(f.target.driver.db.prepare("SELECT title FROM folders").all()).toEqual([
    { title: "independent" },
  ]);
  expect(f.target.outcomes()).toContainEqual(
    expect.objectContaining({
      event: "source#4",
      status: "waiting",
      reason: "publication-dependency",
    })
  );
  await equalFull(f.target, f.checkpoint, f.observed);
});

it("宿主准备条件曾阻止旧输入时，独立新输入仍触发完整核验并接纳已经准备好的正文", async () => {
  let held = true;
  const f = await missing({
    publicationPolicy: () => ({
      scopes: event =>
        event.mutations.some(mutation => mutation.row.table === "notes") ? ["host#scope"] : [],
      ready: () => true,
      receivable: () => !held,
    }),
  });
  await receive(f.target, [f.last]);
  expect(f.target.driver.db.prepare("SELECT title FROM notes").pluck().get()).toBe("original");
  held = false;
  f.source.write(db => db.exec("INSERT INTO folders(title) VALUES('wake')"));
  const page = await f.source.framesPage(f.cursor);
  await receive(f.target, page.frames);
  expect(f.target.replayDiagnostics.mode).toBe("full");
  expect(f.target.driver.db.prepare("SELECT title,body,done FROM notes").get()).toEqual({
    title: "prepared",
    body: "prepared",
    done: 1n,
  });
  expect(f.target.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
});

it("迟到缺片改变旧时钟判定时完整重算，不能仅把新片段接在旧回执之后", async () => {
  const f = await missing();
  const publication = readReplicaPublicationFrame(f.last, f.source.profile, limits);
  if (!publication) throw new Error("发布片段缺失");
  const changed = wrapReplicaPublicationFrame(
    encodeReplicaEvent({ ...publication.event, clock: "100" }),
    canonicalJson(publication.group)
  );
  f.observed.push(changed);
  await receive(f.target, [changed]);
  expect(f.target.replayDiagnostics.mode).toBe("full");
  expect(f.target.outcomes()).toContainEqual(
    expect.objectContaining({
      event: "source#3",
      status: "conflict",
      reason: "actor-clock-regressed",
    })
  );
  await equalFull(f.target, f.checkpoint, f.observed);
});

it("旧等待输入的宿主范围新近被保护时，重新计算等待依据而不是保留过时回执", async () => {
  let held = false;
  const f = await missing({
    publicationPolicy: () => ({
      scopes: event =>
        event.mutations.some(mutation => mutation.row.table === "notes") ? ["host#scope"] : [],
      ready: () => true,
      receivable: () => !held,
    }),
  });
  held = true;
  f.source.write(db => db.exec("INSERT INTO folders(title) VALUES('independent-wake')"));
  const page = await f.source.framesPage(f.cursor);
  await receive(f.target, page.frames);
  expect(f.target.replayDiagnostics.mode).toBe("full");
  expect(f.target.outcomes()).toContainEqual(
    expect.objectContaining({
      event: "source#1",
      status: "waiting",
      dependencies: expect.arrayContaining(["local-preparation:host#scope"]),
    })
  );
  expect(f.target.driver.db.prepare("SELECT title FROM folders ORDER BY title").all()).toEqual([
    { title: "independent" },
    { title: "independent-wake" },
  ]);
});
