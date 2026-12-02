// @vitest-environment node
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
interface TestWindow extends EventEmitter {
  id: number;
  isDestroyed(): boolean;
  destroy(): void;
  webContents: { isDestroyed(): boolean; send(): void };
}

const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: { sender: unknown }, error?: string) => unknown>(),
  windows: [] as TestWindow[],
  paused: false,
  acknowledge: true,
  saveError: undefined as string | undefined,
  exit: vi.fn(),
  relaunch: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { on: vi.fn(), once: vi.fn(), exit: state.exit, relaunch: state.relaunch },
  ipcMain: {
    handle: (channel: string, handler: (event: { sender: unknown }, error?: string) => unknown) =>
      state.handlers.set(channel, handler),
  },
  BrowserWindow: {
    getAllWindows: () => state.windows,
    fromWebContents: (sender: unknown) =>
      state.windows.find(window => window.webContents === sender),
  },
  globalShortcut: { unregisterAll: vi.fn() },
}));
vi.mock("electron-log", () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../modules/content-runtime/composition", () => ({ shutdownLocalContent: vi.fn() }));
vi.mock("../modules/collaboration", () => ({ default: { shutdown: vi.fn() } }));
vi.mock("../modules/pi-session-host", () => ({ default: { shutdown: vi.fn() } }));
vi.mock("../modules/mcp", () => ({ default: { disconnectAll: vi.fn() } }));
vi.mock("../modules/plugin-backend", () => ({
  arePluginBackendsPaused: () => state.paused,
  setPluginBackendsPaused: async (paused: boolean) => {
    state.paused = paused;
  },
  pluginBackends: { forceDispose: vi.fn(), beginDrain: vi.fn(), dispose: vi.fn() },
}));
vi.mock("../windows/create-window", () => ({ isContentRuntimeWindow: () => false }));
vi.mock("../windows/plugin-window-ipc", () => ({ disposePluginWindows: vi.fn() }));
vi.mock("../services/content-execution", () => ({ contentExecutor: { dispose: vi.fn() } }));
vi.mock("../modules/logger", () => ({ markSessionEnded: vi.fn() }));
vi.mock("../modules/topic-insights-candidate-client", () => ({
  insightCandidateScheduler: { pause: async () => () => undefined },
}));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  state.handlers.clear();
  state.paused = false;
  state.acknowledge = true;
  state.saveError = undefined;
  state.exit.mockReset();
  state.relaunch.mockReset();
  const window = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    destroy: vi.fn(),
    webContents: {
      isDestroyed: () => false,
      send: () => {
        if (state.acknowledge)
          state.handlers.get("app:quitting-ready")?.(
            { sender: window.webContents },
            state.saveError
          );
      },
    },
  });
  state.windows = [window];
});
afterEach(() => vi.useRealTimers());

async function setup() {
  const controller = await import("../app-quit-controller");
  const { registerDurableDocuments } = await import("../modules/durable-document-lifecycle");
  const committed = vi.fn(),
    rolledBack = vi.fn();
  registerDurableDocuments({
    has: () => true,
    prepare: async () => ({ commit: committed, rollback: rolledBack }),
  });
  controller.setupQuitController({ getTrayManager: () => undefined });
  return { ...controller, committed, rolledBack };
}

it("所有窗口严格保存且后台静默后才武装并重启，不走普通退出超时放行", async () => {
  const { requestAppMaintenanceRestart, committed, rolledBack } = await setup();
  const phases: string[] = [];
  await requestAppMaintenanceRestart(
    async () => {
      phases.push("armed");
    },
    async () => {
      phases.push("quiescent");
      return () => undefined;
    }
  );
  expect(phases).toEqual(["quiescent", "armed"]);
  expect(committed).toHaveBeenCalledOnce();
  expect(rolledBack).not.toHaveBeenCalled();
  expect(state.relaunch).toHaveBeenCalledOnce();
  expect(state.exit).toHaveBeenCalledWith(0);
});

it("窗口保存失败不武装，恢复已冻结文档且允许下一次完整重试", async () => {
  const { requestAppMaintenanceRestart, committed, rolledBack } = await setup();
  state.saveError = "disk full while saving";
  const arm = vi.fn(async () => undefined);
  await expect(requestAppMaintenanceRestart(arm, async () => () => undefined)).rejects.toThrow(
    "disk full while saving"
  );
  expect(arm).not.toHaveBeenCalled();
  expect(committed).not.toHaveBeenCalled();
  expect(rolledBack).toHaveBeenCalledOnce();
  expect(state.exit).not.toHaveBeenCalled();
  state.saveError = undefined;
  await requestAppMaintenanceRestart(arm, async () => () => undefined);
  expect(arm).toHaveBeenCalledOnce();
});

it("窗口无回执时超时取消迁移，不因正常退出的超时语义而武装", async () => {
  const { requestAppMaintenanceRestart, rolledBack } = await setup();
  state.acknowledge = false;
  const arm = vi.fn(async () => undefined);
  const task = requestAppMaintenanceRestart(arm, async () => () => undefined);
  const rejected = expect(task).rejects.toThrow(/保存确认超时/);
  await vi.advanceTimersByTimeAsync(8000);
  await rejected;
  expect(arm).not.toHaveBeenCalled();
  expect(state.exit).not.toHaveBeenCalled();
  expect(rolledBack).toHaveBeenCalledOnce();
});

it("交接写盘失败时释放静默租约、恢复插件和文档，原应用继续使用", async () => {
  const { requestAppMaintenanceRestart, rolledBack } = await setup();
  const resume = vi.fn();
  await expect(
    requestAppMaintenanceRestart(
      async () => {
        throw new Error("handoff full");
      },
      async () => resume
    )
  ).rejects.toThrow("handoff full");
  expect(resume).toHaveBeenCalledOnce();
  expect(state.paused).toBe(false);
  expect(rolledBack).toHaveBeenCalledOnce();
  expect(state.exit).not.toHaveBeenCalled();
});
