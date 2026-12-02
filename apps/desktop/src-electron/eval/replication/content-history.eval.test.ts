// @vitest-environment node
import { afterEach, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import * as Y from "yjs";
import { createHash, randomUUID } from "node:crypto";
import { createTestDocument } from "@tau/collaboration/src/testing/node-document";
import { NodeTree, readNodeDocument } from "@tau/collaboration";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import HISTORY_SQL from "@tau/db-schema/schema/main/14_content_history_versions.sql?raw";
import {
  contentHistoryReplicationPolicy,
  historyRetirementReplicationPolicy,
} from "@tau/db-schema/schema/main/14_content_history_versions.replication";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { decodeHistoryPayload } from "../../main/modules/history-payload";
import { retainLibraryHistory } from "../../main/modules/content-runtime/history-retention";
import type { ReplicaCheckpoint, TablePolicy } from "@tau/db-schema/replication";
import { upgradeContentHistory } from "../../main/modules/main-content-history";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { historyReplicaProjection } from "@tau/database-replication/main/history-projection";
import { CollaborationLocalStore } from "../../main/modules/collaboration/local-store";
import {
  captureLibraryHistory,
  LibraryHistory,
} from "../../main/modules/content-runtime/library-history";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { NativeReplicaEndpoint } from "../../main/modules/database-replication/native-endpoint";
import { binding } from "./fixture";
import { standaloneImage } from "@tau/database-replication/physical";

const directories: string[] = [],
  databases: Database.Database[] = [],
  stores: ReplicaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
  for (const db of databases.splice(0)) if (db.open) db.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
function directory(preserve = false) {
  if (preserve) {
    const path = resolve("../../output/replica-business/history-retirement-pressure", randomUUID());
    mkdirSync(path, { recursive: true });
    return path;
  }
  const path = mkdtempSync(join(tmpdir(), "tau-history-contract-"));
  directories.push(path);
  return path;
}
function open(path = ":memory:") {
  const db = new Database(path);
  databases.push(db);
  return db;
}
const legacy = `CREATE TABLE content_history_versions (
  document_id TEXT NOT NULL REFERENCES content_documents(document_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,version_key TEXT NOT NULL,previous_key TEXT,target_key TEXT,
  checkpoint INTEGER NOT NULL CHECK(checkpoint IN(0,1)),metadata TEXT NOT NULL,
  state BLOB NOT NULL CHECK(length(state) BETWEEN 1 AND 8388608),
  PRIMARY KEY(document_id,sequence),UNIQUE(document_id,version_key),
  FOREIGN KEY(document_id,previous_key) REFERENCES content_history_versions(document_id,version_key) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(document_id,target_key) REFERENCES content_history_versions(document_id,version_key) DEFERRABLE INITIALLY DEFERRED,
  CHECK(json_extract(metadata,'$.kind')='baseline' OR previous_key IS NOT NULL));`;
function old(db: Database.Database) {
  db.exec(
    "CREATE TABLE content_documents(content_id INTEGER NOT NULL PRIMARY KEY, document_id TEXT NOT NULL UNIQUE); INSERT INTO content_documents VALUES(1,'doc');" +
      legacy
  );
  db.exec(`INSERT INTO content_history_versions VALUES('doc',9,'base',NULL,NULL,1,'{"kind":"baseline","time":0}',x'00ff');
    INSERT INTO content_history_versions VALUES('doc',12,'edit','base',NULL,0,'{"kind":"edit","actorName":"真实作者","time":1}',x'0100');
    INSERT INTO content_history_versions VALUES('doc',18,'undo','edit','edit',0,'{"kind":"undo","target":12,"time":2}',x'0200');
    CREATE VIEW history_consumer AS SELECT document_id,sequence,state FROM content_history_versions;
    CREATE TRIGGER history_consumer_guard BEFORE UPDATE OF state ON content_history_versions BEGIN SELECT RAISE(ABORT,'protected'); END;`);
}
const material = (db: Database.Database) =>
  db
    .prepare(
      "SELECT rowid,document_id,sequence,version_key,checkpoint,hex(CAST(metadata AS BLOB)),hex(state) FROM content_history_versions ORDER BY rowid"
    )
    .raw()
    .all();
it("旧历史升级保留每行原字节、序号与依赖对象，失败不留下半张新表", () => {
  const db = open();
  old(db);
  const before = material(db);
  expect(() =>
    db.transaction(() => {
      upgradeContentHistory(db);
      throw new Error("interrupted");
    })()
  ).toThrow("interrupted");
  expect(material(db)).toEqual(before);
  expect(
    db.prepare("SELECT name FROM sqlite_schema WHERE name='_tau_history_versions'").all()
  ).toEqual([]);
  db.transaction(() => upgradeContentHistory(db))();
  expect(material(db)).toEqual(before);
  expect(
    db
      .prepare(
        "SELECT previous_id,target_id FROM content_history_versions WHERE version_key='undo'"
      )
      .get()
  ).toEqual({ previous_id: '["doc","edit"]', target_id: '["doc","edit"]' });
  expect(db.prepare("SELECT count(*) FROM history_consumer").pluck().get()).toBe(3);
  expect(() =>
    db.prepare("UPDATE content_history_versions SET state=x'03' WHERE version_key='edit'").run()
  ).toThrow("protected");
  expect(db.pragma("foreign_key_check")).toEqual([]);
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  db.transaction(() => upgradeContentHistory(db))();
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});
function encodedHistory(db: Database.Database) {
  db.exec(
    "CREATE TABLE library_identity(id INTEGER PRIMARY KEY,source_id TEXT);INSERT INTO library_identity VALUES(1,'legacy-source');CREATE TABLE content_documents(content_id INTEGER NOT NULL PRIMARY KEY,document_id TEXT NOT NULL UNIQUE);INSERT INTO content_documents VALUES(1,'doc');" +
      legacy.replaceAll("state", "payload").replace("payload BLOB NOT NULL", "payload BLOB")
  );
  db.exec(
    "ALTER TABLE content_history_versions ADD COLUMN payload_codec TEXT NOT NULL DEFAULT 'raw';ALTER TABLE content_history_versions ADD COLUMN retired INTEGER NOT NULL DEFAULT 0"
  );
  const state = Buffer.from("原历史🙂".repeat(100)),
    header = Buffer.alloc(36);
  header.writeUInt32LE(state.length);
  createHash("sha256").update(state).digest().copy(header, 4);
  db.prepare(
    "INSERT INTO content_history_versions VALUES('doc',8,'base',NULL,NULL,1,?,?,'gzip-v1',0)"
  ).run('{"kind":"baseline","time":10}', Buffer.concat([header, gzipSync(state)]));
  db.exec(
    `INSERT INTO content_history_versions VALUES('doc',18,'retired','base',NULL,0,'{"kind":"edit","time":11}',NULL,'raw',1)`
  );
  return state;
}
it("旧压缩和退役历史先逐字节保全，解码失败回滚原表与保全记录", () => {
  const db = open(),
    state = encodedHistory(db);
  const original = db
    .prepare("SELECT hex(payload) FROM content_history_versions WHERE sequence=8")
    .pluck()
    .get() as string;
  db.exec("UPDATE content_history_versions SET payload=x'00' WHERE sequence=8");
  expect(() => db.transaction(() => upgradeContentHistory(db))()).toThrow(
    "HISTORY_PAYLOAD_INVALID"
  );
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='recovery_records'").all()).toEqual(
    []
  );
  expect(
    db.prepare("SELECT hex(payload) FROM content_history_versions WHERE sequence=8").pluck().get()
  ).toBe("00");
  db.prepare("UPDATE content_history_versions SET payload=? WHERE sequence=8").run(
    Buffer.from(original, "hex")
  );
  db.transaction(() => upgradeContentHistory(db))();
  expect(
    db.prepare("SELECT state FROM content_history_versions WHERE sequence=8").pluck().get()
  ).toEqual(state);
  expect(
    db.prepare("SELECT state,retired FROM content_history_versions WHERE sequence=18").get()
  ).toEqual({ state: null, retired: 1 });
  const archive = new RecoveryRowStore(db, "legacy-source", new Set(["content_history_versions"]));
  for (const id of db.prepare("SELECT id FROM recovery_records").pluck().all() as string[])
    archive.verify(id);
  expect(db.prepare("SELECT COUNT(*) FROM recovery_records").pluck().get()).toBe(2);
  expect(new LibraryHistory(db).list("doc").map(entry => entry.kind)).toEqual(["baseline"]);
});
it.runIf(process.env.TAU_REPLICA_MOBILE_PEER === "1").each([false, true])(
  "真实 Rust 开库升级与桌面逐行一致，保留已存在的历史显示序号",
  encoded => {
    const path = directory(),
      filename = join(path, "old.db"),
      db = open(filename);
    if (encoded) encodedHistory(db);
    else old(db);
    const reference = new Database(standaloneImage(db.serialize()));
    databases.push(reference);
    reference.transaction(() => upgradeContentHistory(reference))();
    const before = material(reference);
    db.close();
    const schema = join(path, "schema.sql");
    writeFileSync(
      schema,
      "CREATE TABLE content_documents(content_id INTEGER NOT NULL PRIMARY KEY, document_id TEXT NOT NULL UNIQUE);" +
        HISTORY_SQL
    );
    const result = spawnSync(
      resolve("../../output/native-database-sync/rust-target/debug/tau-replica-mobile-peer.exe"),
      ["--upgrade-keys", filename, schema],
      { encoding: "utf8", windowsHide: true }
    );
    expect(result.status, result.stderr).toBe(0);
    const upgraded = open(filename);
    expect(material(upgraded)).toEqual(before);
    if (encoded)
      expect(
        upgraded
          .prepare(
            "SELECT id,hex(data) AS data FROM recovery_record_parts JOIN recovery_records ON record_id=id ORDER BY id,part_index"
          )
          .all()
      ).toEqual(
        reference
          .prepare(
            "SELECT id,hex(data) AS data FROM recovery_record_parts JOIN recovery_records ON record_id=id ORDER BY id,part_index"
          )
          .all()
      );
    expect(upgraded.pragma("foreign_key_check")).toEqual([]);
  }
);

