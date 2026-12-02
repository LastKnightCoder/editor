import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { entityIdentityReplicationPolicy } from "@tau/db-schema/schema/main/11_content_contracts.replication";
import {
  cardReplicationPolicy,
  audioSourceReplicationPolicy,
} from "@tau/db-schema/schema/main/10_core.replication";
import {
  canonicalJson,
  type ReplicaCheckpoint,
  type TablePolicy,
} from "@tau/db-schema/replication";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { ContentIdentityTable } from "../../main/modules/tables/content-identity";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { binding } from "./fixture";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
} from "../../main/modules/database-replication/native-endpoint";

const stores: ReplicaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
});
async function peer(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  filename = ":memory:",
  fullReplay = false
) {
  const raw = new Database(filename);
  raw.exec(MAIN_SQL);
  const policies: Record<string, TablePolicy> = Object.fromEntries(
    readReplicationCatalog(raw).map(table => [table.name, { scope: "local" }])
  );
  policies.library_identity = { identity: "natural" };
  policies.cards = {
    triggerRoles: cardReplicationPolicy.triggerRoles,
  };
  policies.audio_note_sources = audioSourceReplicationPolicy;
  policies.entity_identities = {
    ...entityIdentityReplicationPolicy,
    references: [
      {
        ...entityIdentityReplicationPolicy.references[0],
        targetTable: "cards",
        variants: Object.fromEntries(
          Object.entries(entityIdentityReplicationPolicy.references[0].variants).filter(
            ([, table]) => table === "cards" || table === "audio_note_sources"
          )
        ),
      },
    ],
  };
  if (!checkpoint)
    raw.exec("INSERT OR IGNORE INTO library_identity VALUES(1,'entity-library','baseline',NULL,1)");
  const store = await ReplicaStore.open(
    new ReplicaDriver({}, raw),
    { source: "entity-library", epoch: "epoch", actor },
    policies,
    checkpoint,
    undefined,
    {},
    { eventWindow: fullReplay ? false : undefined }
  );
  stores.push(store);
  return { store, db: managedReplicaDatabase(store), policies };
}
async function deliver(
  source: Awaited<ReturnType<typeof peer>>,
  target: Awaited<ReturnType<typeof peer>>
) {
  for (const frame of source.store.frames().reverse()) await target.store.receive(frame);
  target.store.reconcile();
}
const createCard = (db: Database.Database, title: string) =>
  Number(
    db
      .prepare("INSERT INTO cards(create_time,update_time,tags)VALUES(100,100,?)")
      .run(JSON.stringify([title])).lastInsertRowid
  );
const card = (db: Database.Database, title: string) =>
  Number(
    db
      .prepare("SELECT id FROM cards WHERE tags=?")
      .pluck()
      .get(JSON.stringify([title]))
  );
const createAudio = (db: Database.Database, name: string) =>
  Number(
    db
      .prepare("INSERT INTO audio_note_sources(create_time,update_time,meta_info)VALUES(100,100,?)")
      .run(JSON.stringify({ name })).lastInsertRowid
  );
const audio = (db: Database.Database, name: string) =>
  Number(
    db
      .prepare("SELECT id FROM audio_note_sources WHERE json_extract(meta_info,'$.name')=?")
      .pluck()
      .get(name)
  );

