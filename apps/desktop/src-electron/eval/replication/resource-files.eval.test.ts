// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { CHUNK_BYTES } from "@tau/db-schema/sync-protocol";
import {
  canonicalJson,
  resourceReferenceId,
  type ReplicaCheckpoint,
  type TablePolicy,
  type TableDefinition,
} from "@tau/db-schema/replication";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { ReplicaResourceFiles } from "../../main/modules/database-replication/resource-files";
import {
  AutomaticReplicaSync,
  libraryObjectRoot,
  type ReplicaObjectProvider,
} from "@tau/database-replication/transport";
import { DesktopReplicaHost } from "../../main/modules/database-replication/host";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";
import { auditMainReplicationCatalog } from "@tau/db-schema/main-replication";
import { exchange } from "./fixture";
import { ensureMainSchema } from "../../main/modules/main-schema";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});
const config = { source: "resources", epoch: "epoch" };
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
function catalogPolicies(catalog: readonly TableDefinition[]): Record<string, TablePolicy> {
  const audit = auditMainReplicationCatalog(catalog);
  return Object.fromEntries(
    catalog.map(table => [
      table.name,
      table.name === "resource_blobs" ? audit.policies[table.name] : { scope: "local" },
    ])
  );
}
const policies = (db: Database.Database) => catalogPolicies(readReplicationCatalog(db));
async function peer(
  path: string,
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  fullReplay = false
) {
  const db = new Database(path);
  db.exec(schema);
  const store = await ReplicaStore.open(
    new ReplicaDriver({}, db),
    { ...config, actor },
    policies(db),
    checkpoint,
    undefined,
    desktopReplicaCodecs,
    { eventWindow: fullReplay ? false : undefined }
  );
  cleanup.push(() => {
    if (db.open) store.close();
  });
  store.reconcile();
  return store;
}
function directory(kind: string) {
  const path = resolve(`../../output/replica-business/${kind}`, randomUUID());
  mkdirSync(path, { recursive: true });
  return path;
}
function memoryProvider() {
  const objects = new Map<string, Uint8Array>(),
    reads: string[] = [],
    writes: string[] = [];
  const provider: ReplicaObjectProvider = {
    async get(name) {
      reads.push(name);
      return objects.get(name) && new Uint8Array(objects.get(name) ?? []);
    },
    async putImmutable(name, bytes) {
      writes.push(name);
      const known = objects.get(name);
      if (known && hash(known) !== hash(bytes)) throw new Error("immutable conflict");
      objects.set(name, new Uint8Array(bytes));
    },
    async list(prefix) {
      return { names: [...objects.keys()].filter(name => name.startsWith(prefix)).sort() };
    },
  };
  return { objects, reads, writes, provider };
}

