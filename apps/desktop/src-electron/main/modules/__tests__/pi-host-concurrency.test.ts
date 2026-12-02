import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { AgentControlContext } from "@tau/plugins/agent";
import { libraryRegistry } from "../../services/library-storage/host";
const mocks = vi.hoisted(() => ({
  assemble: vi.fn(),
  client: undefined as unknown,
  root: `${process.env.TEMP ?? process.cwd()}/tau-pi-host-test-${Date.now()}`,
}));
vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  webContents: { getAllWebContents: () => [mocks.client].filter(Boolean) },
}));
vi.mock("../database", () => ({ default: { onDatabaseConnected: vi.fn() } }));
vi.mock("../../services/library-storage/host", async () => {
  const { LibraryRegistry } = await import("../../services/library-storage/registry");
  const { LibraryExecutionContext } = await import("../../services/library-storage/context");
  const { LibraryRemoteMap } = await import("../../services/library-storage/remote-map");
  const registry = new LibraryRegistry({
    profileDirectory: () => join(mocks.root, "profile"),
    appDirectory: () => mocks.root,
  });
  return {
    libraryRegistry: registry,
    libraryExecution: new LibraryExecutionContext(registry),
    libraryRemoteMap: new LibraryRemoteMap(),
  };
});
vi.mock("../user-setting", () => ({
  default: {
    getSettingSnapshot: async () => ({ database: { active: "review" } }),
    onSettingChanged: vi.fn(),
  },
}));
vi.mock("../../utils/PathUtil", () => ({ default: { getAppDir: () => mocks.root } }));
vi.mock("../../services/agent-host-services", () => ({
  createApplicationAgentServices: () => ({}),
}));
vi.mock("../agent-runtime/session", () => ({
  RemotePiSession: {
    create: async (options: { onAllocated(value: unknown): void; onExit?(): void }) => {
      const allocated = await mocks.assemble(options);
      const dispose = allocated.dispose;
      allocated.dispose = vi.fn(async () => {
        await dispose();
        allocated.hasExited = true;
        options.onExit?.();
      });
      options.onAllocated(allocated);
      return allocated;
    },
  },
}));
import Host from "../pi-session-host";
import { must } from "../../test-support";
const client = { isDestroyed: () => false, send: vi.fn(), once: vi.fn(), removeListener: vi.fn() };
mocks.client = client;
const request = (sessionId: string) => ({
  sessionId,
  scope: "main-chat:chat",
  cwd: mocks.root,
  modelRef: { providerId: "p", modelId: "m" },
  sessionFile: "chat.jsonl",
  piSessionId: "chat",
});
const session = () => ({
  sessionFile: join(mocks.root, "sessions/review/chat.jsonl"),
  sessionId: "chat",
  agent: {},
  sessionManager: {
    getCwd: () => mocks.root,
    getLeafId: () => null,
    getBranch: () => [],
    getEntries: () => [],
  },
  state: {},
  isStreaming: false,
  isIdle: true,
  hasExited: false,
  isCompacting: false,
  subscribe: () => () => {},
  abort: vi.fn(async () => {}),
  dispose: vi.fn(),
  prompt: vi.fn(async (_text: string, _options: { images?: unknown[] }) => {}),
  clearQueue: () => ({ steering: [], followUp: [] }),
});
beforeEach(async () => {
  mkdirSync(join(mocks.root, "sessions/review"), { recursive: true });
  writeFileSync(join(mocks.root, "review.db"), "isolated library fixture");
  await libraryRegistry.registerLegacy(["review.db"]);
});
afterAll(() => {
  rmSync(mocks.root, { recursive: true, force: true });
});
afterEach(async () => {
  await Host.dispose("first");
  await Host.dispose("second");
  mocks.assemble.mockReset();
  vi.unstubAllGlobals();
});
it("装配挂起期间第二个同文件创建被拒绝", async () => {
  let release!: (value: unknown) => void;
  mocks.assemble.mockImplementation(() => new Promise(resolve => (release = resolve)));
  const first = Host.create(client, request("first"));
  await vi.waitFor(() => expect(mocks.assemble).toHaveBeenCalledOnce());
  expect((await Host.create(client, request("second"))).ok).toBe(false);
  release(session());
  expect((await first).ok).toBe(true);
});
it("发送时读取原图，文件移走后整轮返回错误", async () => {
  const hosted = session();
  mocks.assemble.mockResolvedValue(hosted);
  const created = await Host.create(client, request("first"));
  expect(created.ok, created.error).toBe(true);
  const path = join(mocks.root, "设计稿 #1.webp");
  const bytes = Buffer.from([0, 255, 65]);
  writeFileSync(path, bytes);
  const result = await Host.prompt("first", "看图", [{ path }]);
  expect(result.ok).toBe(true);
  expect(
    hosted.prompt.mock.calls.map(([text, options]) => ({ text, images: options.images }))
  ).toEqual([{ text: "看图", images: [{ type: "image", mimeType: "image/webp", data: "AP9B" }] }]);
  unlinkSync(path);
  const missing = await Host.prompt("first", "再看图", [{ path }]);
  expect(missing).toMatchObject({
    ok: false,
    error: expect.stringContaining("设计稿 #1.webp"),
  });
  expect(hosted.prompt).toHaveBeenCalledTimes(1);
});
it("原生交互通知携带完整待处理层数，嵌套结束不清掉外层", async () => {
  mocks.assemble.mockResolvedValue(session());
  const created = await Host.create(client, request("first"));
  expect(created.ok, created.error).toBe(true);
  const options = must(mocks.assemble.mock.calls.at(-1), "runtime allocation")[0] as {
    onUiPrompt(phase: "prompt-start" | "prompt-end", event: { kind: string }): void;
  };
  client.send.mockClear();
  options.onUiPrompt("prompt-start", { kind: "select" });
  options.onUiPrompt("prompt-start", { kind: "custom" });
  options.onUiPrompt("prompt-end", { kind: "custom" });
  options.onUiPrompt("prompt-end", { kind: "select" });
  expect(
    client.send.mock.calls
      .filter(([channel]) => channel === "pi-session-ui")
      .map(([, payload]) => ({
        sessionId: payload.sessionId,
        phase: payload.phase,
        pendingCount: payload.pendingCount,
      }))
  ).toEqual([
    { sessionId: "first", phase: "prompt-start", pendingCount: 1 },
    { sessionId: "first", phase: "prompt-start", pendingCount: 2 },
    { sessionId: "first", phase: "prompt-end", pendingCount: 1 },
    { sessionId: "first", phase: "prompt-end", pendingCount: 0 },
  ]);
});
it("图片下载期间释放会话，会取消准备且不再提交 prompt", async () => {
  const hosted = session();
  mocks.assemble.mockResolvedValue(hosted);
  await Host.create(client, request("first"));
  const fetcher = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        must(init.signal, "init.signal").addEventListener(
          "abort",
          () => reject(new Error("已中止")),
          { once: true }
        );
      })
  );
  vi.stubGlobal("fetch", fetcher);
  const prompt = Host.prompt("first", "看图", [{ path: "https://example.invalid/a.png" }]);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  await Host.dispose("first");
  expect((await prompt).ok).toBe(false);
  expect(hosted.prompt).not.toHaveBeenCalled();
  expect(hosted.dispose).toHaveBeenCalledOnce();
});
it("同一时刻多个 prompt 竞争应接受一个，不能全部因互相占位而失败", async () => {
  const hosted = session();
  mocks.assemble.mockResolvedValue(hosted);
  const created = await Host.create(client, request("first"));
  expect(created.ok, created.error).toBe(true);
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, index) => Host.prompt("first", `消息 ${index}`))
  );
  expect(results.filter(result => result.ok)).toHaveLength(1);
  expect(hosted.prompt).toHaveBeenCalledOnce();
});

