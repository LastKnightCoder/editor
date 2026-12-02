import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { AutomaticReplicaSync, bytesHash } from "@tau/database-replication/transport";
import {
  readReplicaCheckpoint,
  publishReplicaCheckpoint,
} from "@tau/database-replication/checkpoint-transfer";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";
import type { ReplicaStore } from "@tau/database-replication/store";
import { ReplicaProviderCursorExpired } from "@tau/database-replication/transport";
import { canonicalJson } from "@tau/db-schema/replication";
import { peer, visible, binding, policies } from "./fixture";
import { referencedPublicationScopes } from "@tau/database-replication/publication-queue";
import metadata from "@tau/db-schema/schema/main/54_replication.sql?raw";
import { schema } from "./fixture";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { NativeReplicaEndpoint } from "../../main/modules/database-replication/native-endpoint";

it.runIf(process.env.TAU_CHECKPOINT_BYTES === "1")(
  "少量大二进制检查点按字节拆分，来源分页变化不改变不可变清单且完整保留原件",
  async () => {
    const originals = Array.from({ length: 5 }, (_, index) => ({
      wide: index + 1,
      bytes: Buffer.alloc(2 * 1024 * 1024, index + 11),
    }));
    const source = await peer(undefined, ":memory:", "binary-source", {
      initialize(db) {
        const insert = db.prepare("INSERT INTO opaque(bits,wide)VALUES(?,?)");
        db.transaction(() => {
          for (const row of originals) insert.run(row.bytes, row.wide);
        })();
      },
    });
    stores.push(source);
    const objects = new Map<string, Uint8Array>();
    const provider = {
      async get(name: string) {
        return objects.get(name);
      },
      async putImmutable(name: string, bytes: Uint8Array) {
        const known = objects.get(name);
        if (known && bytesHash(known) !== bytesHash(bytes)) throw new Error("不可变检查点内容改变");
        objects.set(name, Uint8Array.from(bytes));
      },
      async list() {
        return { names: [...objects.keys()] };
      },
    };
    const checkpoint = source.checkpoint(),
      prefix = "large-checkpoint/";
    await publishReplicaCheckpoint(provider, prefix, {
      header: { ...checkpoint, rows: [] },
      rowCount: checkpoint.rows.length,
      pages: (async function* () {
        yield checkpoint.rows;
      })(),
    });
    await publishReplicaCheckpoint(provider, prefix, source.checkpointSource());
    const joined = await peer(await readReplicaCheckpoint(provider, prefix, source.profile));
    stores.push(joined);
    const actual = joined.driver.db.prepare("SELECT bits,wide FROM opaque ORDER BY wide").all() as {
      bits: Buffer;
      wide: bigint;
    }[];
    expect(actual.map(row => ({ wide: Number(row.wide), hash: bytesHash(row.bits) }))).toEqual(
      originals.map(row => ({ wide: row.wide, hash: bytesHash(row.bytes) }))
    );
  }
);

it("自动通道如实报告准备等待，继续独立数据并从晚封存位置补传正文", async () => {
  const extra =
    "CREATE TABLE preparation_ready(id INTEGER PRIMARY KEY,ready INTEGER NOT NULL); INSERT INTO preparation_ready VALUES(1,0);";
  const declaration = { ...policies, preparation_ready: { scope: "local" as const } };
  const source = await peer(undefined, ":memory:", "auto-network", {
    initialize: db => {
      db.exec(extra);
      db.exec("INSERT INTO notes(title,body) VALUES('original','original')");
    },
    policies: declaration,
    storeOptions: {
      publicationPolicy: db => ({
        scopes: (event, current) => referencedPublicationScopes(event, current, "notes"),
        ready: () => Boolean(db.prepare("SELECT ready FROM preparation_ready").pluck().get()),
      }),
    },
  });
  const target = await peer(source.checkpoint(), ":memory:", "receiver", {
    initialize: db => db.exec(extra),
    policies: declaration,
  });
  stores.push(source, target);
  source.write(db => db.exec("UPDATE notes SET body='prepared'"));
  source.write(db => db.exec("INSERT INTO folders(title) VALUES('independent')"));
  const directory = mkdtempSync(join(tmpdir(), "tau-auto-queue-http-"));
  directories.push(directory);
  const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
  relays.push(relay);
  const sender = new AutomaticReplicaSync(
      source,
      new LoopbackReplicaProvider(relay.url, relay.token),
      1,
      60000
    ),
    receiver = new AutomaticReplicaSync(
      target,
      new LoopbackReplicaProvider(relay.url, relay.token),
      1,
      60000
    );
  syncs.push(sender, receiver);
  await sender.start();
  await receiver.start();
  expect(sender.status.phase).toBe("waiting");
  expect(target.driver.db.prepare("SELECT body FROM notes").pluck().get()).toBe("original");
  expect(target.driver.db.prepare("SELECT title FROM folders").pluck().get()).toBe("independent");
  source.write(db => db.exec("UPDATE preparation_ready SET ready=1"));
  await sender.flush();
  await receiver.flush();
  expect(sender.status.phase).toBe("idle");
  expect(target.driver.db.prepare("SELECT body FROM notes").pluck().get()).toBe("prepared");
});

