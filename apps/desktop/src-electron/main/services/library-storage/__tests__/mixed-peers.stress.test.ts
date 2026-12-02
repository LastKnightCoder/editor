// @vitest-environment node
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID, webcrypto } from "node:crypto";
import { spawn } from "node:child_process";
import Database from "better-sqlite3";
import * as Y from "yjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryRegistry } from "../registry";
import { LibraryExecutionContext } from "../context";
import { LibraryMigration } from "../migration";
import { OfflineLibraryLeases } from "../offline-leases";
import { libraryDatabaseFiles } from "../database-files";
import { adaptLibraryMetadata } from "../metadata";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import { libraryStaticFiles } from "../static-files";
import { resourceContextForLocation } from "../resource-context";
import { collectLibraryResourceReferences } from "../resource-references";
import { LibraryRemoteMap } from "../remote-map";
import { createNodeDocument, readNodeDocument } from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { storeContractDictionary } from "@tau/database-replication/main/content-contract-store";
import { INLINE_CONTENT_STORAGE_VERSION } from "@tau/db-schema";
import {
  prepareDatabaseDownload,
  installDatabaseDownload,
} from "../../../modules/database-download";
import { compressHistoryPayload } from "../../../modules/history-payload";
import { readFileSlice, readLocalFileSlice, writeFileSlice, fileSize } from "../../chunked-sync";
import {
  CHUNK_BYTES,
  chunkObject,
  databaseSyncObjects,
  decodeChunkManifest,
} from "@tau/db-schema/sync-protocol";
import http from "node:http";
import Express from "express";
import { must } from "../../../test-support";