async function independentLibrary(name: string) {
  const root = join(mocks.root, "libraries", name);
  mkdirSync(join(root, "sessions", name), { recursive: true });
  mkdirSync(join(root, "resources"));
  writeFileSync(join(root, name + ".db"), "isolated library fixture");
  writeFileSync(
    join(root, "library.json"),
    JSON.stringify({ format: "tau-library", version: 1, id: randomUUID(), name: name + ".db" })
  );
  return libraryRegistry.registerDirectory(root);
}
it("原生会话换库后按实际会话解析附件，不再读取先前库的同名文件", async () => {
  const other = await independentLibrary("images");
  mkdirSync(join(mocks.root, "resources"), { recursive: true });
  writeFileSync(join(mocks.root, "resources", "same.png"), Buffer.from([1]));
  writeFileSync(join(other.root, "resources", "same.png"), Buffer.from([2]));
  const hosted = session();
  mocks.assemble.mockResolvedValue(hosted);
  expect((await Host.create(client, request("first"))).ok).toBe(true);
  hosted.sessionFile = join(other.root, "sessions", "images", "chat.jsonl");
  const options = must(mocks.assemble.mock.calls.at(-1), "runtime allocation")[0] as {
    onCheckpoint(
      view: ReturnType<typeof session>,
      context: AgentControlContext,
      phase: "transitioning"
    ): void;
  };
  options.onCheckpoint(
    hosted,
    {
      runtimeId: "runtime",
      generation: "generation",
      workspaceId: "images",
      sessionId: "chat",
      epoch: "epoch",
      revision: "revision",
    },
    "transitioning"
  );
  expect((await Host.prompt("first", "看图", [{ path: "~/.editor/resources/same.png" }])).ok).toBe(
    true
  );
  expect(hosted.prompt.mock.calls.at(-1)?.[1].images).toEqual([
    { type: "image", mimeType: "image/png", data: "Ag==" },
  ]);
});
it("重启维护清理空闲容器并拒绝新建，交接取消后仍能再次创建会话", async () => {
  const hosted = session();
  mocks.assemble.mockImplementation(async () => hosted);
  expect((await Host.create(client, request("first"))).ok).toBe(true);
  const resume = await Host.acquireRestart();
  expect(hosted.hasExited).toBe(true);
  expect((await Host.create(client, request("second"))).ok).toBe(false);
  resume();
  resume();
  mocks.assemble.mockResolvedValue(session());
  expect((await Host.create(client, request("second"))).ok).toBe(true);
});
it("仍有内存会话任务时拒绝迁移准备，任务继续且不会进入永久退出状态", async () => {
  const hosted = { ...session(), sessionFile: undefined };
  hosted.isIdle = false;
  mocks.assemble.mockResolvedValue(hosted);
  expect(
    (await Host.create(client, { ...request("first"), persist: false, databaseName: "review" })).ok
  ).toBe(true);
  await expect(Host.acquireRestart()).rejects.toThrow("Agent");
  expect(hosted.dispose).not.toHaveBeenCalled();
  hosted.isIdle = true;
  expect((await Host.prompt("first", "继续")).ok).toBe(true);
});