it("本地 HTTP 通道缺少组内一个对象时独立数据先到，补片后一次更新完整数据", async () => {
  const source = await peer(undefined, ":memory:", "network-publication", {
    initialize: db => db.exec("INSERT INTO notes(title,body) VALUES('original','original')"),
  });
  stores.push(source);
  const target = await peer(source.checkpoint());
  stores.push(target);
  source.write(db => db.exec("UPDATE notes SET title='ready'"));
  source.write(db => db.exec("UPDATE notes SET body='ready'"));
  source.write(db => db.exec("INSERT INTO folders(title) VALUES('independent')"));
  source.registerPublication({
    id: "network-ready",
    events: ["network-publication#1", "network-publication#2"],
  });
  const directory = mkdtempSync(join(tmpdir(), "tau-network-publication-"));
  directories.push(directory);
  const relay = await startLocalReplicaRelay({ database: join(directory, "objects.db") });
  relays.push(relay);
  const frames = source.frames(),
    first = frames[0],
    last = frames[1],
    independent = frames[2];
  if (!first || !last || !independent) throw new Error("网络片段缺失");
  let completed = false;
  const outgoing = new AutomaticReplicaSync(
    {
      configuration: source.configuration,
      profile: source.profile,
      checkpointSource: source.checkpointSource.bind(source),
      frames: source.frames.bind(source),
      framesPage: async after => ({
        frames: completed
          ? after === "complete"
            ? []
            : [last]
          : after
            ? []
            : [first, independent],
        cursor: completed ? "complete" : "partial",
        hasMore: false,
      }),
      knownEncodings: source.knownEncodings.bind(source),
      backlog: source.backlog.bind(source),
      receive: source.receive.bind(source),
      reconcile: source.reconcile.bind(source),
      onCommitted: source.onCommitted.bind(source),
    },
    new LoopbackReplicaProvider(relay.url, relay.token),
    1,
    60000
  );
  const incoming = new AutomaticReplicaSync(
    target,
    new LoopbackReplicaProvider(relay.url, relay.token),
    1,
    60000
  );
  syncs.push(outgoing, incoming);
  await outgoing.start();
  await incoming.start();
  expect(incoming.status.phase).toBe("waiting");
  expect(target.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
    title: "original",
    body: "original",
  });
  expect(target.driver.db.prepare("SELECT title FROM folders").pluck().get()).toBe("independent");
  await incoming.stop();
  completed = true;
  await outgoing.flush();
  await incoming.start();
  await incoming.flush();
  expect(target.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
    title: "ready",
    body: "ready",
  });
  expect(incoming.status.phase).toBe("idle");
});

