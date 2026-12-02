import { describe, expect, it } from "vitest";
import { AgentExtensionDirectory } from "../agent-providers";
import { PluginHost, createMemoryStorage } from "../host";
import { definePlugin } from "../index";
import type {
  AgentExtensionProvider,
  AgentProviderContext,
  PreparedAgentExtension,
} from "../agent";
import type { PluginContext } from "../contract";

function deferred<T = void>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

function bundle(revision = "first", pluginId = "fixture.agent"): PreparedAgentExtension {
  return {
    providerId: "pi",
    extensionId: "example",
    revision,
    configurationRevision: "config",
    source: { revision },
    runtimeModule: { pluginId, entry: "/runtime.mjs", revision },
    contracts: [],
    resources: [],
  };
}

function context(signal = new AbortController().signal): AgentProviderContext {
  return { signal, report: async () => {} };
}

function setup(activate: (context: PluginContext) => void | Promise<void>) {
  const directory = new AgentExtensionDirectory();
  const host = new PluginHost({
    workspaceId: "library-a",
    storage: createMemoryStorage(),
    agentExtensions: directory,
  });
  host.registerTrusted(
    definePlugin({
      id: "fixture.agent",
      name: "Fixture",
      version: "1.0.0",
      create: () => ({ activate }),
    })
  );
  return { directory, host };
}

