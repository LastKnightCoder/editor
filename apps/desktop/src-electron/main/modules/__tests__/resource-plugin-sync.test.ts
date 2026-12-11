// @vitest-environment node
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { LibraryRegistry } from "../../services/library-storage/registry";
import { LibraryExecutionContext } from "../../services/library-storage/context";
import { libraryDatabaseFiles } from "../../services/library-storage/database-files";
import {
  uploadChunkedFile,
  RESOURCE_OBJECT_PREFIX,
  resourceManifestObject,
} from "@tau/db-schema/sync-protocol";
import type { ResourceSyncSnapshot } from "@/types/resource-sync";
import { pluginSyncStatusFile } from "../../services/plugin-sync-status";
import { chunkDigest } from "../../services/chunked-sync";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  root: "",
  temporary: "",
  active: "A.db",
  registry: undefined as LibraryRegistry | undefined,
  execution: undefined as LibraryExecutionContext | undefined,
  databases: new Map<string, Database.Database>(),
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  begin: vi.fn(),
  call: vi.fn(),
  end: vi.fn(async () => undefined),
}));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, fn: (...args: unknown[]) => Promise<unknown>) =>
      mock.handlers.set(name, fn),
  },
}));
vi.mock("../../utils/PathUtil", () => ({ default: { getAppDir: () => mock.root } }));
vi.mock("../database", () => ({
  default: { getDatabase: (name: string) => mock.databases.get(name) },
}));
vi.mock("../../services/library-storage/host", () => ({
  get libraryRegistry() {
    return mock.registry;
  },
  get libraryExecution() {
    return mock.execution;
  },
}));
vi.mock("../../services/library-storage/request", () => ({
  libraryRequestHandler:
    (handler: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      if (!mock.registry || !mock.execution) throw new Error("fixture not ready");
      const location = mock.registry.location(mock.active);
      return mock.execution.run(location.name, location.locationId, () => handler(...args));
    },
}));
vi.mock("../../services/plugin-sync", () => ({
  pluginSyncSessions: { begin: mock.begin, call: mock.call, end: mock.end },
}));
const options = {
  provider: "plugin",
  pluginId: "test.sync",
  config: { endpoint: "test", secret: "test-secret" },
};
async function createLibrary(name: string) {
  if (!mock.registry) throw new Error("fixture not ready");
  const directory = path.join(mock.temporary, name);
  await mkdir(directory);
  const identity = await libraryDatabaseFiles.create(path.join(directory, name));
  await writeFile(
    path.join(directory, "library.json"),
    JSON.stringify({
      format: "tau-library",
      version: 1,
      id: randomUUID(),
      name,
      sourceId: identity.sourceId,
    })
  );
  const location = await mock.registry.registerDirectory(directory);
  mock.databases.set(name, new Database(path.join(directory, name)));
  await mkdir(path.join(directory, "resources"));
  return location;
}
function reference(name: string, library = mock.active) {
  const db = mock.databases.get(library);
  if (!db) throw new Error("fixture database unavailable");
  db.prepare(
    "INSERT INTO contents(create_time,update_time,content,count,ref_count) VALUES(1,1,?,1,1)"
  ).run(JSON.stringify({ url: "~/.editor/resources/" + name }));
}
beforeEach(async () => {
  vi.resetModules();
  mock.handlers.clear();
  mock.begin.mockReset().mockResolvedValue("session");
  mock.call.mockReset();
  mock.end.mockClear();
  mock.temporary = await mkdtemp(path.join(os.tmpdir(), "tau-resource-plugin-"));
  mock.registry = new LibraryRegistry({
    profileDirectory: () => path.join(mock.temporary, "profile"),
    appDirectory: () => path.join(mock.temporary, "legacy"),
  });
  mock.execution = new LibraryExecutionContext(mock.registry);
  mock.active = "A.db";
  mock.root = (await createLibrary("A.db")).root;
  const { default: module } = await import("../resource-sync");
  await module.init({ sendNotification: vi.fn() } as never);
});
afterEach(async () => {
  for (const db of mock.databases.values()) db.close();
  mock.databases.clear();
  expect(path.basename(mock.temporary)).toMatch(/^tau-resource-plugin-/);
  await rm(mock.temporary, { recursive: true, force: true });
});
const invoke = (name: string, ...args: unknown[]) => {
  const fn = mock.handlers.get(name);
  if (!fn) throw new Error("缺少处理器");
  return fn({ sender: { id: 42 } }, ...args);
};