it("旧位置的原生回调不能借重新定位接管新目录", async () => {
  const location = await independentLibrary("stale");
  const hosted = session();
  hosted.sessionFile = join(location.root, "sessions", "stale", "chat.jsonl");
  mocks.assemble.mockResolvedValue(hosted);
  const created = await Host.create(client, { ...request("first"), databaseName: "stale" });
  expect(created.ok, created.error).toBe(true);
  const options = must(mocks.assemble.mock.calls.at(-1), "runtime allocation")[0] as {
    onCheckpoint(
      view: ReturnType<typeof session>,
      context: AgentControlContext,
      phase: "transitioning"
    ): void;
  };
  const context: AgentControlContext = {
    runtimeId: "runtime",
    generation: "generation",
    workspaceId: "stale",
    sessionId: "chat",
    epoch: "epoch",
    revision: "revision",
  };
  options.onCheckpoint(hosted, context, "transitioning");
  const moved = join(mocks.root, "libraries", "stale-moved");
  renameSync(location.root, moved);
  await libraryRegistry.commitMove(location.name, location.locationId, moved, randomUUID(), true);
  expect(() => options.onCheckpoint(hosted, context, "transitioning")).toThrowError(
    expect.objectContaining({ code: "stale-location" })
  );
  hosted.sessionFile = join(moved, "sessions", "stale", "chat.jsonl");
  expect(() => options.onCheckpoint(hosted, context, "transitioning")).toThrowError(
    expect.objectContaining({ code: "stale-location" })
  );
  expect((await Host.prompt("first", "继续")).ok).toBe(false);
  expect(hosted.prompt).not.toHaveBeenCalled();
});
it("维护清理失败保留未确认容器，关闭重试成功后仍能创建会话", async () => {
  const hosted = session();
  hosted.dispose = vi
    .fn()
    .mockRejectedValueOnce(new Error("native-close-failed"))
    .mockResolvedValue(undefined);
  mocks.assemble.mockResolvedValue(hosted);
  expect((await Host.create(client, request("first"))).ok).toBe(true);
  await expect(Host.acquireRestart()).rejects.toThrow(AggregateError);
  expect(hosted.hasExited).toBe(false);
  await Host.dispose("first");
  mocks.assemble.mockResolvedValue(session());
  expect((await Host.create(client, request("second"))).ok).toBe(true);
});

it("应用退出等待已分配的启动容器确认关闭，并拒绝新的会话", async () => {
  const hosted = session();
  const close = Promise.withResolvers<void>();
  hosted.dispose.mockImplementation(() => close.promise);
  const creation = Promise.withResolvers<ReturnType<typeof session>>();
  mocks.assemble.mockImplementation(() => creation.promise);
  const opening = Host.create(client, request("first"));
  await vi.waitFor(() => expect(mocks.assemble).toHaveBeenCalledOnce());
  let stopped = false;
  const shutdown = Host.shutdown().then(() => {
    stopped = true;
  });
  expect((await Host.create(client, request("second"))).ok).toBe(false);
  creation.resolve(hosted);
  await vi.waitFor(() => expect(hosted.dispose).toHaveBeenCalled());
  expect(stopped).toBe(false);
  close.resolve();
  await shutdown;
  expect((await opening).ok).toBe(false);
  expect(hosted.hasExited).toBe(true);
});
