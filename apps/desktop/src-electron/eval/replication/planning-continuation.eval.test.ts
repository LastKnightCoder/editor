// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  sqlValue,
  REPLICA_METADATA,
  type ReplicaCheckpoint,
} from "@tau/db-schema/replication";
import {
  CapturedSourcePlanner,
  type CapturedSourceAccess,
  type CapturedSourceReceipt,
} from "@tau/database-replication/captured-source";
import { PlannedReplicaEndpoint } from "@tau/database-replication/planned-endpoint";
import { ReplicaStore } from "@tau/database-replication/store";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";

const schema =
  "CREATE TABLE facts(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,score INTEGER NOT NULL);";
const configuration = { source: "continuation", epoch: "epoch", actor: "source" };
const metadata = REPLICA_METADATA.filter(
  name => !name.startsWith("replica_capture_") && name !== "replica_install_context"
);
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const owned: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const close of owned.splice(0).reverse()) await close();
});

async function fixture(maxBatches = 64) {
  const native = new ReplicaDriver();
  native.db.exec(schema);
  const baseline = await ReplicaStore.open(native, configuration);
  owned.push(() => baseline.close());
  const checkpoint = baseline.checkpoint();
  const scope = {
    sourceId: configuration.source,
    epoch: configuration.epoch,
    actor: configuration.actor,
    generation: "generation",
    profileHash: baseline.profile.hash,
    tables: ["facts"],
  };
  native.db
    .prepare("INSERT INTO replica_capture_state VALUES('main',?,1)")
    .run(JSON.stringify(scope));
  const inverses = new Map<string, Uint8Array>();
  const links: { before: string; after: string; receipt: CapturedSourceReceipt; bytes: Buffer }[] =
    [];
  let lostAcknowledgement = false;
  let race: string | undefined;
  let observation: ReplicaDriver | undefined;
  let pausedRead: { entered(): void; wait: Promise<void> } | undefined;
  const write = (sql: string) => {
    const before = native.stamp();
    const inverse = new ReplicaDriver({}, native.db.serialize());
    native.start(["facts"]);
    let bytes: Buffer;
    try {
      native.db.transaction(() => native.db.exec(sql))();
      bytes = native.take();
    } finally {
      native.stop();
    }
    const transactionId = randomUUID(),
      payloadHash = digest(bytes);
    const id = String(
      native.db
        .prepare(
          "INSERT INTO replica_capture_batches(transaction_id,configuration,byte_length,part_count,payload_hash)VALUES(?,?,?,?,?)"
        )
        .run(transactionId, JSON.stringify(scope), bytes.length, 1, payloadHash).lastInsertRowid
    );
    native.db
      .prepare("INSERT INTO replica_capture_parts VALUES(?,0,?,?)")
      .run(BigInt(id), bytes, payloadHash);
    inverses.set(id, inverse.diff(native.db.serialize(), ["facts"]));
    inverse.close();
    links.push({
      before,
      after: native.stamp(),
      receipt: { id, transactionId, payloadHash },
      bytes,
    });
  };
  const access: CapturedSourceAccess = {
    check() {
      if (!native.db.open) throw new Error("native closed");
    },
    async observe() {
      return {
        stamp: native.stamp(),
        pending: Boolean(native.db.prepare("SELECT 1 FROM replica_capture_batches LIMIT 1").get()),
      };
    },
    async snapshot() {
      return { stamp: native.stamp(), image: native.db.serialize() };
    },
    async inverse(receipt) {
      const bytes = inverses.get(receipt.id);
      if (!bytes) throw new Error("missing original inverse");
      return bytes;
    },
    async tail({ expected, after }) {
      const start = links.findIndex(link => link.before === expected);
      if (start < 0) return { status: "snapshot-required" };
      const tail = links.slice(start);
      if (
        tail.some(
          (link, index) =>
            BigInt(link.receipt.id) <= BigInt(after) ||
            (index > 0 && tail[index - 1].after !== link.before)
        ) ||
        tail.at(-1)?.after !== native.stamp()
      )
        return { status: "snapshot-required" };
      const sequences = Object.fromEntries(
        (
          native.db.prepare("SELECT name,seq FROM sqlite_sequence WHERE name='facts'").all() as {
            name: string;
            seq: bigint;
          }[]
        ).map(row => [row.name, String(row.seq)])
      );
      return { status: "ready", stamp: native.stamp(), batches: tail, sequences };
    },
    async commit(input) {
      if (input.expected !== native.stamp()) return null;
      native.db.transaction(() => {
        native.db.pragma("defer_foreign_keys=ON");
        native.applyVerified(input.bytes, metadata);
        for (const receipt of input.receipts)
          native.db
            .prepare("DELETE FROM replica_capture_batches WHERE id=?")
            .run(BigInt(receipt.id));
      })();
      return native.stamp();
    },
  };
  const planner = new CapturedSourcePlanner(access, {
    configuration: scope,
    policies: {},
    maxBatches,
    createDriver(image) {
      observation = new ReplicaDriver({}, Buffer.from(image));
      return observation;
    },
  });
  owned.push(() => planner.close());
  const endpoint = new PlannedReplicaEndpoint(
    {
      check() {
        if (!native.db.open) throw new Error("native closed");
      },
      allocators: ["facts"],
      createDriver: image => new ReplicaDriver({}, Buffer.from(image)),
      async prepare(advance) {
        for (let page = 0; page < 8; page++) {
          const result = await planner.convert();
          if (result.status === "committed" && result.continuation) advance(result.continuation);
          if (result.status === "idle" || (result.status === "committed" && !result.pending))
            return;
        }
        throw new Error("pending captures");
      },
      async committed(input) {
        await planner.advance(input);
      },
      async request(input) {
        if (input.command === "query") {
          const pause = pausedRead;
          pausedRead = undefined;
          if (pause) {
            pause.entered();
            await pause.wait;
          }
          return {
            rows: (
              native.db.prepare(String(input.sql)).all() as Record<
                string,
                null | bigint | number | string | Buffer
              >[]
            ).map(row =>
              Object.fromEntries(
                Object.entries(row).map(([name, value]) => [name, sqlValue(value)])
              )
            ),
          };
        }
        if (input.command === "stamp") return { token: native.stamp() };
        if (input.command === "snapshot")
          return { token: native.stamp(), image: native.db.serialize().toString("base64") };
        if (input.command !== "commit") throw new Error("unexpected command");
        if (race) {
          const sql = race;
          race = undefined;
          write(sql);
        }
        if (input.expected !== native.stamp()) return { applied: false };
        native.db.transaction(() => {
          native.db.pragma("defer_foreign_keys=ON");
          native.applyVerified(Buffer.from(String(input.bytes), "base64"), ["facts", ...metadata]);
          for (const [table, sequence] of Object.entries(
            input.sequences as Record<string, string>
          )) {
            native.db
              .prepare("UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name=?")
              .run(BigInt(sequence), table);
          }
        })();
        if (lostAcknowledgement) {
          lostAcknowledgement = false;
          throw new Error("lost native acknowledgement");
        }
        return { applied: true, token: native.stamp() };
      },
    },
    configuration,
    {}
  );
  owned.push(() => endpoint.close());
  await endpoint.initialize();
  const peer = async (actor: string, seed: ReplicaCheckpoint = checkpoint) => {
    const driver = new ReplicaDriver();
    driver.db.exec(schema);
    const store = await ReplicaStore.open(
      driver,
      { ...configuration, actor },
      {},
      seed,
      undefined,
      {},
      { eventWindow: false }
    );
    owned.push(() => store.close());
    return store;
  };
  const replay = async () => {
    const store = await peer(randomUUID());
    for (const row of native.db
      .prepare("SELECT payload FROM replica_events ORDER BY actor,sequence")
      .all() as { payload: Buffer }[])
      await store.receive(row.payload);
    store.reconcile();
    expect(store.driver.db.prepare("SELECT title,score FROM facts ORDER BY title").all()).toEqual(
      native.db.prepare("SELECT title,score FROM facts ORDER BY title").all()
    );
    const rows = native.db
      .prepare("SELECT COALESCE(materialized,baseline) value FROM replica_rows ORDER BY row_key")
      .all() as { value: Buffer }[];
    expect(canonicalJson(store.logicalRows())).toBe(
      canonicalJson(rows.map(row => JSON.parse(row.value.toString())))
    );
  };
  return {
    native,
    planner,
    endpoint,
    peer,
    write,
    replay,
    loseAcknowledgement() {
      lostAcknowledgement = true;
    },
    raceNextInstall(sql: string) {
      race = sql;
    },
    pauseNextRead() {
      let release: () => void = () => {
        throw new Error("read barrier not initialized");
      };
      const wait = new Promise<void>(resolve => {
        release = resolve;
      });
      const entered = new Promise<void>(resolve => {
        pausedRead = { entered: resolve, wait };
      });
      return { entered, release };
    },
    failObservationInstall() {
      if (!observation) throw new Error("source observation absent");
      observation.db.exec(
        "CREATE TEMP TRIGGER unexpected_effect AFTER UPDATE ON main.facts BEGIN UPDATE facts SET score=score+100 WHERE id=NEW.id;END"
      );
    },
  };
}

