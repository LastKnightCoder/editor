// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import type DatabaseType from "better-sqlite3";
import type { ReplicaResourceFiles } from "../../main/modules/database-replication/resource-files";
const host = vi.hoisted(() => ({
  directory: "",
  databases: new Map<string, DatabaseType.Database>(),
  resources: new Map<string, ReplicaResourceFiles>(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => host.directory },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({ id: 1 }) },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
}));
vi.mock("../../main/modules/database", () => ({
  default: {
    databases: host.databases,
    getDatabase: (name: string) => host.databases.get(name),
    replicaResourceContext: (name: string) => {
      const db = host.databases.get(name);
      if (!db) throw new Error("resource database missing");
      return { directory: dirname(db.name), home: dirname(host.directory), locationId: name };
    },
    replicaIncludes: (name: string, table: string) =>
      host.databases.has(name) &&
      ["resource_blobs", "content_document_states", "content_history_resources"].includes(table),
    importReplicaResource: (name: string, path: string, check: () => void) => {
      const files = host.resources.get(name);
      if (!files) throw new Error("missing resource service");
      return files.importFile(path, check);
    },
    resolveReplicaResource: (name: string, reference: string, check: () => void) => {
      const files = host.resources.get(name);
      if (!files) throw new Error("missing resource service");
      return files.resolve(reference, check);
    },
  },
}));
vi.mock("../../main/utils/PathUtil", () => ({ default: { getAppDir: () => host.directory } }));
vi.mock("../../main/modules/video-note-index-queue");
import { dirname, join, resolve } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { readNodeDocument } from "@tau/collaboration";
import { canonicalJson, resourceReferenceId } from "@tau/db-schema/replication";
import { resourceInputFixture } from "./resource-input-fixture";
import { HistoryResourceSets } from "../../main/modules/content-runtime/history-resources";
import { LibraryHistory } from "../../main/modules/content-runtime/library-history";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import type { ReplicaObjectProvider } from "@tau/database-replication/transport";
import type { RuntimeSession } from "../../main/modules/collaboration/types";
import { NodeTree } from "@tau/collaboration";
import * as Y from "yjs";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  host.databases.clear();
  host.resources.clear();
  vi.restoreAllMocks();
});
const { peer, create, stored, write, prepareAndClose, localContent, hash } = resourceInputFixture(
  host,
  cleanup
);
it.runIf(process.env.TAU_CONTENT_RESOURCE_STRESS === "1")(
  "卡片文章冷写和活跃输入在多端断网、丢确认、事务回滚与重开后保留全部版本附件",
  async () => {
    const path = resolve("../../output/replica-business/resource-input-pressure", randomUUID());
    mkdirSync(path, { recursive: true });
    const relay = await startLocalReplicaRelay({ database: join(path, "relay.db") });
    cleanup.push(() => relay.close());
    const provider = new LoopbackReplicaProvider(relay.url, relay.token),
      left = await peer(path, "left", provider),
      checkpoint = left.store.checkpoint();
    let blocked = false,
      lostAcks = 0,
      remainingAcks = 0,
      delayed = false,
      corruptions = 0,
      injectCorruption = false;
    const corrupted = new Set<string>(),
      flaky: ReplicaObjectProvider = {
        get: async name => {
          if (blocked) throw new Error("cold network offline");
          const bytes = await provider.get(name);
          if (!name.includes("/resources/chunks/")) return bytes;
          if (delayed) return undefined;
          if (injectCorruption && bytes && corruptions < 6 && !corrupted.has(name)) {
            corrupted.add(name);
            corruptions++;
            const damaged = new Uint8Array(bytes);
            damaged[0] = (damaged[0] ?? 0) ^ 255;
            return damaged;
          }
          return bytes;
        },
        putImmutable: async (name, bytes) => {
          if (blocked) throw new Error("cold network offline");
          await provider.putImmutable(name, bytes);
          if (remainingAcks && name.includes("/events/")) {
            remainingAcks--;
            lostAcks++;
            throw new Error("cold uploaded acknowledgement lost");
          }
        },
        list: async (...args) => {
          if (blocked) throw new Error("cold network offline");
          return provider.list(...args);
        },
      };
    let right = await peer(path, "right", flaky, checkpoint);
    const third = await peer(path, "third", provider, checkpoint),
      oracle = await peer(path, "oracle", provider, checkpoint, true),
      peers = [left, right, third];
    const owners: { document: string; contentId: number; kind: "card" | "article" }[] = [],
      expected = new Map<string, { document: string; reference: string; hash: string }>();
    for (let at = 0; at < 6; at++) {
      host.directory = left.directory;
      const file = join(left.directory, "resources", `同路径-${at}.bin`),
        bytes = Buffer.alloc(16384 + at, at);
      writeFileSync(file, bytes);
      const owner = await create(left, file, at % 2 ? "article" : "card");
      owners.push(owner);
      await prepareAndClose(left, owner.contentId);
    }
    for (const side of peers) await side.sync.start();
    for (let pass = 0; pass < 3; pass++) for (const side of peers) await side.sync.flush();
    for (const side of peers) await side.sync.stop();
    let businessRollbacks = 0,
      inventoryRollbacks = 0,
      journalRollbacks = 0,
      activeInputs = 0,
      reopens = 0;
    for (let round = 0; round < 8; round++) {
      for (const [actor, side] of peers.entries())
        for (const [at, owner] of owners.entries()) {
          host.directory = side.directory;
          const contentId = localContent(side, owner.document),
            file = join(side.directory, "resources", `同路径-${at}.bin`),
            bytes = Buffer.concat([
              Buffer.from(`${actor}:${round}:${at}:`),
              Buffer.alloc(16384 + at, 32 * actor + round),
            ]);
          writeFileSync(file, bytes);
          if (at === 0 && round % 3 === 0) {
            const before = stored(side, contentId),
              history = side.db
                .prepare("SELECT * FROM document_history_entries ORDER BY document_id,sequence")
                .all();
            side.db.exec(
              "CREATE TEMP TRIGGER fail_cold_body AFTER UPDATE ON contents BEGIN SELECT RAISE(ABORT,'cold business rollback');END"
            );
            try {
              await expect(
                write(side, contentId, file, `[${actor}:${round}:${at}]`)
              ).rejects.toThrow("cold business rollback");
              businessRollbacks++;
            } finally {
              side.db.exec("DROP TRIGGER fail_cold_body");
            }
            expect(stored(side, contentId)).toEqual(before);
            expect(
              side.db
                .prepare("SELECT * FROM document_history_entries ORDER BY document_id,sequence")
                .all()
            ).toEqual(history);
          }
          await write(side, contentId, file, `[${actor}:${round}:${at}]`);
          const reference = String(stored(side, contentId).content[0]?.url);
          resourceReferenceId(reference);
          if (at === 1 && round % 3 === 0) {
            side.db.exec(
              "CREATE TEMP TRIGGER fail_cold_inventory BEFORE INSERT ON content_history_resources BEGIN SELECT RAISE(ABORT,'cold inventory rollback');END"
            );
            try {
              await expect(prepareAndClose(side, contentId)).rejects.toThrow(
                "cold inventory rollback"
              );
              inventoryRollbacks++;
            } finally {
              side.db.exec("DROP TRIGGER fail_cold_inventory");
            }
          }
          await prepareAndClose(side, contentId);
          const version = side.db
            .prepare(
              "SELECT id FROM content_history_versions WHERE document_id=? AND json_extract(metadata,'$.kind')='edit' ORDER BY sequence DESC LIMIT 1"
            )
            .pluck()
            .get(owner.document);
          if (typeof version !== "string") throw new Error("cold version missing");
          expected.set(version, { document: owner.document, reference, hash: hash(bytes) });
          if (at === 2 && round % 3 === 0) {
            const opened = await side.runtime.open({ db: side.db, name: side.name }, { contentId }),
              session: RuntimeSession = side.runtime.requireSession(opened.documentId),
              clone = new Y.Doc({ gc: false });
            Y.applyUpdate(clone, Y.encodeStateAsUpdate(session.doc));
            const tree = new NodeTree(clone);
            try {
              tree.insertText(
                String(readNodeDocument(clone).content[1]?.collabId),
                0,
                `[活跃${actor}:${round}]`,
                "user"
              );
              const update = Y.encodeStateAsUpdate(clone),
                before = Y.encodeStateAsUpdate(session.doc),
                fault = vi.spyOn(side.cache, "append").mockImplementationOnce(() => {
                  throw new Error("cold active journal rollback");
                });
              try {
                await expect(
                  side.runtime.acceptUpdates(session, update, () => undefined)
                ).rejects.toThrow("cold active journal rollback");
                journalRollbacks++;
              } finally {
                fault.mockRestore();
              }
              expect(Y.encodeStateAsUpdate(session.doc)).toEqual(before);
              await side.runtime.acceptUpdates(session, update, () => undefined);
              activeInputs++;
              await prepareAndClose(side, contentId);
            } finally {
              tree.dispose();
              clone.destroy();
            }
          }
          await setImmediate();
        }
      if (round === 3) {
        await right.close();
        right = await peer(path, "right", flaky);
        peers[1] = right;
        reopens++;
        blocked = true;
        await expect(right.sync.start()).rejects.toThrow("cold network offline");
        blocked = false;
        remainingAcks = 3;
        delayed = true;
        for (const side of peers) {
          if (side !== right) await side.sync.start();
        }
        for (let pass = 0; pass < 3; pass++)
          for (const side of peers) {
            try {
              await side.sync.flush();
            } catch (error) {
              if (side !== right || !String(error).includes("acknowledgement lost")) throw error;
            }
          }
        for (const side of peers) await side.sync.stop();
      }
    }
    delayed = false;
    remainingAcks = 3;
    injectCorruption = true;
    const networkErrors: string[] = [];
    let connectionResets = 0;
    const flush = async (side: typeof left, start = false) => {
      try {
        if (start) await side.sync.start();
        else await side.sync.flush();
      } catch (error) {
        if (error instanceof Error && error.message === "fetch failed") {
          connectionResets++;
          return;
        }
        if (side !== right || !/(acknowledgement lost|资源分片内容校验失败)/.test(String(error)))
          throw error;
        networkErrors.push(String(error));
      }
    };
    for (const side of [...peers, oracle]) await flush(side, true);
    for (let pass = 0; pass < 24; pass++) {
      for (const side of [...peers, oracle]) await flush(side);
      if (
        [...peers, oracle].every(
          side => side.sync.status.phase === "idle" && side.sync.status.resources?.pending === 0
        )
      )
        break;
    }
    expect(corruptions).toBe(6);
    expect(lostAcks).toBe(6);
    for (const side of [...peers, oracle]) {
      expect(side.sync.status.phase).toBe("idle");
      expect(canonicalJson(side.store.logicalRows())).toBe(canonicalJson(left.store.logicalRows()));
      expect(side.store.outcomes().every(row => row.status === "applied")).toBe(true);
      for (const [version, expectedVersion] of expected) {
        const inventory = new HistoryResourceSets(side.db).verify(version),
          sequence = side.db
            .prepare("SELECT sequence FROM content_history_versions WHERE id=?")
            .pluck()
            .get(version);
        expect(inventory.unresolved).toEqual([]);
        expect(inventory.resources).toContain(resourceReferenceId(expectedVersion.reference));
        const doc = new LibraryHistory(side.db).replay(expectedVersion.document, Number(sequence));
        try {
          expect(readNodeDocument(doc).content[0]?.url).toBe(expectedVersion.reference);
        } finally {
          doc.destroy();
        }
        const file = await side.files.resolve(expectedVersion.reference);
        if (!file) throw new Error("cold old resource lost");
        expect(hash(readFileSync(file))).toBe(expectedVersion.hash);
      }
      for (const [at, owner] of owners.entries()) {
        const current = JSON.stringify(stored(side, localContent(side, owner.document)).content);
        for (let actor = 0; actor < 3; actor++)
          for (let round = 0; round < 8; round++)
            expect(current.split(`[${actor}:${round}:${at}]`).length - 1).toBe(1);
        if (at === 2)
          for (let actor = 0; actor < 3; actor++)
            for (const round of [0, 3, 6])
              expect(current.split(`[活跃${actor}:${round}]`).length - 1).toBe(1);
      }
      for (const version of side.db
        .prepare("SELECT version_id FROM content_history_resources")
        .pluck()
        .all() as string[])
        expect(new HistoryResourceSets(side.db).verify(version).unresolved).toEqual([]);
      expect(side.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(side.db.pragma("foreign_key_check")).toEqual([]);
    }
    const report = {
      path,
      actors: 3,
      documents: owners.length,
      coldWrites: expected.size,
      activeInputs,
      businessRollbacks,
      inventoryRollbacks,
      journalRollbacks,
      lostAcks,
      corruptions,
      reopens,
      networkFailures: networkErrors.length,
      connectionResets,
      events: left.store.frames().length,
      historicalVersions: Number(
        left.db.prepare("SELECT count(*) FROM content_history_versions").pluck().get()
      ),
      fullReplay: true,
      fullObjectiveComplete: false,
    };
    writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      "../../output/replica-business/resource-input-pressure-latest.json",
      JSON.stringify(report, null, 2)
    );
  },
  600000
);