interface Peer {
  id: string;
  root: string;
  registry: LibraryRegistry;
  execution: LibraryExecutionContext;
  store: {
    setting: {
      database: { active: string; databases: Array<{ name: string; version: number }> };
      sync: { plugin: { id: string; configurations: Record<string, object> } };
    };
  };
  db?: Database.Database;
}
const state = vi.hoisted(() => ({
  peer: undefined as Peer | undefined,
  peers: new Map<string, Peer>(),
  cloud: "",
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  fault: undefined as ((method: string, object: string) => boolean) | undefined,
  invoke: undefined as ((channel: string, ...args: unknown[]) => Promise<unknown>) | undefined,
  objectCall: undefined as ((method: string, args: unknown[]) => Promise<unknown>) | undefined,
  close: undefined as (() => void) | undefined,
  sessions: undefined as (() => Promise<unknown>) | undefined,
  install: undefined as
    | ((databaseName: string, hasSessions: boolean) => Promise<unknown>)
    | undefined,
  provider: undefined as (() => unknown) | undefined,
}));
vi.mock("electron", () => ({
  app: { getPath: () => "isolated" },
  ipcMain: {
    handle: (name: string, fn: (...args: unknown[]) => Promise<unknown>) =>
      state.handlers.set(name, fn),
  },
}));
vi.mock("electron-log", () => ({
  default: { info: () => undefined, warn: () => undefined, error: () => undefined },
}));
vi.mock("@tau/ui", () => ({ toast: { error: () => undefined, warning: () => undefined } }));
vi.mock("@/app/i18n/runtime", () => ({ desktopI18n: { getSnapshot: () => "zh-CN" } }));
vi.mock("@/queryClient", () => ({ queryClient: { invalidateQueries: async () => undefined } }));
vi.mock("@/services/command-context", () => ({
  isCurrentDatabaseQuery: () => true,
  invokingCommandScope: () => undefined,
}));
vi.mock("@/commands/sync.i18n", () => ({
  syncCommandTranslator: { t: (key: string) => key },
  syncCommandErrorText: (error: unknown) => String(error),
  SyncCommandError: class extends Error {
    constructor(_key: string, message: string) {
      super(message);
    }
  },
}));
vi.mock("@/commands/module-init", () => ({
  withModule: (_name: string, task: () => unknown) => task(),
}));
vi.mock("@/electron", () => ({
  invoke: (channel: string, ...args: unknown[]) =>
    must(state.invoke, "invoke boundary")(channel, ...args),
}));
vi.mock("@/commands", () => ({
  closeDatabase: async () => must(state.close, "close boundary")(),
  connectDatabaseByName: async () => undefined,
  reconnectDatabaseFast: async () => undefined,
  createDir: (filename: string) => fs.mkdir(filename, { recursive: true }),
  pathExists: (filename: string) =>
    fs.stat(filename).then(
      () => true,
      () => false
    ),
  getSep: async () => path.sep,
  removeFile: (filename: string) => fs.rm(filename, { recursive: true, force: true }),
}));
vi.mock("@/utils/sync", () => ({
  SyncProviderFactory: { getSyncProvider: () => must(state.provider, "provider boundary")() },
}));
vi.mock("@/stores/useSettingStore.ts", () => ({
  default: {
    getState: () => must(state.peer, "selected peer").store,
    setState: (update: unknown) => {
      const peer = must(state.peer, "selected peer");
      peer.store = typeof update === "function" ? update(peer.store) : (update as Peer["store"]);
    },
  },
}));
vi.mock("@/stores/useGlobalStateStore", () => ({ default: { setState: () => undefined } }));
vi.mock("@/commands/piSession", () => ({
  piSessionLockLibrary: async () => ({ ok: true }),
  piSessionUnlockLibrary: async () => ({ ok: true }),
  piSessionSyncFiles: () => must(state.sessions, "sessions boundary")(),
  piSessionInstallDownload: (name: string, has: boolean) =>
    must(state.install, "install boundary")(name, has),
}));
vi.mock("@/services/sessionUploadCache", () => ({
  readSessionUploadCache: async () => null,
  writeSessionUploadCache: async () => undefined,
}));
vi.mock("../../../modules/database", () => ({
  default: {
    getDatabase: () => {
      const peer = must(state.peer, "selected peer");
      return (peer.db ??= new Database(peer.registry.databasePath("work.db")));
    },
  },
}));
vi.mock("../host", () => ({
  libraryRegistry: new Proxy(
    {},
    {
      get:
        (_target, key) =>
        (...args: unknown[]) => {
          const registry = must(state.peer, "selected peer").registry;
          return Reflect.get(registry, key).apply(registry, args);
        },
    }
  ),
  libraryExecution: new Proxy(
    {},
    {
      get:
        (_target, key) =>
        (...args: unknown[]) => {
          const execution = must(state.peer, "selected peer").execution;
          return Reflect.get(execution, key).apply(execution, args);
        },
    }
  ),
}));
vi.mock("../request", () => ({
  libraryRequestHandler:
    (handler: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      const peer = must(state.peer, "selected peer"),
        location = peer.registry.location("work.db");
      return peer.execution.run(location.name, location.locationId, () => handler(...args));
    },
}));
vi.mock("../../plugin-sync", () => ({
  pluginSyncSessions: {
    begin: async () => "transport",
    end: async () => undefined,
    call: (_owner: unknown, _session: unknown, method: string, args: unknown[]) =>
      must(state.objectCall, "objectCall boundary")(method, args),
  },
}));

import { upload, download } from "@/commands/sync";
import resourceSync from "../../../modules/resource-sync";