it("旧压缩备份恢复原版本且保留压缩原件，退役空载荷仍能再次保全", () => {
  const path = directory(),
    db = open();
  db.exec(MAIN_SQL);
  db.exec(
    "INSERT INTO library_identity(id,source_id,baseline_id,create_time)VALUES(1,'library','original',0);INSERT INTO contents(id,create_time,update_time,content,count,ref_count)VALUES(1,1,1,'[]',0,1);INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision)VALUES(1,'doc',4,'[]','body');"
  );
  const cache = new CollaborationLocalStore(path),
    raw = Buffer.from([0, 0]),
    header = Buffer.alloc(36);
  header.writeUInt32LE(raw.length);
  createHash("sha256").update(raw).digest().copy(header, 4);
  const payload = Buffer.concat([header, gzipSync(raw)]),
    scope = JSON.stringify(["library", "doc"]);
  try {
    cache.db.exec(
      "CREATE TABLE library_history_backup(cache_id TEXT NOT NULL,sequence INTEGER NOT NULL,version_key TEXT NOT NULL,previous_key TEXT,target_key TEXT,checkpoint INTEGER NOT NULL,metadata TEXT NOT NULL,state BLOB NOT NULL,payload_codec TEXT NOT NULL DEFAULT 'raw',PRIMARY KEY(cache_id,version_key))"
    );
    cache.db
      .prepare(
        "INSERT INTO library_history_backup VALUES(?,0,'old',NULL,NULL,1,'{\"kind\":\"baseline\",\"time\":0}',?,'gzip-v1')"
      )
      .run(scope, payload);
    captureLibraryHistory(db, cache, undefined, true);
    const restored = db
      .prepare("SELECT state,payload_codec FROM content_history_versions WHERE version_key='old'")
      .get() as { state: Buffer; payload_codec: string };
    expect(decodeHistoryPayload(restored.payload_codec, restored.state)).toEqual(raw);
    expect(restored.state).toEqual(payload);
    expect(
      cache.db
        .prepare("SELECT state FROM library_history_backup WHERE version_key='old'")
        .pluck()
        .get()
    ).toEqual(payload);
    db.exec(
      `INSERT INTO content_history_versions(id,document_id,sequence,version_key,previous_id,checkpoint,metadata,state,retired)VALUES(json_array('doc','marker'),'doc',1,'marker',json_array('doc','old'),0,'{"kind":"edit","time":1}',NULL,1)`
    );
    captureLibraryHistory(db, cache, undefined, true);
    expect(
      cache.db
        .prepare("SELECT state,retired FROM library_history_backup WHERE version_key='marker'")
        .get()
    ).toEqual({ state: null, retired: 1 });
    db.exec(
      "INSERT INTO content_history_retirements SELECT id,document_id,version_key FROM content_history_versions WHERE version_key='old'"
    );
    captureLibraryHistory(db, cache, undefined, true);
    db.exec("DELETE FROM content_history_versions;DELETE FROM content_history_retirements");
    captureLibraryHistory(db, cache);
    expect(
      db
        .prepare("SELECT version_key FROM content_history_retirements WHERE version_key='old'")
        .get()
    ).toEqual({ version_key: "old" });
    expect(new LibraryHistory(db).list("doc")).toEqual([]);
    expect(
      db
        .prepare("SELECT state,retired FROM content_history_versions WHERE version_key='marker'")
        .get()
    ).toEqual({ state: null, retired: 1 });
  } finally {
    cache.db.close();
  }
});

