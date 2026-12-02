import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { definePlugin } from "@tau/plugins";
import { createMemoryStorage, PluginHost } from "@tau/plugins/host";
import type { DesktopPluginPackage as DevelopmentPluginPackage } from "../../../../shared/plugin-package";
import { LocalPluginManager, localPluginStateKey } from "@/app/plugins/local-manager";
import type { LocalPluginScan } from "@/types/plugin-local";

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

const hosts: PluginHost[] = [];
const managers: LocalPluginManager[] = [];
const persisted = new Map<string, boolean>();
function artifact(id = "test.local", version = "1.0.0"): DevelopmentPluginPackage {
  return {
    manifest: {
      formatVersion: 3,
      apiVersion: 1,
      platform: "portable" as const,
      format: "cjs",
      id,
      name: id,
      version,
      main: "main.js",
      integrity: { "main.js": "a".repeat(64) },

      profile: "web-v1" as const,
      targets: { desktop: { minAppVersion: "0.0.0" } },
    },
    code: `module.exports.default=require('@tau/plugins').definePlugin({id:'${id}',name:'${id}',version:'${version}',create:()=>({activate(ctx){ctx.commands.register({id:'run',title:'执行',run:()=> '${version}'});}})});`,
  };
}
function setup(
  scan: () => Promise<LocalPluginScan>,
  workspaceId = "A",
  remove = vi.fn<(id: string) => Promise<void>>(async () => undefined)
) {
  const host = new PluginHost({ workspaceId, storage: createMemoryStorage() });
  hosts.push(host);
  host.registerTrusted(
    definePlugin({
      id: "core.theme",
      name: "主题",
      version: "1.0.0",
      create: () => ({ activate: () => undefined }),
    })
  );
  const modules = vi.fn(async () => ({ "@tau/plugins": { definePlugin } }));
  const save = vi.fn(async (id: string, enabled: boolean) => {
    persisted.set(id, enabled);
  });
  const manager = new LocalPluginManager(
    host,
    ["core.theme"],
    async () => {
      const result = await scan();
      return {
        ...result,
        entries: result.entries.map(entry => ({
          ...entry,
          enabled: persisted.get(entry.id) ?? false,
        })),
      };
    },
    loadTestPackage,
    modules,
    localStorage,
    vi.fn(),
    remove,
    save
  );
  managers.push(manager);
  return { host, manager, modules, remove, save };
}
const snapshot = (...artifacts: DevelopmentPluginPackage[]): LocalPluginScan => ({
  directory: "/test/plugins",
  entries: artifacts.map(artifact => ({
    id: artifact.manifest.id,
    directory: "/test/plugins/" + artifact.manifest.id,
    manifest: packageMetadata(artifact),
  })),
});
beforeEach(() => {
  localStorage.clear();
  persisted.clear();
  installedPackages.clear();
});

it("已启用的 Agent 包激活失败时不静默创建缺少该能力的会话，停用后可继续", async () => {
  const agent = artifact("test.agent");
  agent.manifest = {
    id: agent.manifest.id,
    name: agent.manifest.name,
    version: agent.manifest.version,
    apiVersion: 1,
    platform: "portable",
    format: "cjs",
    main: "main.js",
    targets: { desktop: { minAppVersion: "0.68.1" } },
    formatVersion: 4,
    kind: "plugin",
    profile: "agent-v1",
    agent: { apiVersion: 1, runtime: "node", modules: ["runtime.mjs"] },
    integrity: { ...agent.manifest.integrity, "runtime.mjs": "b".repeat(64) },
  };
  agent.code =
    "module.exports.default = { id: 'test.agent', name: 'test.agent', version: '1.0.0', apiVersion: 1, create() { return { activate() { throw new Error('Module preparation failed'); } }; } };";
  const web = artifact("test.web");
  web.code =
    "module.exports.default = { id: 'test.web', name: 'test.web', version: '1.0.0', apiVersion: 1, create() { return { activate() { throw new Error('Unrelated plugin failure'); } }; } };";
  persisted.set(agent.manifest.id, true);
  persisted.set(web.manifest.id, true);
  const { manager, host } = setup(async () => snapshot(agent, web));
  await manager.refresh();
  expect(host.getState(agent.manifest.id)).toBe("failed");
  await expect(manager.agentSessionReady()).rejects.toThrow();
  await manager.disable(agent.manifest.id);
  await expect(manager.agentSessionReady()).resolves.toBeUndefined();
});
afterEach(async () => {
  vi.restoreAllMocks();
  managers.splice(0).forEach(manager => manager.cancel());
  await Promise.all(hosts.splice(0).map(host => host.dispose()));
});