it.each(["invalid", "incompatible"] as const)(
  "%s 收件保全后继续应用同页独立增量，去重、重开及增量游标不掩盖故障",
  async rejected => {
    const directory = mkdtempSync(join(tmpdir(), "tau-durable-rejection-"));
    directories.push(directory);
    const source = await peer(),
      filename = join(directory, "receiver.db");
    let target = await peer(source.checkpoint(), filename, "durable-receiver");
    stores.push(source, target);
    source.write(db => db.exec("INSERT INTO folders(title)VALUES('独立数据')"));
    const frame = source.frames()[0];
    if (!frame) throw new Error("缺少独立增量");
    const bad =
      rejected === "invalid"
        ? Buffer.from("damaged event")
        : Buffer.from(
            JSON.stringify({ ...JSON.parse(Buffer.from(frame).toString()), protocol: 99 })
          );
    const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
    relays.push(relay);
    const provider = new LoopbackReplicaProvider(relay.url, relay.token);
    let badReads = 0;
    const createSync = () => {
      const sync = new AutomaticReplicaSync(
        target,
        {
          get: async name => {
            if (name.endsWith(`${bytesHash(bad)}.bin`)) badReads++;
            return provider.get(name);
          },
          putImmutable: provider.putImmutable.bind(provider),
          list: provider.list.bind(provider),
          changes: provider.changes.bind(provider),
        },
        1,
        60000
      );
      syncs.push(sync);
      return sync;
    };
    let sync = createSync();
    const root = `${sync.dataRoot}events/`;
    await provider.putImmutable(`${root}${bytesHash(bad)}.bin`, bad);
    await provider.putImmutable(`${root}${bytesHash(frame)}.bin`, frame);
    await expect(sync.start()).rejects.toThrow("同步输入");
    expect(target.driver.db.prepare("SELECT title FROM folders").pluck().all()).toEqual([
      "独立数据",
    ]);
    await expect(sync.flush()).rejects.toThrow("同步输入");
    expect(sync.status.phase).toBe("error");
    expect(badReads).toBe(1);
    await sync.stop();
    target.close();
    target = await peer(undefined, filename, "durable-receiver");
    stores.push(target);
    sync = createSync();
    await expect(sync.start()).rejects.toThrow("同步输入");
    expect(sync.status.phase).toBe("error");
    expect(badReads).toBe(1);
    expect(
      target.driver.db
        .prepare("SELECT status,payload FROM replica_inbox WHERE encoding_id=?")
        .get(bytesHash(bad))
    ).toEqual({ status: rejected, payload: bad });
    source.write(db => db.exec("INSERT INTO folders(title)VALUES('后续增量')"));
    const next = source.frames().at(-1);
    if (!next) throw new Error("缺少后续增量");
    await provider.putImmutable(`${root}${bytesHash(next)}.bin`, next);
    await expect(sync.flush()).rejects.toThrow("同步输入");
    expect(target.driver.db.prepare("SELECT title FROM folders ORDER BY id").pluck().all()).toEqual(
      ["独立数据", "后续增量"]
    );
    expect(target.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
  }
);

it("发现较新的数据库代次时要求升级，保留离线发件和本机数据", async () => {
  const old = await peer(),
    newer = await peer(old.checkpoint());
  stores.push(old, newer);
  old.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('离线待发','不能清除')").run());
  const before = old.frames().map(bytes => new TextDecoder().decode(bytes));
  const relay = await startLocalReplicaRelay({
    database: join(mkdtempSync(join(tmpdir(), "tau-schema-gate-")), "objects.db"),
  });
  relays.push(relay);
  const current = new AutomaticReplicaSync(
    newer,
    new LoopbackReplicaProvider(relay.url, relay.token),
    2,
    100
  );
  syncs.push(current);
  await current.start();
  const incompatible = new AutomaticReplicaSync(
    old,
    new LoopbackReplicaProvider(relay.url, relay.token),
    1,
    100
  );
  syncs.push(incompatible);
  await expect(incompatible.start()).rejects.toThrow("升级");
  expect(old.frames().map(bytes => new TextDecoder().decode(bytes))).toEqual(before);
  expect(old.driver.db.prepare("SELECT body FROM notes").pluck().get()).toBe("不能清除");
});

it("离线唯一约束冲突持续报告并保留输入，后续独立事务仍通过增量游标接收", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-durable-conflict-"));
  directories.push(directory);
  const source = await peer(undefined, ":memory:", "first"),
    target = await peer(source.checkpoint(), join(directory, "receiver.db"), "second");
  stores.push(source, target);
  source.write(db => db.exec("INSERT INTO folders(title)VALUES('同名目录')"));
  target.write(db => db.exec("INSERT INTO folders(title)VALUES('同名目录')"));
  const original = target.frames().map(frame => Buffer.from(frame));
  source.write(db => db.exec("INSERT INTO folders(title)VALUES('独立目录')"));
  const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
  relays.push(relay);
  const provider = new LoopbackReplicaProvider(relay.url, relay.token);
  const sync = new AutomaticReplicaSync(
    target,
    {
      get: provider.get.bind(provider),
      putImmutable: provider.putImmutable.bind(provider),
      list: provider.list.bind(provider),
      changes: provider.changes.bind(provider),
    },
    1,
    60000
  );
  syncs.push(sync);
  const publish = async () => {
    for (const frame of source.frames())
      await provider.putImmutable(`${sync.dataRoot}events/${bytesHash(frame)}.bin`, frame);
  };
  await publish();
  await expect(sync.start()).rejects.toThrow("冲突");
  expect(sync.status).toMatchObject({ phase: "error", backlog: { conflict: true } });
  expect(
    target.driver.db.prepare("SELECT title FROM folders ORDER BY title").pluck().all()
  ).toEqual(["同名目录", "独立目录"]);
  await expect(sync.flush()).rejects.toThrow("冲突");
  await sync.stop();
  await expect(sync.start()).rejects.toThrow("冲突");
  source.write(db => db.exec("INSERT INTO notes(title,body)VALUES('后续独立笔记','正文')"));
  await publish();
  await expect(sync.flush()).rejects.toThrow("冲突");
  expect(target.driver.db.prepare("SELECT title,body FROM notes").all()).toEqual([
    { title: "后续独立笔记", body: "正文" },
  ]);
  expect(target.frames().map(frame => Buffer.from(frame))).toEqual(
    expect.arrayContaining(original)
  );
  expect(target.driver.db.pragma("foreign_key_check")).toEqual([]);
});