it("分片上传中断、坏片与晚到补片后从原文件继续，只有完整校验后才报告可用", async () => {
  const path = directory("resource-files-recovery"),
    remote = memoryProvider(),
    left = await peer(join(path, "left.db"), "left"),
    right = await peer(join(path, "right.db"), "right", left.checkpoint());
  const input = join(path, "input.bin"),
    bytes = Buffer.concat([
      Buffer.alloc(CHUNK_BYTES, 11),
      Buffer.alloc(CHUNK_BYTES, 22),
      Buffer.alloc(257, 33),
    ]);
  writeFileSync(input, bytes);
  const source = new ReplicaResourceFiles(left, join(path, "left-files"), remote.provider),
    reference = await source.importFile(input);
  const before = left.frames();
  expect(await source.importFile(input)).toBe(reference);
  expect(left.frames()).toEqual(before);
  const changes = left.driver.db.prepare("SELECT total_changes()").pluck().get();
  for (let read = 0; read < 3; read++) {
    const resolved = await source.resolve(reference);
    if (!resolved) throw new Error("已保全原件没有就绪");
    expect(hash(readFileSync(resolved))).toBe(hash(bytes));
  }
  expect(left.driver.db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
  await exchange(left, right, true);
  const id = resourceReferenceId(reference),
    manifest = JSON.parse(
      String(
        right.driver.db.prepare("SELECT manifest FROM resource_blobs WHERE id=?").pluck().get(id)
      )
    );
  expect(right.driver.db.prepare("SELECT count(*) FROM resource_local_files").pluck().get()).toBe(
    0n
  );
  const put = remote.provider.putImmutable;
  let fail = true;
  remote.provider.putImmutable = async (name, data) => {
    if (name.includes(manifest.chunks[1].sha256) && fail) throw new Error("upload interrupted");
    return put(name, data);
  };
  await expect(source.transfer(reference)).rejects.toThrow("upload interrupted");
  let receiver = new ReplicaResourceFiles(right, join(path, "right-files"), remote.provider);
  expect(await receiver.transfer(reference)).toBe(false);
  expect(await receiver.resolve(reference)).toBeUndefined();
  const retained = join(path, "right-files", "chunks", `${manifest.chunks[0].sha256}.part`);
  expect(hash(readFileSync(retained))).toBe(hash(bytes.subarray(0, CHUNK_BYTES)));
  const chunkTwo = `${libraryObjectRoot(config.source, config.epoch)}resources/chunks/${manifest.chunks[1].sha256}.bin`;
  remote.objects.set(chunkTwo, new Uint8Array(CHUNK_BYTES).fill(44));
  receiver = new ReplicaResourceFiles(right, join(path, "right-files"), remote.provider);
  await expect(receiver.transfer(reference)).rejects.toThrow("校验失败");
  expect(await receiver.resolve(reference)).toBeUndefined();
  remote.objects.delete(chunkTwo);
  fail = false;
  await source.transfer(reference);
  const firstReads = remote.reads.filter(name => name.includes(manifest.chunks[0].sha256)).length;
  expect(await receiver.transfer(reference)).toBe(true);
  expect(remote.reads.filter(name => name.includes(manifest.chunks[0].sha256)).length).toBe(
    firstReads
  );
  const restored = await receiver.resolve(reference);
  if (!restored) throw new Error("资源仍未就绪");
  expect(hash(readFileSync(restored))).toBe(hash(bytes));
  writeFileSync(restored, Buffer.alloc(bytes.length, 55));
  expect(await receiver.resolve(reference)).toBeUndefined();
  expect(await receiver.transfer(reference)).toBe(true);
  expect(hash(readFileSync(restored))).toBe(hash(bytes));
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
  expect(right.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
  expect(right.driver.db.pragma("foreign_key_check")).toEqual([]);
  writeFileSync(
    join(path, "summary.json"),
    JSON.stringify(
      {
        path,
        sourceBytes: bytes.length,
        reference,
        fragments: 3,
        resumedFromVerifiedChunk: true,
        damagedChunkRejected: true,
        damagedFileRepaired: true,
        fullObjectiveComplete: false,
      },
      null,
      2
    )
  );
});

it("来源清单提交失败或资料库取消时不产生半份资源，空文件与元数据伪造也保持契约", async () => {
  const path = directory("resource-files-transaction"),
    remote = memoryProvider(),
    store = await peer(join(path, "main.db"), "left"),
    files = new ReplicaResourceFiles(store, join(path, "files"), remote.provider),
    input = join(path, "input.bin");
  writeFileSync(input, Buffer.from("原始资源"));
  store.driver.db.exec(
    "CREATE TEMP TRIGGER fail_resource BEFORE INSERT ON resource_blobs BEGIN SELECT RAISE(ABORT,'resource commit interrupted');END"
  );
  await expect(files.importFile(input)).rejects.toThrow("resource commit interrupted");
  expect(store.driver.db.prepare("SELECT count(*) FROM resource_blobs").pluck().get()).toBe(0n);
  expect(store.frames()).toEqual([]);
  store.driver.db.exec("DROP TRIGGER fail_resource");
  let canceled = false;
  await expect(
    files.importFile(input, () => {
      if (canceled) throw new Error("scope canceled");
      canceled = true;
    })
  ).rejects.toThrow("scope canceled");
  expect(store.frames()).toEqual([]);
  const reference = await files.importFile(input),
    id = resourceReferenceId(reference),
    before = canonicalJson(store.logicalRows());
  expect(() =>
    store.write(db =>
      db
        .prepare("UPDATE resource_blobs SET manifest=json_set(manifest,'$.size',99) WHERE id=?")
        .run(id)
    )
  ).toThrow();
  expect(canonicalJson(store.logicalRows())).toBe(before);
  const forged = JSON.parse(
    String(
      store.driver.db.prepare("SELECT manifest FROM resource_blobs WHERE id=?").pluck().get(id)
    )
  );
  forged.rootHash = "0".repeat(64);
  expect(() =>
    store.write(db =>
      db
        .prepare("INSERT INTO resource_blobs VALUES(?,?)")
        .run(forged.rootHash, JSON.stringify(forged))
    )
  ).toThrow("清单");
  expect(canonicalJson(store.logicalRows())).toBe(before);
  expect(() =>
    store.write(db => db.prepare("DELETE FROM resource_blobs WHERE id=?").run(id))
  ).toThrow();
  writeFileSync(input, Buffer.alloc(0));
  const empty = await files.importFile(input);
  expect(empty).not.toBe(reference);
  expect(await files.transfer(empty)).toBe(true);
  const resolved = await files.resolve(empty);
  if (!resolved) throw new Error("空文件没有就绪");
  expect(statSync(resolved).size).toBe(0);
});

it("正式宿主通过实际 HTTP 自动同步清单与文件，重开从同一资源身份恢复并保留原连接", async () => {
  const path = directory("resource-host-http"),
    relay = await startLocalReplicaRelay({ database: join(path, "relay.db") });
  cleanup.push(() => relay.close());
  const sender = new DesktopReplicaHost(() => undefined),
    receiver = new DesktopReplicaHost(() => undefined);
  cleanup.push(() => sender.close("library"));
  cleanup.push(() => receiver.close("library"));
  const sourceDb = new Database(join(path, "sender.db"));
  sourceDb.exec(schema);
  const targetDb = new Database(join(path, "receiver.db"));
  targetDb.exec(schema);
  const sourceIdentity = randomUUID(),
    targetIdentity = randomUUID();
  sourceDb.function("resource_connection_identity", () => sourceIdentity);
  targetDb.function("resource_connection_identity", () => targetIdentity);
  const registration = (actor: string) => ({
    configuration: { ...config, actor },
    schemaRevision: 1,
    join: false,
    provider: async () => new LoopbackReplicaProvider(relay.url, relay.token),
    policies: catalogPolicies,
    resourceDirectory: join(path, `${actor}-files`),
  });
  sender.register("library", registration("sender"));
  receiver.register("library", registration("receiver"));
  const sourceConnection = await sender.open("library", sourceDb, {
    databaseName: "library",
    connectionId: "source-original",
  });
  await sender.start("library");
  // 目标通过正式共同检查点加入，不能把独立新库按表名拼接。
  receiver.register("library", { ...registration("receiver"), join: true });
  const targetConnection = await receiver.open("library", targetDb, {
    databaseName: "library",
    connectionId: "target-original",
  });
  await receiver.start("library");
  const input = join(path, "business.bin");
  writeFileSync(input, Buffer.from("HTTP实际资源".repeat(8192)));
  const reference = await sender.importResource("library", input);
  await vi.waitFor(
    async () => {
      expect(await receiver.resolveResource("library", reference)).toBeDefined();
    },
    { timeout: 20000, interval: 50 }
  );
  const output = await receiver.resolveResource("library", reference);
  if (!output) throw new Error("HTTP资源缺失");
  expect(hash(readFileSync(output))).toBe(hash(readFileSync(input)));
  expect(sourceConnection.prepare("SELECT resource_connection_identity()").pluck().get()).toBe(
    sourceIdentity
  );
  expect(targetConnection.prepare("SELECT resource_connection_identity()").pluck().get()).toBe(
    targetIdentity
  );
  await receiver.close("library");
  const reopened = new Database(join(path, "receiver.db"));
  reopened.exec(schema);
  await receiver.open("library", reopened, {
    databaseName: "library",
    connectionId: "target-reopened",
  });
  await receiver.start("library");
  expect(await receiver.resolveResource("library", reference)).toBe(output);
  writeFileSync(
    join(path, "summary.json"),
    JSON.stringify(
      {
        path,
        reference,
        actualHttp: true,
        productionHost: true,
        reopened: true,
        sourcePathAbsentFromWire: true,
        fullObjectiveComplete: false,
      },
      null,
      2
    )
  );
  writeFileSync(
    "../../output/replica-business/resource-host-http-latest.json",
    JSON.stringify({ path, reference }, null, 2)
  );
}, 60000);

it.runIf(Boolean(process.env.TAU_REPLICA_RESOURCE_SOURCE))(
  "真实本机资源只读导入，经三端 HTTP 传输和重开后逐字节一致",
  async () => {
    const source = process.env.TAU_REPLICA_RESOURCE_SOURCE;
    if (!source) throw new Error("缺少只读资源目录");
    const path = directory("resource-files-business"),
      relay = await startLocalReplicaRelay({ database: join(path, "relay.db") });
    cleanup.push(() => relay.close());
    const left = await peer(join(path, "left.db"), "left"),
      right = await peer(join(path, "right.db"), "right", left.checkpoint()),
      third = await peer(join(path, "third.db"), "third", left.checkpoint());
    const provider = new LoopbackReplicaProvider(relay.url, relay.token),
      files = new ReplicaResourceFiles(left, join(path, "left-files"), provider);
    const sample = readdirSync(source)
      .map(name => join(source, name))
      .filter(
        file =>
          statSync(file).isFile() &&
          statSync(file).size > 0 &&
          statSync(file).size <= 32 * 1024 * 1024
      )
      .sort((a, b) => statSync(b).size - statSync(a).size)
      .slice(0, 8);
    expect(sample.length).toBeGreaterThan(0);
    const records: { reference: string; hash: string; size: number }[] = [];
    for (const input of sample) {
      const originalHash = hash(readFileSync(input)),
        reference = await files.importFile(input);
      expect(hash(readFileSync(input))).toBe(originalHash);
      records.push({ reference, hash: originalHash, size: statSync(input).size });
    }
    const syncs = [left, right, third].map((store, at) => {
      const resources = new ReplicaResourceFiles(
        store,
        join(path, `${["left", "right", "third"][at]}-files`),
        new LoopbackReplicaProvider(relay.url, relay.token)
      );
      const sync = new AutomaticReplicaSync(
        store,
        new LoopbackReplicaProvider(relay.url, relay.token),
        1,
        60000,
        check => resources.sync(check, 16)
      );
      cleanup.push(() => sync.stop());
      return { sync, resources };
    });
    for (const { sync } of syncs) await sync.start();
    for (const { sync } of syncs) await sync.flush();
    for (const { resources } of syncs)
      for (const expected of records) {
        const local = await resources.resolve(expected.reference);
        if (!local) throw new Error("实际资源未就绪");
        expect(hash(readFileSync(local))).toBe(expected.hash);
      }
    for (const { sync } of syncs) await sync.stop();
    right.close();
    const reopened = await peer(join(path, "right.db"), "right");
    const restoredFiles = new ReplicaResourceFiles(reopened, join(path, "right-files"), provider);
    for (const expected of records) {
      const local = await restoredFiles.resolve(expected.reference);
      if (!local) throw new Error("重开后的实际资源未就绪");
      expect(hash(readFileSync(local))).toBe(expected.hash);
    }
    for (const store of [left, reopened, third]) {
      expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(left.logicalRows()));
      expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
    }
    for (const input of sample)
      expect(hash(readFileSync(input))).toBe(records[sample.indexOf(input)]?.hash);
    const report = {
      path,
      resources: records,
      files: records.length,
      bytes: records.reduce((sum, item) => sum + item.size, 0),
      peers: 3,
      actualHttp: true,
      sourceUnchanged: true,
      fullObjectiveComplete: false,
    };
    writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      "../../output/replica-business/resource-files-business-latest.json",
      JSON.stringify(report, null, 2)
    );
  },
  180000
);