it("原生确认的远端增量能推进空闲来源观察，随后本地写入按准确尾段继续且与完整重放一致", async () => {
  const f = await fixture();
  f.write("INSERT INTO facts VALUES(1,'local',0)");
  await f.planner.convert();
  const remote = await f.peer("remote");
  for (const row of f.native.db.prepare("SELECT payload FROM replica_events").all() as {
    payload: Buffer;
  }[])
    await remote.receive(row.payload);
  remote.reconcile();
  await f.endpoint.reconcile();
  const sourceSnapshots = f.planner.diagnostics.snapshots;
  const receiveSnapshots = f.endpoint.diagnostics.snapshots;
  for (let round = 0; round < 4; round++) {
    remote.write(db => db.prepare("UPDATE facts SET title=? WHERE id=1").run(`remote-${round}`));
    for (const frame of remote.frames()) await f.endpoint.receive(frame);
    await f.endpoint.reconcile();
    f.write(`UPDATE facts SET score=${round + 1} WHERE id=1`);
    await f.endpoint.reconcile();
  }
  expect(f.planner.diagnostics.snapshots).toBe(sourceSnapshots);
  expect(f.planner.diagnostics.installs).toBeGreaterThan(0);
  expect(f.endpoint.diagnostics.snapshots).toBe(receiveSnapshots);
  expect(f.endpoint.diagnostics.captures).toBeGreaterThan(0);
  expect(f.native.db.prepare("SELECT title,score FROM facts").get()).toEqual({
    title: "remote-3",
    score: 4n,
  });
  await f.replay();
});