it("Rust 持久端重建规划器后仍报告坏包与缺片，补齐发布组只清除真实已解决的等待", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-native-backlog-"));
  directories.push(directory);
  const source = await peer(undefined, ":memory:", "native-backlog-source", {
    initialize: db => db.exec("INSERT INTO notes(title,body)VALUES('original','original')"),
  });
  stores.push(source);
  const process = await openRustReplicaPeer(directory, schema + metadata);
  const configuration = { ...source.configuration, actor: "native-backlog-target" };
  let phone = await NativeReplicaEndpoint.open(
    process.connection,
    { nativeBinding: binding },
    configuration,
    policies,
    source.checkpoint()
  );
  try {
    source.write(db => db.exec("UPDATE notes SET title='ready'"));
    source.write(db => db.exec("UPDATE notes SET body='ready'"));
    source.registerPublication({
      id: "native-backlog-group",
      events: ["native-backlog-source#1", "native-backlog-source#2"],
    });
    source.write(db => db.exec("INSERT INTO folders(title)VALUES('独立数据')"));
    const [first, last, independent] = source.frames();
    if (!first || !last || !independent) throw new Error("发布组输入缺失");
    const bad = Buffer.from("preserved invalid input");
    expect(await phone.receive(bad)).toBe("invalid");
    await phone.receive(first);
    await phone.receive(independent);
    await phone.reconcile();
    expect(await phone.backlog()).toEqual({
      waiting: true,
      invalid: true,
      incompatible: false,
      conflict: false,
    });
    expect(await phone.rows("SELECT title,body FROM notes")).toEqual([
      { title: "original", body: "original" },
    ]);
    expect(await phone.rows("SELECT title FROM folders")).toEqual([{ title: "独立数据" }]);
    await phone.close();
    phone = await NativeReplicaEndpoint.open(
      process.connection,
      { nativeBinding: binding },
      configuration,
      policies
    );
    expect(await phone.backlog()).toMatchObject({ waiting: true, invalid: true });
    await phone.receive(last);
    await phone.reconcile();
    expect(await phone.backlog()).toEqual({
      waiting: false,
      invalid: true,
      incompatible: false,
      conflict: false,
    });
    expect(await phone.rows("SELECT title,body FROM notes")).toEqual([
      { title: "ready", body: "ready" },
    ]);
    const preserved = await phone.rows("SELECT payload FROM replica_inbox WHERE status='invalid'");
    expect(
      preserved.map(row => {
        if (!(row.payload instanceof Uint8Array)) throw new Error("原始收件不是二进制");
        return Buffer.from(row.payload);
      })
    ).toEqual([bad]);
  } finally {
    await phone.close();
    await process.close();
  }
});

const stores: ReplicaStore[] = [],
  syncs: AutomaticReplicaSync[] = [],
  relays: Awaited<ReturnType<typeof startLocalReplicaRelay>>[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const sync of syncs.splice(0)) await sync.stop();
  for (const relay of relays.splice(0)) await relay.close();
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

it("真实服务自动传播修改、离线补传、晚加入且不会重连本机数据库", async () => {
  const relay = await startLocalReplicaRelay({
    database: join(mkdtempSync(join(tmpdir(), "tau-relay-")), "objects.db"),
  });
  relays.push(relay);
  const left = await peer();
  stores.push(left);
  const right = await peer(left.checkpoint());
  stores.push(right);
  const handles = [left.driver.db, right.driver.db];
  const first = new AutomaticReplicaSync(
    left,
    new LoopbackReplicaProvider(relay.url, relay.token),
    1,
    100
  );
  syncs.push(first);
  await first.start();
  const second = new AutomaticReplicaSync(
    right,
    new LoopbackReplicaProvider(relay.url, relay.token),
    1,
    100
  );
  syncs.push(second);
  await second.start();
  left.write(db => db.prepare("INSERT INTO notes(title,body) VALUES('电脑','在线')").run());
  await vi.waitFor(() => expect(visible(right)).toEqual(visible(left)), { timeout: 8000 });
  await second.stop();
  right.write(db => db.prepare("INSERT INTO notes(title,body) VALUES('手机','离线')").run());
  left.write(db => db.prepare("INSERT INTO folders(title) VALUES('在线文件夹')").run());
  await second.start();
  await first.flush();
  await vi.waitFor(() => expect(visible(right)).toEqual(visible(left)), { timeout: 8000 });
  const late = await peer(left.checkpoint());
  stores.push(late);
  const third = new AutomaticReplicaSync(
    late,
    new LoopbackReplicaProvider(relay.url, relay.token),
    1,
    100
  );
  syncs.push(third);
  await third.start();
  await vi.waitFor(() => expect(visible(late)).toEqual(visible(left)), { timeout: 8000 });
  expect(left.driver.db).toBe(handles[0]);
  expect(right.driver.db).toBe(handles[1]);
  expect(relay.objects().length).toBeGreaterThan(0);
});