it.runIf(process.env.TAU_RESOURCE_FILES_STRESS === "1")(
  "多端资源分片复用在迟到、坏片、清单回滚与重开后收敛且独立附件继续",
  async () => {
    const path = directory("resource-files-pressure"),
      relay = await startLocalReplicaRelay({ database: join(path, "relay.db") });
    cleanup.push(() => relay.close());
    const provider = new LoopbackReplicaProvider(relay.url, relay.token),
      left = await peer(join(path, "left.db"), "left"),
      checkpoint = left.checkpoint();
    let right = await peer(join(path, "right.db"), "right", checkpoint);
    const third = await peer(join(path, "third.db"), "third", checkpoint),
      oracle = await peer(join(path, "oracle.db"), "oracle", checkpoint, true);
    const source = new ReplicaResourceFiles(left, join(path, "left-files"), provider),
      records: { reference: string; hash: string; size: number }[] = [];
    const common = Buffer.alloc(CHUNK_BYTES, 73);
    let sourceRollbacks = 0;
    for (let at = 0; at < 24; at++) {
      const input = join(path, "input.bin"),
        bytes = Buffer.concat([common, Buffer.alloc(1024 + at, at)]);
      writeFileSync(input, bytes);
      if (at % 6 === 0) {
        left.driver.db.exec(
          "CREATE TEMP TRIGGER fail_resource BEFORE INSERT ON resource_blobs BEGIN SELECT RAISE(ABORT,'pressure import rollback');END"
        );
        await expect(source.importFile(input)).rejects.toThrow("pressure import rollback");
        left.driver.db.exec("DROP TRIGGER fail_resource");
        sourceRollbacks++;
      }
      records.push({
        reference: await source.importFile(input),
        hash: hash(bytes),
        size: bytes.length,
      });
    }
    await exchange(left, right, true);
    await exchange(left, third, true);
    await exchange(left, oracle, true);
    for (const record of records) expect(await source.transfer(record.reference)).toBe(true);
    const delayed = new Set<string>(),
      corrupt = new Set<string>(),
      reads: string[] = [];
    for (const [at, record] of records.entries()) {
      const manifest = JSON.parse(
        String(
          left.driver.db
            .prepare("SELECT manifest FROM resource_blobs WHERE id=?")
            .pluck()
            .get(resourceReferenceId(record.reference))
        )
      );
      if (at % 6 === 0) delayed.add(manifest.chunks[1].sha256);
      if (at % 6 === 1) corrupt.add(manifest.chunks[1].sha256);
    }
    const faultedProvider: ReplicaObjectProvider = {
      ...provider,
      get: async name => {
        reads.push(name);
        const key = name.slice(name.lastIndexOf("/") + 1, -4);
        if (delayed.has(key)) return;
        if (corrupt.has(key)) return new Uint8Array([0, 1, 2]);
        return provider.get(name);
      },
      putImmutable: provider.putImmutable.bind(provider),
      list: provider.list.bind(provider),
    };
    let receiving = new ReplicaResourceFiles(right, join(path, "right-files"), faultedProvider),
      bad = 0,
      waiting = 0,
      ready = 0;
    for (const record of records) {
      try {
        if (await receiving.transfer(record.reference)) ready++;
        else waiting++;
      } catch (error) {
        expect(String(error)).toContain("校验失败");
        bad++;
      }
    }
    expect(ready).toBe(16);
    expect(waiting).toBe(4);
    expect(bad).toBe(4);
    expect(right.driver.db.prepare("SELECT count(*) FROM resource_local_files").pluck().get()).toBe(
      16n
    );
    right.close();
    right = await peer(join(path, "right.db"), "right");
    delayed.clear();
    corrupt.clear();
    receiving = new ReplicaResourceFiles(right, join(path, "right-files"), faultedProvider);
    const commonReads = reads.filter(name => name.includes(hash(common))).length;
    const thirdFiles = new ReplicaResourceFiles(third, join(path, "third-files"), provider);
    for (const record of records) {
      expect(await receiving.transfer(record.reference)).toBe(true);
      expect(await thirdFiles.transfer(record.reference)).toBe(true);
      for (const files of [receiving, thirdFiles]) {
        const local = await files.resolve(record.reference);
        if (!local) throw new Error("压力附件未就绪");
        expect(hash(readFileSync(local))).toBe(record.hash);
      }
    }
    expect(reads.filter(name => name.includes(hash(common))).length).toBe(commonReads);
    let progress = await receiving.sync(() => undefined, 4);
    for (let page = 1; page < Math.ceil(records.length / 4); page++)
      progress = await receiving.sync(() => undefined, 4);
    expect(progress.pending).toBe(0);
    expect((await receiving.sync(() => undefined, 4)).pending).toBe(0);
    for (const store of [left, right, third, oracle]) {
      expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(oracle.logicalRows()));
      expect(store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
      expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
    }
    const report = {
      path,
      records,
      files: records.length,
      totalLogicalBytes: records.reduce((sum, record) => sum + record.size, 0),
      sourceRollbacks,
      delayedChunks: 4,
      corruptChunks: 4,
      independentFilesCompleted: 16,
      reopened: true,
      commonChunkReusedAfterReopen: true,
      peers: 3,
      completeReplayOracle: true,
      fullObjectiveComplete: false,
    };
    writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      "../../output/replica-business/resource-files-pressure-latest.json",
      JSON.stringify(report, null, 2)
    );
  },
  240000
);

