import { expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { canonicalJson } from "@tau/db-schema/replication";
import { afterDatabaseCommit } from "../../main/modules/database-replication/driver";
import { onOperationRecorded } from "../../main/modules/operation-events";
import OperationTable from "../../main/modules/tables/operation";
import { operationCountReplica, closeOperationReplicas } from "./operation-counts-fixture";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { binding } from "./fixture";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
} from "../../main/modules/database-replication/native-endpoint";
import { operationCountProjection } from "../../main/modules/database-replication/operation-count-projection";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";

it.runIf(process.env.TAU_COMMIT_EFFECTS_STRESS === "1")(
  "大量来源通知在保存点回滚、真实原生崩溃和网络重放后只对应已提交事实",
  async () => {
    const directory = resolve(
      "../../output/replica-business/commit-effects-pressure",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const left = await operationCountReplica("a", undefined, join(directory, "left.db")),
      checkpoint = left.store.checkpoint(),
      right = await operationCountReplica("b", checkpoint, join(directory, "right.db")),
      third = await operationCountReplica("c", checkpoint, join(directory, "third.db")),
      oracle = await operationCountReplica("oracle", checkpoint, join(directory, "oracle.db"), {
        eventWindow: false,
      });
    const activities: { id: number; action: string; acknowledged: boolean }[] = [],
      effects: { id: number; slot: number; committed: boolean; inTransaction: boolean }[] = [];
    let acknowledged = true,
      sourceRollbacks = 0,
      savepointRollbacks = 0,
      duplicates = 0,
      receiveRollbacks = 0,
      nativeCrashes = 0;
    const stop = onOperationRecorded(event =>
      activities.push({ id: event.entityId, action: event.action, acknowledged })
    );
    const nativeDirectory = join(directory, "native");
    mkdirSync(nativeDirectory);
    let process: Awaited<ReturnType<typeof openRustReplicaPeer>> | undefined,
      phone: NativeReplicaEndpoint | undefined;
    const syncs: AutomaticReplicaSync[] = [];
    let relay: Awaited<ReturnType<typeof startLocalReplicaRelay>> | undefined;
    try {
      for (let index = 0; index < 128; index++) {
        for (const [replica, base] of [
          [left, 1000],
          [right, 2000],
        ] as const) {
          const id = base + index;
          if (index % 11 === 0) {
            const frames = replica.store.frames();
            expect(() =>
              replica.store.write(db => {
                OperationTable.insertOperation(db, "pressure", "rolled-back", id, 1);
                afterDatabaseCommit(db, () =>
                  effects.push({ id, slot: -1, committed: false, inTransaction: db.inTransaction })
                );
                throw new Error("pressure-source-rollback");
              })
            ).toThrow("pressure-source-rollback");
            expect(replica.store.frames()).toEqual(frames);
            sourceRollbacks++;
          }
          replica.store.write(db => {
            if (index % 2 === 0) {
              expect(() =>
                db.transaction(() => {
                  OperationTable.insertOperation(db, "pressure", "savepoint-rollback", id, 1);
                  afterDatabaseCommit(db, () =>
                    effects.push({
                      id,
                      slot: -2,
                      committed: false,
                      inTransaction: db.inTransaction,
                    })
                  );
                  throw new Error("pressure-savepoint-rollback");
                })()
              ).toThrow("pressure-savepoint-rollback");
              savepointRollbacks++;
            }
            OperationTable.insertOperation(db, "pressure", "committed", id, 1);
            for (let slot = 0; slot < 16; slot++)
              afterDatabaseCommit(db, () =>
                effects.push({
                  id,
                  slot,
                  committed: Boolean(
                    db
                      .prepare(
                        "SELECT 1 FROM operation WHERE operation_id=? AND operation_action='committed'"
                      )
                      .get(id)
                  ),
                  inTransaction: db.inTransaction,
                })
              );
          });
        }
        if (index % 8 === 7) await setImmediate();
      }
      await vi.waitFor(
        () => {
          expect(activities).toHaveLength(256);
          expect(effects).toHaveLength(4096);
        },
        { timeout: 10000 }
      );
      expect(activities.every(event => event.action === "committed" && event.acknowledged)).toBe(
        true
      );
      expect(
        effects.every(effect => effect.committed && !effect.inTransaction && effect.slot >= 0)
      ).toBe(true);
      expect(new Set(effects.map(effect => `${effect.id}:${effect.slot}`)).size).toBe(4096);
      const initial = [...left.store.frames(), ...right.store.frames()],
        held = initial.filter((_frame, index) => index % 17 === 0),
        available = initial.filter((_frame, index) => index % 17 !== 0).reverse();
      for (let offset = 0; offset < available.length; offset += 8) {
        for (const frame of available.slice(offset, offset + 8)) {
          await third.store.receive(frame);
          if (offset % 24 === 0) {
            await third.store.receive(frame);
            duplicates++;
          }
        }
        if (offset % 40 === 0) {
          const before = canonicalJson(third.store.logicalRows()),
            apply = third.store.driver.apply.bind(third.store.driver);
          let failed = false;
          third.store.driver.apply = bytes => {
            apply(bytes);
            failed = true;
            throw new Error("pressure-after-apply");
          };
          try {
            third.store.reconcile();
          } catch (error) {
            expect(String(error)).toContain("pressure-after-apply");
          } finally {
            third.store.driver.apply = apply;
          }
          if (failed) {
            expect(canonicalJson(third.store.logicalRows())).toBe(before);
            receiveRollbacks++;
          }
        }
        third.store.reconcile();
        await setImmediate();
      }
      process = await openRustReplicaPeer(nativeDirectory, MAIN_SQL);
      const open = (seed = false) => {
        if (!process) throw new Error("原生进程缺失");
        return NativeReplicaEndpoint.open(
          process.connection,
          { nativeBinding: binding },
          { source: "operation-counts", epoch: "epoch", actor: "phone" },
          left.policies,
          seed ? checkpoint : undefined,
          undefined,
          { projector: operationCountProjection }
        );
      };
      phone = await open(true);
      for (let index = 0; index < 16; index++) {
        const id = 3000 + index;
        acknowledged = false;
        if (index % 5 === 0) {
          await expect(
            phone.write(
              db => OperationTable.insertOperation(db, "pressure", "native-failed", id, 1),
              true
            )
          ).rejects.toThrow();
          await phone.close();
          phone = undefined;
          await process.close();
          process = await openRustReplicaPeer(nativeDirectory, MAIN_SQL);
          phone = await open();
          nativeCrashes++;
        }
        await phone.write(db =>
          OperationTable.insertOperation(db, "pressure", "native-committed", id, 1)
        );
        acknowledged = true;
        await vi.waitFor(() =>
          expect(activities.filter(event => event.action === "native-committed")).toHaveLength(
            index + 1
          )
        );
      }
      expect(activities).toHaveLength(272);
      expect(
        activities.every(
          event => event.acknowledged && ["committed", "native-committed"].includes(event.action)
        )
      ).toBe(true);
      const all = [...initial, ...(await phone.frames())];
      for (const frame of [...all].reverse()) await oracle.store.receive(frame);
      oracle.store.reconcile();
      relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
      for (const endpoint of [left.store, right.store, third.store, phone]) {
        const sync = new AutomaticReplicaSync(
          endpoint,
          new LoopbackReplicaProvider(relay.url, relay.token),
          1,
          100
        );
        syncs.push(sync);
        await sync.start();
      }
      await vi.waitFor(
        async () => {
          for (const replica of [left, right, third])
            expect(canonicalJson(replica.store.logicalRows())).toBe(
              canonicalJson(oracle.store.logicalRows())
            );
          expect(await phone?.rows("SELECT count(*) AS count FROM operation")).toEqual([
            { count: 272n },
          ]);
          const nativeRows = await phone?.rows(
            "SELECT CAST(COALESCE(materialized,baseline) AS TEXT) AS payload FROM replica_rows WHERE COALESCE(materialized,baseline) IS NOT NULL ORDER BY row_key"
          );
          if (!nativeRows) throw new Error("原生行版本缺失");
          expect(
            canonicalJson(
              nativeRows.map(row => {
                if (typeof row.payload !== "string") throw new Error("原生行版本无效");
                return JSON.parse(row.payload);
              })
            )
          ).toBe(canonicalJson(oracle.store.logicalRows()));
        },
        { timeout: 40000 }
      );
      for (const replica of [left, right, third, oracle]) {
        expect(replica.store.outcomes()).toEqual(oracle.store.outcomes());
        expect(replica.store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(replica.store.driver.db.pragma("foreign_key_check")).toEqual([]);
        expect(
          replica.store.driver.db.prepare("SELECT count(*) FROM operation").pluck().get()
        ).toBe(272n);
      }
      expect(activities).toHaveLength(272);
      expect(effects).toHaveLength(4096);
      expect(receiveRollbacks).toBeGreaterThan(0);
      if (!process) throw new Error("原生进程缺失");
      expect(await nativePeerRequest(process.connection, { command: "snapshot" })).toMatchObject({
        connectionGeneration: 1,
      });
      writeFileSync(
        join(directory, "delivered.json"),
        JSON.stringify({ activities, effects }, null, 2)
      );
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            sourceTransactions: 272,
            desktopActivities: 256,
            nativeActivities: 16,
            postCommitEffects: 4096,
            sourceRollbacks,
            savepointRollbacks,
            nativeCrashes,
            receiveRollbacks,
            heldFramesRecoveredByHttp: held.length,
            duplicates,
            fullReplayOracleEqual: true,
            remoteDidNotCreateSourceActivities: true,
            scope:
              "Real SQLite source effects, persistent Rust CAS with process crashes, three desktop peers plus native peer and a fourth full replay oracle, actual HTTP. Operation target migration, all production producers, full-library activation and actual-phone pressure remain separate.",
          },
          null,
          2
        )
      );
    } finally {
      for (const sync of syncs) await sync.stop();
      await relay?.close();
      stop();
      await phone?.close();
      await process?.close();
      closeOperationReplicas();
    }
  },
  300000
);
