import type { DesktopPluginPackage as DevelopmentPluginPackage } from "../../../../shared/plugin-package";
import { act, StrictMode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initThemeRuntime } from "@tau/themes/react";
import { DesktopPluginProvider } from "@/app/plugins/PluginProvider";
import { useDesktopPlugins } from "@/app/plugins/context";
import type { DesktopPluginRuntime } from "@/app/plugins/runtime";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PluginsView } from "../views/PluginsView";
import { resolveAgentExtensions } from "@/services/agent-extensions";
import type { PreparedAgentExtension } from "@tau/plugins/agent";

vi.mock("@/stores/useSettingStore", async () => {
  const { create } = await import("zustand");
  return { default: create(() => ({ setting: { database: { active: "A" } } })) };
});
vi.mock("@/page/PageProvider", () => {
  const navigator = { push: vi.fn() };
  return { usePage: () => ({ navigator }), usePageParams: () => ({ tab: "installed" }) };
});
vi.mock("@/commands/fetch", () => ({ desktopFetch: vi.fn() }));
vi.mock("@/commands/plugin-local", () => ({
  getPluginWorkspace: vi.fn(async (name: string) => name),
  loadLocalPlugin: loadTestPackage,
  scanLocalPlugins: vi.fn(async () => ({ directory: "/test/.editor/plugins", entries: [] })),
  openPluginDirectory: vi.fn(),
  uninstallLocalPlugin: vi.fn(),
  setLocalPluginEnabled: vi.fn(async () => undefined),
  fetchPluginCatalog: vi.fn(async () => ({ items: [] })),
}));
vi.mock("@/electron", () => ({
  isElectron: true,
  platform: "darwin",
  invoke: vi.fn(async (channel: string, moduleName?: string) =>
    channel === "module-init:init-module" && moduleName === "plugin-local"
      ? { success: true }
      : undefined
  ),
  on: vi.fn(),
  off: vi.fn(),
}));
vi.mock("@/tools/pluginMCP", () => ({ registerPluginMCP: vi.fn() }));
vi.mock("@/commands/extra", () => ({ openExternal: vi.fn() }));
import useSettingStore from "@/stores/useSettingStore";
import {
  getPluginWorkspace,
  scanLocalPlugins,
  openPluginDirectory,
  setLocalPluginEnabled,
} from "@/commands/plugin-local";

const installedPackages = new Map<string, DevelopmentPluginPackage>();
function packageMetadata(artifact: DevelopmentPluginPackage) {
  installedPackages.set(artifact.manifest.id, artifact);
  return artifact.manifest;
}
async function loadTestPackage(id: string) {
  const artifact = installedPackages.get(id);
  if (!artifact) throw new Error("测试插件不存在");
  return artifact;
}