function remoteStore() {
  const files = new Map<string, Uint8Array>();
  const store = {
    uploadFile: async (name: string, bytes: Uint8Array) => {
      files.set(name, bytes.slice());
      return true;
    },
    downloadFile: async (name: string) => {
      const bytes = files.get(name);
      if (!bytes) throw new Error("缺少对象");
      return bytes;
    },
  };
  mock.call.mockImplementation(async (_owner, _session, method, args: unknown[]) => {
    if (method === "fileExists") return files.has(args[0] as string);
    if (method === "downloadFile") return store.downloadFile(args[0] as string);
    if (method === "uploadFile") return store.uploadFile(args[0] as string, args[1] as Uint8Array);
  });
  return { files, store };
}

it("异常资源引用保留原因且不阻断其余上传，诊断不保存地址凭据", async () => {
  // 用户反馈中的旧引用曾让整轮资源同步在生成计划前退出。
  const { files } = remoteStore();
  await writeFile(path.join(mock.root, "resources/available.txt"), "available");
  reference("../outside.txt");
  const db = mock.databases.get(mock.active);
  if (!db || !mock.registry) throw new Error("fixture not ready");
  db.prepare(
    "INSERT INTO contents(create_time,update_time,content,count,ref_count) VALUES(1,1,?,1,1)"
  ).run(
    JSON.stringify({
      urls: [
        "http://localhost:24678/?token=private-token",
        "http://localhost:24678/resources/%2e%2e/blocked.png?token=private-token",
      ],
    })
  );

  expect(await invoke("resource-sync:start", options)).toMatchObject({ ok: false, failedCount: 3 });
  expect(files.has(await resourceManifestObject("available.txt", chunkDigest))).toBe(true);
  const snapshot = (await invoke("resource-sync:get-snapshot", options)) as ResourceSyncSnapshot;
  expect(snapshot).toMatchObject({
    progress: { status: "error", errorCount: 3, processedFiles: 1 },
    statusFile: {
      lastSyncTime: null,
      files: { "available.txt": { syncStatus: "synced" } },
      issues: expect.arrayContaining([
        { resource: "~/.editor/resources/../outside.txt", message: expect.any(String) },
        { resource: "http://localhost:24678/", message: expect.any(String) },
        {
          resource: "http://localhost:24678/resources/%2e%2e/blocked.png",
          message: expect.any(String),
        },
      ]),
    },
  });
  const location = mock.registry.location(mock.active);
  const ledger = await readFile(
    path.join(
      location.root,
      "sync-status",
      location.id,
      pluginSyncStatusFile(options.pluginId, options.config)
    ),
    "utf8"
  );
  expect(JSON.parse(ledger).issues).toEqual(snapshot.statusFile?.issues);
  expect(ledger).not.toContain("private-token");

  db.prepare("DELETE FROM contents").run();
  expect(await invoke("resource-sync:start", options)).toMatchObject({ ok: true });
  expect(await invoke("resource-sync:get-snapshot", options)).toMatchObject({
    progress: { status: "completed", errorCount: 0 },
    statusFile: { issues: [] },
  });
});

