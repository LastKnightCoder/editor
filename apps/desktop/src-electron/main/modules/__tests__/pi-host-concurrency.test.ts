import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
beforeEach(() => {
  mkdirSync(join(mocks.root, "sessions/review"), { recursive: true });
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