it("发件读取的来源准备与后续接收规划保持串行，等待中的读取不会被后来的写入越过", async () => {
  vi.useFakeTimers();
  const f = await fixture();
  f.write("INSERT INTO facts VALUES(1,'before',0)");
  await f.endpoint.reconcile();
  const barrier = f.pauseNextRead();
  const reading = f.endpoint.rows("SELECT title FROM facts");
  await barrier.entered;
  const writing = f.endpoint.write(db => db.exec("UPDATE facts SET title='after' WHERE id=1"));
  setTimeout(barrier.release, 1);
  await vi.advanceTimersByTimeAsync(1);
  const rows = await reading;
  await writing;
  expect(rows).toEqual([{ title: "before" }]);
  expect(f.native.db.prepare("SELECT title FROM facts").pluck().get()).toBe("after");
  await f.replay();
});

it("同事务创建后删除的编号水位随准确尾段保留，接收缓存随后创建不会复用该编号", async () => {
  const f = await fixture();
  f.write("INSERT INTO facts VALUES(1,'first',0)");
  await f.endpoint.reconcile();
  const snapshots = f.endpoint.diagnostics.snapshots;
  f.write(
    "INSERT INTO facts VALUES(9007199254740993,'temporary',0);DELETE FROM facts WHERE id=9007199254740993;UPDATE facts SET score=2 WHERE id=1"
  );
  await f.endpoint.reconcile();
  await f.endpoint.write(db =>
    db.exec("INSERT INTO facts(title,score)VALUES('after transient',0)")
  );
  expect(
    f.native.db.prepare("SELECT id FROM facts WHERE title='after transient'").pluck().get()
  ).toBe(9007199254740994n);
  expect(f.endpoint.diagnostics.snapshots).toBe(snapshots);
  await f.replay();
});