it("一个资源的云端清单损坏时继续传输其他文件，下次同步重新尝试失败项", async () => {
  const { files, store } = remoteStore();
  reference("broken.pdf");
  reference("readable.pdf");
  const brokenManifest = await resourceManifestObject("broken.pdf", chunkDigest);
  files.set(brokenManifest, new TextEncoder().encode("invalid manifest"));
  await uploadChunkedFile(
    store,
    await resourceManifestObject("readable.pdf", chunkDigest),
    "readable.pdf",
    { size: 1, read: async () => new Uint8Array([7]) },
    chunkDigest
  );
  await writeFile(path.join(mock.root, "resources/local.txt"), "local");

  expect(await invoke("resource-sync:start", options)).toMatchObject({ ok: false, failedCount: 1 });
  expect(await readFile(path.join(mock.root, "resources/readable.pdf"))).toEqual(Buffer.from([7]));
  expect(files.has(await resourceManifestObject("local.txt", chunkDigest))).toBe(true);
  expect(await readdir(path.join(mock.root, "resources"))).not.toContain("broken.pdf");
  expect(await invoke("resource-sync:get-snapshot", options)).toMatchObject({
    statusFile: {
      files: {
        "broken.pdf": { syncStatus: "error", errorMessage: expect.any(String) },
        "readable.pdf": { syncStatus: "synced" },
        "local.txt": { syncStatus: "synced" },
      },
    },
  });

  await uploadChunkedFile(
    store,
    brokenManifest,
    "broken.pdf",
    { size: 1, read: async () => new Uint8Array([8]) },
    chunkDigest
  );
  expect(await invoke("resource-sync:start", options)).toMatchObject({ ok: true });
  expect(await readFile(path.join(mock.root, "resources/broken.pdf"))).toEqual(Buffer.from([8]));
});

it("沿用旧资源对象和分块格式，只下载本库引用，任务结束释放且账本不保存密钥", async () => {
  await writeFile(path.join(mock.root, "resources/local.png"), new Uint8Array([1]));
  const remote = new Map<string, Uint8Array>();
  const store = {
    uploadFile: async (name: string, bytes: Uint8Array) => {
      remote.set(name, bytes.slice());
      return true;
    },
    downloadFile: async (name: string) => {
      const bytes = remote.get(name);
      if (!bytes) throw new Error("缺少对象");
      return bytes;
    },
  };
  reference("remote.png");
  const manifest = await resourceManifestObject("remote.png", chunkDigest);
  await uploadChunkedFile(
    store,
    manifest,
    "remote.png",
    { size: 1, read: async () => new Uint8Array([2]) },
    chunkDigest
  );
  await uploadChunkedFile(
    store,
    await resourceManifestObject("other-library.png", chunkDigest),
    "other-library.png",
    { size: 1, read: async () => new Uint8Array([9]) },
    chunkDigest
  );
  mock.call.mockImplementation(async (_owner, _session, method, args: unknown[]) => {
    if (method === "listFiles")
      return [...remote]
        .filter(([name]) => name.startsWith(RESOURCE_OBJECT_PREFIX))
        .map(([name, bytes]) => ({ name: name.split("/").at(-1), path: name, size: bytes.length }));
    if (method === "fileExists") return remote.has(args[0] as string);
    if (method === "downloadFile") return store.downloadFile(args[0] as string);
    if (method === "uploadFile") return store.uploadFile(args[0] as string, args[1] as Uint8Array);
  });
  const running = invoke("resource-sync:start", options);
  expect(await invoke("resource-sync:get-snapshot", options)).toMatchObject({
    progress: { status: "scanning" },
    statusFile: null,
  });
  expect(await running).toMatchObject({ ok: true });
  expect(await invoke("resource-sync:get-snapshot", options)).toMatchObject({
    progress: { status: "completed", processedFiles: 2, totalFiles: 2 },
    statusFile: {
      files: {
        "local.png": { syncStatus: "synced", syncDirection: "upload" },
        "remote.png": { syncStatus: "synced", syncDirection: "download" },
      },
    },
  });
  const other = (await invoke("resource-sync:get-snapshot", {
    ...options,
    config: {},
  })) as ResourceSyncSnapshot;
  expect(other.progress.status).toBe("idle");
  expect(other.statusFile?.files).toEqual({});
  expect(await readFile(path.join(mock.root, "resources/remote.png"))).toEqual(Buffer.from([2]));
  expect(await readdir(path.join(mock.root, "resources"))).not.toContain("other-library.png");
  expect(remote.has(await resourceManifestObject("local.png", chunkDigest))).toBe(true);
  expect(mock.call.mock.calls.some(call => call[2] === "listFiles")).toBe(false);
  expect([...remote.keys()].some(name => name.includes("/library-resources/"))).toBe(false);
  expect(mock.end).toHaveBeenCalledWith(42, "session");
  const jsonFiles: string[] = [];
  const walk = async (root: string) => {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const file = path.join(root, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.name.endsWith(".json")) jsonFiles.push(file);
    }
  };
  await walk(mock.root);
  expect(jsonFiles.length).toBeGreaterThan(0);
  for (const file of jsonFiles) expect(await readFile(file, "utf8")).not.toContain("test-secret");
});
it("刷新期间不允许另一同步覆盖计划，刷新完成释放会话", async () => {
  let finish!: () => void;
  await writeFile(path.join(mock.root, "resources", "queued.png"), "local");
  mock.call.mockImplementationOnce(
    async () =>
      new Promise(resolve => {
        finish = () => resolve(false);
      })
  );
  const refreshing = invoke("resource-sync:refresh", options);
  await vi.waitFor(() => expect(mock.call).toHaveBeenCalled());
  expect(await invoke("resource-sync:start", options)).toMatchObject({ ok: false });
  finish();
  await refreshing;
  expect(mock.end).toHaveBeenCalledWith(42, "session");
});

