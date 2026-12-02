import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { canonicalJson } from "@tau/db-schema/replication";
import type { ReplicaStore } from "@tau/database-replication/store";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import { peer, policies } from "./fixture";

const owned: ReplicaStore[] = [];
afterEach(() => {
  for (const store of owned.splice(0)) if (store.driver.db.open) store.close();
});
const declaration = { ...policies, notes: { ...policies.notes, unique: [["folder_id"]] } };
const visible = (store: ReplicaStore) =>
  store.driver.db
    .prepare(
      "SELECT f.title AS owner,n.title AS claim,n.body FROM notes n JOIN folders f ON f.id=n.folder_id ORDER BY f.title"
    )
    .all();
it.runIf(process.env.TAU_UNIQUE_RELATIONS_STRESS === "1")(
  "唯一关系在三端乱序竞争、缺片、应用后故障和重开后按同一规范收敛",
  async () => {
    const directory = resolve(
      "../../output/replica-business/unique-relations-pressure",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const count = 64,
      make = async (
        actor: string,
        file: string,
        checkpoint?: ReturnType<ReplicaStore["checkpoint"]>,
        full = false
      ) => {
        const store = await peer(checkpoint, file, actor, {
          policies: declaration,
          storeOptions: full ? { eventWindow: false } : {},
          initialize: db => {
            if (!checkpoint && !db.prepare("SELECT 1 FROM folders LIMIT 1").get())
              for (let at = 0; at < count; at++)
                db.prepare("INSERT INTO folders(title)VALUES(?)").run(`owner-${at}`);
          },
        });
        owned.push(store);
        return store;
      };
    const left = await make("a", join(directory, "left.db")),
      checkpoint = left.checkpoint(),
      right = await make("b", join(directory, "right.db"), checkpoint),
      thirdFile = join(directory, "third.db");
    let third = await make("c", thirdFile, checkpoint);
    const oracle = await make("oracle", join(directory, "oracle.db"), checkpoint, true);
    for (let at = 0; at < count; at++)
      for (const [store, prefix] of [
        [left, "a"],
        [right, "b"],
      ] as const) {
        const owner = store.driver.db
          .prepare("SELECT id FROM folders WHERE title=?")
          .pluck()
          .get(`owner-${at}`);
        store.write(db =>
          db
            .prepare("INSERT INTO notes(folder_id,title,body)VALUES(?,?,?)")
            .run(owner, `${prefix}-${at}`, `claim-${at}`)
        );
        store.write(db => db.prepare("INSERT INTO opaque(wide)VALUES(?)").run(BigInt(at)));
      }
    const frames = [...left.frames(), ...right.frames()].reverse(),
      held = frames.filter((_frame, index) => index % 17 === 0),
      available = frames.filter((_frame, index) => index % 17 !== 0);
    let duplicates = 0,
      rollbacks = 0,
      reopens = 0;
    for (let at = 0; at < available.length; at += 8) {
      for (const frame of available.slice(at, at + 8)) {
        await third.receive(frame);
        if (at % 24 === 0) {
          await third.receive(frame);
          duplicates++;
        }
      }
      if (at % 48 === 0) {
        const before = canonicalJson(third.logicalRows()),
          view = visible(third),
          apply = third.driver.apply.bind(third.driver);
        third.driver.apply = bytes => {
          apply(bytes);
          throw new Error("after-unique-native-apply");
        };
        try {
          expect(() => third.reconcile()).toThrow("after-unique-native-apply");
          rollbacks++;
        } finally {
          third.driver.apply = apply;
        }
        expect(canonicalJson(third.logicalRows())).toBe(before);
        expect(visible(third)).toEqual(view);
      }
      third.reconcile();
      if (at % 64 === 0) {
        third.close();
        third = await make("c", thirdFile);
        reopens++;
      }
    }
    // 冷启动／关闭 A 的完整路径是独立的正确性参照，不复用被测候选结果。
    for (const frame of [...frames].reverse()) await oracle.receive(frame);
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
          for (const store of [left, right, third]) {
            expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(oracle.logicalRows()));
            expect(store.outcomes()).toEqual(oracle.outcomes());
            expect(visible(store)).toEqual(visible(oracle));
          }
        },
        { timeout: 40000 }
      );
      for (const sync of syncs) {
        await expect(sync.flush()).rejects.toThrow("冲突");
        expect(sync.status).toMatchObject({ phase: "error", backlog: { conflict: true } });
      }
      for (const store of [left, right, third, oracle]) {
        expect(store.driver.db.prepare("SELECT count(*) FROM notes").pluck().get()).toBe(
          BigInt(count)
        );
        expect(store.driver.db.prepare("SELECT count(*) FROM opaque").pluck().get()).toBe(
          BigInt(count * 2)
        );
        expect(store.outcomes().filter(outcome => outcome.status === "conflict")).toHaveLength(
          count
        );
        expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
      }
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            owners: count,
            sourceEvents: count * 4,
            conflictingClaims: count,
            independentWrites: count * 2,
            heldFramesRecoveredByHttp: held.length,
            duplicates,
            applyThenThrowRollbacks: rollbacks,
            reopens,
            fullOracleEqual: true,
            integrity: true,
            scope:
              "generic scalar/reference unique contract, three desktop SQLite replicas and a full-replay oracle; real native endpoint verified separately",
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
