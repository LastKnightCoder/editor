import { afterEach, describe, expect, it } from "vitest";
import { AgentExtensionDirectory } from "@tau/plugins/agent-providers";
import type { PreparedAgentExtension } from "@tau/plugins/agent";
import {
  beginAgentExtensions,
  bindAgentExtensions,
  resolveAgentExtensions,
} from "../agent-extensions";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
});

function setup(
  name: string,
  list: () => Promise<readonly PreparedAgentExtension[]>,
  ready?: () => Promise<void>
) {
  const directory = new AgentExtensionDirectory();
  cleanup.push(() => directory.dispose());
  directory.register(
    { pluginId: "fixture.agent", workspaceId: name, signal: new AbortController().signal },
    {
      id: "pi",
      list,
      prepare: async () => {
        throw new Error("列表解析不应隐式安装");
      },
    }
  );
  const binding = bindAgentExtensions(name + ".db", name, directory, ready);
  cleanup.push(() => {
    binding.dispose();
  });
  return binding;
}

function bundle(revision: string): PreparedAgentExtension {
  return {
    providerId: "pi",
    extensionId: "example",
    revision,
    configurationRevision: "config",
    source: null,
    runtimeModule: { pluginId: "fixture.agent", entry: "runtime.mjs", revision },
    contracts: [],
    resources: [],
  };
}

describe("会话入口的 Agent 扩展快照", () => {
  it("冷启动先等待宿主构建与本地扫描接入，不把暂未绑定当成空扩展", async () => {
    const startup = beginAgentExtensions("cold-library");
    cleanup.push(() => {
      startup.dispose();
    });
    let listed = false;
    const pending = resolveAgentExtensions("cold-library.db");
    setup("cold-library", async () => {
      listed = true;
      return [bundle("cold")];
    });
    await Promise.resolve();
    expect(listed).toBe(false);
    startup.complete();
    expect((await pending).map(item => item.revision)).toEqual(["cold"]);
  });

  it("初始化期间取消的发现不在迟到就绪后装配，初始化失败保留原错误", async () => {
    const startup = beginAgentExtensions("cancel-startup");
    cleanup.push(() => {
      startup.dispose();
    });
    const controller = new AbortController();
    const pending = resolveAgentExtensions("cancel-startup", controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejected;
    const failure = new Error("local package initialization failed");
    startup.fail(failure);
    await expect(resolveAgentExtensions("cancel-startup")).rejects.toBe(failure);
  });

  it("旧初始化退场时拒绝旧发现，新宿主就绪不会接收旧请求", async () => {
    const old = beginAgentExtensions("restarted-library");
    const pending = resolveAgentExtensions("restarted-library");
    const rejected = expect(pending).rejects.toMatchObject({ code: "PROVIDER_REPLACED" });
    old.dispose();
    const current = beginAgentExtensions("restarted-library");
    cleanup.push(() => {
      current.dispose();
    });
    setup("restarted-library", async () => [bundle("new")]);
    current.complete();
    await rejected;
    expect((await resolveAgentExtensions("restarted-library"))[0]?.revision).toBe("new");
  });

  it("等待插件扫描激活时可立即取消，迟到就绪不会再调用提供方", async () => {
    const ready = Promise.withResolvers<void>();
    const request = new AbortController();
    let observed = false;
    setup(
      "library-a",
      async () => {
        observed = true;
        return [bundle("a")];
      },
      () => ready.promise
    );
    const pending = resolveAgentExtensions("library-a", request.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    request.abort();
    await rejected;
    ready.resolve();
    await Promise.resolve();
    expect(observed).toBe(false);
    expect((await resolveAgentExtensions("library-a"))[0]?.revision).toBe("a");
  });

  it("两个资料库并行发现时不因另一个库先完成而交错装配", async () => {
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<readonly PreparedAgentExtension[]>();
    setup("library-a", () => {
      entered.resolve();
      return finish.promise;
    });
    setup("library-b", async () => [bundle("b")]);
    const a = resolveAgentExtensions("library-a.db");
    await entered.promise;
    const b = await resolveAgentExtensions("library-b");
    finish.resolve([bundle("a")]);
    expect((await a).map(item => item.revision)).toEqual(["a"]);
    expect(b.map(item => item.revision)).toEqual(["b"]);
  });

  it("旧宿主发现过程中被替换时不采用迟到结果，也不转交给同名新宿主", async () => {
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<readonly PreparedAgentExtension[]>();
    const old = setup("library-a", () => {
      entered.resolve();
      return finish.promise;
    });
    const pending = resolveAgentExtensions("library-a");
    const rejected = expect(pending).rejects.toMatchObject({ code: "PROVIDER_REPLACED" });
    await entered.promise;
    old.dispose();
    setup("library-a", async () => [bundle("new")]);
    finish.resolve([bundle("old")]);
    await rejected;
    expect((await resolveAgentExtensions("library-a")).map(item => item.revision)).toEqual(["new"]);
  });
});