it("服务重启保留不可变增量，未授权读取不能取得用户字节", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-relay-restart-"));
  let relay = await startLocalReplicaRelay({ database: join(directory, "objects.db") });
  relays.push(relay);
  const provider = new LoopbackReplicaProvider(relay.url, relay.token);
  const content = new TextEncoder().encode("opaque bytes");
  await provider.putImmutable("opaque/key", content);
  expect(Buffer.from((await provider.get("opaque/key")) ?? [])).toEqual(Buffer.from(content));
  expect((await fetch(`${relay.url}/objects?prefix=opaque`)).status).toBe(401);
  await expect(provider.putImmutable("opaque/key", new Uint8Array([1]))).rejects.toThrow("冲突");
  const token = relay.token;
  relays.pop();
  await relay.close();
  relay = await startLocalReplicaRelay({ database: join(directory, "objects.db"), token });
  relays.push(relay);
  expect(
    Buffer.from((await new LoopbackReplicaProvider(relay.url, token).get("opaque/key")) ?? [])
  ).toEqual(Buffer.from(content));
});

it("批量传输中一个对象失败不越过游标，已完成对象保留并在重试后完整接收", async () => {
  const source = await peer(),
    target = await peer(source.checkpoint());
  stores.push(source, target);
  for (let index = 0; index < 12; index++)
    source.write(db => db.prepare("INSERT INTO folders(title)VALUES(?)").run(`batch-${index}`));
  const directory = mkdtempSync(join(tmpdir(), "tau-transfer-batch-"));
  directories.push(directory);
  const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
  relays.push(relay);
  const base = new LoopbackReplicaProvider(relay.url, relay.token);
  const frames = source.frames(),
    failedHash = bytesHash(frames[2]);
  let failure = true,
    active = 0,
    peak = 0;
  const completed = new Map<string, number>();
  const sender = new AutomaticReplicaSync(
    source,
    {
      get: base.get.bind(base),
      list: base.list.bind(base),
      changes: base.changes.bind(base),
      async putImmutable(name, bytes) {
        if (!name.includes("/events/")) return base.putImmutable(name, bytes);
        active++;
        peak = Math.max(peak, active);
        try {
          if (failure && name.endsWith(`${failedHash}.bin`))
            throw new Error("one transfer interrupted");
          await base.putImmutable(name, bytes);
          completed.set(name, (completed.get(name) ?? 0) + 1);
        } finally {
          active--;
        }
      },
    },
    1,
    60000
  );
  syncs.push(sender);
  await expect(sender.start()).rejects.toThrow("one transfer interrupted");
  expect(active).toBe(0);
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(4);
  failure = false;
  await sender.flush();
  const receiver = new AutomaticReplicaSync(target, base, 1, 60000);
  syncs.push(receiver);
  await receiver.start();
  expect(visible(target)).toEqual(visible(source));
  expect([...completed.values()].every(count => count === 1)).toBe(true);
  expect(sender.status.phase).toBe("idle");
  expect(receiver.status.phase).toBe("idle");
});