describe("Agent 扩展提供方与普通插件生命周期", () => {
  it("运行模块准备使用登记包快照，请求完成后的取消不撤销激活实例的引用", async () => {
    let context: PluginContext | undefined;
    let active = false;
    let source: unknown;
    const host = new PluginHost({
      workspaceId: "library-a",
      storage: createMemoryStorage(),
      agentExtensions: {
        register: () => ({ dispose() {} }),
        runtime: (_owner, manifest, entry) => {
          active = true;
          source = manifest;
          return {
            ready: Promise.resolve({ pluginId: "fixture.agent", entry, revision: "original" }),
            dispose() {
              active = false;
            },
          };
        },
      },
    });
    const definition = definePlugin({
      id: "fixture.agent",
      name: "Fixture",
      version: "1.0.0",
      create: () => ({
        activate(value) {
          context = value;
        },
      }),
    });
    const manifest = { id: "fixture.agent", version: "1.0.0" };
    host.registerDeferred(definition, () => definition, undefined, manifest);
    manifest.version = "changed";
    await host.enable(definition.id);
    if (!context) throw new Error("插件上下文未创建");
    const request = new AbortController();
    const reference = await context.agentExtensions.runtime("runtime.mjs", {
      signal: request.signal,
    });
    request.abort();
    expect(reference.revision).toBe("original");
    expect(source).toEqual({ id: "fixture.agent", version: "1.0.0" });
    expect(active).toBe(true);
    await host.disable(definition.id);
    expect(active).toBe(false);
    await host.dispose();
  });

  it("停用期间迟到的模块准备结果不交付给旧激活实例", async () => {
    let context: PluginContext | undefined;
    let active = false;
    const finish = deferred<{ pluginId: string; entry: string; revision: string }>();
    const host = new PluginHost({
      workspaceId: "library-a",
      storage: createMemoryStorage(),
      agentExtensions: {
        register: () => ({ dispose() {} }),
        runtime: () => ({
          ready: finish.promise,
          dispose() {
            active = false;
          },
        }),
      },
    });
    const definition = definePlugin({
      id: "fixture.agent",
      name: "Fixture",
      version: "1.0.0",
      create: () => ({
        activate(value) {
          context = value;
        },
      }),
    });
    host.registerDeferred(definition, () => definition, undefined, { id: definition.id });
    await host.enable(definition.id);
    if (!context) throw new Error("插件上下文未创建");
    active = true;
    const pending = context.agentExtensions.runtime("runtime.mjs");
    const rejected = expect(pending).rejects.toThrow();
    await host.disable(definition.id);
    finish.resolve({ pluginId: definition.id, entry: "runtime.mjs", revision: "old" });
    await rejected;
    expect(active).toBe(false);
    await host.dispose();
  });

  it("只有整个插件激活成功后才发布提供方，并按原资料库发现", async () => {
    const entered = deferred();
    const finish = deferred();
    const { directory, host } = setup(async context => {
      context.agentExtensions.register({
        id: "pi",
        list: async () => [bundle()],
        prepare: async () => bundle(),
      });
      entered.resolve();
      await finish.promise;
    });
    const enabling = host.enable("fixture.agent");
    await entered.promise;
    expect(directory.describe("library-a")).toEqual([]);
    finish.resolve();
    await enabling;
    const provider = directory.describe("library-a")[0];
    expect(provider).toMatchObject({
      pluginId: "fixture.agent",
      workspaceId: "library-a",
      providerId: "pi",
    });
    expect(directory.describe("library-b")).toEqual([]);
    const listed = await directory.list(provider, context());
    expect(listed.map(item => item.extensionId)).toEqual(["example"]);
    await host.dispose();
    expect(directory.describe("library-a")).toEqual([]);
  });

  it("激活失败不遗留提供方，修复后以新代次启用", async () => {
    let fail = true;
    const { directory, host } = setup(context => {
      context.agentExtensions.register({
        id: "pi",
        list: async () => [],
        prepare: async () => bundle(),
      });
      if (fail) throw new Error("activation failed");
    });
    await expect(host.enable("fixture.agent")).rejects.toThrow("activation failed");
    expect(directory.describe("library-a")).toEqual([]);
    fail = false;
    await host.enable("fixture.agent");
    const previous = directory.describe("library-a")[0];
    await host.disable("fixture.agent");
    await host.enable("fixture.agent");
    const current = directory.describe("library-a")[0];
    expect(current.generation).not.toBe(previous.generation);
    await expect(directory.list(previous, context())).rejects.toMatchObject({
      code: "PROVIDER_REPLACED",
    });
    expect(
      await directory.prepare(current, { extensionId: "example", configuration: null }, context())
    ).toMatchObject({ revision: "first" });
    await host.dispose();
  });

  it("停用立即取消准备且迟到的候选版本不能交给后来启用的提供方", async () => {
    const started = deferred();
    const finish = deferred<PreparedAgentExtension>();
    let captured: AbortSignal | undefined;
    const { directory, host } = setup(context => {
      context.agentExtensions.register({
        id: "pi",
        list: async () => [],
        prepare: async (_request, context) => {
          captured = context.signal;
          started.resolve();
          return finish.promise;
        },
      });
    });
    await host.enable("fixture.agent");
    const old = directory.describe("library-a")[0];
    const pending = directory.prepare(
      old,
      { extensionId: "example", configuration: null },
      context()
    );
    const rejected = expect(pending).rejects.toMatchObject({
      code: "ABORTED",
      executionState: "unknown",
    });
    await started.promise;
    await host.disable("fixture.agent");
    await rejected;
    expect(captured?.aborted).toBe(true);
    await host.enable("fixture.agent");
    finish.resolve(bundle("late"));
    await expect(directory.list(old, context())).rejects.toMatchObject({
      code: "PROVIDER_REPLACED",
    });
    expect(directory.describe("library-a")[0].generation).not.toBe(old.generation);
    await host.dispose();
  });

  it("取消发生在调度前时不执行提供方，也不交付错误身份或错误版本", async () => {
    let state = "untouched";
    const directory = new AgentExtensionDirectory();
    directory.register(
      { pluginId: "fixture.agent", workspaceId: "a", signal: context().signal },
      {
        id: "pi",
        list: async () => [],
        prepare: async () => {
          state = "executed";
          return bundle();
        },
      }
    );
    const ref = directory.describe("a")[0];
    const cancellation = new AbortController();
    const pending = directory.prepare(
      ref,
      { extensionId: "example", configuration: null },
      context(cancellation.signal)
    );
    cancellation.abort();
    await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
    expect(state).toBe("untouched");
    await expect(
      directory.prepare(
        ref,
        { extensionId: "example", revision: "second", configuration: null },
        context()
      )
    ).rejects.toMatchObject({ code: "EXTENSION_REVISION_CONFLICT" });
    directory.dispose();
  });

  it("固定注册时的执行器并隔离候选数据，不按后来修改的同名函数执行", async () => {
    const directory = new AgentExtensionDirectory();
    const candidate = bundle();
    const provider: AgentExtensionProvider = {
      id: "pi",
      list: async () => [candidate],
      prepare: async () => candidate,
    };
    directory.register(
      { pluginId: "fixture.agent", workspaceId: "a", signal: context().signal },
      provider
    );
    provider.prepare = async () => bundle("replacement");
    const ref = directory.describe("a")[0];
    const prepared = await directory.prepare(
      ref,
      { extensionId: "example", configuration: null },
      context()
    );
    const source = prepared.source;
    if (!source || typeof source !== "object" || Array.isArray(source))
      throw new Error("候选元数据应为对象");
    source.revision = "mutated";
    expect((await directory.list(ref, context()))[0].source).toEqual({ revision: "first" });
    directory.dispose();
  });
});