it("渲染进程断开后取消资源任务，不把失效的插件操作反复重试", async () => {
  await writeFile(path.join(mock.root, "resources/local.png"), new Uint8Array([1]));
  let probes = 0;
  mock.call.mockImplementation(async (_owner, _session, method) => {
    if (method === "fileExists" && ++probes === 1) return false;
    throw new DOMException("同步渲染进程已断开", "AbortError");
  });
  await invoke("resource-sync:start", options);
  expect(await invoke("resource-sync:get-snapshot", options)).toMatchObject({
    progress: { status: "cancelled" },
  });
  expect(mock.call.mock.calls.filter(call => call[2] === "fileExists")).toHaveLength(2);
  expect(mock.call.mock.calls.filter(call => call[2] === "uploadFile")).toHaveLength(0);
  expect(mock.end).toHaveBeenCalledWith(42, "session");
});

it("单独重试只处理选中的失败文件，并保留其余文件的失败原因", async () => {
  for (const name of ["first.txt", "second.txt"]) {
    await writeFile(path.join(mock.root, "resources", name), name);
  }
  let fail = true;
  mock.call.mockImplementation(async (_owner, _session, method) => {
    if (method === "listFiles") return [];
    if (method === "fileExists") return false;
    if (fail) throw new Error("传输中断");
    return true;
  });
  const config = { ...options, rateLimit: { requestsPerSecond: 0 } };
  expect(await invoke("resource-sync:start", config)).toMatchObject({ ok: false });
  fail = false;
  expect(await invoke("resource-sync:retry-failed", config, "second.txt")).toMatchObject({
    ok: true,
  });
  expect(await invoke("resource-sync:get-snapshot", config)).toMatchObject({
    progress: { totalFiles: 1, processedFiles: 1 },
    statusFile: {
      lastSyncTime: null,
      files: {
        "first.txt": { syncStatus: "error", errorMessage: "传输中断" },
        "second.txt": { syncStatus: "synced", syncDirection: "upload" },
      },
    },
  });
});

