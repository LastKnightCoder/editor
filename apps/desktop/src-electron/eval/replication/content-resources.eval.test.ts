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
      (["resource_blobs", "content_document_states"].includes(table) ||
        (table === "content_history_resources" &&
          process.env.TAU_CONTENT_RESOURCE_HISTORY === "1")),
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
import Database from "better-sqlite3";
import * as Y from "yjs";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename } from "node:path";
import {
  NodeTree,
  collectNodeDocumentResources,
  readDocumentIdentity,
  readNodeDocument,
} from "@tau/collaboration";
import { canonicalJson, resourceReferenceId } from "@tau/db-schema/replication";
import { exchange } from "./fixture";
import { setImmediate } from "node:timers/promises";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import { type ReplicaObjectProvider } from "@tau/database-replication/transport";
import CardTable from "../../main/modules/tables/card";
import { contentResourceFixture } from "./content-resource-fixture";
import { HistoryResourceSets } from "../../main/modules/content-runtime/history-resources";
import { LibraryHistory } from "../../main/modules/content-runtime/library-history";
import { prepareReplicaContentInput } from "../../main/modules/content-runtime/resource-input";
import { realColdResourceWorkload } from "./resource-input-business";
import { ContentDocumentTable } from "../../main/modules/tables/content-document";
import { validateStoredContent } from "@tau/database-replication/main/content-document";
import { collectContentResources, mapContentResources } from "@tau/db-schema/content-resources";
import { normalizeLocalResourcePath } from "@tau/shared/resource-path";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  host.databases.clear();
  host.resources.clear();
  vi.restoreAllMocks();
});
const includeHistory = process.env.TAU_CONTENT_RESOURCE_HISTORY === "1";
const { peer, create, documentId, localContent, hash } = contentResourceFixture(
  host,
  cleanup,
  includeHistory
);