it("窗口缓存不可写时仍按主进程意图启停", async () => {
  const { manager, host } = setup(async () => snapshot(artifact()));
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await manager.refresh();
  await manager.enable("test.local");
  expect(persisted.get("test.local")).toBe(true);
  expect(host.getState("test.local")).toBe("active");
  await manager.disable("test.local");
  expect(persisted.get("test.local")).toBe(false);
  expect(host.getState("test.local")).toBe("disabled");
});

it("发现插件不从浏览器镜像恢复启用意图", async () => {
  localStorage.setItem(localPluginStateKey("test.local"), "true");
  const { manager, host } = setup(async () => snapshot(artifact()));
  await manager.refresh();
  expect(manager.enabled("test.local")).toBe(false);
  expect(host.getState("test.local")).toBe("disabled");
});

it("纯模板只作为已安装资源管理，不登记或启用代码宿主", async () => {
  const template = {
    formatVersion: 1 as const,
    apiVersion: 1 as const,
    platform: "desktop" as const,
    id: "test.template",
    name: "模板",
    version: "1.0.0",
    template: { protocolVersion: 1 as const, root: "site", entries: ["index.html"] },
    integrity: { "site/index.html": "a".repeat(64) },
  };
  let entries: LocalPluginScan["entries"] = [
    { id: template.id, directory: "/test/plugins/test.template", template },
  ];
  const remove = vi.fn(async () => {
    entries = [];
  });
  const { manager, host, modules, save } = setup(
    async () => ({ directory: "/test/plugins", entries }),
    "A",
    remove
  );
  await manager.refresh();
  expect(manager.isTemplate(template.id)).toBe(true);
  expect(manager.issues).toEqual([]);
  expect(host.listPlugins().some(plugin => plugin.id === template.id)).toBe(false);
  await expect(manager.enable(template.id)).rejects.toThrow("无需启用");
  expect(modules).not.toHaveBeenCalled();
  await manager.uninstall(template.id, false);
  expect(remove).toHaveBeenCalledWith(template.id);
  expect(save).not.toHaveBeenCalled();
});