it("同时有多个资源时实际在途文件不超过宿主并发预算", async () => {
  for (let index = 0; index < 8; index++)
    await writeFile(path.join(mock.root, `resources/${index}.bin`), new Uint8Array([index]));
  let running = 0,
    peak = 0;
  mock.call.mockImplementation(async (_owner, _session, method, args: unknown[]) => {
    if (method === "listFiles") return [];
    if (method === "fileExists") return false;
    if (method === "uploadFile" && String(args[0]).includes("/chunks/")) {
      running++;
      peak = Math.max(peak, running);
      await new Promise(resolve => setTimeout(resolve, 20));
      running--;
    }
    return true;
  });
  expect(
    await invoke("resource-sync:start", {
      ...options,
      rateLimit: { maxConcurrent: 9, requestsPerSecond: 0 },
    })
  ).toMatchObject({ ok: true });
  expect(peak).toBeGreaterThan(0);
  expect(peak).toBeLessThanOrEqual(3);
  expect(running).toBe(0);
});

it("两库同步共用原协议但计划、取消和账本归各自库，取消A不影响B", async () => {
  const second = await createLibrary("B.db");
  await writeFile(path.join(mock.root, "resources/a.png"), "A file");
  await writeFile(path.join(second.root, "resources/b.png"), "B file");
  let openA!: () => void, openB!: () => void;
  let enteredA!: () => void, enteredB!: () => void;
  const readyA = new Promise<void>(resolve => {
    enteredA = resolve;
  });
  const readyB = new Promise<void>(resolve => {
    enteredB = resolve;
  });
  const waitA = new Promise<void>(resolve => {
    openA = resolve;
  });
  const waitB = new Promise<void>(resolve => {
    openB = resolve;
  });
  mock.begin.mockImplementation(async () => {
    const name = mock.active;
    if (name === "A.db") {
      enteredA();
      await waitA;
    } else {
      enteredB();
      await waitB;
    }
    return name;
  });
  mock.call.mockImplementation(async (_owner, _session, method) =>
    method === "fileExists" ? false : true
  );
  const config = { ...options, rateLimit: { requestsPerSecond: 0 } };
  const firstTask = invoke("resource-sync:start", config);
  await readyA;
  mock.active = second.name;
  const secondTask = invoke("resource-sync:start", config);
  await readyB;
  mock.active = "A.db";
  await invoke("resource-sync:cancel");
  openA();
  openB();
  expect(await firstTask).toMatchObject({ ok: false, cancelled: true });
  expect(await secondTask).toMatchObject({ ok: true });
  expect(await invoke("resource-sync:get-snapshot", config)).toMatchObject({
    progress: { status: "cancelled" },
  });
  mock.active = second.name;
  expect(await invoke("resource-sync:get-snapshot", config)).toMatchObject({
    progress: { status: "completed" },
    statusFile: { files: { "b.png": { syncStatus: "synced" } } },
  });
  const secondFiles = await readdir(path.join(second.root, "resources"));
  expect(secondFiles).toEqual(["b.png"]);
  expect((await readdir(path.join(second.root, "sync-status"))).length).toBeGreaterThan(0);
});

it("未记住的待下载大文件会在本地快扫再次询问，记住后仅本库跳过", async () => {
  const location = mock.registry?.location(mock.active);
  if (!location) throw new Error("fixture library unavailable");
  const statusDirectory = path.join(mock.root, "sync-status", location.id);
  await mkdir(statusDirectory, { recursive: true });
  await writeFile(
    path.join(statusDirectory, pluginSyncStatusFile(options.pluginId, options.config)),
    JSON.stringify({
      provider: "plugin",
      config: {},
      lastSyncTime: null,
      files: {
        "deferred.mp4": {
          syncStatus: "pending",
          syncDirection: "download",
          fileSize: 86 * 1024 * 1024,
          retryCount: 0,
        },
      },
    })
  );
  const scan = () =>
    invoke("resource-sync:scan-local-large", { ...options, largeFileThresholdMB: 50 });
  const pending = { name: "deferred.mp4", direction: "download", size: 86 * 1024 * 1024 };
  expect(await scan()).toMatchObject({ largePending: [pending] });
  await invoke("resource-sync:skip-downloads-add", [
    { fileName: pending.name, fileSize: pending.size },
  ]);
  expect(await scan()).toMatchObject({ largePending: [] });
  await invoke("resource-sync:skip-downloads-remove", [pending.name]);
  expect(await scan()).toMatchObject({ largePending: [pending] });
  expect(
    await invoke("resource-sync:scan-local-large", { ...options, largeFileThresholdMB: 200 })
  ).toMatchObject({ largePending: [] });
  expect(mock.begin).not.toHaveBeenCalled();
  expect(mock.call).not.toHaveBeenCalled();
});