it("原正文队列保全资源后自动发布，附件迟到时保留原视图及引用，补齐后本机可读且继续合并", async () => {
  const path = resolve("../../output/replica-business/content-resource-runtime", randomUUID());
  mkdirSync(path, { recursive: true });
  const relay = await startLocalReplicaRelay({ database: join(path, "relay.db") });
  cleanup.push(() => relay.close());
  const provider = new LoopbackReplicaProvider(relay.url, relay.token),
    left = await peer(path, "left", provider);
  let delayed = true;
  const receiver: ReplicaObjectProvider = {
    get: name =>
      name.includes("/resources/chunks/") && delayed
        ? Promise.resolve(undefined)
        : provider.get(name),
    putImmutable: provider.putImmutable.bind(provider),
    list: provider.list.bind(provider),
  };
  const right = await peer(path, "right", receiver, left.store.checkpoint());
  const file = join(left.directory, "resources", "原图.bin"),
    bytes = Buffer.from("实际附件".repeat(8192));
  writeFileSync(file, bytes);
  const { card, session } = await create(left, file),
    identity = readDocumentIdentity(session.doc),
    originalSession = session.doc;
  const initial = collectNodeDocumentResources(session.doc);
  expect(initial).not.toContain(file);
  await left.runtime.project(session);
  const references = collectNodeDocumentResources(session.doc),
    reference = references[0];
  if (!reference) throw new Error("missing portable reference");
  resourceReferenceId(reference);
  expect(references).not.toContain(file);
  expect(session.doc).toBe(originalSession);
  expect(readDocumentIdentity(session.doc)).toEqual(identity);
  const node = readNodeDocument(session.doc).content[0];
  expect(node?.untyped).toBe(file);
  await left.sync.start();
  await right.sync.start();
  const document = documentId(left, card.contentId),
    content = localContent(right, document);
  expect(content).toBeGreaterThan(0);
  const opened = await right.runtime.open(
      { db: right.db, name: right.name },
      { contentId: content }
    ),
    original = right.runtime.requireSession(opened.documentId),
    rightDoc = original.doc;
  expect(collectNodeDocumentResources(rightDoc)).toEqual(references);
  expect(await right.files.resolve(reference)).toBeUndefined();
  const trees = [new NodeTree(session.doc), new NodeTree(original.doc)];
  try {
    const textId = String(readNodeDocument(session.doc).content[1]?.collabId);
    for (const [at, side] of [left, right].entries()) {
      const active = at === 0 ? session : original,
        clone = new Y.Doc({ gc: false });
      Y.applyUpdate(clone, Y.encodeStateAsUpdate(active.doc));
      const tree = new NodeTree(clone);
      tree.insertText(textId, 0, at === 0 ? "左" : "右", "user");
      try {
        await side.runtime.acceptUpdates(active, Y.encodeStateAsUpdate(clone), () => undefined);
      } finally {
        tree.dispose();
        clone.destroy();
      }
      host.directory = side.directory;
      await side.runtime.project(active);
    }
    await left.sync.flush();
    await right.sync.flush();
    await left.sync.flush();
    await left.runtime.refreshReplicaContent({ db: left.db, name: left.name });
    await right.runtime.refreshReplicaContent({ db: right.db, name: right.name });
    expect(original.doc).toBe(rightDoc);
    expect(collectNodeDocumentResources(rightDoc)).toEqual(references);
    delayed = false;
    await right.sync.flush();
    const resolved = await right.files.resolve(reference);
    if (!resolved) throw new Error("late attachment still missing");
    expect(hash(readFileSync(resolved))).toBe(hash(bytes));
    expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
    const text =
      readNodeDocument(rightDoc)
        .content[1]?.children?.map(node => String(node.text ?? ""))
        .join("") ?? "";
    expect(text.replaceAll("左", "").replaceAll("右", "")).toBe("共同正文");
    expect(text.match(/左/g)).toHaveLength(1);
    expect(text.match(/右/g)).toHaveLength(1);
    for (const side of [left, right]) {
      expect(side.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
      expect(side.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(side.db.pragma("foreign_key_check")).toEqual([]);
    }
    const report = {
      path,
      reference,
      sha256: hash(bytes),
      bytes: bytes.length,
      originalSessionKept: true,
      baselineKept: true,
      lateAttachment: true,
      bidirectionalText: true,
      fullObjectiveComplete: false,
    };
    writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      "../../output/replica-business/content-resource-runtime-latest.json",
      JSON.stringify(report, null, 2)
    );
  } finally {
    trees.forEach(tree => tree.dispose());
  }
}, 90000);

it("资源导入或日志失败时原正文不变，换连接取消后原材料保留且可原处重试", async () => {
  const path = resolve("../../output/replica-business/content-resource-recovery", randomUUID());
  mkdirSync(path, { recursive: true });
  const provider: ReplicaObjectProvider = {
      get: async () => undefined,
      putImmutable: async () => undefined,
      list: async () => ({ names: [] }),
    },
    left = await peer(path, "left", provider);
  const file = join(left.directory, "resources", "原件.bin");
  writeFileSync(file, Buffer.from("原件"));
  const { session } = await create(left, file),
    before = Y.encodeStateAsUpdate(session.doc),
    beforeReferences = collectNodeDocumentResources(session.doc);
  const replacement = join(left.directory, "resources", "待换原件.bin");
  writeFileSync(replacement, Buffer.from("待换原件"));
  const candidate = new Y.Doc({ gc: false });
  Y.applyUpdate(candidate, before);
  const tree = new NodeTree(candidate);
  tree.setProperties(
    String(readNodeDocument(candidate).content[0]?.collabId),
    { url: replacement },
    "user"
  );
  const update = Y.encodeStateAsUpdate(candidate);
  tree.dispose();
  candidate.destroy();
  const commit = vi.spyOn(left.cache, "append").mockImplementationOnce(() => {
    throw new Error("resource journal interrupted");
  });
  try {
    await expect(left.runtime.acceptUpdates(session, update, () => undefined)).rejects.toThrow(
      "resource journal interrupted"
    );
  } finally {
    commit.mockRestore();
  }
  expect(Y.encodeStateAsUpdate(session.doc)).toEqual(before);
  expect(collectNodeDocumentResources(session.doc)).toEqual(beforeReferences);
  const temporary = new Database(":memory:"),
    importFile = left.files.importFile.bind(left.files);
  const changed = vi.spyOn(left.files, "importFile").mockImplementationOnce(async (...args) => {
    const reference = await importFile(...args);
    host.databases.set(left.name, temporary);
    return reference;
  });
  try {
    await expect(left.runtime.acceptUpdates(session, update, () => undefined)).rejects.toThrow(
      "来源已变化"
    );
  } finally {
    changed.mockRestore();
    host.databases.set(left.name, left.db);
    temporary.close();
  }
  expect(Y.encodeStateAsUpdate(session.doc)).toEqual(before);
  await left.runtime.acceptUpdates(session, update, () => undefined);
  expect(collectNodeDocumentResources(session.doc)[0]).toMatch(/^tau-resource:/);
});

it.runIf(process.env.TAU_CONTENT_RESOURCE_STRESS === "1")(
  "原正文会话的多端离线输入和资源替换在日志失败、投影回滚与完整重放后保持同一基线",
  async () => {
    const path = resolve("../../output/replica-business/content-resource-pressure", randomUUID());
    mkdirSync(path, { recursive: true });
    const relay = await startLocalReplicaRelay({ database: join(path, "relay.db") });
    cleanup.push(() => relay.close());
    const provider = new LoopbackReplicaProvider(relay.url, relay.token),
      left = await peer(path, "left", provider),
      checkpoint = left.store.checkpoint(),
      right = await peer(path, "right", provider, checkpoint),
      third = await peer(path, "third", provider, checkpoint),
      oracle = await peer(path, "oracle", provider, checkpoint, true);
    const docs: {
      document: string;
      files: string[];
      textId: string;
      imageId: string;
      identity: ReturnType<typeof readDocumentIdentity>;
      sessions: ReturnType<typeof left.runtime.requireSession>[];
    }[] = [];
    for (let at = 0; at < 8; at++) {
      const files = [0, 1, 2].map(n => {
        const file = join(left.directory, "resources", `压力-${at}-${n}.bin`);
        writeFileSync(file, Buffer.alloc(16384 + at, at * 3 + n));
        return file;
      });
      const { card, session } = await create(left, files[0] ?? "");
      host.directory = left.directory;
      await left.runtime.project(session);
      const value = readNodeDocument(session.doc);
      docs.push({
        document: documentId(left, card.contentId),
        files,
        textId: String(value.content[1]?.collabId),
        imageId: String(value.content[0]?.collabId),
        identity: readDocumentIdentity(session.doc),
        sessions: [session],
      });
    }
    await left.sync.start();
    await right.sync.start();
    await third.sync.start();
    for (const side of [right, third])
      for (const doc of docs) {
        const opened = await side.runtime.open(
          { db: side.db, name: side.name },
          { contentId: localContent(side, doc.document) }
        );
        doc.sessions.push(side.runtime.requireSession(opened.documentId));
      }
    for (const side of [left, right, third]) await side.sync.stop();
    const originalDocs = docs.map(doc => doc.sessions.map(session => session.doc));
    let journalFailures = 0,
      projectionFailures = 0;
    for (let round = 0; round < 12; round++) {
      for (const [actor, side] of [left, right, third].entries())
        for (const [at, doc] of docs.entries()) {
          host.directory = side.directory;
          const session = doc.sessions[actor];
          if (!session) throw new Error("压力会话缺失");
          const clone = new Y.Doc({ gc: false });
          Y.applyUpdate(clone, Y.encodeStateAsUpdate(session.doc));
          const tree = new NodeTree(clone);
          try {
            tree.insertText(
              doc.textId,
              tree
                .snapshot()
                .find(node => node.collabId === doc.textId)
                ?.children?.map(node => String(node.text ?? ""))
                .join("").length ?? 0,
              `[${actor}:${round}]`,
              "user"
            );
            if (actor === 0) tree.setProperties(doc.imageId, { url: doc.files[round % 3] }, "user");
            const bytes = Y.encodeStateAsUpdate(clone);
            if (round % 5 === 0 && at === 0) {
              const before = Y.encodeStateAsUpdate(session.doc),
                fault = vi.spyOn(side.cache, "append").mockImplementationOnce(() => {
                  throw new Error("pressure journal failure");
                });
              try {
                await expect(
                  side.runtime.acceptUpdates(session, bytes, () => undefined)
                ).rejects.toThrow("pressure journal failure");
                journalFailures++;
              } finally {
                fault.mockRestore();
              }
              expect(Y.encodeStateAsUpdate(session.doc)).toEqual(before);
            }
            await side.runtime.acceptUpdates(session, bytes, () => undefined);
          } finally {
            tree.dispose();
            clone.destroy();
          }
          host.directory = side.directory;
          if (actor === 0 && at === 0 && round % 5 === 0) {
            side.db.exec(
              "CREATE TEMP TRIGGER fail_content_resource BEFORE UPDATE ON content_document_states BEGIN SELECT RAISE(ABORT,'pressure projection failure');END"
            );
            try {
              await expect(side.runtime.project(session)).rejects.toThrow(
                "pressure projection failure"
              );
              projectionFailures++;
            } finally {
              side.db.exec("DROP TRIGGER fail_content_resource");
            }
          }
          await side.runtime.project(session);
        }
      await setImmediate();
    }
    for (const side of [left, right, third]) await side.sync.start();
    for (let pass = 0; pass < 2; pass++)
      for (const side of [left, right, third]) await side.sync.flush();
    for (const side of [left, right, third])
      await side.runtime.refreshReplicaContent({ db: side.db, name: side.name });
    await exchange(left.store, oracle.store, true);
    for (const side of [left, right, third, oracle]) {
      expect(canonicalJson(side.store.logicalRows())).toBe(
        canonicalJson(oracle.store.logicalRows())
      );
      for (const [at, doc] of docs.entries()) {
        const content = localContent(side, doc.document),
          state = side.db
            .prepare("SELECT state FROM content_document_states WHERE content_id=?")
            .pluck()
            .get(content);
        if (!(state instanceof Uint8Array)) throw new Error("压力正文检查点缺失");
        const view = new Y.Doc({ gc: false });
        try {
          Y.applyUpdate(view, state);
          expect(readDocumentIdentity(view)).toEqual(doc.identity);
          const text =
            readNodeDocument(view)
              .content.find(node => node.collabId === doc.textId)
              ?.children?.map(node => String(node.text ?? ""))
              .join("") ?? "";
          for (let actor = 0; actor < 3; actor++)
            for (let round = 0; round < 12; round++)
              expect(text.split(`[${actor}:${round}]`).length - 1).toBe(1);
          expect(text.replace(/\[\d+:\d+\]/g, "")).toBe("共同正文");
          if (side !== oracle) {
            const reference = collectNodeDocumentResources(view)[0];
            if (!reference) throw new Error("压力资源引用缺失");
            const resolved = await side.files.resolve(reference);
            if (!resolved) throw new Error("压力资源未到达");
            expect(hash(readFileSync(resolved))).toBe(hash(readFileSync(doc.files[2] ?? "")));
          }
        } finally {
          view.destroy();
        }
        const actor = [left, right, third].indexOf(side);
        if (actor >= 0) expect(doc.sessions[actor]?.doc).toBe(originalDocs[at]?.[actor]);
      }
      expect(side.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
      expect(side.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(side.db.pragma("foreign_key_check")).toEqual([]);
    }
    const report = {
      path,
      documents: 8,
      actors: 3,
      rounds: 12,
      textInputs: 288,
      resourceChanges: 96,
      journalFailures,
      projectionFailures,
      originalSessionsAndBaselinesKept: true,
      completeReplayOracle: true,
      actualHttp: true,
      fullObjectiveComplete: false,
    };
    writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      "../../output/replica-business/content-resource-pressure-latest.json",
      JSON.stringify(report, null, 2)
    );
  },
  240000
);

it.runIf(
  Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE && process.env.TAU_REPLICA_RESOURCE_SOURCE)
)(
  "真实正文和托管附件通过原运行时自动准备后在三端完整保留，原材料保持只读",
  async () => {
    const filename = process.env.TAU_REPLICA_BUSINESS_SOURCE,
      resourceRoot = process.env.TAU_REPLICA_RESOURCE_SOURCE;
    if (!filename || !resourceRoot) throw new Error("缺少真实只读来源");
    const path = resolve("../../output/replica-business/content-resource-business", randomUUID());
    mkdirSync(path, { recursive: true });
    const snapshotHash = hash(readFileSync(filename)),
      source = new Database(filename, { readonly: true, fileMustExist: true }),
      materials: {
        id: number;
        stored: NonNullable<ReturnType<typeof ContentDocumentTable.read>>;
        files: Map<string, { path: string; hash: string }>;
      }[] = [];
    try {
      for (const id of source
        .prepare("SELECT content_id FROM content_documents ORDER BY content_id DESC")
        .pluck()
        .all() as number[]) {
        const stored = ContentDocumentTable.read(source, id);
        if (!stored || validateStoredContent(stored.content, stored.contracts).length) continue;
        const declarations = Object.fromEntries(
            Object.values(stored.contracts).map(contract => [contract.type, contract.resources])
          ),
          refs = collectContentResources(stored.content, declarations);
        const files = new Map<string, { path: string; hash: string }>();
        let unsupported = false;
        for (const { url } of refs) {
          if (/^https?:\/\//.test(url)) continue;
          const normalized = normalizeLocalResourcePath(url),
            marker = ".editor/resources/",
            at = normalized.indexOf(marker);
          const file =
            at >= 0 ? resolve(resourceRoot, normalized.slice(at + marker.length)) : normalized;
          if (
            !file.startsWith(resolve(resourceRoot)) ||
            !existsSync(file) ||
            !statSync(file).isFile() ||
            statSync(file).size > 4 * 1024 * 1024
          ) {
            unsupported = true;
            break;
          }
          files.set(url, { path: file, hash: hash(readFileSync(file)) });
        }
        if (!unsupported && files.size) {
          materials.push({ id, stored, files });
          if (materials.length === 3) break;
        }
      }
    } finally {
      source.close();
    }
    expect(materials.length).toBeGreaterThan(0);
    const relay = await startLocalReplicaRelay({ database: join(path, "relay.db") });
    cleanup.push(() => relay.close());
    const provider = new LoopbackReplicaProvider(relay.url, relay.token),
      left = await peer(path, "left", provider),
      checkpoint = left.store.checkpoint(),
      right = await peer(path, "right", provider, checkpoint),
      third = await peer(path, "third", provider, checkpoint);
    const cases: {
      originalId: number;
      document: string;
      expected: unknown;
      resourceHashes: Map<string, string>;
    }[] = [];
    const strip = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(strip)
        : value && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value)
                .filter(([key]) => key !== "collabId")
                .map(([key, value]) => [key, strip(value)])
            )
          : value;
    for (const material of materials) {
      host.directory = left.directory;
      const replacements = new Map<string, string>();
      for (const [reference, file] of material.files) {
        const copied = join(left.directory, "resources", `${randomUUID()}-${basename(file.path)}`);
        copyFileSync(file.path, copied);
        replacements.set(reference, copied);
      }
      const declarations = Object.fromEntries(
        Object.values(material.stored.contracts).map(contract => [
          contract.type,
          contract.resources,
        ])
      );
      const content = mapContentResources(material.stored.content, declarations, url =>
        replacements.get(url)
      );
      const card = CardTable.createCard(
        left.db,
        await prepareReplicaContentInput(left.db, {
          count: 0,
          tags: [],
          isTop: false,
          content: content as import("slate").Descendant[],
          contracts: material.stored.contracts,
        })
      );
      const opened = await left.runtime.open(
          { db: left.db, name: left.name },
          { contentId: card.contentId }
        ),
        session = left.runtime.requireSession(opened.documentId);
      await left.runtime.project(session);
      if (includeHistory) {
        const candidate = new Y.Doc({ gc: false });
        try {
          Y.applyUpdate(candidate, Y.encodeStateAsUpdate(session.doc));
          candidate.getText("title").insert(0, "历史资源采样");
          await left.runtime.acceptUpdates(
            session,
            Y.encodeStateAsUpdate(candidate),
            () => undefined
          );
        } finally {
          candidate.destroy();
        }
        expect(
          await left.runtime.prepareContent({ db: left.db, name: left.name }, card.contentId)
        ).toMatchObject({ status: "prepared", pending: false });
      }
      const hashes = new Map<string, string>();
      for (const reference of collectNodeDocumentResources(session.doc)) {
        if (!reference.startsWith("tau-resource:")) continue;
        const file = await left.files.resolve(reference);
        if (!file) throw new Error("实际正文附件未准备");
        hashes.set(reference, hash(readFileSync(file)));
      }
      const expected = strip(readNodeDocument(session.doc).content);
      const restored = mapContentResources(
        readNodeDocument(session.doc).content,
        declarations,
        url => {
          for (const [original, file] of material.files)
            if (hashes.get(url) === file.hash) return original;
          return undefined;
        }
      );
      expect(strip(restored)).toEqual(strip(material.stored.content));
      cases.push({
        originalId: material.id,
        document: documentId(left, card.contentId),
        expected,
        resourceHashes: hashes,
      });
    }
    for (const side of [left, right, third]) await side.sync.start();
    for (let round = 0; round < 3; round++)
      for (const side of [left, right, third]) await side.sync.flush();
    for (const side of [left, right, third]) {
      for (const sample of cases) {
        const content = localContent(side, sample.document),
          opened = await side.runtime.open(
            { db: side.db, name: side.name },
            { contentId: content }
          ),
          session = side.runtime.requireSession(opened.documentId);
        expect(strip(readNodeDocument(session.doc).content)).toEqual(sample.expected);
        for (const [reference, expectedHash] of sample.resourceHashes) {
          const file = await side.files.resolve(reference);
          if (!file) throw new Error("真实正文附件缺失");
          expect(hash(readFileSync(file))).toBe(expectedHash);
        }
        if (includeHistory) {
          const versions = side.db
            .prepare("SELECT id,sequence FROM content_history_versions WHERE document_id=?")
            .all(sample.document) as { id: string; sequence: number }[];
          expect(versions.length).toBeGreaterThan(1);
          for (const version of versions) {
            const set = new HistoryResourceSets(side.db).verify(version.id);
            expect(set.unresolved).toEqual([]);
            expect(set.resources).toEqual(
              [...sample.resourceHashes.keys()].map(resourceReferenceId).sort()
            );
            const archived = new LibraryHistory(side.db).replay(sample.document, version.sequence);
            try {
              expect(strip(readNodeDocument(archived).content)).toEqual(sample.expected);
            } finally {
              archived.destroy();
            }
          }
        }
      }
      expect(canonicalJson(side.store.logicalRows())).toBe(canonicalJson(left.store.logicalRows()));
      expect(side.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(side.db.pragma("foreign_key_check")).toEqual([]);
    }
    const coldWorkload =
      process.env.TAU_CONTENT_RESOURCE_COLD_STRESS === "1"
        ? await realColdResourceWorkload(host, cleanup, [left, right, third], cases)
        : undefined;
    for (const material of materials)
      for (const file of material.files.values())
        expect(hash(readFileSync(file.path))).toBe(file.hash);
    expect(hash(readFileSync(filename))).toBe(snapshotHash);
    const report = {
      path,
      snapshotHash,
      documents: cases.map(sample => ({
        originalId: sample.originalId,
        document: sample.document,
        resources: [...sample.resourceHashes].map(([reference, hash]) => ({ reference, hash })),
      })),
      sourceUnchanged: true,
      persistentPeers: 3,
      actualRuntime: true,
      actualHttp: true,
      coldWorkload,
      historyResources: includeHistory,
      historyVersions: Number(
        left.db.prepare("SELECT count(*) FROM content_history_versions").pluck().get()
      ),
      scope:
        "original body and managed file samples copied through production producers; full-library adoption and legacy-history resources remain pending",
      fullObjectiveComplete: false,
    };
    writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      coldWorkload
        ? "../../output/replica-business/resource-input-business-latest.json"
        : includeHistory
          ? "../../output/replica-business/content-resource-history-business-latest.json"
          : "../../output/replica-business/content-resource-business-latest.json",
      JSON.stringify(report, null, 2)
    );
  },
  600000
);
