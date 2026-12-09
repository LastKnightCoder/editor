// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  directory: "",
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  send: vi.fn(),
  fetch: vi.fn(),
  writeStarted: 0,
  blocked: null as Promise<void> | null,
  release: null as (() => void) | null,
  failRename: false,
}));

vi.mock("node:fs/promises", async () => {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  return {
    ...actual,
    default: {
      ...actual,
      rename: async (...args: Parameters<typeof actual.rename>) => {
        if (state.failRename) throw new Error("disk unavailable");
        return actual.rename(...args);
      },
      open: async (...args: Parameters<typeof actual.open>) => {
        const handle = await actual.open(...args);
        return {
          writeFile: async (data: string) => {
            state.writeStarted++;
            await state.blocked;
            return handle.writeFile(data);
          },
          sync: () => handle.sync(),
          close: () => handle.close(),
        };
      },
    },
  };
});
vi.mock("electron", () => ({
  app: { getPath: () => state.directory },
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => unknown) =>
      state.handlers.set(name, handler),
  },
  BrowserWindow: { fromWebContents: () => null },
  net: { fetch: state.fetch },
}));
vi.mock("../../windows", () => ({
  getMainWindows: () => [],
  findFeedbackWindow: () => ({ isDestroyed: () => false, webContents: { send: state.send } }),
  showFeedbackWindow: () => ({ webContents: { isLoading: () => false, send: state.send } }),
}));
vi.mock("../../services/plugin-center", () => ({ API_ORIGIN: "https://feedback.example" }));
vi.mock("../../services/plugin-center-visitor", () => ({ visitorHeaders: async () => ({}) }));
vi.mock("../logger", () => ({
  setupLogger: () => ({ logDir: state.directory, sessionLogPath: "unused" }),
}));
vi.mock("../perf-monitor", () => ({
  buildSnapshot: vi.fn(),
  captureVideoFeedback: vi.fn(async () => undefined),
}));
vi.mock("../notification-locale", () => ({ notificationT: (key: string) => key }));

const entry = (id: string) => ({
  id,
  kind: "bug",
  message: "原始反馈",
  imageCount: 0,
  status: "received",
  replies: [],
  createdAt: "2026-11-20T00:00:00.000Z",
  publicUpdatedAt: "2026-11-20T00:05:00.000Z",
});
const invoke = async (channel: string, ...args: unknown[]) => {
  const handler = state.handlers.get(channel);
  if (!handler) throw new Error(`handler missing: ${channel}`);
  return handler({}, ...args);
};

beforeEach(async () => {
  vi.resetModules();
  state.handlers.clear();
  state.send.mockClear();
  state.fetch.mockReset();
  state.writeStarted = 0;
  state.blocked = null;
  state.failRename = false;
  state.directory = await mkdtemp(path.join(os.tmpdir(), "feedback-inbox-"));
  await writeFile(
    path.join(state.directory, "feedback-inbox.json"),
    JSON.stringify({
      since: "2026-11-20T00:00:00.000Z",
      items: [entry("a"), entry("b")],
      seen: { a: "2026-11-20T00:00:00.000Z", b: "2026-11-20T00:00:00.000Z" },
    })
  );
  vi.useFakeTimers();
  await (await import("../app-feedback")).default.init();
  vi.clearAllTimers();
  vi.useRealTimers();
});
afterEach(async () => {
  state.release?.();
  state.release = null;
  vi.useRealTimers();
  await rm(state.directory, { recursive: true, force: true });
});

it("标已读等待前一次原子保存完成，两条变更都保留且没有半写文件", async () => {
  state.blocked = new Promise(resolve => {
    state.release = resolve;
  });
  const first = invoke("app-feedback:mark-seen", "a");
  await vi.waitFor(() => expect(state.writeStarted).toBe(1));
  const second = invoke("app-feedback:mark-seen", "b");
  await Promise.resolve();
  expect(state.writeStarted).toBe(1);
  const old = JSON.parse(await readFile(path.join(state.directory, "feedback-inbox.json"), "utf8"));
  expect(old.seen.a).toBe("2026-11-20T00:00:00.000Z");
  const release = state.release;
  if (!release) throw new Error("保存屏障尚未创建");
  release();
  await Promise.all([first, second]);
  const saved = JSON.parse(
    await readFile(path.join(state.directory, "feedback-inbox.json"), "utf8")
  );
  expect(saved.seen).toEqual({ a: entry("a").publicUpdatedAt, b: entry("b").publicUpdatedAt });
});

it("文档加载结束但监听器未挂载时，通知的对话请求仍留待取走", async () => {
  await invoke("app-feedback:open", { feedbackId: "a" });
  expect(await invoke("app-feedback:take-thread")).toBe("a");
  expect(await invoke("app-feedback:take-thread")).toBeNull();
});

it("回复已成功时保存失败不改报发送失败，原缓存仍是完整文件", async () => {
  state.failRename = true;
  state.fetch.mockResolvedValue(Response.json({ data: entry("a") }));
  const result = await invoke("app-feedback:reply", {
    feedbackId: "a",
    body: "补充",
    clientRequestId: "request-identifier",
    images: [],
    logs: { app: false, perf: false },
  });
  expect(result).toMatchObject({ ok: true, item: { id: "a" } });
  const saved = JSON.parse(
    await readFile(path.join(state.directory, "feedback-inbox.json"), "utf8")
  );
  expect(saved.seen.a).toBe("2026-11-20T00:00:00.000Z");
});