it("发现只登记，启用才执行，重新创建工作区宿主恢复启用意图", async () => {
  const scan = vi.fn(async () => snapshot(artifact()));
  const first = setup(scan);
  await first.manager.refresh();
  expect(first.host.getState("test.local")).toBe("disabled");
  expect(first.modules).not.toHaveBeenCalled();
  await first.manager.enable("test.local");
  expect(await first.host.executeCommand("test.local:run")).toBe("1.0.0");
  first.manager.cancel();
  await first.host.dispose();
  const second = setup(scan, "B");
  await second.manager.refresh();
  expect(second.host.getState("test.local")).toBe("active");
  expect(second.host.listCommands()).toHaveLength(1);
  await second.manager.disable("test.local");
  expect(localStorage.getItem(localPluginStateKey("test.local"))).toBe("false");
});
it("所有来源首次安装均停用，主动启用后刷新保留意图", async () => {
  const center = {
    kind: "center" as const,
    releaseId: "r1",
    pluginId: "test.center",
    version: "1.0.0",
    sha256: "b".repeat(64),
  };
  const entries = snapshot(artifact(), artifact("test.center"));
  entries.entries[1].source = center;
  const { host, manager } = setup(async () => entries);
  await manager.refresh();
  expect(host.getState("test.center")).toBe("disabled");
  expect(host.getState("test.local")).toBe("disabled");
  expect(manager.source("test.center")).toEqual(center);
  await manager.enable("test.center");
  await manager.refresh();
  expect(host.getState("test.center")).toBe("active");
  await manager.disable("test.center");
  await manager.refresh();
  expect(host.getState("test.center")).toBe("disabled");
});
it("卸载先停用再移除包，默认保留私有数据，勾选后清除所有工作区数据", async () => {
  let entries = snapshot(artifact(), artifact("test.second"));
  const { host, manager, remove } = setup(async () => entries);
  await manager.refresh();
  await manager.enable("test.local");
  const data = (workspace: string, plugin: string) =>
    `tau-plugin-prefs:${JSON.stringify([workspace, plugin, "count"])}`;
  for (const key of [data("A", "test.local"), data("B", "test.local"), data("A", "test.second")])
    localStorage.setItem(key, "1");
  remove.mockImplementation(async (id: string) => {
    entries = { ...entries, entries: entries.entries.filter(entry => entry.id !== id) };
  });
  await manager.uninstall("test.second", false);
  expect(remove).toHaveBeenCalledWith("test.second");
  expect(host.listPlugins().some(item => item.id === "test.second")).toBe(false);
  expect(localStorage.getItem(data("A", "test.second"))).toBe("1");
  await manager.uninstall("test.local", true);
  expect(host.listCommands()).toEqual([]);
  expect(localStorage.getItem(localPluginStateKey("test.local"))).toBeNull();
  expect(localStorage.getItem(data("A", "test.local"))).toBeNull();
  expect(localStorage.getItem(data("B", "test.local"))).toBeNull();
  expect(localStorage.getItem(data("A", "test.second"))).toBe("1");
});
it("卸载失败不清除启用偏好与数据", async () => {
  const { manager, remove } = setup(async () => snapshot(artifact()));
  await manager.refresh();
  await manager.enable("test.local");
  remove.mockRejectedValueOnce(new Error("该插件有未完成的更新"));
  await expect(manager.uninstall("test.local", true)).rejects.toThrow("未完成");
  expect(localStorage.getItem(localPluginStateKey("test.local"))).toBe("false");
});
it("扫描新增与删除目录，删除回收命令且保留启用偏好", async () => {
  let entries = snapshot(artifact());
  const { host, manager } = setup(async () => entries);
  await manager.refresh();
  await manager.enable("test.local");
  entries = snapshot(artifact(), artifact("test.second"));
  await manager.refresh();
  expect(host.listPlugins()).toHaveLength(3);
  expect(host.getState("test.second")).toBe("disabled");
  entries = snapshot(artifact("test.second"));
  await manager.refresh();
  expect(host.listCommands()).toEqual([]);
  expect(host.listPlugins().some(item => item.id === "test.local")).toBe(false);
  expect(localStorage.getItem(localPluginStateKey("test.local"))).toBe("true");
});
it("更新活动包即时切换，停用包更新后仍保持停用", async () => {
  let entries = snapshot(artifact());
  const { host, manager } = setup(async () => entries);
  await manager.refresh();
  await manager.enable("test.local");
  entries = snapshot(artifact("test.local", "1.1.0"));
  await manager.refresh();
  expect(await host.executeCommand("test.local:run")).toBe("1.1.0");
  expect(manager.error("test.local")).toBeUndefined();
  expect(manager.enabled("test.local")).toBe(true);
  await manager.disable("test.local");
  entries = snapshot(artifact("test.local", "1.2.0"));
  await manager.refresh();
  expect(host.getState("test.local")).toBe("disabled");
  expect(host.listPlugins().find(plugin => plugin.id === "test.local")?.version).toBe("1.2.0");
  await manager.enable("test.local");
  expect(await host.executeCommand("test.local:run")).toBe("1.2.0");
  expect(host.listCommands()).toHaveLength(1);
});
it("热更新激活失败恢复旧实例，旧代命令不重复登记", async () => {
  let entries = snapshot(artifact());
  const { host, manager } = setup(async () => entries);
  await manager.refresh();
  await manager.enable("test.local");
  const next = artifact("test.local", "1.1.0");
  next.code = next.code.replace("activate(ctx){", "activate(ctx){throw new Error('新版本故障');");
  entries = snapshot(next);
  await manager.refresh();
  expect(await host.executeCommand("test.local:run")).toBe("1.0.0");
  expect(host.listCommands()).toHaveLength(1);
  expect(manager.error("test.local")).toContain("已恢复旧版本");
});
it("旧实例清理失败隔离身份，不加载更新或绕过重启要求", async () => {
  const previous = artifact();
  previous.code = previous.code.replace(
    "activate(ctx){",
    "activate(ctx){ctx.register({dispose(){throw new Error('清理失败')}});"
  );
  let entries = snapshot(previous);
  const { host, manager } = setup(async () => entries);
  await manager.refresh();
  await manager.enable("test.local");
  entries = snapshot(artifact("test.local", "1.1.0"));
  await manager.refresh();
  expect(host.getState("test.local")).toBe("restart-required");
  expect(host.listCommands()).toHaveLength(0);
  expect(manager.error("test.local")).toContain("重启");
  await expect(manager.enable("test.local")).rejects.toThrow("重启");
});
it("坏包和内置 ID 冲突显示错误，根目录读取失败保留当前实例", async () => {
  let fail = false;
  const scan = async () => {
    if (fail) throw Error("目录不可读");
    const result = snapshot(artifact(), artifact("core.theme"));
    result.entries.push({ id: "bad", directory: "/test/plugins/bad", error: "清单无效" });
    return result;
  };
  const { host, manager } = setup(scan);
  await manager.refresh();
  expect(manager.issues).toHaveLength(2);
  expect(manager.error("core.theme")).toContain("冲突");
  await manager.enable("test.local");
  fail = true;
  await expect(manager.refresh()).rejects.toThrow("目录不可读");
  expect(manager.scanError).toBe("目录不可读");
  expect(host.getState("test.local")).toBe("active");
});
it("关闭期间迟到扫描不登记插件，后续操作拒绝", async () => {
  let release!: (value: LocalPluginScan) => void;
  const scan = vi.fn(
    () =>
      new Promise<LocalPluginScan>(resolve => {
        release = resolve;
      })
  );
  const { host, manager } = setup(scan);
  const refresh = manager.refresh();
  await vi.waitFor(() => expect(scan).toHaveBeenCalled());
  const rejected = expect(refresh).rejects.toThrow("关闭");
  manager.cancel();
  await host.dispose();
  release(snapshot(artifact()));
  await rejected;
  expect(host.listPlugins()).toEqual([]);
  await expect(manager.refresh()).rejects.toThrow("关闭");
});

