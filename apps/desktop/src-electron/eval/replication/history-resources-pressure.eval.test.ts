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
import * as Y from "yjs";
import { dirname, join, resolve } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { NodeTree, readNodeDocument, readDocumentIdentity } from "@tau/collaboration";
import { canonicalJson, resourceReferenceId } from "@tau/db-schema/replication";
import { contentResourceFixture } from "./content-resource-fixture";
import { HistoryResourceSets } from "../../main/modules/content-runtime/history-resources";
import { LibraryHistory } from "../../main/modules/content-runtime/library-history";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";
import type { ReplicaObjectProvider } from "@tau/database-replication/transport";
import type { RuntimeSession } from "../../main/modules/collaboration/types";
import CardTable from "../../main/modules/tables/card";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  host.databases.clear();
  host.resources.clear();
  vi.restoreAllMocks();
});
const { peer, create, documentId, localContent, hash } = contentResourceFixture(
  host,
  cleanup,
  true
);
type Peer = Awaited<ReturnType<typeof peer>>;
it.runIf(process.env.TAU_CONTENT_RESOURCE_STRESS === "1")(
  "多端同路径覆盖与历史分页在并发离线、坏片、事务中断及重开后和完整重放一致",
  async () => {
    const path = resolve("../../output/replica-business/history-resource-pressure", randomUUID());
    mkdirSync(path, { recursive: true });
    const relay = await startLocalReplicaRelay({ database: join(path, "relay.db") });
    cleanup.push(() => relay.close());
    const provider = new LoopbackReplicaProvider(relay.url, relay.token),
      left = await peer(path, "left", provider),
      checkpoint = left.store.checkpoint();
    let delayed = true,
      corruption = 0;
    const corrupted = new Set<string>(),
      receiver: ReplicaObjectProvider = {
        get: async name => {
          const bytes = await provider.get(name);
          if (!name.includes("/resources/chunks/")) return bytes;
          if (delayed) return undefined;
          if (bytes && corruption < 9 && !corrupted.has(name)) {
            corrupted.add(name);
            corruption++;
            const damaged = new Uint8Array(bytes);
            damaged[0] = (damaged[0] ?? 0) ^ 255;
            return damaged;
          }
          return bytes;
        },
        putImmutable: provider.putImmutable.bind(provider),
        list: provider.list.bind(provider),
      };
    let right = await peer(path, "right", receiver, checkpoint);
    const third = await peer(path, "third", provider, checkpoint),
      oracle = await peer(path, "oracle", provider, checkpoint, true),
      peers = [left, right, third];
    const docs: {
      document: string;
      contentId: number;
      identity: ReturnType<typeof readDocumentIdentity>;
      sessions: RuntimeSession[];
    }[] = [];
    const prepare = async (side: Peer, content: number) => {
      host.directory = side.directory;
      return side.runtime.prepareContent({ db: side.db, name: side.name }, content);
    };
    for (let at = 0; at < 6; at++) {
      const { card, session } = await create(left, "https://example.com/baseline.png");
      expect(await prepare(left, card.contentId)).toMatchObject({
        status: "prepared",
        pending: false,
      });
      docs.push({
        document: documentId(left, card.contentId),
        contentId: card.contentId,
        identity: readDocumentIdentity(session.doc),
        sessions: [session],
      });
    }
    for (const side of peers) await side.sync.start();
    for (const side of [right, third])
      for (const doc of docs) {
        const opened = await side.runtime.open(
          { db: side.db, name: side.name },
          { contentId: localContent(side, doc.document) }
        );
        doc.sessions.push(side.runtime.requireSession(opened.documentId));
      }
    for (const side of peers) await side.sync.stop();
    let journalFailures = 0,
      projectionFailures = 0,
      inventoryFailures = 0;
    const expected = new Map<
        string,
        { document: string; reference: string; hash: string; mark: string }
      >(),
      originals = docs.map(doc => doc.sessions.map(session => session.doc));
    for (let round = 0; round < 12; round++)
      for (const [actor, side] of peers.entries()) {
        host.directory = side.directory;
        for (const [at, doc] of docs.entries()) {
          const session = doc.sessions[actor];
          if (!session) throw new Error("session missing");
          const file = join(side.directory, "resources", `同路径-${at}.bin`),
            bytes = Buffer.concat([
              Buffer.from(`${actor}:${round}:${at}|`),
              Buffer.alloc(32768 + at, actor * 32 + round),
            ]),
            mark = `[${actor}:${round}:${at}]`;
          writeFileSync(file, bytes);
          const clone = new Y.Doc({ gc: false });
          Y.applyUpdate(clone, Y.encodeStateAsUpdate(session.doc));
          const tree = new NodeTree(clone);
          try {
            const nodes = readNodeDocument(clone).content;
            tree.setProperties(String(nodes[0]?.collabId), { url: file }, "user");
            tree.insertText(String(nodes[1]?.collabId), 0, mark, "user");
            const update = Y.encodeStateAsUpdate(clone),
              before = Y.encodeStateAsUpdate(session.doc),
              native = side.cache.db.prepare(
                "SELECT * FROM document_history_entries WHERE document_id=? ORDER BY sequence"
              );
            if (at === 0 && round % 4 === 0) {
              const snapshot = native.all(
                JSON.stringify([session.info.source?.librarySourceId, doc.document])
              );
              const fault = vi.spyOn(side.cache, "append").mockImplementationOnce(() => {
                throw new Error("history pressure journal failure");
              });
              try {
                await expect(
                  side.runtime.acceptUpdates(session, update, () => undefined)
                ).rejects.toThrow("history pressure journal failure");
                journalFailures++;
              } finally {
                fault.mockRestore();
              }
              expect(Y.encodeStateAsUpdate(session.doc)).toEqual(before);
              expect(
                native.all(JSON.stringify([session.info.source?.librarySourceId, doc.document]))
              ).toEqual(snapshot);
            }
            await side.runtime.acceptUpdates(session, update, () => undefined);
          } finally {
            tree.dispose();
            clone.destroy();
          }
          const reference = String(readNodeDocument(session.doc).content[0]?.url);
          resourceReferenceId(reference);
          if (at === 1 && round % 4 === 0) {
            side.db.exec(
              "CREATE TEMP TRIGGER fail_history_projection BEFORE UPDATE ON content_document_states BEGIN SELECT RAISE(ABORT,'history projection fault');END"
            );
            try {
              await expect(side.runtime.project(session)).rejects.toThrow(
                "history projection fault"
              );
              projectionFailures++;
            } finally {
              side.db.exec("DROP TRIGGER fail_history_projection");
            }
          }
          await side.runtime.project(session);
          if (at === 2 && round % 4 === 0) {
            side.db.exec(
              "CREATE TEMP TRIGGER fail_history_inventory BEFORE INSERT ON content_history_resources BEGIN SELECT RAISE(ABORT,'history inventory fault');END"
            );
            try {
              await expect(prepare(side, localContent(side, doc.document))).rejects.toThrow(
                "history inventory fault"
              );
              inventoryFailures++;
            } finally {
              side.db.exec("DROP TRIGGER fail_history_inventory");
            }
          }
          expect(await prepare(side, localContent(side, doc.document))).toMatchObject({
            status: "prepared",
            pending: false,
          });
          const row = side.db
            .prepare(
              "SELECT id FROM content_history_versions WHERE document_id=? AND json_extract(metadata,'$.kind')='edit' ORDER BY sequence DESC LIMIT 1"
            )
            .pluck()
            .get(doc.document);
          if (typeof row !== "string") throw new Error("sealed version missing");
          expected.set(row, { document: doc.document, reference, hash: hash(bytes), mark });
          await setImmediate();
        }
      }
    // 重开尚未上传的副本，证明依靠持久材料恢复，而不是内存对象。
    await right.close();
    right = await peer(path, "right", receiver);
    peers[1] = right;
    for (const side of peers) await side.sync.start();
    for (let pass = 0; pass < 3; pass++) for (const side of peers) await side.sync.flush();
    expect(right.sync.status.resources?.pending).toBeGreaterThan(0);
    delayed = false;
    let receiverFailure = 0;
    for (let pass = 0; pass < 24; pass++) {
      for (const side of [...peers, oracle]) {
        if (pass === 0 && side === oracle) await side.sync.start();
        try {
          await side.sync.flush();
        } catch (error) {
          if (side !== right || !String(error).includes("资源分片内容校验失败")) throw error;
          receiverFailure++;
        }
      }
      if (
        peers.every(side => side.sync.status.resources?.pending === 0) &&
        oracle.sync.status.resources?.pending === 0
      )
        break;
    }
    expect(corruption).toBe(9);
    const immutable = new Map<string, string>();
    for (const side of [...peers, oracle]) {
      expect(canonicalJson(side.store.logicalRows())).toBe(canonicalJson(left.store.logicalRows()));
      expect(side.store.outcomes().every(row => row.status === "applied")).toBe(true);
      for (const [id, sample] of expected) {
        const version = side.db
            .prepare("SELECT sequence FROM content_history_versions WHERE id=?")
            .pluck()
            .get(id),
          sets = new HistoryResourceSets(side.db),
          set = sets.verify(id);
        expect(set.resources).toContain(resourceReferenceId(sample.reference));
        expect(set.unresolved).toEqual([]);
        const archived = new LibraryHistory(side.db).replay(sample.document, Number(version));
        try {
          expect(JSON.stringify(readNodeDocument(archived))).toContain(sample.mark);
          expect(readNodeDocument(archived).content[0]?.url).toBe(sample.reference);
        } finally {
          archived.destroy();
        }
        const file = await side.files.resolve(sample.reference);
        if (!file) throw new Error("historical file missing");
        expect(hash(readFileSync(file))).toBe(sample.hash);
        const payload = side.db
            .prepare(
              "SELECT checkpoint,metadata,hex(state) AS state,retired FROM content_history_versions WHERE id=?"
            )
            .get(id),
          key = canonicalJson(payload);
        if (side === left) immutable.set(id, key);
        else expect(key).toBe(immutable.get(id));
      }
      for (const doc of docs) {
        const opened = await side.runtime.open(
            { db: side.db, name: side.name },
            { contentId: localContent(side, doc.document) }
          ),
          session = side.runtime.requireSession(opened.documentId);
        expect(readDocumentIdentity(session.doc)).toEqual(doc.identity);
        if (side === left || side === third)
          expect(session.doc).toBe(originals[docs.indexOf(doc)]?.[peers.indexOf(side)]);
        const value = JSON.stringify(readNodeDocument(session.doc).content);
        for (let actor = 0; actor < 3; actor++)
          for (let round = 0; round < 12; round++)
            expect(value.split(`[${actor}:${round}:${docs.indexOf(doc)}]`).length - 1).toBe(1);
      }
      expect(side.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(side.db.pragma("foreign_key_check")).toEqual([]);
    }
    const beforeDeletion = left.store.frames().length,
      deleted = docs[0];
    if (!deleted) throw new Error("delete target missing");
    CardTable.deleteCard(
      left.db,
      Number(
        left.db.prepare("SELECT id FROM cards WHERE content_id=?").pluck().get(deleted.contentId)
      )
    );
    for (let pass = 0; pass < 2; pass++)
      for (const side of [...peers, oracle]) await side.sync.flush();
    for (const side of [...peers, oracle]) {
      expect(
        side.db
          .prepare(
            "SELECT 1 FROM content_history_resources r JOIN content_history_versions v ON v.id=r.version_id WHERE v.document_id=?"
          )
          .get(deleted.document)
      ).toBeUndefined();
      expect(
        side.db
          .prepare("SELECT 1 FROM content_history_versions WHERE document_id=?")
          .get(deleted.document)
      ).toBeUndefined();
      expect(canonicalJson(side.store.logicalRows())).toBe(canonicalJson(left.store.logicalRows()));
      for (const sample of expected.values())
        if (sample.document !== deleted.document) {
          const file = await side.files.resolve(sample.reference);
          if (!file) throw new Error("other history incorrectly released");
          expect(hash(readFileSync(file))).toBe(sample.hash);
        }
    }
    const report = {
      path,
      actors: 3,
      documents: docs.length,
      rounds: 12,
      acceptedEdits: expected.size,
      historicalResources: expected.size,
      journalFailures,
      projectionFailures,
      inventoryFailures,
      corruptChunks: corruption,
      receiverFailure,
      reopenedBeforeUpload: true,
      fullReplay: true,
      parentDeletion: true,
      eventsBeforeDeletion: beforeDeletion,
      events: left.store.frames().length,
      fullObjectiveComplete: false,
    };
    writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      "../../output/replica-business/history-resource-pressure-latest.json",
      JSON.stringify(report, null, 2)
    );
  },
  600000
);