it("初次加入从真实服务分页恢复，损坏分页不安装半份资料且可续传后接收新修改", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-bootstrap-http-"));
  directories.push(directory);
  const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
  relays.push(relay);
  const left = await peer(undefined, ":memory:", undefined, {
    initialize: db =>
      db.transaction(() => {
        const insert = db.prepare("INSERT INTO folders(title)VALUES(?)");
        for (let index = 0; index < 501; index++) insert.run(`原有分组 ${index}`);
      })(),
  });
  stores.push(left);
  const provider = new LoopbackReplicaProvider(relay.url, relay.token);
  const sender = new AutomaticReplicaSync(left, provider, 1, 100);
  syncs.push(sender);
  await sender.start();
  const manifestBytes = await provider.get(`${sender.dataRoot}checkpoint.json`);
  if (!manifestBytes) throw new Error("检查点清单缺失");
  const manifest = JSON.parse(Buffer.from(manifestBytes).toString()) as {
    parts: { hash: string }[];
  };
  const part = manifest.parts.at(-1);
  if (!part) throw new Error("检查点分页缺失");
  const corrupted = {
    get: async (name: string) =>
      name.endsWith(`${part.hash}.bin`) ? new Uint8Array([0]) : provider.get(name),
    putImmutable: provider.putImmutable.bind(provider),
    list: provider.list.bind(provider),
  };
  const filename = join(directory, "target.db"),
    actor = randomUUID();
  await expect(
    peer(await readReplicaCheckpoint(corrupted, sender.dataRoot, left.profile), filename, actor)
  ).rejects.toThrow("分页校验失败");
  const inspector = new Database(filename, { nativeBinding: binding });
  try {
    expect(inspector.prepare("SELECT count(*) FROM folders").pluck().get()).toBe(0);
    const staged = inspector.prepare("SELECT count(*) FROM replica_rows").pluck().get() as number;
    expect(staged).toBeGreaterThan(0);
    expect(staged).toBeLessThan(left.checkpointSource().rowCount);
  } finally {
    inspector.close();
  }
  const right = await peer(
    await readReplicaCheckpoint(provider, sender.dataRoot, left.profile),
    filename,
    actor
  );
  stores.push(right);
  expect(visible(right)).toEqual(visible(left));
  const receiver = new AutomaticReplicaSync(right, provider, 1, 100);
  syncs.push(receiver);
  await receiver.start();
  left.write(db =>
    db.prepare("INSERT INTO notes(title,body,folder_id)VALUES('后续修改','正文',1)").run()
  );
  await sender.flush();
  await vi.waitFor(() => expect(visible(right)).toEqual(visible(left)), { timeout: 8000 });
});

it("变更游标包含分页后新增的字典序更早对象，服务重启与重复上传不丢失或重复登记", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-change-feed-"));
  directories.push(directory);
  let relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
  relays.push(relay);
  let provider = new LoopbackReplicaProvider(relay.url, relay.token);
  const data = new Uint8Array([1, 2, 3]),
    expected = new Set<string>();
  for (let index = 0; index < 270; index++) {
    const name = `scope/z-${String(index).padStart(4, "0")}`;
    expected.add(name);
    await provider.putImmutable(name, data);
  }
  const first = await provider.changes("scope/");
  expect(first.hasMore).toBe(true);
  await provider.putImmutable("unrelated/key", data);
  await provider.putImmutable("scope/a-late", data);
  expected.add("scope/a-late");
  let cursor = first.cursor,
    more = first.hasMore;
  const found = [...first.names];
  while (more) {
    const page = await provider.changes("scope/", cursor);
    found.push(...page.names);
    cursor = page.cursor;
    more = page.hasMore;
  }
  expect(new Set(found)).toEqual(expected);
  expect(found.length).toBe(expected.size);
  const token = relay.token;
  relays.pop();
  await relay.close();
  relay = await startLocalReplicaRelay({ database: join(directory, "relay.db"), token });
  relays.push(relay);
  provider = new LoopbackReplicaProvider(relay.url, token);
  await provider.putImmutable("scope/a-late", data);
  await provider.putImmutable("scope/earlier-after-restart", data);
  const resumed = await provider.changes("scope/", cursor);
  expect(resumed.names).toEqual(["scope/earlier-after-restart"]);
  await expect(provider.changes("other/", resumed.cursor)).rejects.toThrow("读取失败");
});

it("发件分页可补传乱序收件与歧义原件，VACUUM 后重新扫描仍保留所有事件", async () => {
  const left = await peer(),
    right = await peer(left.checkpoint());
  stores.push(left, right);
  for (let index = 0; index < 140; index++)
    left.write(db => db.prepare("INSERT INTO folders(title)VALUES(?)").run(`事件 ${index}`));
  let page = await right.framesPage();
  expect(page.frames).toEqual([]);
  const frames = left.frames();
  for (const frame of [...frames].reverse()) await right.receive(frame);
  const expected = new Set(frames.map(frame => Buffer.from(frame).toString("base64"))),
    found = new Set<string>();
  do {
    page = await right.framesPage(page.cursor);
    for (const frame of page.frames) found.add(Buffer.from(frame).toString("base64"));
  } while (page.hasMore);
  expect(found).toEqual(expected);
  const first = frames[0];
  if (!first) throw new Error("缺少可验证的原事件");
  const variant = JSON.parse(Buffer.from(first).toString());
  variant.mutations[0].fields.title.values[0].value = "同身份歧义";
  const actual = new TextEncoder().encode(canonicalJson(variant));
  await right.receive(actual);
  const newer = await right.framesPage(page.cursor);
  expect(newer.frames.some(frame => Buffer.from(frame).equals(actual))).toBe(true);
  right.driver.db.exec("VACUUM");
  let replay = await right.framesPage(newer.cursor);
  const replayed = new Set<string>();
  do {
    for (const frame of replay.frames) replayed.add(Buffer.from(frame).toString("base64"));
    if (!replay.hasMore) break;
    replay = await right.framesPage(replay.cursor);
  } while (true);
  expect(replayed).toEqual(new Set([...expected, Buffer.from(actual).toString("base64")]));
});

