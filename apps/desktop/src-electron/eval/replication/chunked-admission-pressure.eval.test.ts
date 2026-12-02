import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { canonicalJson, readReplicaPublicationFrame } from "@tau/db-schema/replication";
import {
  operationRecoveryReplica,
  closeOperationRecoveryReplicas,
} from "./operation-recovery-fixture";
import { prepareLegacyOperations } from "../../main/modules/database-replication/operation-preparation";
import { RecoveryRowStore } from "../../main/modules/database-replication/recovery-rows";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import OperationTable from "../../main/modules/tables/operation";
import type { ReplicaStore } from "@tau/database-replication/store";

afterEach(closeOperationRecoveryReplicas);
type Row = Record<string, null | number | bigint | string | Buffer>;
function insert(db: Database.Database, table: string, row: Row) {
  const names = Object.keys(row);
  db.prepare(
    `INSERT INTO ${table}(${names.join(",")})VALUES(${names.map(() => "?").join(",")})`
  ).run(...names.map(name => row[name]));
}
function copyPacket(
  source: Database.Database,
  target: Database.Database,
  id: string,
  phase: "manifest" | "first" | "finish"
) {
  if (phase === "manifest") {
    insert(
      target,
      "recovery_records",
      source.prepare("SELECT * FROM recovery_records WHERE id=?").get(id) as Row
    );
    return;
  }
  for (const row of source
    .prepare(
      `SELECT * FROM recovery_record_parts WHERE record_id=? AND part_index${phase === "first" ? "=0" : ">0"}`
    )
    .all(id) as Row[])
    insert(target, "recovery_record_parts", row);
  if (phase === "finish")
    insert(
      target,
      "operation_recovery",
      source.prepare("SELECT * FROM operation_recovery WHERE record_id=?").get(id) as Row
    );
}
function publishedManifest(store: ReplicaStore, id: string) {
  return store.driver.db
    .prepare(
      "SELECT count(*) FROM replica_publication_members m JOIN replica_events e ON e.id=m.event_id JOIN json_each(CAST(e.payload AS TEXT),'$.mutations') j WHERE json_extract(j.value,'$.row.table')='recovery_records' AND json_extract(j.value,'$.fields.id.values[0].value')=?"
    )
    .pluck()
    .get(id);
}

