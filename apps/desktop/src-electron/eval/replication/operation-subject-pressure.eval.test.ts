import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { canonicalJson } from "@tau/db-schema/replication";
import {
  operationSubjectReplica,
  closeOperationSubjectReplicas,
} from "./operation-subject-fixture";
import type { ReplicaStore } from "@tau/database-replication/store";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import OperationTable from "../../main/modules/tables/operation";

afterEach(closeOperationSubjectReplicas);
function view(store: ReplicaStore) {
  return (
    store.driver.db
      .prepare(
        "SELECT operation_action,operation_id,subject FROM operation ORDER BY operation_action"
      )
      .all() as { operation_action: string; operation_id: bigint; subject: string }[]
  ).map(row => {
    const subject = JSON.parse(row.subject) as { kind: string; table: string; target: string };
    const identity = store.driver.db
      .prepare("SELECT global_key,birth FROM replica_identity WHERE table_name=? AND local_key=?")
      .get(subject.table, canonicalJson([{ kind: "integer", value: subject.target }])) as
      | { global_key: string; birth: string }
      | undefined;
    if (!identity) throw new Error("活动目标身份缺失");
    return {
      action: row.operation_action,
      sourceAddress: String(row.operation_id),
      target: canonicalJson(identity),
    };
  });
}
it.runIf(process.env.TAU_OPERATION_SUBJECT_STRESS === "1")(
  "同号实体的不可变活动在并发编辑、删除、乱序、断片、回滚和重开后保留正确主体",
  async () => {
    const directory = resolve(
      "../../output/replica-business/operation-subject-pressure",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const left = await operationSubjectReplica("left", undefined, join(directory, "left.db")),
      checkpoint = left.checkpoint(),
      right = await operationSubjectReplica("right", checkpoint, join(directory, "right.db")),
      oracle = await operationSubjectReplica("oracle", checkpoint, join(directory, "oracle.db"), {
        eventWindow: false,
      });
    let third = await operationSubjectReplica("third", checkpoint, join(directory, "third.db")),
      sourceRollbacks = 0;
    const at = new Date(2026, 1, 1, 12).getTime();
    for (let slot = 0; slot < 64; slot++) {
      for (const [store, owner] of [
        [left, "left"],
        [right, "right"],
      ] as const) {
        const id = slot + 1;
        const record = (phase: string) =>
          store.driver.db
            .prepare(
              "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(?,?,'custom_subject',?)"
            )
            .run(at, id, `${owner}:${slot}:${phase}`);
        store.write(db => {
          db.prepare("INSERT INTO custom_subject(id,title)VALUES(?,?)").run(id, `${owner}:${slot}`);
          record("create");
        });
        store.write(db => {
          db.prepare("UPDATE custom_subject SET title=? WHERE id=?").run(
            `${owner}:${slot}:edited`,
            id
          );
          record("update");
        });
        if (slot % 3 === 0)
          store.write(db => {
            record("delete");
            db.prepare("DELETE FROM custom_subject WHERE id=?").run(id);
          });
        if (slot % 16 === 0) {
          const before = canonicalJson(store.logicalRows()),
            frames = store.frames();
          expect(() =>
            store.write(db => {
              record("rolled-back");
              db.prepare("UPDATE custom_subject SET title='bad' WHERE id=?").run(id);
              throw new Error("subject-source-failure");
            })
          ).toThrow("subject-source-failure");
          expect(canonicalJson(store.logicalRows())).toBe(before);
          expect(store.frames()).toEqual(frames);
          sourceRollbacks++;
        }
      }
      if (slot % 8 === 7) await setImmediate();
    }
    const initial = [...left.frames(), ...right.frames()],
      held = initial.filter((_frame, index) => index % 17 === 0),
      available = initial.filter((_frame, index) => index % 17 !== 0).reverse();
    let receiveRollbacks = 0,
      duplicates = 0,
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
          values = view(third),
          apply = third.driver.apply.bind(third.driver);
        let failed = false;
        third.driver.apply = bytes => {
          apply(bytes);
          failed = true;
          throw new Error("subject-after-apply");
        };
        try {
          third.reconcile();
        } catch (error) {
          expect(String(error)).toContain("subject-after-apply");
        } finally {
          third.driver.apply = apply;
        }
        if (failed) {
          expect(canonicalJson(third.logicalRows())).toBe(before);
          expect(view(third)).toEqual(values);
          receiveRollbacks++;
        }
      }
      third.reconcile();
      if (offset % 84 === 0) {
        third.close();
        third = await operationSubjectReplica("third", undefined, join(directory, "third.db"));
        reopens++;
      }
      await setImmediate();
    }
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
          for (const store of [right, third])
            expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(store.logicalRows()));
        },
        { timeout: 40000 }
      );
      for (const sync of syncs) await sync.stop();
      for (let slot = 1; slot < 64; slot += 4) {
        for (const [store, owner] of [
          [left, "right"],
          [right, "left"],
        ] as const) {
          const id = store.driver.db
            .prepare("SELECT id FROM custom_subject WHERE title=?")
            .pluck()
            .get(`${owner}:${slot}:edited`);
          if (id === undefined) continue;
          store.write(db =>
            db
              .prepare(
                "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(?,?,'custom_subject',?)"
              )
              .run(at, id, `${owner}:${slot}:remote-observation`)
          );
        }
      }
      const all = new Map<string, Uint8Array>();
      for (const store of [left, right])
        for (const frame of store.frames()) all.set(Buffer.from(frame).toString("base64"), frame);
      for (const frame of [...all.values()].reverse()) await oracle.receive(frame);
      oracle.reconcile();
      for (const sync of syncs) await sync.start();
      await vi.waitFor(
        () => {
          for (const store of [left, right, third])
            expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(oracle.logicalRows()));
        },
        { timeout: 40000 }
      );
      for (const store of [left, right, third, oracle]) {
        expect(view(store)).toEqual(view(oracle));
        expect(store.outcomes()).toEqual(oracle.outcomes());
        expect(store.outcomes().every(value => value.status === "applied")).toBe(true);
        const rows = view(store);
        expect(rows).toHaveLength(322);
        expect(new Set(rows.map(row => row.target)).size).toBe(128);
        for (const owner of ["left", "right"])
          for (let slot = 0; slot < 64; slot++) {
            const matches = rows.filter(row => row.action.startsWith(`${owner}:${slot}:`));
            expect(new Set(matches.map(row => row.target)).size).toBe(1);
            expect(matches.find(row => row.action.endsWith(":create"))?.sourceAddress).toBe(
              String(slot + 1)
            );
            const opposite = rows.find(
              row => row.action === `${owner === "left" ? "right" : "left"}:${slot}:create`
            );
            expect(matches[0].target).not.toBe(opposite?.target);
          }
        expect(OperationTable.getOperationDailyCounts(store.driver.db, 2026)).toEqual([
          { time: "2026-02-01", count: 128 },
        ]);
        expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
      }
      expect(receiveRollbacks).toBeGreaterThan(0);
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            sourceTransactions: all.size,
            activities: 322,
            subjects: 128,
            deletedSubjects: 44,
            crossDeviceObservations: 22,
            sourceRollbacks,
            receiveRollbacks,
            duplicates,
            reopens,
            heldFramesRecoveredByHttp: held.length,
            fullReplayOracleEqual: true,
            scope:
              "Production operation schema/trigger/append-only/subject codec and generic catalog references to a newly declared target table, persistent SQLite and actual HTTP. Full real-library bootstrap and production native background service remain separate.",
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
  300000
);