it("重复刷新与规划复现已同步本地文件和远端清单缓存，只探测新增文件", async () => {
  await writeFile(path.join(mock.root, "resources/synced.png"), new Uint8Array([1, 2]));
  reference("synced.png");
  reference("remote-only.pdf");
  const remote = new Map<string, Uint8Array>();
  const store = {
    uploadFile: async (name: string, bytes: Uint8Array) => {
      remote.set(name, bytes.slice());
      return true;
    },
    downloadFile: async (name: string) => {
      const bytes = remote.get(name);
      if (!bytes) throw new Error("缺少对象");
      return bytes;
    },
  };
  await uploadChunkedFile(
    store,
    await resourceManifestObject("synced.png", chunkDigest),
    "synced.png",
    { size: 2, read: async () => new Uint8Array([1, 2]) },
    chunkDigest
  );
  await uploadChunkedFile(
    store,
    await resourceManifestObject("remote-only.pdf", chunkDigest),
    "remote-only.pdf",
    { size: 3, read: async () => new Uint8Array([3, 4, 5]) },
    chunkDigest
  );
  mock.call.mockImplementation(async (_owner, _session, method, args: unknown[]) => {
    if (method === "fileExists") return remote.has(args[0] as string);
    if (method === "downloadFile") return store.downloadFile(args[0] as string);
    if (method === "uploadFile") return store.uploadFile(args[0] as string, args[1] as Uint8Array);
  });

  // 首轮刷新：synced.png 在本机，只需 fileExists，不需要 downloadFile 清单；remote-only.pdf 拉取一次清单并写入缓存
  await invoke("resource-sync:refresh", options);
  const firstCalls = mock.call.mock.calls.map(call => [call[2], (call[3] as unknown[])[0]]);
  expect(
    firstCalls.filter(([method, obj]) => method === "downloadFile" && String(obj).endsWith(".json"))
  ).toHaveLength(1);

  // 次轮规划：已同步本地文件与已缓存远端清单均命中缓存，零远端请求
  mock.call.mockClear();
  const plan = await invoke("resource-sync:plan", options);
  expect(plan).toMatchObject({ normalDownloadCount: 1, normalUploadCount: 0 });
  expect(mock.call).not.toHaveBeenCalled();

  // 新增一个尚未上传到云端的引用：未命中不写负缓存，后续云端出现后可立即发现
  reference("later.webp");
  await invoke("resource-sync:refresh", options);
  expect(mock.call.mock.calls.filter(call => call[2] === "fileExists")).toHaveLength(1);

  await uploadChunkedFile(
    store,
    await resourceManifestObject("later.webp", chunkDigest),
    "later.webp",
    { size: 4, read: async () => new Uint8Array([6, 7, 8, 9]) },
    chunkDigest
  );
  mock.call.mockClear();
  const nextPlan = await invoke("resource-sync:plan", options);
  expect(nextPlan).toMatchObject({ normalDownloadCount: 2 });
  expect(mock.call.mock.calls.filter(call => call[2] === "fileExists")).toHaveLength(1);
  expect(mock.call.mock.calls.filter(call => call[2] === "downloadFile")).toHaveLength(1);
});