it("音频实体的稳定名称在离线同号、删除竞态、重开和迟到检查点后仍指向原对象", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-audio-alias-"));
  let left = await peer("a", undefined, join(directory, "a.db"));
  const baseline = left.store.checkpoint(),
    right = await peer("b", baseline),
    oracle = await peer("oracle", baseline, ":memory:", true);
  const firstId = createAudio(left.db, "left"),
    secondId = createAudio(right.db, "right");
  expect(firstId).toBe(secondId);
  const first = ContentIdentityTable.reference(left.db, "audio-note", firstId),
    second = ContentIdentityTable.reference(right.db, "audio-note", secondId);
  const replicas = [left, right, oracle];
  for (const source of [right, left])
    for (const target of replicas)
      if (source !== target) {
        await deliver(source, target);
        await deliver(source, target);
      }
  const target = (db: Database.Database, ref: typeof first) => {
    const id = ContentIdentityTable.resolve(db, ref);
    const meta = db.prepare("SELECT meta_info FROM audio_note_sources WHERE id=?").pluck().get(id);
    return typeof meta === "string" ? JSON.parse(meta).name : null;
  };
  for (const endpoint of replicas) {
    expect(target(endpoint.db, first)).toBe("left");
    expect(target(endpoint.db, second)).toBe("right");
    expect(ContentIdentityTable.resolve(endpoint.db, first)).not.toBe(
      ContentIdentityTable.resolve(endpoint.db, second)
    );
  }
  right.db
    .prepare("UPDATE audio_note_sources SET speakers='late speaker edit' WHERE id=?")
    .run(ContentIdentityTable.resolve(right.db, first));
  left.db.prepare("DELETE FROM audio_note_sources WHERE id=?").run(firstId);
  const replacement = ContentIdentityTable.reference(
    left.db,
    "audio-note",
    createAudio(left.db, "replacement")
  );
  for (const source of [right, left])
    for (const endpoint of replicas) if (source !== endpoint) await deliver(source, endpoint);
  left.store.close();
  left = await peer("a", undefined, join(directory, "a.db"));
  const late = await peer("late", left.store.checkpoint());
  await deliver(right, late);
  for (const endpoint of [left, right, oracle, late]) {
    expect(ContentIdentityTable.resolve(endpoint.db, first)).toBeNull();
    expect(target(endpoint.db, second)).toBe("right");
    expect(target(endpoint.db, replacement)).toBe("replacement");
    expect(endpoint.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
    expect(canonicalJson(endpoint.store.logicalRows())).toBe(
      canonicalJson(left.store.logicalRows())
    );
    expect(endpoint.db.pragma("foreign_key_check")).toEqual([]);
  }
});

it("两端分别给同一对象建立名称，合并后全部名称解析到正确本机对象并稳定选择已有名称", async () => {
  const left = await peer("a");
  const id = createCard(left.db, "shared");
  const right = await peer("b", left.store.checkpoint());
  await deliver(left, right);
  const first = ContentIdentityTable.reference(left.db, "card", id),
    second = ContentIdentityTable.reference(right.db, "card", card(right.db, "shared"));
  expect(first.entityId).not.toBe(second.entityId);
  await deliver(left, right);
  await deliver(right, left);
  for (const endpoint of [left, right]) {
    const expected = card(endpoint.db, "shared");
    expect(ContentIdentityTable.resolve(endpoint.db, first)).toBe(expected);
    expect(ContentIdentityTable.resolve(endpoint.db, second)).toBe(expected);
    expect(ContentIdentityTable.reference(endpoint.db, "card", expected).entityId).toBe(
      [first.entityId, second.entityId].sort()[0]
    );
    expect(endpoint.db.prepare("SELECT count(*) FROM entity_identities").pluck().get()).toBe(2);
  }
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
});