async function peer(checkpoint?: ReplicaCheckpoint, filename = ":memory:", fullReplay = false) {
  const db = open(filename);
  db.exec(MAIN_SQL);
  db.pragma("journal_mode=WAL");
  db.pragma("foreign_keys=ON");
  db.exec(
    "INSERT OR IGNORE INTO library_identity(id,source_id,baseline_id,create_time)VALUES(1,'history-contract','original',0)"
  );
  const policies: Record<string, TablePolicy> = Object.fromEntries(
    readReplicationCatalog(db).map(table => [table.name, { scope: "local" }])
  );
  // The storage contract uses the real history DDL; unrelated body projections remain outside this profile.
  const catalog = readReplicationCatalog(db);
  const triggers = (name: string) => {
    const table = catalog.find(table => table.name === name);
    if (!table) throw new Error(`缺少历史依赖表: ${name}`);
    return Object.fromEntries(
      table.triggers.map(trigger => [trigger.name, "notification" as const])
    );
  };
  policies.contents = {
    triggerRoles: triggers("contents"),
  };
  policies.content_documents = {
    identity: "natural",
    triggerRoles: triggers("content_documents"),
  };
  policies.content_history_versions = contentHistoryReplicationPolicy;
  policies.content_history_retirements = historyRetirementReplicationPolicy;
  const store = await ReplicaStore.open(
    new ReplicaDriver({}, db),
    { source: "history-contract", epoch: "epoch", actor: filename },
    policies,
    checkpoint,
    undefined,
    standardReplicaCodecs,
    { eventWindow: fullReplay ? false : undefined, projector: historyReplicaProjection }
  );
  stores.push(store);
  store.reconcile();
  return store;
}
it("并发历史序号碰撞、乱序重复和重开后，来源作者与各分支正文仍逐版回放", async () => {
  const path = directory(process.env.TAU_HISTORY_SYNC_STRESS === "1"),
    a = await peer(undefined, join(path, "a.db"));
  a.write(db =>
    db.exec(
      "INSERT INTO contents(id,create_time,update_time,content,count,ref_count)VALUES(1,1,1,'[]',0,1); INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision)VALUES(1,'doc',4,'[]','initial');"
    )
  );
  const baseline = a.checkpoint(),
    b = await peer(baseline, join(path, "b.db")),
    oracle = await peer(baseline, join(path, "oracle.db"), true);
  for (const target of [b, oracle]) {
    for (const frame of a.frames()) await target.receive(frame);
    target.reconcile();
  }
  const archives = [
    new CollaborationLocalStore(join(path, "cache-a")),
    new CollaborationLocalStore(join(path, "cache-b")),
  ];
  const documents: Y.Doc[] = [],
    expected = new Map<string, string>(),
    cursors = new Map<string, bigint>();
  const count = process.env.TAU_HISTORY_SYNC_STRESS === "1" ? 128 : 5;
  try {
    for (const [index, store] of [a, b].entries()) {
      const source = String(
        store.driver.db.prepare("SELECT source_id FROM library_identity WHERE id=1").pluck().get()
      );
      const scope = JSON.stringify([source, "doc"]),
        doc = await createTestDocument(
          {
            title: "",
            bannerBg: "",
            bannerPosition: "center",
            content: [{ type: "paragraph", collabId: "p", children: [{ text: "共同" }] }],
          },
          { documentId: "doc", baselineId: "shared", epoch: 0 }
        );
      documents.push(doc);
      const tree = new NodeTree(doc);
      let text = "共同";
      try {
        for (let step = 0; step < count; step++) {
          const before = Y.encodeStateAsUpdate(doc),
            vector = Y.encodeStateVector(doc),
            operationId = `${index}:${step}`;
          if (step % 3 === 2) {
            tree.deleteText("p", 0, 1, null);
            text = text.slice(1);
          } else {
            tree.insertText("p", text.length, `[${operationId}]`, null);
            text += `[${operationId}]`;
          }
          const after = Y.encodeStateAsUpdate(doc),
            hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
          archives[index].history.append(scope, {
            operationId,
            actor: { actorId: `actor-${index}`, actorName: `作者${index}`, source: "输入" },
            previousRevision: hash(before),
            revision: hash(after),
            update: Y.encodeStateAsUpdate(doc, vector),
            before: () => before,
            after: () => after,
            mergeable: false,
            time: step + index * 1000,
          });
          // Both copies deliberately allocate identical local sequences while offline.
          if (process.env.TAU_HISTORY_SYNC_STRESS === "1" && step % 32 === 0) {
            const original = material(store.driver.db),
              events = store.frames();
            store.driver.db.exec(
              `CREATE TEMP TRIGGER fail_history_archive BEFORE INSERT ON content_history_versions WHEN NEW.version_key='op:${operationId}' BEGIN SELECT RAISE(ABORT,'archive interrupted');END`
            );
            expect(() =>
              captureLibraryHistory(managedReplicaDatabase(store), archives[index])
            ).toThrow("archive interrupted");
            expect(material(store.driver.db)).toEqual(original);
            expect(store.frames()).toEqual(events);
            store.driver.db.exec("DROP TRIGGER fail_history_archive");
          }
          captureLibraryHistory(managedReplicaDatabase(store), archives[index]);
          expected.set(`op:${operationId}`, text);
        }
      } finally {
        tree.dispose();
      }
      for (const row of store.driver.db
        .prepare("SELECT version_key,sequence FROM content_history_versions")
        .all() as { version_key: string; sequence: bigint }[])
        cursors.set(`${index}:${row.version_key}`, row.sequence);
      expect(
        store.driver.db
          .prepare(
            "SELECT json_extract(metadata,'$.time') FROM content_history_versions WHERE json_extract(metadata,'$.kind')='baseline'"
          )
          .pluck()
          .all(),
        JSON.stringify(
          {
            scope,
            docs: store.driver.db.prepare("SELECT * FROM content_documents").all(),
            identity: store.driver.db.prepare("SELECT * FROM library_identity").all(),
            cache: archives[index].db
              .prepare("SELECT document_id,metadata FROM document_history_entries")
              .all(),
          },
          (_, value) => (typeof value === "bigint" ? String(value) : value)
        )
      ).toEqual([BigInt(index * 1000)]);
      expect(store.frames().length).toBeGreaterThan(0);
    }
    if (process.env.TAU_HISTORY_SYNC_STRESS === "1") {
      const before = material(a.driver.db);
      for (const frame of b.frames().reverse()) await a.receive(frame);
      a.driver.db.exec(
        "CREATE TEMP TRIGGER fail_history_receive BEFORE INSERT ON content_history_versions WHEN NEW.version_key='op:1:30' BEGIN SELECT RAISE(ABORT,'receive interrupted');END"
      );
      expect(() => a.reconcile()).toThrow("同步原生回放失败: 4");
      expect(material(a.driver.db)).toEqual(before);
      a.driver.db.exec("DROP TRIGGER fail_history_receive");
      a.reconcile();
    }
    for (const target of [a, b, oracle])
      for (const source of [b, a]) {
        for (const frame of source.frames().reverse()) {
          await target.receive(frame);
          await target.receive(frame);
        }
        target.reconcile();
        expect(
          target.backlog(),
          JSON.stringify(
            target.driver.db
              .prepare("SELECT * FROM replica_applications WHERE status IS NOT 'applied'")
              .all()
          )
        ).toEqual({ conflict: false, invalid: false, incompatible: false, waiting: false });
      }
    for (const store of [a, b, oracle]) {
      const before = material(store.driver.db);
      while (retainLibraryHistory(managedReplicaDatabase(store)).processed) {
        /* 一轮只处理一篇正文。 */
      }
      expect(material(store.driver.db)).toEqual(before);
    }
    for (const target of [a, b, oracle]) {
      for (const source of [a, b, oracle])
        for (const frame of source.frames().reverse()) await target.receive(frame);
      target.reconcile();
    }
    for (const [index, store] of [a, b, oracle].entries()) {
      const archive = new LibraryHistory(store.driver.db);
      expect(
        store.driver.db
          .prepare(
            "SELECT json_extract(metadata,'$.time') FROM content_history_versions WHERE json_extract(metadata,'$.kind')='baseline' ORDER BY json_extract(metadata,'$.time')"
          )
          .pluck()
          .all(),
        JSON.stringify({
          index,
          events: store.frames().length,
          rows: store.logicalRows().map(row => row.ref.table),
        })
      ).toEqual([0n, 1000n]);
      for (const [key, text] of expected) {
        const row = store.driver.db
          .prepare("SELECT sequence,metadata FROM content_history_versions WHERE version_key=?")
          .get(key) as { sequence: bigint; metadata: string };
        if (index < 2 && cursors.has(`${index}:${key}`))
          expect(row.sequence, `${index}:${key}`).toBe(cursors.get(`${index}:${key}`));
        expect(JSON.parse(row.metadata).actorName).toBe(`作者${key.slice(3, 4)}`);
        const restored = archive.replay("doc", Number(row.sequence));
        try {
          expect(readNodeDocument(restored).content[0].children?.[0].text).toBe(text);
        } finally {
          restored.destroy();
        }
      }
      expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
    }
    const before = material(b.driver.db);
    b.close();
    const reopened = await peer(undefined, join(path, "b.db"));
    expect(material(reopened.driver.db)).toEqual(before);
    const late = await peer(a.checkpoint(), join(path, "late.db"));
    for (const frame of a.frames().reverse()) await late.receive(frame);
    late.reconcile();
    expect(late.logicalRows()).toEqual(a.logicalRows());
    let nativeVerified = false;
    if (process.env.TAU_REPLICA_MOBILE_PEER === "1") {
      const nativeDirectory = join(path, "native");
      const { mkdirSync } = await import("node:fs");
      mkdirSync(nativeDirectory);
      const native = await openRustReplicaPeer(
        nativeDirectory,
        MAIN_SQL +
          "INSERT INTO library_identity(id,source_id,baseline_id,create_time)VALUES(1,'history-contract','original',0);"
      );
      let phone: NativeReplicaEndpoint | undefined;
      try {
        const policies: Record<string, TablePolicy> = Object.fromEntries(
          readReplicationCatalog(a.driver.db).map(table => [table.name, { scope: "local" }])
        );
        for (const table of a.profile.tables)
          policies[table.name] =
            table.name === "content_history_versions"
              ? contentHistoryReplicationPolicy
              : table.name === "content_history_retirements"
                ? historyRetirementReplicationPolicy
                : { identity: table.identity, triggerRoles: table.triggerRoles };
        phone = await NativeReplicaEndpoint.open(
          native.connection,
          { nativeBinding: binding },
          { source: "history-contract", epoch: "epoch", actor: "native" },
          policies,
          a.checkpoint(),
          standardReplicaCodecs,
          { projector: historyReplicaProjection }
        );
        for (const frame of a.frames().reverse()) {
          await phone.receive(frame);
          await phone.receive(frame);
        }
        await phone.reconcile();
        const canonicalMaterial = (
          rows: { version_key: string; state: string; payload_codec: string; metadata: string }[]
        ) =>
          rows.map(row => ({
            version_key: row.version_key,
            metadata: row.metadata,
            hash: createHash("sha256")
              .update(decodeHistoryPayload(row.payload_codec, Buffer.from(row.state, "hex")))
              .digest("hex"),
          }));
        const sql =
          "SELECT version_key,hex(state) AS state,payload_codec,metadata FROM content_history_versions ORDER BY version_key";
        expect(
          canonicalMaterial(
            (await phone.rows(sql)) as {
              version_key: string;
              state: string;
              payload_codec: string;
              metadata: string;
            }[]
          )
        ).toEqual(
          canonicalMaterial(
            a.driver.db.prepare(sql).all() as {
              version_key: string;
              state: string;
              payload_codec: string;
              metadata: string;
            }[]
          )
        );
        expect(
          await phone.rows("SELECT * FROM content_history_retirements ORDER BY version_id")
        ).toEqual(
          a.driver.db.prepare("SELECT * FROM content_history_retirements ORDER BY version_id").all()
        );
        await phone.close();
        phone = undefined;
        const nativeDb = open(join(nativeDirectory, "main.db")),
          history = new LibraryHistory(nativeDb);
        for (const [key, text] of expected) {
          const sequence = Number(
              nativeDb
                .prepare("SELECT sequence FROM content_history_versions WHERE version_key=?")
                .pluck()
                .get(key)
            ),
            doc = history.replay("doc", sequence);
          try {
            expect(readNodeDocument(doc).content[0].children?.[0].text).toBe(text);
          } finally {
            doc.destroy();
          }
        }
        nativeDb.close();
        nativeVerified = true;
      } finally {
        await phone?.close();
        await native.close();
      }
    }
    if (process.env.TAU_HISTORY_SYNC_STRESS === "1") {
      const visibleKeys = (store: ReplicaStore) =>
        store.driver.db
          .prepare(
            "SELECT v.version_key FROM content_history_versions v WHERE v.document_id='doc' AND v.retired=0 AND NOT EXISTS(SELECT 1 FROM content_history_retirements r WHERE r.version_id=v.id) ORDER BY v.version_key"
          )
          .pluck()
          .all();
      const expectedVisible = Array.from(
        { length: 100 },
        (_, index) => `op:1:${index + 28}`
      ).sort();
      for (const store of [a, reopened, oracle, late]) {
        expect(visibleKeys(store)).toEqual(expectedVisible);
        expect(store.logicalRows()).toEqual(a.logicalRows());
      }
      const report = {
        directory: path,
        edits: expected.size,
        versions: expected.size + 2,
        retirements: Number(
          a.driver.db.prepare("SELECT count(*) FROM content_history_retirements").pluck().get()
        ),
        nativeVerified,
        expected: Object.fromEntries(expected),
        expectedVisible,
        scope:
          "production SQLite archives and NodeTree/cache APIs; modeled concurrent business edits",
        duplicates: true,
        outOfOrder: true,
        sourceAndReceiveRollback: true,
        reopen: true,
        lateCheckpoint: true,
        allOriginalReplays: true,
        immutableMarkers: true,
        fullReplayEqual: true,
        physicalReclamationComplete: false,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/history-retirement-pressure-latest.json"),
        JSON.stringify(report, null, 2)
      );
    }
  } finally {
    for (const archive of archives) archive.db.close();
    for (const doc of documents) doc.destroy();
  }
}, 120000);
