import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { entityIdentityReplicationPolicy } from "@tau/db-schema/schema/main/11_content_contracts.replication";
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
    triggerRoles: {
      dc_task_source_cards_insert: "notification",
      dc_task_source_cards_update: "notification",
      dc_task_source_cards_delete: "notification",
      trg_entity_identity_cards_delete: "fact",
    },
  };
  policies.entity_identities = {
    ...entityIdentityReplicationPolicy,
    references: [
      {
        ...entityIdentityReplicationPolicy.references[0],
        targetTable: "cards",
        variants: { card: "cards" },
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
    db.prepare("INSERT INTO cards(create_time,update_time,tags)VALUES(100,100,?)").run(title)
      .lastInsertRowid
  );
const card = (db: Database.Database, title: string) =>
  Number(db.prepare("SELECT id FROM cards WHERE tags=?").pluck().get(title));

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

it("Rust 持久端离线同号对象的稳定名称双向映射，原生删除后重复接收不复活旧引用", async () => {
  const left = await peer("a"),
    native = await openRustReplicaPeer(mkdtempSync(join(tmpdir(), "tau-entity-alias-")), MAIN_SQL);
  let phone: NativeReplicaEndpoint | undefined;
  try {
    phone = await NativeReplicaEndpoint.open(
      native.connection,
      { nativeBinding: binding },
      { source: "entity-library", epoch: "epoch", actor: "phone" },
      left.policies,
      left.store.checkpoint()
    );
    const id = createCard(left.db, "desktop");
    const reference = ContentIdentityTable.reference(left.db, "card", id);
    await phone.write(db => {
      const target = db
        .prepare("INSERT INTO cards(create_time,update_time,tags)VALUES(100,100,'phone')")
        .run().lastInsertRowid;
      db.prepare("INSERT INTO entity_identities VALUES('card','phone-alias',?,100,NULL)").run(
        target
      );
    });
    for (const frame of left.store.frames()) await phone.receive(frame);
    await phone.reconcile();
    for (const frame of await phone.frames()) await left.store.receive(frame);
    left.store.reconcile();
    expect(ContentIdentityTable.resolve(left.db, reference)).toBe(card(left.db, "desktop"));
    expect(ContentIdentityTable.resolve(left.db, { ...reference, entityId: "phone-alias" })).toBe(
      card(left.db, "phone")
    );
    expect(
      await phone.rows(
        "SELECT e.entity_id,c.tags FROM entity_identities e JOIN cards c ON c.id=e.local_id ORDER BY e.entity_id"
      )
    ).toEqual(
      [
        { entity_id: reference.entityId, tags: "desktop" },
        { entity_id: "phone-alias", tags: "phone" },
      ].sort((a, b) => a.entity_id.localeCompare(b.entity_id))
    );
    await phone.write(db => db.exec("DELETE FROM cards WHERE tags='phone'"));
    for (const frame of await phone.frames()) {
      await left.store.receive(frame);
      await left.store.receive(frame);
    }
    left.store.reconcile();
    expect(
      ContentIdentityTable.resolve(left.db, { ...reference, entityId: "phone-alias" })
    ).toBeNull();
    expect(ContentIdentityTable.resolve(left.db, reference)).toBe(card(left.db, "desktop"));
    expect(await nativePeerRequest(native.connection, { command: "snapshot" })).toMatchObject({
      connectionGeneration: 1,
    });
  } finally {
    await phone?.close();
    await native.close();
  }
}, 30000);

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
    for (const title of shared) createCard(left.db, title);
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
      for (let item = 0; item < 32; item++) {
        const title = `private-${index}-${item}`,
          id = createCard(endpoint.db, title);
        identities.push({
          title,
          reference: ContentIdentityTable.reference(endpoint.db, "card", id),
        });
      }
      endpoint.db.exec(
        "CREATE TEMP TRIGGER fail_alias_delete BEFORE UPDATE ON entity_identities BEGIN SELECT RAISE(ABORT,'pressure-retire-failure');END"
      );
      expect(() =>
        endpoint.db.prepare("DELETE FROM cards WHERE tags=?").run(shared[index])
      ).toThrow("pressure-retire-failure");
      sourceRollbacks++;
      endpoint.db.exec("DROP TRIGGER fail_alias_delete");
    }
    for (const title of shared.slice(0, 8))
      left.db.prepare("DELETE FROM cards WHERE tags=?").run(title);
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
    const deleted = new Set(shared.slice(0, 8));
    const expected = canonicalJson(reference.store.logicalRows());
    for (const endpoint of [...endpoints, reference]) {
      expect(canonicalJson(endpoint.store.logicalRows())).toBe(expected);
      expect(endpoint.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
      for (const identity of identities) {
        const resolved = ContentIdentityTable.resolve(endpoint.db, identity.reference);
        if (deleted.has(identity.title)) expect(resolved).toBeNull();
        else expect(resolved).toBe(card(endpoint.db, identity.title));
      }
      expect(endpoint.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(endpoint.db.pragma("foreign_key_check")).toEqual([]);
    }
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          devices: 3,
          sharedObjects: shared.length,
          privateObjectsPerActor: 32,
          stableNames: identities.length,
          deletedObjects: deleted.size,
          sourceRollbacks,
          receiverRollbacks,
          duplicates,
          reopens: 1,
          eventsPerDevice: endpoints.map(endpoint => endpoint.store.frames().length),
          fullReplayMatches: true,
          fullGoalComplete: false,
          scope:
            "Stable identity material over actual persistent SQLite stores; live Tau HTTP/editor acceptance is a separate product run.",
        },
        null,
        2
      )
    );
  },
  180000
);
