import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { canonicalJson } from "@tau/db-schema/replication";
import {
  operationRecoveryReplica,
  closeOperationRecoveryReplicas,
  copyRecoveryFacts,
} from "./operation-recovery-fixture";
import { prepareLegacyOperations } from "../../main/modules/database-replication/operation-preparation";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import OperationTable from "../../main/modules/tables/operation";

afterEach(closeOperationRecoveryReplicas);
it.runIf(process.env.TAU_OPERATION_RECOVERY_STRESS === "1")(
  "不可发布活动原件在重复来源、缺片、乱序、回滚、重开和实际 HTTP 补拉后完整收敛",
  async () => {
    const directory = resolve(
      "../../output/replica-business/operation-recovery-pressure",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const left = await operationRecoveryReplica(
        "a",
        undefined,
        undefined,
        join(directory, "left.db")
      ),
      checkpoint = left.store.checkpoint(),
      right = await operationRecoveryReplica(
        "b",
        checkpoint,
        undefined,
        join(directory, "right.db")
      ),
      oracle = await operationRecoveryReplica(
        "oracle",
        checkpoint,
        undefined,
        join(directory, "oracle.db"),
        { eventWindow: false }
      );
    let third = await operationRecoveryReplica(
        "c",
        checkpoint,
        undefined,
        join(directory, "third.db")
      ),
      sourceRollbacks = 0,
      receiveRollbacks = 0,
      duplicates = 0,
      reopens = 0;
    const expected: {
      id: string;
      kind: string;
      slot: number;
      sourceAddress: string;
      payloadSha256: string;
    }[] = [];
    for (let slot = 0; slot < 48; slot++) {
      const artifact = new Database(":memory:");
      try {
        artifact.exec(MAIN_SQL);
        artifact.exec(
          "DROP TRIGGER trg_operation_subject;INSERT INTO schema_meta(key,value,updated_at)VALUES('operation_subject_source','shared-original',1)"
        );
        const kind =
            slot % 3 === 0 ? "invalid-text" : slot % 3 === 1 ? "large-action" : "large-address",
          bytes =
            kind === "invalid-text"
              ? Buffer.from([97, 255, 0, slot])
              : Buffer.alloc(70000 + slot, slot + 1),
          at = new Date(2026, 1, 1 + (slot % 4), 12).getTime();
        if (kind === "invalid-text")
          artifact
            .prepare(
              "INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(?,?,?,CAST(? AS TEXT),'update')"
            )
            .run(slot + 1, at, slot + 100, bytes);
        else
          artifact
            .prepare(
              `INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(?,?,?,'custom_subject',${kind === "large-action" ? "CAST(? AS TEXT)" : "'update'"})`
            )
            .run(
              ...(kind === "large-action"
                ? [slot + 1, at, slot + 100, bytes]
                : [slot + 1, at, bytes])
            );
        expect(prepareLegacyOperations(artifact)).toMatchObject({
          prepared: 0,
          recovered: 1,
          issues: [],
        });
        const id = artifact.prepare("SELECT id FROM recovery_records").pluck().get() as string;
        expected.push({
          id,
          kind,
          slot,
          sourceAddress: String(slot + 100),
          payloadSha256: createHash("sha256").update(bytes).digest("hex"),
        });
        for (const [peer, index] of [
          [left, 0],
          [right, 1],
        ] as const) {
          if (slot % 8 === 0) {
            const before = canonicalJson(peer.store.logicalRows()),
              frames = peer.store.frames();
            expect(() =>
              peer.store.write(db => {
                copyRecoveryFacts(artifact, db);
                throw new Error("recovery-source-failure");
              })
            ).toThrow("recovery-source-failure");
            expect(canonicalJson(peer.store.logicalRows())).toBe(before);
            expect(peer.store.frames()).toEqual(frames);
            sourceRollbacks++;
          }
          // 两端独立发现相同原件，部分材料只由一端首次发布。
          if (index === 0 || slot % 2 === 0)
            peer.store.write(db => copyRecoveryFacts(artifact, db));
        }
      } finally {
        artifact.close();
      }
      if (slot % 4 === 3) await setImmediate();
    }
    const initial = [...left.store.frames(), ...right.store.frames()],
      held = initial.filter((_frame, index) => index % 11 === 0),
      available = initial.filter((_frame, index) => index % 11 !== 0).reverse();
    for (let offset = 0; offset < available.length; offset += 4) {
      for (const frame of available.slice(offset, offset + 4)) {
        await third.store.receive(frame);
        if (offset % 12 === 0) {
          await third.store.receive(frame);
          duplicates++;
        }
      }
      if (offset % 16 === 0) {
        const before = canonicalJson(third.store.logicalRows()),
          apply = third.store.driver.apply.bind(third.store.driver);
        let failed = false;
        third.store.driver.apply = bytes => {
          apply(bytes);
          failed = true;
          throw new Error("recovery-after-apply");
        };
        try {
          third.store.reconcile();
        } catch (error) {
          expect(String(error)).toContain("recovery-after-apply");
        } finally {
          third.store.driver.apply = apply;
        }
        if (failed) {
          receiveRollbacks++;
          expect(canonicalJson(third.store.logicalRows())).toBe(before);
        }
      }
      third.store.reconcile();
      if (offset % 24 === 0) {
        third.store.close();
        third = await operationRecoveryReplica(
          "c",
          undefined,
          undefined,
          join(directory, "third.db")
        );
        reopens++;
      }
      await setImmediate();
    }
    for (const frame of [...initial].reverse()) await oracle.store.receive(frame);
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
      for (const peer of [left, right, third, oracle]) {
        expect(peer.store.outcomes()).toEqual(oracle.store.outcomes());
        expect(peer.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
        const archive = new RecoveryRowStore(
          peer.store.driver.db,
          "source",
          new Set(["operation"])
        );
        for (const record of expected) {
          const material = archive.read(record.id),
            value =
              material.values[
                record.kind === "invalid-text" ? 3 : record.kind === "large-action" ? 4 : 2
              ];
          if (value.type !== "blob" && value.type !== "text") throw new Error("原件存储类型丢失");
          expect(createHash("sha256").update(value.bytes).digest("hex")).toBe(record.payloadSha256);
          expect(value.type).toBe(record.kind === "large-address" ? "blob" : "text");
        }
        expect(
          peer.store.driver.db.prepare("SELECT count(*) FROM operation_recovery").pluck().get()
        ).toBe(48n);
        expect(peer.store.driver.db.prepare("SELECT count(*) FROM operation").pluck().get()).toBe(
          0n
        );
        expect(OperationTable.getOperationDailyCounts(peer.store.driver.db, 2026)).toEqual(
          [4, 3, 2, 1].map(day => ({ time: `2026-02-0${day}`, count: 12 }))
        );
        expect(peer.store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(peer.store.driver.db.pragma("foreign_key_check")).toEqual([]);
      }
      expect(receiveRollbacks).toBeGreaterThan(0);
      writeFileSync(join(directory, "expected.json"), JSON.stringify(expected, null, 2));
      writeFileSync(
        join(directory, "summary.json"),
        JSON.stringify(
          {
            sourceTransactions: initial.length,
            rawActivityPackets: 48,
            duplicateIndependentPublications: 24,
            sourceRollbacks,
            receiveRollbacks,
            duplicates,
            reopens,
            heldFramesRecoveredByHttp: held.length,
            fullReplayOracleEqual: true,
            packetTypes: { invalidText: 16, largeAction: 16, largeAddress: 16 },
            scope:
              "Production raw packet preparation/capture, generic incremental publication, real persistent SQLite and HTTP; actual-phone preparation pressure and full-library bootstrap remain separate.",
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
