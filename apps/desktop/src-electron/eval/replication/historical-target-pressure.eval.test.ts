import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { canonicalJson, type ReplicaCheckpoint } from "@tau/db-schema/replication";
import { peer, policies } from "./fixture";
import { ReplicaStore } from "@tau/database-replication/store";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";

const schema =
  "CREATE TABLE IF NOT EXISTS records(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL UNIQUE,payload TEXT NOT NULL)";
const declared = {
  ...policies,
  records: {
    appendOnly: true,
    jsonReferences: { payload: [{ path: ["history"], targetTable: "notes", required: false }] },
  },
};
const stores: ReplicaStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
});
async function make(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  filename = ":memory:",
  full = false
) {
  const store = await peer(checkpoint, filename, actor, {
    policies: declared,
    initialize: db => db.exec(schema),
    storeOptions: full ? { eventWindow: false } : undefined,
  });
  stores.push(store);
  return store;
}
function semanticView(store: ReplicaStore) {
  return (
    store.driver.db.prepare("SELECT title,payload FROM records ORDER BY title").all() as {
      title: string;
      payload: string;
    }[]
  ).map(row => {
    const payload = JSON.parse(row.payload) as {
      history: number;
      owner: string;
      slot: number;
      category: string;
    };
    const binding = store.driver.db
      .prepare(
        "SELECT global_key,birth FROM replica_identity WHERE table_name='notes' AND local_key=?"
      )
      .get(canonicalJson([{ kind: "integer", value: String(payload.history) }])) as
      | { global_key: string; birth: string }
      | undefined;
    if (!binding) throw new Error("历史身份未保存");
    return {
      title: row.title,
      owner: payload.owner,
      slot: payload.slot,
      category: payload.category,
      target: canonicalJson(binding),
    };
  });
}