it("同步服务丢失对象后游标失效可从本机耐久日志重建，晚加入仍能读取完整检查点", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-relay-recover-"));
  directories.push(directory);
  let relay = await startLocalReplicaRelay({ database: join(directory, "original.db") });
  relays.push(relay);
  const provider = new LoopbackReplicaProvider(relay.url, relay.token);
  const withoutWatch = {
    get: provider.get.bind(provider),
    putImmutable: provider.putImmutable.bind(provider),
    list: provider.list.bind(provider),
    changes: provider.changes.bind(provider),
  };
  const left = await peer(),
    right = await peer(left.checkpoint());
  stores.push(left, right);
  const sender = new AutomaticReplicaSync(left, withoutWatch, 1, 60000),
    receiver = new AutomaticReplicaSync(right, withoutWatch, 1, 60000);
  syncs.push(sender, receiver);
  await sender.start();
  await receiver.start();
  left.write(db => db.exec("INSERT INTO notes(title,body)VALUES('耐久输入','不能丢失')"));
  await sender.flush();
  await receiver.flush();
  const previous = await provider.changes(`${sender.dataRoot}events/`),
    token = relay.token,
    port = Number(new URL(relay.url).port);
  relays.pop();
  await relay.close();
  relay = await startLocalReplicaRelay({
    database: join(directory, "replacement.db"),
    token,
    port,
  });
  relays.push(relay);
  await vi.waitFor(() =>
    expect(provider.changes(`${sender.dataRoot}events/`, previous.cursor)).rejects.toBeInstanceOf(
      ReplicaProviderCursorExpired
    )
  );
  await sender.flush();
  await receiver.flush();
  const late = await peer(await readReplicaCheckpoint(provider, sender.dataRoot, left.profile));
  stores.push(late);
  const third = new AutomaticReplicaSync(late, withoutWatch, 1, 60000);
  syncs.push(third);
  await third.start();
  expect(visible(late)).toEqual(visible(left));
  expect(visible(right)).toEqual(visible(left));
  expect(left.driver.db.prepare("SELECT body FROM notes").pluck().get()).toBe("不能丢失");
});

it("服务器已保存但上传确认丢失、接收落盘后回执丢失都可重试，不产生第二条业务记录", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-replica-lost-ack-"));
  directories.push(directory);
  const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
  relays.push(relay);
  const provider = new LoopbackReplicaProvider(relay.url, relay.token),
    left = await peer(),
    right = await peer(left.checkpoint());
  stores.push(left, right);
  let loseUpload = true,
    loseReceipt = true;
  const faulty = {
    get: provider.get.bind(provider),
    list: provider.list.bind(provider),
    changes: provider.changes.bind(provider),
    putImmutable: async (name: string, bytes: Uint8Array) => {
      await provider.putImmutable(name, bytes);
      if (name.includes("/events/") && loseUpload) {
        loseUpload = false;
        throw new Error("上传确认丢失");
      }
    },
  };
  const sender = new AutomaticReplicaSync(left, faulty, 1, 60000),
    receiver = new AutomaticReplicaSync(
      {
        configuration: right.configuration,
        profile: right.profile,
        checkpointSource: right.checkpointSource.bind(right),
        frames: right.frames.bind(right),
        framesPage: right.framesPage.bind(right),
        knownEncodings: right.knownEncodings.bind(right),
        backlog: right.backlog.bind(right),
        reconcile: right.reconcile.bind(right),
        onCommitted: right.onCommitted.bind(right),
        receive: async bytes => {
          const result = await right.receive(bytes);
          if (loseReceipt) {
            loseReceipt = false;
            throw new Error("耐久收件回执丢失");
          }
          return result;
        },
      },
      provider,
      1,
      60000
    );
  syncs.push(sender, receiver);
  await sender.start();
  left.write(db => db.exec("INSERT INTO notes(title,body)VALUES('只创建一次','原输入')"));
  await expect(sender.flush()).rejects.toThrow("上传确认丢失");
  await sender.flush();
  await expect(receiver.start()).rejects.toThrow("回执丢失");
  await receiver.flush();
  await sender.flush();
  expect(right.driver.db.prepare("SELECT title,body FROM notes").all()).toEqual([
    { title: "只创建一次", body: "原输入" },
  ]);
  expect(visible(left)).toEqual(visible(right));
  expect(right.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
});