let runtime: DesktopPluginRuntime | null;
let root: Root;
let container: HTMLDivElement;
let stopTheme: () => void;
function Capture() {
  const value = useDesktopPlugins();
  useEffect(() => {
    runtime = value;
  }, [value]);
  return <PluginsView />;
}
function getRuntime() {
  if (!runtime) throw new Error("插件宿主未就绪");
  return runtime;
}
async function setEnabled(enabled: boolean, name = "主题切换") {
  const label = `${enabled ? "启用" : "停用"} ${name}`;
  const button = container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
  if (!button) throw new Error(`找不到开关：${label}`);
  await act(async () => {
    button.click();
    await vi.dynamicImportSettled();
  });
}
async function menu(text: string) {
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="更多插件操作"]');
  if (!trigger) throw new Error("找不到更多操作");
  await act(async () => trigger.click());
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    element => element.textContent === text
  );
  if (!item) throw new Error(`找不到菜单项：${text}`);
  await act(async () => item.click());
}
async function mount() {
  root = createRoot(container);
  await act(async () =>
    root.render(
      <StrictMode>
        <QueryClientProvider client={new QueryClient()}>
          <DesktopPluginProvider>
            <Capture />
          </DesktopPluginProvider>
        </QueryClientProvider>
      </StrictMode>
    )
  );
}
async function remount() {
  await act(async () => root.unmount());
  runtime = null;
  await mount();
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}
beforeEach(async () => {
  installedPackages.clear();
  vi.stubEnv("DEV", false);
  vi.stubGlobal("electron", { invoke: vi.fn(async () => undefined) });
  vi.mocked(setLocalPluginEnabled).mockImplementation(async (id, enabled) => {
    const snapshot = await scanLocalPlugins();
    const entry = snapshot.entries.find(item => item.id === id);
    if (entry) entry.enabled = enabled;
  });
  vi.mocked(scanLocalPlugins).mockResolvedValue({
    directory: "/test/.editor/plugins",
    entries: [],
  });
  localStorage.clear();
  runtime = null;
  useSettingStore.setState(state => ({
    setting: { ...state.setting, database: { ...state.setting.database, active: "A" } },
  }));
  stopTheme = initThemeRuntime();
  container = document.createElement("div");
  document.body.append(container);
  await mount();
});
afterEach(async () => {
  await act(async () => root.unmount());
  stopTheme();
  container.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each([false, true])("DEV=%s时不自动装配任何插件，正式入口只从中心安装", async dev => {
  vi.stubEnv("DEV", dev);
  await remount();
  expect(getRuntime().host.listPlugins()).toEqual([]);
  expect(getRuntime().host.listCommands()).toEqual([]);
  expect(scanLocalPlugins).toHaveBeenCalled();
  expect(getPluginWorkspace).toHaveBeenCalledWith("A");
  await menu("打开插件目录");
  expect(openPluginDirectory).toHaveBeenCalled();
});

it("子组件冷启动的扩展请求等待工作区与插件扫描，不会漏掉已启用提供方", async () => {
  await act(async () => root.unmount());
  runtime = null;
  const workspace = Promise.withResolvers<string>();
  const scanning = Promise.withResolvers<void>();
  const scanned = Promise.withResolvers<Awaited<ReturnType<typeof scanLocalPlugins>>>();
  const snapshots: PreparedAgentExtension[][] = [];
  const failures: unknown[] = [];
  vi.mocked(getPluginWorkspace).mockImplementation(() => workspace.promise);
  vi.mocked(scanLocalPlugins).mockImplementation(() => {
    scanning.resolve();
    return scanned.promise;
  });
  function EarlySession() {
    useEffect(() => {
      const controller = new AbortController();
      void resolveAgentExtensions("A", controller.signal).then(
        value => snapshots.push(value),
        error => {
          if (!controller.signal.aborted) failures.push(error);
        }
      );
      return () => controller.abort();
    }, []);
    return <Capture />;
  }
  root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <StrictMode>
          <QueryClientProvider client={new QueryClient()}>
            <DesktopPluginProvider>
              <EarlySession />
            </DesktopPluginProvider>
          </QueryClientProvider>
        </StrictMode>
      )
    );
    expect(snapshots).toEqual([]);
    await act(async () => {
      workspace.resolve("A");
    });
    await scanning.promise;
    await vi.waitFor(() => expect(runtime).not.toBeNull());
    const snapshot: PreparedAgentExtension = {
      providerId: "pi",
      extensionId: "cold-start",
      revision: "prepared",
      configurationRevision: "default",
      source: null,
      runtimeModule: {
        pluginId: "test.cold-agent",
        entry: "agent/runtime.mjs",
        revision: "prepared",
      },
      contracts: [],
      resources: [],
    };
    const host = getRuntime().host;
    host.registerTrusted({
      apiVersion: 1,
      id: "test.cold-agent",
      name: "Cold agent",
      version: "1.0.0",
      create: () => ({
        activate(context) {
          context.agentExtensions.register({
            id: "pi",
            list: async () => [snapshot],
            prepare: async () => snapshot,
          });
        },
      }),
    });
    await act(async () => {
      await host.enable("test.cold-agent");
    });
    expect(snapshots).toEqual([]);
    await act(async () => {
      scanned.resolve({ directory: "/test/plugins", entries: [] });
    });
    await vi.waitFor(() => expect(snapshots.flat()).toContainEqual(snapshot));
    expect(failures).toEqual([]);
  } finally {
    workspace.resolve("A");
    scanned.resolve({ directory: "/test/plugins", entries: [] });
    vi.mocked(getPluginWorkspace).mockResolvedValue("A");
    vi.mocked(scanLocalPlugins).mockResolvedValue({ directory: "/test/plugins", entries: [] });
  }
});

it("正式 Provider 启动发现本地包，管理启用后重建恢复，刷新移除缺失目录", async () => {
  vi.mocked(scanLocalPlugins).mockResolvedValue({
    directory: "/test/.editor/plugins",
    entries: [
      {
        id: "test.local",
        enabled: false,
        directory: "/test/.editor/plugins/test.local",
        manifest: packageMetadata({
          manifest: {
            formatVersion: 3,
            apiVersion: 1,
            platform: "portable" as const,
            format: "cjs",
            id: "test.local",
            name: "本地插件",
            version: "1.0.0",
            main: "main.js",
            integrity: { "main.js": "a".repeat(64) },

            profile: "web-v1" as const,
            targets: { desktop: { minAppVersion: "0.0.0" } },
          },
          code: "module.exports.default=require('@tau/plugins').definePlugin({id:'test.local',name:'本地插件',version:'1.0.0',create:()=>({activate(ctx){ctx.commands.register({id:'run',title:'本地执行',run:()=>42});}})});",
        }),
      },
    ],
  });
  await remount();
  expect(getRuntime().host.getState("test.local")).toBe("disabled");
  expect(getRuntime().host.listCommands()).toEqual([]);
  await setEnabled(true, "本地插件");
  expect(await getRuntime().host.executeCommand("test.local:run")).toBe(42);
  await remount();
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(getRuntime().host.getState("test.local")).toBe("active");
  vi.mocked(scanLocalPlugins).mockResolvedValue({
    directory: "/test/.editor/plugins",
    entries: [],
  });
  await menu("重新扫描");
  expect(
    getRuntime()
      .host.listPlugins()
      .some(plugin => plugin.id === "test.local")
  ).toBe(false);
  expect(getRuntime().host.listCommands()).toEqual([]);
});
