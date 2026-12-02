import { afterEach, describe, expect, it } from "vitest";
import { AgentPluginServiceDirectory } from "../agent-plugin-service-host";
import { PluginHost, createMemoryStorage } from "../host";
import { definePlugin } from "../index";
import type { AgentPluginServiceRef } from "../agent";
import type { AgentMethodContext } from "../agent-peer";
import type { PluginContext } from "../contract";

const cleanup: (() => Promise<void>)[] = [];
function deferred<T = void>() {
  let resolve: (value: T) => void = () => {
    throw new Error("Barrier was not initialized");
  };
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function setup(activate: (context: PluginContext) => void | Promise<void>) {
  const directory = new AgentPluginServiceDirectory({
    workspaceId: "stable-workspace",
  });
  const host = new PluginHost({
    workspaceId: "stable-workspace",
    storage: createMemoryStorage(),
    agentExtensions: {
      register: () => ({ dispose() {} }),
      expose: (...args) => directory.expose(...args),
    },
  });
  host.registerTrusted(
    definePlugin({
      id: "test.agent-service",
      name: "Agent service",
      version: "1.0.0",
      create: () => ({ activate }),
    })
  );
  cleanup.push(async () => {
    await host.dispose();
    directory.dispose();
  });
  return { host, directory };
}
function call(): AgentMethodContext {
  return {
    execution: {
      runtimeId: "runtime",
      generation: "process",
      workspaceId: "library",
      sessionId: "session",
      epoch: "open",
      requestId: crypto.randomUUID(),
    },
    payloadVersion: { major: 1, minor: 0 },
    signal: new AbortController().signal,
    report: async () => {},
  };
}

describe("插件共址服务的原实例与生命周期", () => {
  it("激活成功前不可调用，成功后执行原同步闭包而不采用后来替换的同名函数", async () => {
    const created = deferred<AgentPluginServiceRef>();
    const finish = deferred();
    const definition = {
      domain: "fixture.codec",
      method: "convert",
      payloadVersion: { major: 1, minor: 0 },
      execute: (payload: unknown) => `captured:${String(payload)}`,
    };
    const s = setup(async context => {
      created.resolve(context.agentExtensions.expose(definition).reference);
      await finish.promise;
    });
    const enabling = s.host.enable("test.agent-service");
    const reference = await created.promise;
    await expect(s.directory.invoke(reference, "value", call())).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    definition.execute = () => "replacement";
    finish.resolve();
    await enabling;
    expect(await s.directory.invoke(reference, "value", call())).toBe("captured:value");
  });

  it("停用取消原执行，新激活的同名服务不接管旧引用或迟到结果", async () => {
    const entered = deferred<AbortSignal>();
    const finish = deferred();
    const references: AgentPluginServiceRef[] = [];
    let activation = 0;
    const s = setup(context => {
      const current = ++activation;
      references.push(
        context.agentExtensions.expose({
          domain: "fixture.codec",
          method: "convert",
          payloadVersion: { major: 1, minor: 0 },
          async execute(_payload, execution) {
            if (current === 1) {
              entered.resolve(execution.signal);
              await finish.promise;
            }
            return { activation: current };
          },
        }).reference
      );
    });
    await s.host.enable("test.agent-service");
    const original = references[0];
    if (!original) throw new Error("Original service was not registered");
    const pending = s.directory.invoke(original, null, call());
    const signal = await entered.promise;
    await s.host.disable("test.agent-service");
    const rejected = expect(pending).rejects.toMatchObject({
      code: "SERVICE_RELEASED",
      executionState: "unknown",
    });
    expect(signal.aborted).toBe(true);
    await s.host.enable("test.agent-service");
    const next = references[1];
    if (!next) throw new Error("New service was not registered");
    expect(next.generation).not.toBe(original.generation);
    expect(await s.directory.invoke(next, null, call())).toEqual({ activation: 2 });
    await expect(s.directory.invoke(original, null, call())).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    finish.resolve();
    await rejected;
  });

  it("被篡改的拥有者或方法引用在原回调执行前失败，激活失败不发布回调", async () => {
    let reference: AgentPluginServiceRef | undefined;
    const effects: string[] = [];
    const s = setup(context => {
      reference = context.agentExtensions.expose({
        domain: "fixture.codec",
        method: "convert",
        payloadVersion: { major: 1, minor: 0 },
        execute: () => {
          effects.push("called");
          return null;
        },
      }).reference;
    });
    await s.host.enable("test.agent-service");
    if (!reference) throw new Error("Service was not registered");
    await expect(
      s.directory.invoke({ ...reference, workspaceId: "different-owner" }, null, call())
    ).rejects.toMatchObject({ code: "SERVICE_REFERENCE_CONFLICT" });
    await expect(
      s.directory.invoke(
        { ...reference, method: { ...reference.method, method: "replaced" } },
        null,
        call()
      )
    ).rejects.toMatchObject({ code: "SERVICE_REFERENCE_CONFLICT" });
    expect(effects).toEqual([]);
    const failed = setup(context => {
      reference = context.agentExtensions.expose({
        domain: "fixture.codec",
        method: "convert",
        payloadVersion: { major: 1, minor: 0 },
        execute: () => null,
      }).reference;
      throw new Error("activation failed");
    });
    await expect(failed.host.enable("test.agent-service")).rejects.toThrow("activation failed");
    await expect(failed.directory.invoke(reference, null, call())).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
  });

  it("原引用可由新的逻辑会话调用，原闭包归属与完整执行身份分别保留", async () => {
    const marker = crypto.randomUUID();
    let reference: AgentPluginServiceRef | undefined;
    const s = setup(context => {
      reference = context.agentExtensions.expose({
        domain: "fixture.codec",
        method: "convert",
        payloadVersion: { major: 1, minor: 0 },
        execute: (payload, context) => ({ marker, payload, execution: { ...context.execution } }),
      }).reference;
    });
    await s.host.enable("test.agent-service");
    if (!reference) throw new Error("Original service was not registered");
    const previous = call();
    const next = {
      ...previous,
      execution: {
        ...previous.execution,
        workspaceId: "new-library",
        sessionId: "new-session",
        epoch: "new-open",
      },
    };
    const payload = { value: crypto.randomUUID() };
    expect(await s.directory.invoke(reference, payload, next)).toEqual({
      marker,
      payload,
      execution: next.execution,
    });
  });
});