it("保存失败不启用或停用实例；后台意图覆盖过时窗口镜像", async () => {
  const { manager, host, save } = setup(async () => snapshot(artifact()));
  await manager.refresh();
  save.mockRejectedValueOnce(new Error("磁盘不可写"));
  await expect(manager.enable("test.local")).rejects.toThrow("磁盘不可写");
  expect(host.getState("test.local")).toBe("disabled");
  await manager.enable("test.local");
  save.mockRejectedValueOnce(new Error("磁盘不可写"));
  await expect(manager.disable("test.local")).rejects.toThrow("磁盘不可写");
  expect(host.getState("test.local")).toBe("active");
  persisted.set("test.local", false);
  await manager.restore();
  expect(host.getState("test.local")).toBe("disabled");
  expect(localStorage.getItem(localPluginStateKey("test.local"))).toBe("false");
});
it("损坏后刷新保留当前快照，修复后能重新发现", async () => {
  let entries = snapshot(artifact());
  const { host, manager } = setup(async () => entries);
  await manager.refresh();
  await manager.enable("test.local");
  entries = {
    directory: "/test/plugins",
    entries: [{ id: "test.local", directory: "/test/plugins/test.local", error: "构建不完整" }],
  };
  await manager.refresh();
  expect(manager.error("test.local")).toContain("构建不完整");
  expect(await host.executeCommand("test.local:run")).toBe("1.0.0");
  entries = snapshot(artifact());
  await manager.refresh();
  expect(manager.error("test.local")).toBeUndefined();
});