it("没有新修改时慢速同步不会被周期轮询饿死，就绪能够返回且正常写入仍自动传输", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-poll-starvation-"));
  directories.push(directory);
  const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
  relays.push(relay);
  const provider = new LoopbackReplicaProvider(relay.url, relay.token),
    left = await peer();
  stores.push(left);
  // 长会话曾让一次原生同步超过轮询间隔，轮询不断标脏导致 resume 永不返回。
  const slower = {
    get: provider.get.bind(provider),
    putImmutable: provider.putImmutable.bind(provider),
    changes: provider.changes.bind(provider),
    list: async (prefix: string, after?: string) => {
      await vi.advanceTimersByTimeAsync(20);
      return provider.list(prefix, after);
    },
  };
  const sync = new AutomaticReplicaSync(left, slower, 1, 10);
  syncs.push(sync);
  vi.useFakeTimers();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const bounded = new Promise<never>((_, reject) => {
      deadline = setTimeout(() => reject(new Error("周期轮询阻塞就绪")), 500);
    });
    await Promise.race([sync.start(), bounded]);
    if (deadline) clearTimeout(deadline);
    left.write(db => db.exec("INSERT INTO folders(title)VALUES('仍能自动传输')"));
    await sync.flush();
    expect(sync.status.phase).toBe("idle");
    const late = await peer(left.checkpoint());
    stores.push(late);
    const receiver = new AutomaticReplicaSync(late, provider, 1, 60000);
    syncs.push(receiver);
    await receiver.start();
    expect(visible(late)).toEqual(visible(left));
    await receiver.stop();
  } finally {
    if (deadline) clearTimeout(deadline);
    await sync.stop();
    vi.useRealTimers();
  }
});

it("前缀分页只返回自己的 Unicode 对象，不串到相邻路径或最大码点的其他前缀", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-prefix-"));
  directories.push(directory);
  const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
  relays.push(relay);
  const provider = new LoopbackReplicaProvider(relay.url, relay.token),
    data = new Uint8Array([0]);
  const names = [
    "路径/a",
    "路径/😺",
    "路径/\u{10ffff}尾部",
    "路径0/a",
    "路径X/a",
    "\u{10ffff}后缀",
    "\u{10ffff}\u{10ffff}尾部",
  ];
  for (const name of names) await provider.putImmutable(name, data);
  for (const prefix of ["路径/", "\u{10ffff}"]) {
    const found: string[] = [];
    let after: string | undefined;
    do {
      const page = await provider.list(prefix, after);
      found.push(...page.names);
      after = page.next;
    } while (after);
    expect(new Set(found)).toEqual(new Set(names.filter(name => name.startsWith(prefix))));
  }
});

it("提供方游标在两个页面间循环时明确失败，已有离线输入仍保留", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-cursor-cycle-"));
  directories.push(directory);
  const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
  relays.push(relay);
  const provider = new LoopbackReplicaProvider(relay.url, relay.token);
  const source = await peer();
  stores.push(source);
  source.write(db => db.exec("INSERT INTO folders(title)VALUES('离线输入')"));
  const before = source.frames().map(frame => Buffer.from(frame));
  const sync = new AutomaticReplicaSync(
    source,
    {
      get: provider.get.bind(provider),
      putImmutable: provider.putImmutable.bind(provider),
      list: async (prefix, after) => ({
        names: [prefix + "item"],
        next: after === "a" ? "b" : "a",
      }),
    },
    1,
    60000
  );
  syncs.push(sync);
  await expect(sync.start()).rejects.toThrow("分页没有前进");
  expect(source.frames().map(frame => Buffer.from(frame))).toEqual(before);
  expect(source.driver.db.prepare("SELECT title FROM folders").pluck().get()).toBe("离线输入");
});

it("服务端只发送响应头和半个正文时仍受请求期限约束，超大响应不会进入接纳", async () => {
  const started = Promise.withResolvers<void>();
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "application/octet-stream" });
    if (request.url?.endsWith("large")) {
      response.end(Buffer.alloc(32));
      return;
    }
    response.write(Buffer.from([1]));
    started.resolve();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("测试服务未就绪");
  const provider = new LoopbackReplicaProvider(`http://127.0.0.1:${address.port}`, "test-only", {
    timeoutMilliseconds: 25,
    maxObjectBytes: 8,
  });
  vi.useFakeTimers();
  try {
    const timedOut = expect(provider.get("partial")).rejects.toThrow("超时");
    await started.promise;
    await vi.advanceTimersByTimeAsync(25);
    await timedOut;
    await expect(provider.get("large")).rejects.toThrow("预算");
  } finally {
    vi.useRealTimers();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
