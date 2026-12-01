import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CollaborationState } from "@tau/collaboration";

const mock = vi.hoisted(() => ({
  load: vi.fn<() => Promise<CollaborationState>>(),
  listeners: new Map<string, (_event: unknown, state: CollaborationState) => void>(),
}));
vi.mock("@/commands/collaboration", () => ({ getCollaborationState: mock.load }));
vi.mock("@/electron", () => ({
  invoke: async () => ({ success: true }),
  on: (channel: string, listener: (_event: unknown, state: CollaborationState) => void) => {
    mock.listeners.set(channel, listener);
  },
}));

const snapshot = (nickname: string): CollaborationState => ({
  serverUrl: "https://example.invalid",
  nickname,
  sessions: [],
  requests: [],
});
let store: typeof import("../useCollaborationStore").default;
let settings: typeof import("../useSettingStore").default;
let globalState: typeof import("../useGlobalStateStore").default;
let context: typeof import("@/services/command-context");
const originalBridge = window.electron;

beforeEach(async () => {
  vi.resetModules();
  const { create } = await import("zustand");
  vi.doMock("@/stores/useSettingStore", () => ({
    default: create(() => ({ inited: true, setting: { database: { active: "A.db" } } })),
  }));
  mock.load.mockReset().mockResolvedValue(snapshot("loaded"));
  mock.listeners.clear();
  Object.defineProperty(window, "electron", { configurable: true, value: {} });
  context = await import("@/services/command-context");
  settings = (await import("../useSettingStore")).default;
  globalState = (await import("../useGlobalStateStore")).default;
  store = (await import("../useCollaborationStore")).default;
});
afterEach(() => {
  Object.defineProperty(window, "electron", { configurable: true, value: originalBridge });
});

function ready(databaseName: string, connectionId: string) {
  settings.setState(state => ({
    setting: { ...state.setting, database: { ...state.setting.database, active: databaseName } },
  }));
  context.rememberDatabaseConnection({ databaseName, connectionId });
  globalState.setState(state => ({
    databaseStatus: { ...state.databaseStatus, [databaseName]: "ready" },
  }));
}

it("资料库连接就绪后才拉取协作状态，同一连接的界面变化不重复拉取", async () => {
  // 首次启动时曾在开库之前按秒轮询，持续记录「资料库窗口尚未连接」。
  expect(mock.load).not.toHaveBeenCalled();
  context.rememberDatabaseConnection({ databaseName: "A.db", connectionId: "A-1" });
  expect(mock.load).not.toHaveBeenCalled();
  ready("A.db", "A-1");
  await vi.waitFor(() => expect(store.getState().synced).toBe(true));
  globalState.setState({ sidebarOpen: false });
  expect(mock.load).toHaveBeenCalledOnce();
  expect(store.getState().nickname).toBe("loaded");
});

it("切库后丢弃旧请求，当前连接的新广播不被迟到快照覆盖", async () => {
  const pending = new Map<string, (value: CollaborationState) => void>();
  mock.load.mockImplementation(() => {
    const connection = context.currentCommandScope()?.connectionId;
    if (!connection) throw new Error("请求缺少资料库连接");
    return new Promise(resolve => pending.set(connection, resolve));
  });
  ready("A.db", "A-1");
  await vi.waitFor(() => expect(pending.has("A-1")).toBe(true));
  ready("B.db", "B-1");
  await vi.waitFor(() => expect(pending.has("B-1")).toBe(true));
  pending.get("A-1")?.(snapshot("old"));
  mock.listeners.get("collaboration:state")?.(undefined, snapshot("broadcast"));
  pending.get("B-1")?.(snapshot("stale"));
  await Promise.all(mock.load.mock.results.map(result => result.value));
  await Promise.resolve();
  await vi.waitFor(() => expect(store.getState().nickname).toBe("broadcast"));
  expect(store.getState().synced).toBe(true);
});

it("切回曾经打开的资料库时等待窗口重新绑定，不使用缓存的旧连接", async () => {
  ready("B.db", "B-1");
  await vi.waitFor(() => expect(store.getState().synced).toBe(true));
  ready("A.db", "A-1");
  await vi.waitFor(() => expect(store.getState().synced).toBe(true));
  mock.load.mockClear();
  settings.setState(state => ({
    setting: { ...state.setting, database: { ...state.setting.database, active: "B.db" } },
  }));
  expect(mock.load).not.toHaveBeenCalled();
  expect(store.getState().synced).toBe(false);
  ready("B.db", "B-2");
  await vi.waitFor(() => expect(store.getState().synced).toBe(true));
  expect(mock.load).toHaveBeenCalledOnce();
});

it("真实读取失败显示原因，收到新状态后清除旧错误", async () => {
  const error = new Error("协作服务暂不可用");
  mock.load.mockRejectedValueOnce(error);
  ready("A.db", "A-1");
  await vi.waitFor(() => expect(store.getState().error).toBe(error.message));
  expect(store.getState().synced).toBe(true);
  mock.listeners.get("collaboration:state")?.(undefined, snapshot("recovered"));
  expect(store.getState().error).toBeUndefined();
  expect(store.getState().nickname).toBe("recovered");
});