it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "真实旧库添加资源与历史清单时原正文和历史保全，升级中断后原复制队列能完整重试",
  async () => {
    const sourceFile = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!sourceFile) throw new Error("缺少只读资料来源");
    const path = directory("resource-schema-business"),
      source = new Database(sourceFile, { readonly: true, fileMustExist: true });
    const before = source
        .prepare(
          "SELECT id,create_time,update_time,content,count,ref_count FROM contents ORDER BY id"
        )
        .all(),
      sourceHash = hash(readFileSync(sourceFile));
    try {
      await source.backup(join(path, "main.db"));
    } finally {
      source.close();
    }
    const db = new Database(join(path, "main.db"));
    cleanup.push(() => {
      db.close();
    });
    ensureMainSchema(db);
    expect(
      db
        .prepare(
          "SELECT id,create_time,update_time,content,count,ref_count FROM contents ORDER BY id"
        )
        .all()
    ).toEqual(before);
    db.exec(`INSERT INTO content_history_versions(id,document_id,sequence,version_key,checkpoint,metadata,state)
      SELECT json_array(document_id,'base:upgrade-probe'),document_id,COALESCE((SELECT MAX(sequence)+1 FROM content_history_versions v WHERE v.document_id=d.document_id),0),'base:upgrade-probe',1,'{"kind":"baseline","operationId":"upgrade-probe"}',x'0102FF'
      FROM content_documents d ORDER BY content_id LIMIT 1`);
    const archive = () => db.prepare("SELECT * FROM content_history_versions ORDER BY id").all(),
      archived = archive();
    expect(archived.length).toBeGreaterThan(0);
    db.exec(
      "DROP TABLE content_history_resources;DROP TABLE resource_local_files;DROP TABLE resource_blobs;DELETE FROM schema_meta WHERE key='main_schema_hash';INSERT INTO replica_state VALUES('main','source','epoch','profile','actor',1,1,1,x'CAFE',x'BEEF');INSERT INTO replica_events(id,actor,sequence,lamport,payload)VALUES('actor#1','actor',1,1,x'00FF');INSERT INTO replica_outbox VALUES('actor#1');CREATE TEMP TRIGGER resource_schema_fail BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'resource schema interrupted');END;"
    );
    expect(() => ensureMainSchema(db)).toThrow("resource schema interrupted");
    expect(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name='resource_blobs'").get()
    ).toBeUndefined();
    expect(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name='content_history_resources'").get()
    ).toBeUndefined();
    expect(archive()).toEqual(archived);
    db.exec("DROP TRIGGER resource_schema_fail");
    ensureMainSchema(db);
    ensureMainSchema(db);
    expect(archive()).toEqual(archived);
    expect(db.prepare("SELECT version_id FROM content_history_resources").all()).toEqual([]);
    expect(
      db.prepare("SELECT hex(payload) FROM replica_events WHERE id='actor#1'").pluck().get()
    ).toBe("00FF");
    expect(db.prepare("SELECT event_id FROM replica_outbox").pluck().all()).toEqual(["actor#1"]);
    expect(
      db
        .prepare(
          "SELECT id,create_time,update_time,content,count,ref_count FROM contents ORDER BY id"
        )
        .all()
    ).toEqual(before);
    expect(hash(readFileSync(sourceFile))).toBe(sourceHash);
    const report = {
      path,
      originalContents: before.length,
      sourceHash,
      sourceUnchanged: true,
      upgradeRollback: true,
      pendingQueuePreserved: true,
      historicalRowsPreserved: archived.length,
      historyInventoryAdditive: true,
      fullObjectiveComplete: false,
    };
    writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      "../../output/replica-business/resource-schema-business-latest.json",
      JSON.stringify(report, null, 2)
    );
  },
  90000
);