it("丢失确认或水位不匹配时放弃观察，重读耐久数据后继续保留远端和本地修改", async () => {
  const f = await fixture();
  f.write("INSERT INTO facts VALUES(1,'local',0)");
  await f.planner.convert();
  const beforeLost = f.planner.diagnostics.snapshots;
  f.loseAcknowledgement();
  await expect(
    f.endpoint.write(db => db.exec("UPDATE facts SET title='remote durable' WHERE id=1"))
  ).rejects.toThrow("lost native acknowledgement");
  f.write("UPDATE facts SET score=9 WHERE id=1");
  expect((await f.planner.convert()).status).toBe("committed");
  expect(f.planner.diagnostics.snapshots).toBeGreaterThan(beforeLost);
  const beforeMismatch = f.planner.diagnostics.snapshots;
  await f.planner.advance({
    expected: "unproven",
    token: f.native.stamp(),
    bytes: new Uint8Array(),
    sequences: {},
  });
  f.write("UPDATE facts SET score=10 WHERE id=1");
  await f.planner.convert();
  expect(f.planner.diagnostics.snapshots).toBeGreaterThan(beforeMismatch);
  expect(f.native.db.prepare("SELECT title,score FROM facts").get()).toEqual({
    title: "remote durable",
    score: 10n,
  });
  await f.replay();
});

it("来源积压只转换一页时拒绝套入远端提交证明，原批次能从耐久原件重新转换", async () => {
  const f = await fixture(1);
  f.write("INSERT INTO facts VALUES(1,'first',0)");
  f.write("UPDATE facts SET score=1 WHERE id=1");
  const result = await f.planner.convert();
  const snapshots = f.planner.diagnostics.snapshots;
  expect(result.status === "committed" && result.pending).toBe(true);
  expect(
    await f.planner.advance({
      expected: f.native.stamp(),
      token: "unreachable-install",
      bytes: new Uint8Array(),
      sequences: {},
    })
  ).toBe(false);
  await f.planner.convert();
  expect(f.planner.diagnostics.snapshots).toBeGreaterThan(snapshots);
  expect(f.native.db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()).toBe(
    0n
  );
  await f.replay();
});

it("规划后迟到的本地写入使旧提交失效，重试保留两个字段且不错误推进来源观察", async () => {
  const f = await fixture();
  f.write("INSERT INTO facts VALUES(1,'first',0)");
  await f.planner.convert();
  f.raceNextInstall("UPDATE facts SET score=7 WHERE id=1");
  await f.endpoint.write(db => db.exec("UPDATE facts SET title='remote' WHERE id=1"));
  expect(f.endpoint.diagnostics.staleCommits).toBe(1);
  f.write("UPDATE facts SET score=8 WHERE id=1");
  await f.planner.convert();
  expect(f.native.db.prepare("SELECT title,score FROM facts").get()).toEqual({
    title: "remote",
    score: 8n,
  });
  await f.replay();
});

it("隔离观察出现额外触发器副作用时丢弃缓存，已成功的主库提交仍返回成功并能继续转换", async () => {
  const f = await fixture();
  f.write("INSERT INTO facts VALUES(1,'first',0)");
  await f.planner.convert();
  const snapshots = f.planner.diagnostics.snapshots;
  f.failObservationInstall();
  await f.endpoint.write(db => db.exec("UPDATE facts SET title='durable' WHERE id=1"));
  f.write("UPDATE facts SET score=2 WHERE id=1");
  await f.planner.convert();
  expect(f.planner.diagnostics.snapshots).toBeGreaterThan(snapshots);
  expect(f.native.db.prepare("SELECT title,score FROM facts").get()).toEqual({
    title: "durable",
    score: 2n,
  });
  await f.replay();
});
