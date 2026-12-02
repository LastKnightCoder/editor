import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  canonicalJson,
  decodeReplicaEvent,
  encodeReplicaEvent,
  type ReplicaCheckpoint,
  type ReplicaEvent,
} from "@tau/db-schema/replication";
import { peer, policies } from "./fixture";
import { ReplicaStore } from "@tau/database-replication/store";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";

const journal =
  "CREATE TABLE IF NOT EXISTS journal(id TEXT PRIMARY KEY NOT NULL,payload TEXT NOT NULL,local_cache TEXT NOT NULL DEFAULT 'empty')";
const declared = {
  ...policies,
  journal: { appendOnly: true, columnScopes: { local_cache: "local" as const } },
};
const stores: ReplicaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
});
async function make(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  path = ":memory:",
  full = false
) {
  const store = await peer(checkpoint, path, actor, {
    policies: declared,
    initialize: db => db.exec(journal),
    storeOptions: full ? { eventWindow: false } : undefined,
  });
  stores.push(store);
  return store;
}
const view = (store: ReplicaStore) =>
  store.driver.db.prepare("SELECT id,payload FROM journal ORDER BY id").all();
it.runIf(process.env.TAU_APPEND_ONLY_STRESS === "1")(
  "不可变记录在相同／矛盾首次写入、非法改写、缺包、故障回滚和重开后按相同规则收敛",
  async () => {
    const directory = resolve("../../output/replica-business/append-only-pressure", randomUUID());
    mkdirSync(directory, { recursive: true });
    const left = await make("a", undefined, join(directory, "left.db")),
      checkpoint = left.checkpoint(),
      right = await make("b", checkpoint, join(directory, "right.db")),
      oracle = await make("oracle", checkpoint, join(directory, "oracle.db"), true);
    let third = await make("c", checkpoint, join(directory, "third.db"));
    let sourceRollbacks = 0;
    for (let index = 0; index < 128; index++) {
      for (const [store, side] of [
        [left, "left"],
        [right, "right"],
      ] as const)
        store.write(db =>
          db
            .prepare("INSERT INTO journal(id,payload)VALUES(?,?)")
            .run(
              `key-${String(index).padStart(3, "0")}`,
              index % 2 ? `${side}-${index}` : `same-${index}`
            )
        );
      if (index % 32 === 0) {
        const before = canonicalJson(left.logicalRows()),
          frames = left.frames();
        expect(() =>
          left.write(db => {
            db.prepare("INSERT INTO folders(title)VALUES(?)").run(`rollback-${index}`);
            db.prepare("UPDATE journal SET payload='not-allowed' WHERE id=?").run(
              `key-${String(index).padStart(3, "0")}`
            );
          })
        ).toThrow("只追加");
        expect(left.frames()).toEqual(frames);
        expect(canonicalJson(left.logicalRows())).toBe(before);
        sourceRollbacks++;
      }
      if (index % 8 === 0) await setImmediate();
    }
    for (let index = 0; index < 16; index++)
      right.write(db =>
        db.prepare("INSERT INTO folders(title)VALUES(?)").run(`independent-${index}`)
      );
    const source = left
      .frames()
      .slice(0, 40)
      .map(frame => decodeReplicaEvent(frame, left.profile, left.limits));
    const bad: ReplicaEvent[] = source.map((event, index) => {
      const create = event.mutations[0];
      if (!create || create.kind !== "create") throw new Error("缺少不可变创建事件");
      return {
        ...event,
        id: `bad#${index + 1}`,
        actor: "bad",
        sequence: String(index + 1),
        clock: String(1000 + index),
        dependencies: [event.id],
        mutations:
          index % 2
            ? [{ kind: "delete", row: create.row }]
            : [
                {
                  kind: "update",
                  row: create.row,
                  fields: {
                    payload: { kind: "values", values: [{ kind: "text", value: "rewritten" }] },
                  },
                },
              ],
      };
    });
    const all = [...left.frames(), ...right.frames(), ...bad.map(encodeReplicaEvent)];
    expect(all).toHaveLength(312);
    for (const store of [left, right]) {
      for (const event of bad) await store.receive(encodeReplicaEvent(event));
    }
    const held = all.filter((_frame, index) => index % 23 === 0),
      available = all.filter((_frame, index) => index % 23 !== 0);
    let duplicates = 0,
      rollbacks = 0,
      reopens = 0;
    for (let offset = 0; offset < available.length; offset += 8) {
      for (const frame of available.slice(offset, offset + 8)) {
        await third.receive(frame);
        if (offset % 24 === 0) {
          await third.receive(frame);
          duplicates++;
        }
      }
      if (offset % 48 === 0) {
        const before = canonicalJson(third.logicalRows()),
          values = view(third),
          apply = third.driver.apply.bind(third.driver);
        let failed = false;
        third.driver.apply = bytes => {
          apply(bytes);
          failed = true;
          throw new Error("append-only-after-apply");
        };
        try {
          third.reconcile();
        } catch (error) {
          expect(String(error)).toContain("append-only-after-apply");
        } finally {
          third.driver.apply = apply;
        }
        if (failed) {
          rollbacks++;
          expect(canonicalJson(third.logicalRows())).toBe(before);
          expect(view(third)).toEqual(values);
        }
      }
      third.reconcile();
      if (offset % 72 === 0) {
        third.close();
        third = await make("c", undefined, join(directory, "third.db"));
        reopens++;
      }
      await setImmediate();
    }
    expect(rollbacks).toBeGreaterThan(0);
    for (const frame of [...all].reverse()) await oracle.receive(frame);
    oracle.reconcile();
    const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") }),
      syncs: AutomaticReplicaSync[] = [];
    try {
      for (const store of [left, right, third]) {
        const sync = new AutomaticReplicaSync(
          store,
          new LoopbackReplicaProvider(relay.url, relay.token),
          1,
          100
        );
        syncs.push(sync);
        await sync.start().catch(error => {
          expect(String(error)).toContain("冲突");
          expect(sync.status).toMatchObject({ phase: "error", backlog: { conflict: true } });
        });
      }
      await vi.waitFor(
        () => {
          for (const store of [left, right, third])
            expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(oracle.logicalRows()));
        },
        { timeout: 40000 }
      );
      for (const store of [left, right, third, oracle]) {
        expect(store.outcomes()).toEqual(oracle.outcomes());
        expect(view(store)).toEqual(view(oracle));
        expect(store.outcomes().filter(outcome => outcome.status === "conflict")).toHaveLength(104);
        expect(store.driver.db.prepare("SELECT count(*) FROM journal").pluck().get()).toBe(128n);
        expect(store.driver.db.prepare("SELECT count(*) FROM folders").pluck().get()).toBe(16n);
        expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
      }
      for (const sync of syncs) {
        await expect(sync.flush()).rejects.toThrow("冲突");
        expect(sync.status).toMatchObject({ phase: "error", backlog: { conflict: true } });
      }
      for (let index = 0; index < 128; index++)
        expect(
          left.driver.db
            .prepare("SELECT payload FROM journal WHERE id=?")
            .pluck()
            .get(`key-${String(index).padStart(3, "0")}`)
        ).toBe(index % 2 ? `left-${index}` : `same-${index}`);
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            sourceTransactions: 272,
            remoteInvalidMutations: 40,
            totalInputEvents: 312,
            records: 128,
            matchingConcurrentCreates: 64,
            conflictingConcurrentCreates: 64,
            isolatedConflicts: 104,
            independentTransactions: 16,
            sourceRollbackAttempts: sourceRollbacks,
            heldFramesRecoveredByHttp: held.length,
            duplicates,
            applyThenThrowRollbacks: rollbacks,
            reopens,
            fullReplayOracleEqual: true,
            scope:
              "Generic append-only storage contract on persistent SQLite and actual HTTP. Natural text identities, immutable scalar values and local cache exclusion; not activity historical target migration, full-library activation or actual-phone pressure.",
          },
          null,
          2
        )
      );
    } finally {
      for (const sync of syncs) await sync.stop();
      await relay.close();
    }
  },
  240000
);
