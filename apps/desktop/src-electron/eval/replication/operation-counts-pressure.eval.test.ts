import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import type Database from "better-sqlite3";
import { canonicalJson } from "@tau/db-schema/replication";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import { operationCountReplica, closeOperationReplicas } from "./operation-counts-fixture";
import OperationTable from "../../main/modules/tables/operation";
import { exchange } from "./fixture";

afterEach(closeOperationReplicas);
function oracleCounts(db: Database.Database, year: number) {
  const days = new Map<string, Set<string>>();
  for (const row of db
    .prepare("SELECT operation_time,operation_content_type,operation_id FROM operation")
    .all() as {
    operation_time: number;
    operation_content_type: string | null;
    operation_id: number | null;
  }[]) {
    const date = new Date(Number(row.operation_time));
    if (date.getFullYear() !== year) continue;
    const day = `${year}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    const values = days.get(day) ?? new Set<string>();
    values.add(JSON.stringify([row.operation_content_type, row.operation_id]));
    days.set(day, values);
  }
  return [...days]
    .map(([time, values]) => ({ time, count: values.size }))
    .sort((left, right) => right.time.localeCompare(left.time));
}
it.runIf(process.env.TAU_OPERATION_COUNTS_STRESS === "1")(
  "历史活动的三端补回、跨年更正、删除旧修改相遇、缓存回滚和 HTTP 缺片恢复后统计一致",
  async () => {
    const directory = resolve(
      "../../output/replica-business/operation-counts-pressure",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const left = await operationCountReplica("a", undefined, join(directory, "left.db")),
      right = await operationCountReplica(
        "b",
        left.store.checkpoint(),
        join(directory, "right.db")
      );
    const checkpoint = left.store.checkpoint();
    let third = await operationCountReplica("c", checkpoint, join(directory, "third.db"));
    const oracle = await operationCountReplica("oracle", checkpoint, join(directory, "oracle.db"), {
      eventWindow: false,
    });
    const years = [2024, 2025];
    const prime = (peer: typeof left) =>
      years.map(year => OperationTable.getOperationDailyCounts(peer.db, year));
    for (const peer of [left, right, third, oracle]) prime(peer);
    for (let index = 0; index < 96; index++) {
      const at = new Date(2024, 1, 1 + (index % 12), 12).getTime();
      for (const [peer, type] of [
        [left, "card"],
        [right, "article"],
      ] as const)
        peer.store.write(db =>
          db
            .prepare(
              "INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(?,?,?,?)"
            )
            .run(at, index % 16, type, `${type}-${index}`)
        );
      if (index % 8 === 0) await setImmediate();
    }
    await exchange(left.store, right.store);
    await exchange(right.store, left.store);
    prime(left);
    prime(right);
    for (let index = 0; index < 48; index++) {
      left.store.write(db =>
        db
          .prepare("UPDATE operation SET operation_time=? WHERE operation_action=?")
          .run(new Date(2025, 2, 1 + (index % 12), 12).getTime(), `card-${index}`)
      );
      right.store.write(db =>
        db
          .prepare(
            "UPDATE operation SET operation_content_type='content',subject=json_set(subject,'$.table','contents') WHERE operation_action=?"
          )
          .run(`article-${index}`)
      );
      if (index % 8 === 0) await setImmediate();
    }
    for (let index = 48; index < 60; index++) {
      left.store.write(db =>
        db.prepare("DELETE FROM operation WHERE operation_action=?").run(`card-${index}`)
      );
      right.store.write(db =>
        db
          .prepare("UPDATE operation SET operation_time=? WHERE operation_action=?")
          .run(new Date(2025, 3, 1, 12).getTime(), `card-${index}`)
      );
    }
    await exchange(left.store, right.store);
    await exchange(right.store, left.store);
    const frames = left.store.frames();
    expect(frames).toHaveLength(312);
    const held = frames.filter((_frame, index) => index % 23 === 0),
      available = frames.filter((_frame, index) => index % 23 !== 0);
    let duplicates = 0,
      rollbacks = 0,
      reopens = 0;
    for (let offset = 0; offset < available.length; offset += 8) {
      for (const frame of available.slice(offset, offset + 8)) {
        await third.store.receive(frame);
        if (offset % 24 === 0) {
          await third.store.receive(frame);
          duplicates++;
        }
      }
      if (offset % 48 === 0) {
        const before = canonicalJson(third.store.logicalRows()),
          cache = third.db.prepare("SELECT * FROM operation_daily_counts ORDER BY date").all();
        const apply = third.store.driver.apply.bind(third.store.driver);
        let failed = false;
        third.store.driver.apply = bytes => {
          apply(bytes);
          failed = true;
          throw new Error("operation-count-pressure-after-apply");
        };
        try {
          third.store.reconcile();
        } catch (error) {
          expect(String(error)).toContain("operation-count-pressure-after-apply");
        } finally {
          third.store.driver.apply = apply;
        }
        if (failed) {
          rollbacks++;
          expect(canonicalJson(third.store.logicalRows())).toBe(before);
          expect(
            third.db.prepare("SELECT * FROM operation_daily_counts ORDER BY date").all()
          ).toEqual(cache);
        }
      }
      third.store.reconcile();
      prime(third);
      if (offset % 72 === 0) {
        third.store.close();
        third = await operationCountReplica("c", undefined, join(directory, "third.db"));
        reopens++;
      }
      await setImmediate();
    }
    expect(rollbacks).toBeGreaterThan(0);
    expect(held.length).toBeGreaterThan(0);
    for (const frame of [...frames].reverse()) await oracle.store.receive(frame);
    oracle.store.reconcile();
    const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") }),
      syncs: AutomaticReplicaSync[] = [];
    try {
      for (const peer of [left, right, third]) {
        const sync = new AutomaticReplicaSync(
          peer.store,
          new LoopbackReplicaProvider(relay.url, relay.token),
          1,
          100
        );
        syncs.push(sync);
        await sync.start();
      }
      await vi.waitFor(
        () => {
          for (const peer of [left, right, third])
            expect(canonicalJson(peer.store.logicalRows())).toBe(
              canonicalJson(oracle.store.logicalRows())
            );
        },
        { timeout: 40000 }
      );
      const counts = prime(oracle);
      for (const peer of [left, right, third, oracle]) {
        expect(prime(peer)).toEqual(counts);
        expect(prime(peer)).toEqual(years.map(year => oracleCounts(peer.db, year)));
        expect(peer.store.outcomes()).toEqual(oracle.store.outcomes());
        expect(peer.db.prepare("SELECT count(*) FROM operation").pluck().get()).toBe(180);
        expect(peer.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
        expect(peer.store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(peer.store.driver.db.pragma("foreign_key_check")).toEqual([]);
      }
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            sourceTransactions: frames.length,
            initialActivities: 192,
            finalActivities: 180,
            typedSubjects: 16,
            concurrentCrossYearEdits: 48,
            concurrentTypeCorrections: 48,
            deletesVersusOldEdits: 12,
            heldFramesRecoveredByHttp: held.length,
            duplicates,
            applyThenThrowRollbacks: rollbacks,
            reopens,
            counts,
            fullReplayAndIndependentCountsOracleEqual: true,
            scope:
              "Activity cache invalidation/typed-local-target aggregation contract using actual shared SQLite tables and three desktop peers plus full replay oracle. Mutable fixture activity fields and scalar target numbers intentionally do not prove production immutable activity identities, target remapping, native capture wiring or actual phones.",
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