it("离线同号对象的稳定名称各自重映射，删除后拒绝复用原编号，后续新建不继承旧名称", async () => {
  const left = await peer("a"),
    right = await peer("b", left.store.checkpoint());
  const leftId = createCard(left.db, "left"),
    rightId = createCard(right.db, "right");
  expect(leftId).toBe(rightId);
  const first = ContentIdentityTable.reference(left.db, "card", leftId),
    second = ContentIdentityTable.reference(right.db, "card", rightId);
  await deliver(left, right);
  await deliver(right, left);
  for (const endpoint of [left, right]) {
    expect(ContentIdentityTable.resolve(endpoint.db, first)).toBe(card(endpoint.db, "left"));
    expect(ContentIdentityTable.resolve(endpoint.db, second)).toBe(card(endpoint.db, "right"));
    expect(card(endpoint.db, "left")).not.toBe(card(endpoint.db, "right"));
  }
  left.db.prepare("DELETE FROM cards WHERE id=?").run(leftId);
  await deliver(left, right);
  expect(() =>
    left.db
      .prepare("INSERT INTO cards(id,create_time,update_time,tags)VALUES(?,100,100,'replacement')")
      .run(leftId)
  ).toThrow("本机实体编号被复用");
  const replacementId = createCard(left.db, "replacement");
  const replacement = ContentIdentityTable.reference(left.db, "card", replacementId);
  await deliver(left, right);
  await deliver(right, left);
  for (const endpoint of [left, right]) {
    expect(ContentIdentityTable.resolve(endpoint.db, first)).toBeNull();
    expect(ContentIdentityTable.resolve(endpoint.db, replacement)).toBe(
      card(endpoint.db, "replacement")
    );
    expect(ContentIdentityTable.resolve(endpoint.db, second)).toBe(card(endpoint.db, "right"));
    expect(endpoint.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
  }
});

it("来源删除的退役和对象同事务回滚，重试后接收不重新生成本机退役时间", async () => {
  const left = await peer("a");
  const id = createCard(left.db, "shared");
  const first = ContentIdentityTable.reference(left.db, "card", id);
  const right = await peer("b", left.store.checkpoint());
  left.db.exec(
    "CREATE TEMP TRIGGER fail_identity_retire BEFORE UPDATE ON entity_identities BEGIN SELECT RAISE(ABORT,'retire-failure');END"
  );
  expect(() => left.db.prepare("DELETE FROM cards WHERE id=?").run(id)).toThrow("retire-failure");
  expect(ContentIdentityTable.resolve(left.db, first)).toBe(id);
  left.db.exec("DROP TRIGGER fail_identity_retire");
  left.db.prepare("DELETE FROM cards WHERE id=?").run(id);
  await deliver(left, right);
  expect(right.db.prepare("SELECT * FROM entity_identities").all()).toEqual(
    left.db.prepare("SELECT * FROM entity_identities").all()
  );
  expect(ContentIdentityTable.resolve(right.db, first)).toBeNull();
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
});

it.each(["card", "audio-note"] as const)(
  "Rust 持久端的 %s 同号名称双向映射，原生删除后重复接收不复活旧引用",
  async kind => {
    const create = kind === "card" ? createCard : createAudio;
    const find = kind === "card" ? card : audio;
    const table = kind === "card" ? "cards" : "audio_note_sources";
    const name =
      kind === "card" ? "json_extract(c.tags,'$[0]')" : "json_extract(c.meta_info,'$.name')";
    const left = await peer("a"),
      native = await openRustReplicaPeer(
        mkdtempSync(join(tmpdir(), "tau-entity-alias-")),
        MAIN_SQL
      );
    let phone: NativeReplicaEndpoint | undefined;
    try {
      phone = await NativeReplicaEndpoint.open(
        native.connection,
        { nativeBinding: binding },
        { source: "entity-library", epoch: "epoch", actor: "phone" },
        left.policies,
        left.store.checkpoint()
      );
      const id = create(left.db, "desktop");
      const reference = ContentIdentityTable.reference(left.db, kind, id);
      await phone.write(db => {
        const target = create(db, "phone");
        db.prepare("INSERT INTO entity_identities VALUES(?,'phone-alias',?,100,NULL)").run(
          kind,
          target
        );
      });
      for (const frame of left.store.frames()) await phone.receive(frame);
      await phone.reconcile();
      for (const frame of await phone.frames()) await left.store.receive(frame);
      left.store.reconcile();
      expect(ContentIdentityTable.resolve(left.db, reference)).toBe(find(left.db, "desktop"));
      expect(ContentIdentityTable.resolve(left.db, { ...reference, entityId: "phone-alias" })).toBe(
        find(left.db, "phone")
      );
      expect(
        await phone.rows(
          `SELECT e.entity_id,${name} AS name FROM entity_identities e JOIN ${table} c ON c.id=e.local_id WHERE e.entity_kind='${kind}' ORDER BY e.entity_id`
        )
      ).toEqual(
        [
          { entity_id: reference.entityId, name: "desktop" },
          { entity_id: "phone-alias", name: "phone" },
        ].sort((a, b) => a.entity_id.localeCompare(b.entity_id))
      );
      await phone.write(db => db.prepare(`DELETE FROM ${table} WHERE id=?`).run(find(db, "phone")));
      for (const frame of await phone.frames()) {
        await left.store.receive(frame);
        await left.store.receive(frame);
      }
      left.store.reconcile();
      expect(
        ContentIdentityTable.resolve(left.db, { ...reference, entityId: "phone-alias" })
      ).toBeNull();
      expect(ContentIdentityTable.resolve(left.db, reference)).toBe(find(left.db, "desktop"));
      expect(await nativePeerRequest(native.connection, { command: "snapshot" })).toMatchObject({
        connectionGeneration: 1,
      });
    } finally {
      await phone?.close();
      await native.close();
    }
  },
  30000
);

it.runIf(process.env.TAU_REPLICA_ENTITY_STRESS === "1")(
  "三端离线名称冲突、同号对象、删除和回滚后与关闭尾段缓存的完整重放一致",
  async () => {
    const directory = resolve(
      "../../output/replica-business/entity-identity-pressure",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const filenames = ["a", "b", "c", "reference"].map(actor => join(directory, actor + ".db"));
    const left = await peer("a", undefined, filenames[0]);
    const checkpoint = left.store.checkpoint();
    let middle = await peer("b", checkpoint, filenames[1]);
    const right = await peer("c", checkpoint, filenames[2]);
    const endpoints = [left, middle, right];
    const reference = await peer("reference", checkpoint, filenames[3], true);
    const shared = Array.from({ length: 64 }, (_, index) => `shared-${index}`);
    const sharedAudio = Array.from({ length: 32 }, (_, index) => `audio-shared-${index}`);
    for (const title of shared) createCard(left.db, title);
    for (const title of sharedAudio) createAudio(left.db, title);
    await deliver(left, middle);
    await deliver(left, right);
    const identities: {
      reference: ReturnType<typeof ContentIdentityTable.reference>;
      title: string;
    }[] = [];
    let sourceRollbacks = 0;
    for (const [index, endpoint] of endpoints.entries()) {
      for (const title of shared)
        identities.push({
          title,
          reference: ContentIdentityTable.reference(endpoint.db, "card", card(endpoint.db, title)),
        });
      for (const title of sharedAudio)
        identities.push({
          title,
          reference: ContentIdentityTable.reference(
            endpoint.db,
            "audio-note",
            audio(endpoint.db, title)
          ),
        });
      for (let item = 0; item < 32; item++) {
        const title = `private-${index}-${item}`,
          id = createCard(endpoint.db, title);
        identities.push({
          title,
          reference: ContentIdentityTable.reference(endpoint.db, "card", id),
        });
      }
      for (let item = 0; item < 16; item++) {
        const title = `audio-private-${index}-${item}`,
          id = createAudio(endpoint.db, title);
        identities.push({
          title,
          reference: ContentIdentityTable.reference(endpoint.db, "audio-note", id),
        });
      }
      endpoint.db.exec(
        "CREATE TEMP TRIGGER fail_alias_delete BEFORE UPDATE ON entity_identities BEGIN SELECT RAISE(ABORT,'pressure-retire-failure');END"
      );
      expect(() =>
        endpoint.db.prepare("DELETE FROM cards WHERE tags=?").run(JSON.stringify([shared[index]]))
      ).toThrow("pressure-retire-failure");
      sourceRollbacks++;
      expect(() =>
        endpoint.db
          .prepare("DELETE FROM audio_note_sources WHERE id=?")
          .run(audio(endpoint.db, sharedAudio[index]))
      ).toThrow("pressure-retire-failure");
      sourceRollbacks++;
      endpoint.db.exec("DROP TRIGGER fail_alias_delete");
    }
    for (const title of shared.slice(0, 8))
      left.db.prepare("DELETE FROM cards WHERE tags=?").run(JSON.stringify([title]));
    for (const title of sharedAudio.slice(0, 8)) {
      right.db
        .prepare("UPDATE audio_note_sources SET speakers='late offline speaker' WHERE id=?")
        .run(audio(right.db, title));
      left.db.prepare("DELETE FROM audio_note_sources WHERE id=?").run(audio(left.db, title));
    }
    const frames = endpoints.flatMap(endpoint => endpoint.store.frames());
    let duplicates = 0,
      receiverRollbacks = 0;
    for (const endpoint of endpoints) {
      for (const [index, frame] of [...frames].reverse().entries()) {
        await endpoint.store.receive(frame);
        if (index % 17 === 0) {
          await endpoint.store.receive(frame);
          duplicates++;
        }
      }
      endpoint.store.driver.db.exec(
        "CREATE TEMP TRIGGER fail_alias_install BEFORE INSERT ON entity_identities BEGIN SELECT RAISE(ABORT,'pressure-install-failure');END"
      );
      const before = canonicalJson(endpoint.store.logicalRows());
      expect(() => endpoint.store.reconcile()).toThrow("同步原生回放失败: 4");
      expect(canonicalJson(endpoint.store.logicalRows())).toBe(before);
      receiverRollbacks++;
      endpoint.store.driver.db.exec("DROP TRIGGER fail_alias_install");
      endpoint.store.reconcile();
    }
    middle.store.close();
    middle = await peer("b", undefined, filenames[1]);
    endpoints[1] = middle;
    for (const frame of frames) await reference.store.receive(frame);
    reference.store.reconcile();
    const late = await peer("late", left.store.checkpoint(), join(directory, "late.db"));
    for (const frame of [...frames].reverse()) await late.store.receive(frame);
    late.store.reconcile();
    const deleted = new Set([...shared.slice(0, 8), ...sharedAudio.slice(0, 8)]);
    const expected = canonicalJson(reference.store.logicalRows());
    for (const endpoint of [...endpoints, reference, late]) {
      expect(canonicalJson(endpoint.store.logicalRows())).toBe(expected);
      expect(endpoint.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
      for (const identity of identities) {
        const resolved = ContentIdentityTable.resolve(endpoint.db, identity.reference);
        if (deleted.has(identity.title)) expect(resolved).toBeNull();
        else
          expect(resolved).toBe(
            (identity.reference.kind === "card" ? card : audio)(endpoint.db, identity.title)
          );
      }
      expect(endpoint.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(endpoint.db.pragma("foreign_key_check")).toEqual([]);
    }
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          devices: 3,
          durableCopies: 5,
          sharedObjects: shared.length,
          sharedAudioObjects: sharedAudio.length,
          privateObjectsPerActor: 32,
          privateAudioPerActor: 16,
          stableNames: identities.length,
          deletedObjects: deleted.size,
          sourceRollbacks,
          receiverRollbacks,
          duplicates,
          reopens: 1,
          eventsPerDevice: endpoints.map(endpoint => endpoint.store.frames().length),
          fullReplayMatches: true,
          expected: identities.map(identity => ({
            ...identity,
            expected: deleted.has(identity.title) ? null : identity.title,
          })),
          lateCheckpointPreservesDeletedAudio: true,
          fullGoalComplete: false,
          scope:
            "Stable identity material over actual persistent SQLite stores; live Tau HTTP/editor acceptance is a separate product run.",
        },
        null,
        2
      )
    );
    writeFileSync(
      resolve("../../output/replica-business/entity-identity-pressure-latest.json"),
      JSON.stringify({ directory, fullObjectiveComplete: false }, null, 2)
    );
  },
  180000
);