it.runIf(process.env.TAU_CHUNKED_ADMISSION_STRESS === "1")(
  "分阶段原件在迟到、损坏封存组、缺片、重复、回滚、重开及 HTTP 补拉后不暴露半份材料",
  async () => {
    const directory = resolve(
      "../../output/replica-business/chunked-admission-pressure",
      randomUUID()
    );
    mkdirSync(directory, { recursive: true });
    const artifact = new Database(join(directory, "artifacts.db"));
    artifact.exec(MAIN_SQL);
    artifact.exec(
      "DROP TRIGGER trg_operation_subject;INSERT INTO schema_meta(key,value,updated_at)VALUES('operation_subject_source','admission-origin',1)"
    );
    const expected: { slot: number; id: string; kind: string; payloadHash: string }[] = [];
    for (let slot = 0; slot < 32; slot++) {
      const at = new Date(2026, 1, 1 + (slot % 4), 12).getTime(),
        bytes = slot % 2 ? Buffer.alloc(70000 + slot, slot + 1) : Buffer.from([97, 255, 0, slot]);
      if (slot % 2)
        artifact
          .prepare(
            "INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(?,?,?,'custom_subject',CAST(? AS TEXT))"
          )
          .run(slot + 1, at, slot + 100, bytes);
      else
        artifact
          .prepare(
            "INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(?,?,?,CAST(? AS TEXT),'update')"
          )
          .run(slot + 1, at, slot + 100, bytes);
      expected.push({
        slot,
        id: "",
        kind: slot % 2 ? "large-action" : "invalid-text",
        payloadHash: createHash("sha256").update(bytes).digest("hex"),
      });
    }
    expect(prepareLegacyOperations(artifact)).toMatchObject({ prepared: 0, recovered: 32 });
    for (const row of artifact.prepare("SELECT id,component_id FROM recovery_records").all() as {
      id: string;
      component_id: string;
    }[])
      expected[Number(row.component_id.slice("operation:".length)) - 1].id = row.id;
    const leftFile = join(directory, "left.db"),
      rightFile = join(directory, "right.db"),
      thirdFile = join(directory, "third.db");
    let left = await operationRecoveryReplica("a", undefined, undefined, leftFile);
    const checkpoint = left.store.checkpoint();
    let right = await operationRecoveryReplica("b", checkpoint, undefined, rightFile),
      third = await operationRecoveryReplica("c", checkpoint, undefined, thirdFile);
    const oracle = await operationRecoveryReplica(
      "oracle",
      checkpoint,
      undefined,
      join(directory, "oracle.db"),
      { eventWindow: false }
    );
    const assigned = (slot: number) => (slot % 8 === 0 ? [left, right] : [slot % 2 ? right : left]);
    let sourceRollbacks = 0,
      reopens = 0,
      receiveRollbacks = 0,
      duplicates = 0;
    const violations: string[] = [];
    const observe = () =>
      third.store.onCommitted(() => {
        try {
          const archive = new RecoveryRowStore(
            third.store.driver.db,
            "read",
            new Set(["operation"])
          );
          for (const row of third.store.driver.db
            .prepare("SELECT id FROM recovery_records")
            .iterate() as Iterable<{ id: string }>)
            archive.verify(row.id);
        } catch (error) {
          violations.push(String(error));
        }
      });
    let stopObserve = observe();
    try {
      for (const record of expected) {
        for (const peer of assigned(record.slot)) {
          peer.store.write(db => copyPacket(artifact, db, record.id, "manifest"));
          expect(publishedManifest(peer.store, record.id)).toBe(0n);
        }
        if (record.slot % 8 === 7)
          for (const [peer, name] of [
            [left, "a"],
            [right, "b"],
          ] as const)
            peer.store.write(db =>
              db
                .prepare("INSERT INTO custom_subject(title)VALUES(?)")
                .run(`independent-${name}-${record.slot}`)
            );
        if (record.slot % 4 === 3) await setImmediate();
      }
      left.store.close();
      right.store.close();
      left = await operationRecoveryReplica("a", undefined, undefined, leftFile);
      right = await operationRecoveryReplica("b", undefined, undefined, rightFile);
      reopens += 2;
      for (const record of expected) {
        for (const peer of assigned(record.slot))
          peer.store.write(db => copyPacket(artifact, db, record.id, "first"));
        if (record.slot % 4 === 3) await setImmediate();
      }
      for (const record of expected) {
        for (const peer of assigned(record.slot)) {
          if (record.slot % 8 === 0) {
            const before = canonicalJson(peer.store.logicalRows()),
              frames = peer.store.frames();
            expect(() =>
              peer.store.write(db => {
                copyPacket(artifact, db, record.id, "finish");
                throw new Error("staged-source-rollback");
              })
            ).toThrow("staged-source-rollback");
            expect(canonicalJson(peer.store.logicalRows())).toBe(before);
            expect(peer.store.frames()).toEqual(frames);
            sourceRollbacks++;
          }
          peer.store.write(db => copyPacket(artifact, db, record.id, "finish"));
        }
        if (record.slot % 4 === 3) await setImmediate();
      }
      for (const peer of [left, right])
        for (let pass = 0; pass < 32; pass++) {
          const result = peer.store.flushPublications();
          if (!result.pending) break;
          if (result.failed.length) throw new Error(result.failed[0].error);
        }
      const valid = [...left.store.frames(), ...right.store.frames()];
      expect(valid).toHaveLength(116);
      const units = new Map<string, ReturnType<typeof readReplicaPublicationFrame>[]>();
      for (const frame of valid) {
        const decoded = readReplicaPublicationFrame(frame, left.store.profile, left.store.limits);
        if (!decoded) throw new Error("自动发布组缺失");
        const events = units.get(decoded.group.id) ?? [];
        events.push(decoded);
        units.set(decoded.group.id, events);
      }
      const corrupt: Uint8Array[] = [];
      for (const [index, frames] of [...units.values()]
        .filter(frames => frames.length === 3)
        .slice(0, 8)
        .entries()) {
        const ordered = frames
            .filter((frame): frame is NonNullable<typeof frame> => Boolean(frame))
            .sort((a, b) => Number(a.event.sequence) - Number(b.event.sequence)),
          actor = `corrupt-${index}`,
          ids = new Map(ordered.map((frame, offset) => [frame.event.id, `${actor}#${offset + 1}`])),
          group = { id: `corrupt-group-${index}`, events: [...ids.values()] };
        ordered.forEach((frame, offset) => {
          const event = {
            ...frame.event,
            id: `${actor}#${offset + 1}`,
            actor,
            sequence: String(offset + 1),
            clock: String(offset + 1),
            dependencies: frame.event.dependencies.map(id => ids.get(id) ?? id),
            mutations: frame.event.mutations.map(mutation => {
              if (mutation.kind === "delete" || mutation.row.table !== "recovery_record_parts")
                return mutation;
              const indexField = mutation.fields.part_index;
              const part = indexField.kind === "values" ? indexField.values[0] : undefined,
                value = mutation.fields.data;
              if (
                part?.kind !== "integer" ||
                part.value !== "1" ||
                value.kind !== "values" ||
                value.values[0]?.kind !== "blob"
              )
                return mutation;
              const data = value.values[0].value;
              return {
                ...mutation,
                fields: {
                  ...mutation.fields,
                  data: {
                    ...value,
                    values: [
                      {
                        kind: "blob" as const,
                        value: (data.startsWith("00") ? "01" : "00") + data.slice(2),
                      },
                    ],
                  },
                },
              };
            }),
          };
          if (offset === 2)
            event.mutations.push({
              kind: "create",
              row: { table: "custom_subject", key: `bad-business-${index}`, birth: event.id },
              fields: {
                title: {
                  kind: "values",
                  values: [{ kind: "text", value: `bad-business-${index}` }],
                },
              },
            });
          corrupt.push(
            new TextEncoder().encode(
              canonicalJson({ kind: "publication", protocol: 2, group, event })
            )
          );
        });
      }
      expect(corrupt).toHaveLength(24);
      // 被留住的输入必须有实际耐久上游；否则任何补拉都无法找回合成字节。
      for (const frame of corrupt) await left.store.receive(frame);
      left.store.reconcile();
      const all = [...valid, ...corrupt],
        held = all.filter((_frame, index) => index % 13 === 0),
        available = all.filter((_frame, index) => index % 13 !== 0).reverse();
      for (let offset = 0; offset < available.length; offset += 6) {
        for (const frame of available.slice(offset, offset + 6)) {
          await third.store.receive(frame);
          if (offset % 18 === 0) {
            await third.store.receive(frame);
            duplicates++;
          }
        }
        if (offset % 24 === 0) {
          const before = canonicalJson(third.store.logicalRows()),
            apply = third.store.driver.apply.bind(third.store.driver);
          let failed = false;
          third.store.driver.apply = bytes => {
            apply(bytes);
            failed = true;
            throw new Error("staged-after-apply");
          };
          try {
            third.store.reconcile();
          } catch (error) {
            expect(String(error)).toContain("staged-after-apply");
          } finally {
            third.store.driver.apply = apply;
          }
          if (failed) {
            receiveRollbacks++;
            expect(canonicalJson(third.store.logicalRows())).toBe(before);
          }
        }
        third.store.reconcile();
        if (offset % 42 === 0) {
          stopObserve();
          third.store.close();
          third = await operationRecoveryReplica("c", undefined, undefined, thirdFile);
          stopObserve = observe();
          reopens++;
        }
        await setImmediate();
      }
      for (const frame of [...all].reverse()) await oracle.store.receive(frame);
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
          await sync.start().catch(error => {
            expect(String(error)).toContain("冲突");
            expect(sync.status).toMatchObject({ phase: "error", backlog: { conflict: true } });
          });
        }
        await vi.waitFor(
          () => {
            for (const peer of [left, right, third]) {
              expect(canonicalJson(peer.store.logicalRows())).toBe(
                canonicalJson(oracle.store.logicalRows())
              );
              expect(peer.store.outcomes()).toEqual(oracle.store.outcomes());
              expect(
                peer.store.driver.db.prepare("SELECT count(*) FROM replica_events").pluck().get()
              ).toBe(140n);
            }
          },
          { timeout: 60000 }
        );
        for (const sync of syncs) {
          await expect(sync.flush()).rejects.toThrow("冲突");
          expect(sync.status).toMatchObject({ phase: "error", backlog: { conflict: true } });
        }
        for (const peer of [left, right, third, oracle]) {
          expect(peer.store.outcomes()).toEqual(oracle.store.outcomes());
          expect(
            peer.store.outcomes().filter(outcome => outcome.status === "conflict")
          ).toHaveLength(24);
          expect(
            peer.store.driver.db.prepare("SELECT count(*) FROM operation_recovery").pluck().get()
          ).toBe(32n);
          expect(
            peer.store.driver.db.prepare("SELECT count(*) FROM custom_subject").pluck().get()
          ).toBe(8n);
          expect(OperationTable.getOperationDailyCounts(peer.store.driver.db, 2026)).toEqual(
            [4, 3, 2, 1].map(day => ({ time: `2026-02-0${day}`, count: 8 }))
          );
          const archive = new RecoveryRowStore(
            peer.store.driver.db,
            "read",
            new Set(["operation"])
          );
          for (const record of expected) {
            const read = archive.read(record.id),
              value = read.values[record.kind === "large-action" ? 4 : 3];
            if (value.type !== "text") throw new Error("原件类型损坏");
            expect(createHash("sha256").update(value.bytes).digest("hex")).toBe(record.payloadHash);
          }
          expect(peer.store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
          expect(peer.store.driver.db.pragma("foreign_key_check")).toEqual([]);
        }
        expect(violations).toEqual([]);
        expect(receiveRollbacks).toBeGreaterThan(0);
        writeFileSync(join(directory, "expected.json"), JSON.stringify(expected, null, 2));
        writeFileSync(
          join(directory, "summary.json"),
          JSON.stringify(
            {
              sourceTransactions: 116,
              stagedMaterialTransactions: 108,
              independentTransactions: 8,
              corruptInputEvents: 24,
              corruptGroups: 8,
              materialPackets: 32,
              duplicateSourcePackets: 4,
              sourceRollbacks,
              receiveRollbacks,
              reopens,
              duplicates,
              heldFramesRecoveredByHttp: held.length,
              noPartiallyVisibleMaterials: true,
              fullReplayOracleEqual: true,
              scope:
                "Generic automatic chunked admission/publication with staged source transactions, immutable SQLite original packets, late data, real HTTP and persistent desktop peers. Persistent Rust is covered by targeted contracts; actual hardware and full production services remain separate.",
            },
            null,
            2
          )
        );
      } finally {
        for (const sync of syncs) await sync.stop();
        await relay.close();
      }
    } finally {
      stopObserve();
      artifact.close();
    }
  },
  300000
);
