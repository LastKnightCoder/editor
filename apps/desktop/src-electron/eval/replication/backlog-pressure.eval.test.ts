import { expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  canonicalJson,
  decodeReplicaEvent,
  readReplicaPublicationFrame,
} from "@tau/db-schema/replication";
import { AutomaticReplicaSync, bytesHash } from "@tau/database-replication/transport";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";
import { peer } from "./fixture";

it.runIf(process.env.TAU_REPLICA_BACKLOG_STRESS === "1")(
  "坏包、约束冲突、缺片和接收后故障并存时，持续增量与重开不丢独立修改或误报成功",
  async () => {
    const directory = resolve("../../output/replica-business/backlog-pressure", randomUUID());
    mkdirSync(directory, { recursive: true });
    const left = await peer(undefined, join(directory, "left.db"), "left", {
      initialize: db => {
        const insert = db.prepare("INSERT INTO notes(title,body)VALUES(?,?)");
        for (let index = 0; index < 64; index++) insert.run(`note-${index}`, `base-${index}`);
      },
    });
    const checkpoint = left.checkpoint();
    const right = await peer(checkpoint, join(directory, "right.db"), "right"),
      oracle = await peer(checkpoint, join(directory, "reference.db"), "reference", {
        storeOptions: { eventWindow: false },
      });
    const targetFile = join(directory, "receiver.db");
    let target = await peer(checkpoint, targetFile, "receiver");
    const stores = [left, right, oracle];
    const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
    const provider = new LoopbackReplicaProvider(relay.url, relay.token);
    const reads = new Map<string, number>();
    let sync: AutomaticReplicaSync | undefined;
    const openSync = () => {
      sync = new AutomaticReplicaSync(
        target,
        {
          get: async name => {
            if (name.includes("/events/")) reads.set(name, (reads.get(name) ?? 0) + 1);
            return provider.get(name);
          },
          putImmutable: provider.putImmutable.bind(provider),
          changes: provider.changes.bind(provider),
          list: provider.list.bind(provider),
        },
        1,
        60000
      );
      return sync;
    };
    let reopens = 0,
      rollbacks = 0,
      duplicates = 0;
    try {
      for (let index = 0; index < 64; index++) {
        left.write(db =>
          db.prepare("UPDATE notes SET body=? WHERE id=?").run(`left-${index}`, index + 1)
        );
        left.write(db =>
          db.prepare("UPDATE notes SET title=? WHERE id=?").run(`title-${index}`, index + 1)
        );
        left.registerPublication({
          id: `group-${index}`,
          events: [`left#${index * 4 + 1}`, `left#${index * 4 + 2}`],
        });
        left.write(db =>
          db.prepare("INSERT INTO folders(title)VALUES(?)").run(`collision-${index}`)
        );
        left.write(db =>
          db
            .prepare("INSERT INTO opaque(wide,bits)VALUES(?,?)")
            .run(index, Buffer.from(`left-${index}`))
        );
        right.write(db =>
          db
            .prepare("UPDATE notes SET done=1,completed_at=? WHERE title=?")
            .run(index + 1, `note-${index}`)
        );
        right.write(db =>
          db.prepare("INSERT INTO folders(title)VALUES(?)").run(`collision-${index}`)
        );
        right.write(db =>
          db
            .prepare("INSERT INTO opaque(wide,bits)VALUES(?,?)")
            .run(index + 64, Buffer.from(`right-${index}`))
        );
      }
      const frames = [...left.frames(), ...right.frames()],
        delayed: Uint8Array[] = [],
        available: Uint8Array[] = [];
      for (const frame of frames) {
        const event =
          readReplicaPublicationFrame(frame, left.profile, left.limits)?.event ??
          decodeReplicaEvent(frame, left.profile, left.limits);
        if (event.actor === "left" && Number(event.sequence) % 20 === 2) delayed.push(frame);
        else available.push(frame);
      }
      available.sort((a, b) => bytesHash(a).localeCompare(bytesHash(b)));
      const active = openSync(),
        root = `${active.dataRoot}events/`;
      const put = async (frame: Uint8Array) =>
        provider.putImmutable(`${root}${bytesHash(frame)}.bin`, frame);
      const rejected = Array.from({ length: 64 }, (_, index) => [
        Buffer.from(`invalid-${index}`),
        Buffer.from(JSON.stringify({ protocol: 99, index })),
      ]).flat();
      for (const frame of rejected) await put(frame);
      await expect(active.start()).rejects.toThrow("同步输入");
      for (let offset = 0; offset < available.length; offset += 24) {
        for (const frame of available.slice(offset, offset + 24)) {
          await put(frame);
          if (duplicates % 3 === 0) await put(frame);
          duplicates++;
        }
        if (!sync) throw new Error("同步服务丢失");
        if (offset % 96 === 0) {
          const before = canonicalJson(target.logicalRows());
          const apply = target.driver.apply.bind(target.driver);
          target.driver.apply = bytes => {
            apply(bytes);
            throw new Error("backlog-after-apply");
          };
          try {
            await expect(sync.flush()).rejects.toThrow("backlog-after-apply");
            expect(canonicalJson(target.logicalRows())).toBe(before);
            rollbacks++;
          } finally {
            target.driver.apply = apply;
          }
        }
        await expect(sync.flush()).rejects.toThrow("同步输入");
        expect(sync.status).toMatchObject({
          phase: "error",
          backlog: { invalid: true, incompatible: true },
        });
        if (offset % 96 === 0) {
          await sync.stop();
          target.close();
          target = await peer(undefined, targetFile, "receiver");
          await expect(openSync().start()).rejects.toThrow("同步输入");
          reopens++;
        }
      }
      expect(target.backlog().waiting).toBe(true);
      for (const frame of delayed) await put(frame);
      if (!sync) throw new Error("同步服务丢失");
      await expect(sync.flush()).rejects.toThrow("同步输入");
      for (const frame of [...frames].reverse()) await oracle.receive(frame);
      for (const frame of rejected) await oracle.receive(frame);
      oracle.reconcile();
      expect(canonicalJson(target.logicalRows())).toBe(canonicalJson(oracle.logicalRows()));
      expect(target.outcomes()).toEqual(oracle.outcomes());
      expect(target.backlog()).toEqual({
        waiting: false,
        conflict: true,
        invalid: true,
        incompatible: true,
      });
      expect(target.outcomes().filter(outcome => outcome.status === "conflict")).toHaveLength(64);
      expect(target.driver.db.prepare("SELECT count(*) FROM opaque").pluck().get()).toBe(128n);
      const notes = target.driver.db
        .prepare("SELECT title,body,done,completed_at FROM notes ORDER BY completed_at")
        .all();
      expect(notes).toEqual(
        Array.from({ length: 64 }, (_, index) => ({
          title: `title-${index}`,
          body: `left-${index}`,
          done: 1n,
          completed_at: BigInt(index + 1),
        }))
      );
      const beforeIdle = [...reads];
      await expect(sync.flush()).rejects.toThrow("同步输入");
      expect([...reads]).toEqual(beforeIdle);
      expect(reads.size).toBe(frames.length + rejected.length);
      expect([...reads.values()].every(count => count === 1)).toBe(true);
      for (const store of [target, oracle]) {
        expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
        expect(
          store.driver.db
            .prepare("SELECT count(*) FROM replica_inbox WHERE status IN('invalid','incompatible')")
            .pluck()
            .get()
        ).toBe(128n);
      }
      const summary = {
        directory,
        sourceTransactions: frames.length,
        rejectedInputs: rejected.length,
        conflicts: 64,
        independentBinaryRows: 128,
        notes: 64,
        delayedFrames: delayed.length,
        reopens,
        rollbacks,
        uniqueDownloads: reads.size,
        repeatedDownloads: 0,
        fullReplayEqual: true,
        incrementalDownloadsVerified: true,
        scope:
          "Persistent SQLite and real HTTP fault isolation; full-library activation remains incomplete.",
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(summary, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/backlog-pressure-latest.json"),
        JSON.stringify(summary, null, 2)
      );
    } finally {
      await sync?.stop();
      await relay.close();
      if (target.driver.db.open) target.close();
      for (const store of stores) if (store.driver.db.open) store.close();
    }
  },
  300000
);