it.runIf(process.env.TAU_HISTORICAL_TARGET_STRESS === "1")(
  "同号缺失目标与已删除实体在乱序、缺包、重复、事务故障和重开后保持来源身份",
  async () => {
    const directory = resolve(
      "../../output/replica-business/historical-target-pressure",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const left = await make("left", undefined, join(directory, "left.db")),
      checkpoint = left.checkpoint(),
      right = await make("right", checkpoint, join(directory, "right.db")),
      oracle = await make("oracle", checkpoint, join(directory, "oracle.db"), true);
    let third = await make("third", checkpoint, join(directory, "third.db")),
      sourceRollbacks = 0;
    for (let index = 0; index < 64; index++) {
      for (const [store, owner] of [
        [left, "left"],
        [right, "right"],
      ] as const) {
        store.write(db => {
          const inserted = db
            .prepare("INSERT INTO notes(title,body)VALUES(?,'body')")
            .run(`${owner}-${index}`);
          db.prepare("INSERT INTO records(title,payload)VALUES(?,?)").run(
            `${owner}:${index}:known`,
            JSON.stringify({
              history: Number(inserted.lastInsertRowid),
              owner,
              slot: index,
              category: "known",
            })
          );
        });
        store.write(db => db.prepare("DELETE FROM notes WHERE title=?").run(`${owner}-${index}`));
        store.write(db =>
          db
            .prepare("INSERT INTO records(title,payload)VALUES(?,?)")
            .run(
              `${owner}:${index}:missing`,
              JSON.stringify({ history: -index - 1, owner, slot: index, category: "missing" })
            )
        );
        if (index % 4 === 0)
          store.write(db =>
            db
              .prepare("INSERT INTO records(title,payload)VALUES(?,?)")
              .run(
                `${owner}:${index}:again`,
                JSON.stringify({ history: -index - 1, owner, slot: index, category: "again" })
              )
          );
        if (index % 16 === 0) {
          const rows = canonicalJson(store.logicalRows()),
            frames = store.frames(),
            bindings = store.driver.db
              .prepare("SELECT * FROM replica_identity ORDER BY table_name,global_key,birth")
              .all();
          expect(() =>
            store.write(db => {
              db.exec("INSERT INTO records(title,payload)VALUES('rollback','{\"history\":-999}')");
              throw new Error("historical-source-rollback");
            })
          ).toThrow("historical-source-rollback");
          expect(canonicalJson(store.logicalRows())).toBe(rows);
          expect(store.frames()).toEqual(frames);
          expect(
            store.driver.db
              .prepare("SELECT * FROM replica_identity ORDER BY table_name,global_key,birth")
              .all()
          ).toEqual(bindings);
          sourceRollbacks++;
        }
      }
      if (index % 8 === 0) await setImmediate();
    }
    const all = [...left.frames(), ...right.frames()],
      held = all.filter((_frame, index) => index % 19 === 0),
      available = all.filter((_frame, index) => index % 19 !== 0).reverse();
    expect(all).toHaveLength(416);
    let duplicates = 0,
      rollbacks = 0,
      reopens = 0;
    for (let offset = 0; offset < available.length; offset += 12) {
      for (const frame of available.slice(offset, offset + 12)) {
        await third.receive(frame);
        if (offset % 36 === 0) {
          await third.receive(frame);
          duplicates++;
        }
      }
      if (offset % 60 === 0) {
        const before = canonicalJson(third.logicalRows()),
          values = semanticView(third),
          apply = third.driver.apply.bind(third.driver);
        let failed = false;
        third.driver.apply = bytes => {
          apply(bytes);
          failed = true;
          throw new Error("historical-after-apply");
        };
        try {
          third.reconcile();
        } catch (error) {
          expect(String(error)).toContain("historical-after-apply");
        } finally {
          third.driver.apply = apply;
        }
        if (failed) {
          rollbacks++;
          expect(canonicalJson(third.logicalRows())).toBe(before);
          expect(semanticView(third)).toEqual(values);
        }
      }
      third.reconcile();
      if (offset % 84 === 0) {
        third.close();
        third = await make("third", undefined, join(directory, "third.db"));
        reopens++;
      }
      await setImmediate();
    }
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
        await sync.start();
      }
      await vi.waitFor(
        () => {
          for (const store of [left, right, third])
            expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(oracle.logicalRows()));
        },
        { timeout: 40000 }
      );
      const expected = semanticView(oracle);
      for (const store of [left, right, third, oracle]) {
        const actual = semanticView(store);
        expect(actual).toEqual(expected);
        expect(store.outcomes()).toEqual(oracle.outcomes());
        expect(store.outcomes().every(result => result.status === "applied")).toBe(true);
        expect(store.driver.db.prepare("SELECT count(*) FROM notes").pluck().get()).toBe(0n);
        expect(actual).toHaveLength(288);
        expect(new Set(actual.map(row => row.target)).size).toBe(256);
        for (const owner of ["left", "right"])
          for (let slot = 0; slot < 64; slot++) {
            const missing = actual.find(row => row.title === `${owner}:${slot}:missing`),
              known = actual.find(row => row.title === `${owner}:${slot}:known`);
            expect(missing).toMatchObject({ owner, slot, category: "missing" });
            expect(known).toMatchObject({ owner, slot, category: "known" });
            expect(known?.target).not.toBe(missing?.target);
            if (slot % 4 === 0)
              expect(actual.find(row => row.title === `${owner}:${slot}:again`)?.target).toBe(
                missing?.target
              );
          }
        expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
      }
      expect(rollbacks).toBeGreaterThan(0);
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            sourceTransactions: all.length,
            historyRecords: 288,
            distinctHistoricalSubjects: 256,
            knownDeletedSubjects: 128,
            unknownMissingSubjects: 128,
            repeatedSubjectReferences: 32,
            sourceRollbacks,
            heldFramesRecoveredByHttp: held.length,
            duplicates,
            applyThenThrowRollbacks: rollbacks,
            reopens,
            fullReplayOracleEqual: true,
            scope:
              "Generic optional historical references with append-only records, persistent SQLite, actual HTTP, two source actors and four independent databases. Does not prove legacy operation ownership, all producers, real-phone pressure or full-library activation.",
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