const digest = async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
async function fileHash(filename: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}
const options = {
  provider: "plugin",
  pluginId: "test.sync",
  config: {},
  rateLimit: { requestsPerSecond: 0, retryCount: 0 },
};
let root: string, output: string, a: Peer, b: Peer, mobile: string;
let expected: Map<string, string>;
const cacheUrl = "https://offline-cache.invalid/image.png";
function location(peer: Peer) {
  return peer.registry.location("work.db");
}
function dbFile(peer: Peer) {
  return peer.registry.databasePath("work.db");
}
function sessionsRoot(peer: Peer) {
  return path.join(location(peer).root, "sessions", "work");
}
async function write(filename: string, bytes: string | Uint8Array) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, bytes);
}
function close(peer: Peer) {
  peer.db?.close();
  peer.db = undefined;
}
function editDatabase(filename: string, label: string, resource: string) {
  const db = new Database(filename, { fileMustExist: true });
  try {
    db.prepare(
      "INSERT INTO contents(create_time,update_time,content,count,ref_count) VALUES(1,1,?,1,1)"
    ).run(JSON.stringify({ label, url: "~/.editor/resources/" + resource }));
    db.pragma("wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
}
function facts(filename: string) {
  const db = new Database(filename, { fileMustExist: true, readonly: true });
  try {
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    return {
      source: db.prepare("SELECT source_id FROM library_identity WHERE id=1").pluck().get(),
      contents: db.prepare("SELECT content FROM contents ORDER BY id").pluck().all(),
      history: db
        .prepare(
          "SELECT document_id,version_key,hex(state) AS payload FROM content_history_versions ORDER BY document_id,sequence"
        )
        .all(),
    };
  } finally {
    db.close();
  }
}
function select(peer: Peer) {
  state.peer = peer;
  state.close = () => close(peer);
  state.sessions = async () => ({
    ok: true,
    files: await Promise.all(
      (await fs.readdir(sessionsRoot(peer)).catch(() => []))
        .filter(name => name.endsWith(".jsonl"))
        .map(async name => {
          const filename = path.join(sessionsRoot(peer), name),
            info = await fs.stat(filename);
          return { name, path: filename, size: info.size, mtimeMs: info.mtimeMs };
        })
    ),
  });
  state.install = async (_name, has) => {
    close(peer);
    prepareDatabaseDownload(dbFile(peer) + ".download.tmp");
    installDatabaseDownload(
      dbFile(peer),
      dbFile(peer) + ".download.tmp",
      sessionsRoot(peer),
      has ? dbFile(peer) + ".sessions.download" : undefined
    );
    return { ok: true };
  };
  state.invoke = async (channel, ...args) => {
    const filename = args[0] as string;
    if (channel === "get-database-path") return dbFile(peer);
    if (channel === "sync:file-size") return fileSize(filename);
    if (channel === "sync:file-read")
      return readFileSlice(filename, args[1] as number, args[2] as number);
    if (channel === "sync:file-read-local")
      return readLocalFileSlice(filename, args[1] as number, args[2] as number);
    if (channel === "sync:file-write")
      return writeFileSlice(filename, args[1] as number, args[2] as Uint8Array);
    if (channel === "sync:file-copy") return fs.copyFile(filename, args[1] as string);
    throw new Error("Unexpected file boundary: " + channel);
  };
}
async function objectCall(method: string, args: unknown[]) {
  const object = args[0] as string;
  if (state.fault?.(method, object)) throw new Error("injected transfer interruption");
  const filename = path.join(state.cloud, object);
  if (method === "fileExists")
    return fs.stat(filename).then(
      () => true,
      () => false
    );
  if (method === "downloadFile") return new Uint8Array(await fs.readFile(filename));
  if (method === "uploadFile") {
    await write(filename, args[1] as Uint8Array);
    return true;
  }
  throw new Error("Unexpected object boundary: " + method);
}
async function desktopResources(peer: Peer, retry = false) {
  select(peer);
  const handler = state.handlers.get(retry ? "resource-sync:retry-failed" : "resource-sync:start");
  if (!handler) throw new Error("resource IPC missing");
  const result = (await handler({ sender: { id: 42 } }, options)) as {
    ok: boolean;
    message?: string;
  };
  close(peer);
  return result;
}
async function desktopUpload(peer: Peer) {
  select(peer);
  expect(await upload()).toBe(true);
  close(peer);
}
async function desktopDownload(peer: Peer) {
  select(peer);
  const result = await download();
  close(peer);
  return result;
}
async function native(action: string, extra: Record<string, unknown> = {}) {
  const binary = process.env.TAU_MIXED_PEER_BINARY;
  if (!binary) throw new Error("Run verify-library-storage-mixed-peers.mjs");
  return new Promise<{ ok: boolean; result: { progress: { status: string } }; error?: string }>(
    (resolve, reject) => {
      const child = spawn(binary, [], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "",
        stderr = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", chunk => {
        stdout += chunk;
      });
      child.stderr.on("data", chunk => {
        stderr += chunk;
      });
      child.on("error", reject);
      child.on("close", code => {
        if (code) return reject(new Error(stderr));
        try {
          resolve(JSON.parse(stdout));
        } catch (error) {
          reject(error);
        }
      });
      child.stdin.end(
        JSON.stringify({ action, root: mobile, cloud: state.cloud, ...extra }) + "\n"
      );
    }
  );
}
async function migrate(peer: Peer, target: string, failCommit = false) {
  close(peer);
  const source = location(peer),
    transactions = () => path.join(peer.root, "profile", "transactions"),
    leases = new OfflineLibraryLeases(peer.registry, transactions);
  const migration = () =>
    new LibraryMigration({
      registry: peer.registry,
      database: libraryDatabaseFiles,
      transactionsDirectory: transactions,
      exclusive: () => leases.acquire(source, request),
      assertExclusive: value => leases.assertSource(value),
      sourceLockDirectories: (value, root) => leases.exclusions(value, root),
      beforeCommit: async (value, root) => leases.lock(root, value.name),
      beforeRetire: async (value, root) => leases.unlock(root, value.name),
      adaptCandidate: async (...args) => {
        await adaptLibraryMetadata(...args);
      },
    });
  const request = { id: randomUUID(), name: source.name, locationId: source.locationId, target };
  if (failCommit) {
    const fault = vi
      .spyOn(peer.registry, "commitMove")
      .mockRejectedValueOnce(new Error("injected registry failure"));
    await expect(migration().move(request)).rejects.toThrow("injected registry failure");
    fault.mockRestore();
    expect(location(peer).root).toBe(source.root);
    editDatabase(dbFile(peer), "edited-after-move-failure", "seed.png");
  }
  await migration().move(request);
  expect(location(peer).root).toBe(target);
}
async function verifyResources(peer: Peer) {
  for (const [name, hash] of expected) {
    const reference = "~/.editor/resources/" + name;
    const filename = resolveLibraryResourcePath(
      reference,
      resourceContextForLocation(location(peer))
    );
    expect(await fileHash(filename), `${peer.id}: ${name}`).toBe(hash);
  }
}
async function verifySessions() {
  const names = (await fs.readdir(sessionsRoot(a))).filter(name => name.endsWith(".jsonl")).sort();
  expect(
    (await fs.readdir(sessionsRoot(b))).filter(name => name.endsWith(".jsonl")).sort()
  ).toEqual(names);
  expect(
    (await fs.readdir(path.join(mobile, "sessions/work")))
      .filter(name => name.endsWith(".jsonl"))
      .sort()
  ).toEqual(names);
  for (const name of names) {
    const bytes = await fs.readFile(path.join(sessionsRoot(a), name));
    expect(await fs.readFile(path.join(sessionsRoot(b), name))).toEqual(bytes);
    expect(await fs.readFile(path.join(mobile, "sessions/work", name))).toEqual(bytes);
  }
}
async function mobileDownloadDatabase() {
  const objects = await databaseSyncObjects("work.db", digest);
  expect(
    (await native("download", { object: objects.database, name: "work.db", target: "work.db" })).ok
  ).toBe(true);
  const index = JSON.parse(await fs.readFile(path.join(state.cloud, objects.sessions), "utf8")) as {
    files: string[];
  };
  for (const name of index.files)
    expect(
      (
        await native("download", {
          object: objects.session(name),
          name,
          target: "sessions/work/" + name,
        })
      ).ok
    ).toBe(true);
}
async function mobileUploadDatabase() {
  const objects = await databaseSyncObjects("work.db", digest);
  expect(
    (await native("upload", { object: objects.database, name: "work.db", target: "work.db" })).ok
  ).toBe(true);
  const files = (await fs.readdir(path.join(mobile, "sessions/work"))).filter(name =>
      name.endsWith(".jsonl")
    ),
    manifests = [];
  for (const name of files) {
    expect(
      (
        await native("upload", {
          object: objects.session(name),
          name,
          target: "sessions/work/" + name,
        })
      ).ok
    ).toBe(true);
    manifests.push(
      JSON.parse(await fs.readFile(path.join(state.cloud, objects.session(name)), "utf8"))
    );
  }
  await write(path.join(state.cloud, objects.sessions), JSON.stringify({ files, manifests }));
  const version = JSON.parse(await fs.readFile(path.join(state.cloud, objects.version), "utf8"));
  await write(
    path.join(state.cloud, objects.version),
    JSON.stringify({ version: version.version + 1 })
  );
}

describe.skipIf(!process.env.TAU_MIXED_PEER_BINARY)(
  "迁移电脑、未迁移电脑与原移动目录的真实往返",
  () => {
    beforeEach(async () => {
      vi.stubGlobal("crypto", webcrypto);
      root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-mixed-peers-"));
      output = await fs.mkdtemp(path.resolve("output/library-storage/mixed-peers-"));
      state.cloud = path.join(output, "cloud");
      expected = new Map();
      state.fault = undefined;
      state.objectCall = objectCall;
      state.provider = () => ({
        getProviderName: () => "test.sync",
        fileExists: (name: string) => objectCall("fileExists", [name]),
        downloadFile: (name: string) => objectCall("downloadFile", [name]),
        uploadFile: (name: string, bytes: Uint8Array) => objectCall("uploadFile", [name, bytes]),
      });
      const seed = path.join(root, "seed");
      await fs.mkdir(seed);
      await libraryDatabaseFiles.create(path.join(seed, "work.db"));
      editDatabase(path.join(seed, "work.db"), "seed", "seed.png");
      await write(path.join(seed, "resources/seed.png"), "seed resource");
      expected.set("seed.png", await digest(Buffer.from("seed resource")));
      const contract = await prepareContentContract("test.mixed-image", {
        type: "image",
        dataVersion: 1,
        kind: "block",
        isVoid: true,
        resources: [{ path: "url", kind: "image" }],
      });
      const doc = await createNodeDocument(
        { documentId: randomUUID(), baselineId: randomUUID(), epoch: 0 },
        {
          title: "历史".repeat(100),
          content: [
            {
              collabId: randomUUID(),
              tauContract: contract.id,
              type: "image",
              url: "~/.editor/resources/history-only.png",
              children: [{ text: "" }],
            },
          ],
          bannerBg: "",
          bannerPosition: "center",
        },
        { [contract.id]: contract.contract },
        { allowLocalResources: true }
      );
      const db = new Database(path.join(seed, "work.db"));
      try {
        const current = readNodeDocument(doc);
        const id = db.prepare("SELECT id FROM contents LIMIT 1").pluck().get() as number;
        const contracts = { [contract.id]: contract.contract };
        const revision = createHash("sha256")
          .update(JSON.stringify(current.content))
          .update("\n")
          .update(JSON.stringify(contracts))
          .digest("hex");
        db.prepare(
          "INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES(?,?,?,?,?)"
        ).run(
          id,
          doc.getMap("meta").get("documentId"),
          INLINE_CONTENT_STORAGE_VERSION,
          storeContractDictionary(db, contracts),
          revision
        );
        const bytes = await compressHistoryPayload(Y.encodeStateAsUpdate(doc));
        if (!bytes) throw new Error("gzip fixture required");
        db.prepare(
          "INSERT INTO content_history_versions(id,document_id,sequence,version_key,previous_id,checkpoint,metadata,state,payload_codec,retired) VALUES(json_array(@document,'initial'),@document,0,'initial',NULL,1,@metadata,@state,'gzip-v1',0)"
        ).run({
          document: doc.getMap("meta").get("documentId"),
          metadata: JSON.stringify({ kind: "baseline" }),
          state: bytes,
        });
        db.prepare("UPDATE contents SET content=? WHERE id=?").run(
          JSON.stringify({ label: "current", url: "~/.editor/resources/seed.png" }),
          id
        );
        db.pragma("wal_checkpoint(TRUNCATE)");
      } finally {
        db.close();
        doc.destroy();
      }
      await write(path.join(seed, "resources/history-only.png"), "historical image bytes");
      expected.set("history-only.png", await digest(Buffer.from("historical image bytes")));
      await write(
        path.join(seed, "sessions/work/session_abc.jsonl"),
        JSON.stringify({ type: "session", id: "abc" }) +
          "\n" +
          JSON.stringify({ type: "message", attachment: "~/.editor/resources/session-only.png" }) +
          "\n"
      );
      await write(path.join(seed, "resources/session-only.png"), "session image bytes");
      await write(path.join(seed, "remote-resources/offline.png"), "offline cached bytes");
      const cacheDb = new Database(path.join(seed, "work.db"));
      try {
        cacheDb
          .prepare(
            "INSERT INTO contents(create_time,update_time,content,count,ref_count) VALUES(1,1,?,1,1)"
          )
          .run(JSON.stringify({ url: cacheUrl }));
        cacheDb.pragma("wal_checkpoint(TRUNCATE)");
      } finally {
        cacheDb.close();
      }
      expected.set("session-only.png", await digest(Buffer.from("session image bytes")));
      const create = async (id: string): Promise<Peer> => {
        const home = path.join(root, id),
          legacy = path.join(home, ".editor");
        await fs.cp(seed, legacy, { recursive: true });
        await write(
          path.join(legacy, "remote_local_map.json"),
          JSON.stringify({ [cacheUrl]: path.join(legacy, "remote-resources/offline.png") })
        );
        const registry = new LibraryRegistry({
          profileDirectory: () => path.join(home, "profile"),
          appDirectory: () => legacy,
        });
        const identity = await libraryDatabaseFiles.inspect(path.join(legacy, "work.db"));
        await registry.registerLegacy([{ name: "work.db", sourceId: identity.sourceId }]);
        const peer: Peer = {
          id,
          root: home,
          registry,
          execution: new LibraryExecutionContext(registry),
          store: {
            setting: {
              database: { active: "work.db", databases: [{ name: "work.db", version: 1 }] },
              sync: { plugin: { id: "test.sync", configurations: { "test.sync": {} } } },
            },
          },
        };
        state.peers.set(id, peer);
        return peer;
      };
      a = await create("A");
      b = await create("B");
      mobile = path.join(root, "mobile", ".editor");
      await fs.cp(seed, mobile, { recursive: true });
      await resourceSync.init({ sendNotification: () => undefined } as never);
    });
    afterEach(async () => {
      for (const peer of state.peers.values()) close(peer);
      state.peers.clear();
      vi.restoreAllMocks();
      expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
      expect(path.basename(root)).toMatch(/^tau-mixed-peers-/);
      expect(path.dirname(output)).toBe(path.resolve("output/library-storage"));
      expect(path.basename(output)).toMatch(/^mixed-peers-/);
      await fs.rm(root, { recursive: true, force: true });
    });

    it("三端多轮新增往返，B后迁移及失败重试仍保留当前、历史和会话资源", async () => {
      await migrate(a, path.join(output, "A-moved"));
      expect(location(b).layout).toBe("legacy");
      expect(await desktopResources(a)).toMatchObject({ ok: true });
      await desktopUpload(a);
      expect(await desktopDownload(b)).toBe(true);
      expect(await desktopResources(b)).toMatchObject({ ok: true });
      await mobileDownloadDatabase();
      expect((await native("resources")).result.progress.status).toBe("completed");
      const rounds = Number(process.env.TAU_MIXED_PEER_ROUNDS ?? 6),
        batch = Number(process.env.TAU_MIXED_PEER_FILES ?? 24);
      for (let round = 0; round < rounds; round++) {
        const origin = round % 3 === 0 ? a : round % 3 === 1 ? b : null,
          base = origin ? location(origin).root : mobile;
        for (let index = 0; index < batch; index++) {
          const name = `${round}-${index}-资料 100%.bin`,
            bytes = Buffer.alloc(
              index === 0 ? CHUNK_BYTES + 31 : 1024 + (index % 7) * 517,
              (round * 31 + index) % 256
            );
          await write(path.join(base, "resources", name), bytes);
          expected.set(name, await digest(bytes));
          editDatabase(path.join(base, "work.db"), `round-${round}-${index}`, name);
        }
        await write(
          path.join(base, "sessions/work", `session_round-${round}.jsonl`),
          JSON.stringify({
            type: "session",
            id: `round-${round}`,
            attachment: `~/.editor/resources/${round}-0-资料 100%.bin`,
          }) + "\n"
        );
        if (origin) {
          expect(await desktopResources(origin)).toMatchObject({ ok: true });
          await desktopUpload(origin);
        } else {
          expect((await native("resources")).result.progress.status).toBe("completed");
          await mobileUploadDatabase();
        }
        for (const peer of [a, b])
          if (peer !== origin) {
            expect(await desktopDownload(peer)).toBe(true);
            expect(await desktopResources(peer)).toMatchObject({ ok: true });
          }
        if (origin) {
          await mobileDownloadDatabase();
          expect((await native("resources")).result.progress.status).toBe("completed");
        }
        expect(facts(dbFile(a))).toEqual(facts(dbFile(b)));
        expect(facts(path.join(mobile, "work.db"))).toEqual(facts(dbFile(a)));
        await verifySessions();
        for (const peer of [a, b]) await verifyResources(peer);
        for (const [name, hash] of expected)
          expect(await fileHash(path.join(mobile, "resources", name))).toBe(hash);
        if (round === Math.floor(rounds / 2)) {
          await migrate(b, path.join(output, "B-moved"), true);
          await desktopUpload(b);
          expect(await desktopDownload(a)).toBe(true);
          await mobileDownloadDatabase();
        }
      }
      const refs = await collectLibraryResourceReferences(location(a));
      expect(refs.values.has("~/.editor/resources/history-only.png")).toBe(true);
      expect(refs.values.has("~/.editor/resources/session-only.png")).toBe(true);
      for (const peer of [a, b]) {
        expect(location(peer).layout).toBe("directory");
        await verifyResources(peer);
        const cached = await new LibraryRemoteMap().cached(
          resourceContextForLocation(location(peer)),
          cacheUrl
        );
        expect(cached).toBeTruthy();
        expect(await fs.readFile(must(cached, "offline cache"), "utf8")).toBe(
          "offline cached bytes"
        );
      }
      const app = Express();
      app.use(libraryStaticFiles(a.registry));
      const server = http.createServer(app);
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("no HTTP fixture port");
        expect(
          await (
            await fetch(
              `http://127.0.0.1:${address.port}/libraries/${location(a).locationId}/resources/seed.png`
            )
          ).text()
        ).toBe("seed resource");
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
      const report = {
        scenario: "mixed-roundtrip",
        rounds,
        resources: expected.size,
        historyPreserved: true,
        sessionReferencesPreserved: true,
        desktopMigrations: 2,
        failedMoveRetried: true,
        localOfflineCachesPreserved: true,
        sourceDrive: path.parse(root).root,
        targetDrive: path.parse(output).root,
      };
      await write(path.join(output, "report.json"), JSON.stringify(report, null, 2));
      console.log(JSON.stringify({ report: path.join(output, "report.json"), ...report }));
    });

    it("跨端分块损坏与传输失败保持当前主库，资源可在修复网络后重试", async () => {
      await migrate(a, path.join(output, "A-moved"));
      expect(await desktopResources(a)).toMatchObject({ ok: true });
      await desktopUpload(a);
      await mobileDownloadDatabase();
      const objectsBeforeFailure = await databaseSyncObjects("work.db", digest);
      const previousVersion = await fs.readFile(
        path.join(state.cloud, objectsBeforeFailure.version)
      );
      editDatabase(dbFile(a), "failed-upload-keeps-version", "seed.png");
      state.fault = (method, object) => method === "uploadFile" && object.includes("/chunks/");
      select(a);
      expect(await upload()).toBe(false);
      close(a);
      expect(await fs.readFile(path.join(state.cloud, objectsBeforeFailure.version))).toEqual(
        previousVersion
      );
      state.fault = undefined;
      await desktopUpload(a);
      const before = facts(dbFile(b)),
        objects = await databaseSyncObjects("work.db", digest);
      const manifest = await decodeChunkManifest(
        await fs.readFile(path.join(state.cloud, objects.database)),
        digest
      );
      const damaged = path.join(state.cloud, chunkObject(manifest.chunks[0].sha256)),
        saved = await fs.readFile(damaged);
      await fs.writeFile(damaged, Buffer.alloc(saved.length, 17));
      expect(await desktopDownload(b)).toBe(false);
      expect(facts(dbFile(b))).toEqual(before);
      const mobileBefore = await fileHash(path.join(mobile, "work.db"));
      expect(
        (await native("download", { object: objects.database, name: "work.db", target: "work.db" }))
          .ok
      ).toBe(false);
      expect(await fileHash(path.join(mobile, "work.db"))).toBe(mobileBefore);
      await fs.writeFile(damaged, saved);
      expect(await desktopDownload(b)).toBe(true);
      await mobileDownloadDatabase();
      const name = "retry-resource.bin",
        bytes = Buffer.alloc(CHUNK_BYTES + 77, 211);
      await write(path.join(location(a).root, "resources", name), bytes);
      editDatabase(dbFile(a), "retry-resource", name);
      await desktopUpload(a);
      expect(await desktopDownload(b)).toBe(true);
      state.fault = (method, object) => method === "uploadFile" && object.includes("/chunks/");
      expect(await desktopResources(a)).toMatchObject({ ok: false });
      state.fault = undefined;
      expect(await desktopResources(a, true)).toMatchObject({ ok: true });
      state.fault = (method, object) => method === "downloadFile" && object.includes("/chunks/");
      expect(await desktopResources(b)).toMatchObject({ ok: false });
      expect(
        await fs.stat(path.join(location(b).root, "resources", name)).catch(() => null)
      ).toBeNull();
      state.fault = undefined;
      expect(await desktopResources(b, true)).toMatchObject({ ok: true });
      const failed = await native("resources", { fault: "downloadFile" });
      expect(failed.ok).toBe(true);
      expect(failed.result.progress.status).toBe("error");
      expect((await native("resources", { retry: true })).result.progress.status).toBe("completed");
      expect(await fileHash(path.join(mobile, "resources", name))).toBe(await digest(bytes));
      expect(await fileHash(path.join(location(b).root, "resources", name))).toBe(
        await digest(bytes)
      );
      const report = {
        scenario: "corrupt-and-retry",
        desktopDatabasePreserved: true,
        mobileDatabasePreserved: true,
        resourceRetry: true,
      };
      await write(path.join(output, "report.json"), JSON.stringify(report, null, 2));
      console.log(JSON.stringify({ report: path.join(output, "report.json"), ...report }));
    });
  }
);
