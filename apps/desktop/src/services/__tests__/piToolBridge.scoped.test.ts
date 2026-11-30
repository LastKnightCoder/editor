import { expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  listener: null as any,
  cancel: null as any,
  result: vi.fn(),
  error: vi.fn(),
  events: new Map<string, (...args: any[]) => void>(),
}));
vi.mock("@/electron", async importOriginal => {
  const actual = await importOriginal<typeof import("@/electron")>();
  return {
    ...actual,
    on: (channel: string, listener: (...args: any[]) => void) =>
      state.events.set(channel, listener),
  };
});
vi.mock("@/tools", async () => ({
  default: (await import("../../tools/toolRegistry")).default,
  ensureToolingReady: () => {},
}));
vi.mock("../piInteractions", () => ({ initPiInteractions: () => {} }));
vi.mock("@/commands/piSession", () => ({
  onPiToolCall: (fn: any) => (state.listener = fn),
  onPiToolCancel: (fn: any) => (state.cancel = fn),
  piSessionToolResult: state.result,
  piSessionToolError: state.error,
}));
import registry from "../../tools/toolRegistry";
import type { ToolExecutionContext } from "@/types";
import { receivePiSessionContext, forgetPiSessionContext } from "../piSessionContexts";
import {
  initPiToolBridge,
  preparePiToolSession,
  releasePiToolSet,
  registerPiToolSessionContext,
  unregisterPiToolSessionContext,
} from "../piToolBridge";
it("子装配继承指定父快照并使用子进程身份，父退出后副本仍可执行", async () => {
  initPiToolBridge();
  const parent = "pinned-parent",
    child = "pinned-child";
  const parentKey = "library-a\u0000main-chat:parent";
  const spec = {
    name: "inherited_bound",
    description: "Captured callback",
    parameters: { type: "object" as const, properties: {} },
    source: "pinned-source",
    risk: "read" as const,
  };
  const calls: Array<{ version: string; context?: ToolExecutionContext }> = [];
  const tool = (version: string) => ({
    ...spec,
    enabled: true,
    executor: async (_args: unknown, context?: ToolExecutionContext) => {
      calls.push({ version, context });
      return { content: version };
    },
  });
  const source = registerPiToolSessionContext(parent, {
    databaseName: "library-a",
    conversationKey: parentKey,
    sessionTools: [tool("original")],
    configuration: { specs: [spec], activeToolNames: [spec.name], systemPrompt: "parent prompt" },
    prepare: async target => ({
      specs: [spec],
      activeToolNames: [spec.name],
      systemPrompt: "target prompt",
      context: {
        databaseName: target.context.workspaceId,
        conversationKey: target.conversationKey,
        sessionTools: [tool("new-target")],
      },
    }),
  });
  receivePiSessionContext({
    sessionId: parent,
    cwd: "parent",
    conversationKey: parentKey,
    context: {
      runtimeId: parent,
      generation: "parent-process",
      workspaceId: "library-a",
      sessionId: "parent-native",
      epoch: "parent-open",
      revision: "parent-history",
    },
  });
  registerPiToolSessionContext(parent, {
    databaseName: "library-a",
    sessionTools: [tool("replacement")],
  });
  const execution = {
    runtimeId: child,
    generation: "child-process",
    workspaceId: "library-a",
    sessionId: "child-native",
    epoch: "child-open",
    requestId: "inherit-child",
  };
  const call = {
    execution,
    signal: new AbortController().signal,
    payloadVersion: { major: 1, minor: 0 },
    report: async () => {},
  };
  const target = {
    sessionId: child,
    context: execution,
    cwd: "child",
    chatScope: "main-chat",
    conversationKey: "subagent:child-native",
    reason: "startup",
  };
  const inheritance = {
    parentSessionId: parent,
    parentGeneration: "parent-process",
    agentId: execution.sessionId,
    agentTitle: "original child",
    configuration: {
      specs: [spec],
      activeToolNames: [spec.name],
      systemPrompt: "child role prompt",
    },
  };
  try {
    await expect(
      preparePiToolSession(
        {
          toolSetId: source,
          target,
          inherit: { ...inheritance, parentGeneration: "different-process" },
        },
        call
      )
    ).rejects.toThrow("原工具快照已退出或被替换");
    const copied = await preparePiToolSession(
      { toolSetId: source, target, inherit: inheritance },
      call
    );
    expect(copied.systemPrompt).toBe(inheritance.configuration.systemPrompt);
    releasePiToolSet(source);
    state.events.get("pi-session-context-closed")!(null, {
      sessionId: parent,
      generation: "parent-process",
    });
    state.listener({
      sessionId: child,
      toolSetId: copied.toolSetId,
      toolCallId: "copied-call",
      executionId: "copied-execution",
      execution,
      toolName: spec.name,
      args: {},
    });
    await vi.waitFor(() =>
      expect(state.result).toHaveBeenCalledWith(
        child,
        "copied-call",
        { content: "original" },
        "copied-execution"
      )
    );
    expect(calls[0]?.context).toMatchObject({
      databaseName: "library-a",
      conversationKey: `${parentKey}:subagent:child-native`,
      toolContext: { agentTitle: "original child", agentExecution: execution },
    });
    const nextExecution = {
      ...execution,
      workspaceId: "library-b",
      sessionId: "child-fork",
      epoch: "child-fork-open",
      requestId: "child-target",
    };
    const next = await preparePiToolSession(
      {
        toolSetId: copied.toolSetId,
        target: {
          ...target,
          context: nextExecution,
          conversationKey: "library-b\u0000main-chat:child-fork",
          reason: "resume",
        },
      },
      { ...call, execution: nextExecution }
    );
    expect(next.systemPrompt).toBe(inheritance.configuration.systemPrompt);
    state.listener({
      sessionId: child,
      toolSetId: next.toolSetId,
      toolCallId: "new-child-call",
      executionId: "new-child-execution",
      execution: nextExecution,
      toolName: spec.name,
      args: {},
    });
    await vi.waitFor(() =>
      expect(state.result).toHaveBeenCalledWith(
        child,
        "new-child-call",
        { content: "new-target" },
        "new-child-execution"
      )
    );
    expect(calls[1]?.context).toMatchObject({
      databaseName: "library-b",
      toolContext: { agentTitle: "original child", agentExecution: nextExecution },
    });
  } finally {
    unregisterPiToolSessionContext(parent);
    unregisterPiToolSessionContext(child);
    forgetPiSessionContext(parent, "parent-process");
  }
});

it("装配等待期间原会话退出，迟到结果不能复活旧快照或替换同名新会话", async () => {
  initPiToolBridge();
  const actor = "late-assembly";
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const execution = {
    runtimeId: actor,
    generation: "old-process",
    workspaceId: "target",
    sessionId: "native-target",
    epoch: "target-open",
    requestId: "target-prepare",
  };
  const source = registerPiToolSessionContext(actor, {
    databaseName: "original",
    async prepare() {
      entered.resolve();
      await finish.promise;
      return {
        context: { databaseName: "target", sessionTools: [] },
        specs: [],
        activeToolNames: [],
      };
    },
  });
  const pending = preparePiToolSession(
    {
      toolSetId: source,
      target: {
        sessionId: actor,
        context: execution,
        cwd: "target",
        conversationKey: "target\u0000main-chat:native-target",
        chatScope: "main-chat",
      },
    },
    {
      execution,
      payloadVersion: { major: 1, minor: 0 },
      signal: new AbortController().signal,
      report: async () => {},
    }
  );
  const rejected = expect(pending).rejects.toThrow("原工具快照已退出或被替换");
  try {
    await entered.promise;
    unregisterPiToolSessionContext(actor);
    registerPiToolSessionContext(actor, {
      databaseName: "new-library",
      sessionTools: [
        {
          name: "new_session_tool",
          source: "new-session",
          enabled: true,
          description: "New session tool",
          parameters: { type: "object", properties: {} },
          executor: async () => ({ content: "new-session-result" }),
        },
      ],
    });
    finish.resolve();
    await rejected;
    state.listener({
      sessionId: actor,
      toolCallId: "new-session-call",
      toolName: "new_session_tool",
      args: {},
    });
    await vi.waitFor(() =>
      expect(state.result).toHaveBeenCalledWith(
        actor,
        "new-session-call",
        { content: "new-session-result" },
        undefined
      )
    );
  } finally {
    finish.resolve();
    unregisterPiToolSessionContext(actor);
  }
});
it("会话持有作用域工具，页面注销后仍能执行且不串到另一份 PDF", async () => {
  const execute = vi.fn(async () => ({ content: "第一份 PDF" }));
  registry.registerScopedTools("pdf-a", "PDF", [
    {
      name: "pdf_search",
      description: "检索",
      parameters: { type: "object", properties: {} },
      executor: execute,
    },
  ]);
  registerPiToolSessionContext("s", {
    databaseName: "test",
    scopedTools: registry.getScopedTools("pdf-a"),
  });
  registry.unregisterSource("pdf-a");
  registry.registerScopedTools("pdf-b", "PDF", [
    {
      name: "pdf_search",
      description: "检索",
      parameters: { type: "object", properties: {} },
      executor: async () => ({ content: "错误的 PDF" }),
    },
  ]);
  initPiToolBridge();
  state.listener({ sessionId: "s", toolCallId: "call", toolName: "pdf_search", args: {} });
  await vi.waitFor(() =>
    expect(state.result).toHaveBeenCalledWith("s", "call", { content: "第一份 PDF" }, undefined)
  );
  expect(execute).toHaveBeenCalledOnce();
  registry.unregisterSource("pdf-b");
});

it("全局同名工具替换不能更改已有会话的执行器", async () => {
  const original = vi.fn(async () => ({ content: "原只读结果" }));
  const replacement = vi.fn(async () => ({ content: "不应写入" }));
  const definition = {
    name: "review_lookup",
    description: "查询",
    parameters: { type: "object" as const, properties: {} },
    executor: original,
    risk: "read" as const,
  };
  registry.registerTools("review-source", [definition]);
  registerPiToolSessionContext("snapshot", {
    databaseName: "test",
    sessionTools: registry.getRegisteredTools().filter(tool => tool.name === definition.name),
  });
  registry.registerTools("review-source", [
    { ...definition, risk: "write", executor: replacement },
  ]);
  initPiToolBridge();
  state.listener({
    sessionId: "snapshot",
    toolCallId: "stable",
    toolName: definition.name,
    args: {},
  });
  await vi.waitFor(() => expect(original).toHaveBeenCalledOnce());
  expect(replacement).not.toHaveBeenCalled();
  registry.unregisterSource("review-source");
});

it("取消跨过工具桥传入执行器，取消后不会继续写入", async () => {
  const write = vi.fn();
  const tool = {
    name: "slow",
    source: "test",
    enabled: true,
    description: "延迟写入",
    parameters: { type: "object" as const, properties: {} },
    executor: async (_args: unknown, context: any) => {
      await new Promise<void>((_resolve, reject) =>
        context.signal.addEventListener("abort", () => reject(new Error("已取消")), { once: true })
      );
      write();
      return "完成";
    },
  };
  registerPiToolSessionContext("cancel", { databaseName: "test", sessionTools: [tool] });
  state.listener({ sessionId: "cancel", toolCallId: "slow-call", toolName: "slow", args: {} });
  state.cancel({ sessionId: "cancel", toolCallId: "slow-call" });
  await vi.waitFor(() =>
    expect(state.error).toHaveBeenCalledWith("cancel", "slow-call", "已取消", undefined)
  );
  expect(write).not.toHaveBeenCalled();
});

it("在途调用保留原库和原生身份，新快照只作用于后续调用并拒绝旧库迟到请求", async () => {
  initPiToolBridge();
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const writes: Array<{ library?: string; execution?: unknown }> = [];
  const execution = {
    runtimeId: "runtime",
    generation: "physical",
    workspaceId: "library-a",
    sessionId: "native-a",
    epoch: "open-a",
    requestId: "old-call",
  };
  const tool = {
    name: "bound-write",
    source: "test",
    enabled: true,
    description: "Bound write",
    parameters: { type: "object" as const, properties: {} },
    executor: async (_args: unknown, context?: ToolExecutionContext) => {
      if (!context) throw new Error("Original execution context is missing");
      if (context.databaseName === "library-a") {
        entered.resolve();
        await release.promise;
      }
      writes.push({
        library: context.databaseName,
        execution: context.toolContext?.agentExecution,
      });
      return "done";
    },
  };
  registerPiToolSessionContext("adopting", { databaseName: "library-a", sessionTools: [tool] });
  state.listener({
    sessionId: "adopting",
    toolCallId: "old",
    toolName: tool.name,
    args: {},
    executionId: "old-execution",
    execution,
  });
  try {
    await entered.promise;
    registerPiToolSessionContext("adopting", { databaseName: "library-b", sessionTools: [tool] });
    state.listener({
      sessionId: "adopting",
      toolCallId: "late",
      toolName: tool.name,
      args: {},
      executionId: "late-execution",
      execution,
    });
    await vi.waitFor(() =>
      expect(state.error).toHaveBeenCalledWith(
        "adopting",
        "late",
        expect.any(String),
        "late-execution"
      )
    );
    const next = {
      ...execution,
      workspaceId: "library-b",
      sessionId: "native-b",
      epoch: "open-b",
      requestId: "new-call",
    };
    state.listener({
      sessionId: "adopting",
      toolCallId: "new",
      toolName: tool.name,
      args: {},
      executionId: "new-execution",
      execution: next,
    });
    await vi.waitFor(() => expect(writes).toEqual([{ library: "library-b", execution: next }]));
    release.resolve();
    await vi.waitFor(() =>
      expect(writes).toEqual([
        { library: "library-b", execution: next },
        { library: "library-a", execution },
      ])
    );
  } finally {
    release.resolve();
    unregisterPiToolSessionContext("adopting");
  }
});

it("采用通知撤销后续旧工具快照，已分派任务仍使用原上下文收尾", async () => {
  initPiToolBridge();
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const writes: string[] = [];
  const tool = {
    name: "adoption-write",
    source: "test",
    enabled: true,
    description: "Bound writer",
    parameters: { type: "object" as const, properties: {} },
    executor: async (_args: unknown, context?: ToolExecutionContext) => {
      if (!context?.databaseName) throw new Error("Original database context missing");
      entered.resolve();
      await release.promise;
      writes.push(context.databaseName);
      return "done";
    },
  };
  const actor = "context-switch";
  registerPiToolSessionContext(actor, {
    databaseName: "original",
    conversationKey: "original\u0000main-chat:old",
    sessionTools: [tool],
  });
  state.listener({
    sessionId: actor,
    toolCallId: "owned-before-switch",
    toolName: tool.name,
    args: {},
  });
  try {
    await entered.promise;
    receivePiSessionContext({
      sessionId: actor,
      cwd: "target",
      previousConversationKey: "original\u0000main-chat:old",
      conversationKey: "target\u0000main-chat:new",
      context: {
        runtimeId: actor,
        generation: "process",
        workspaceId: "target",
        sessionId: "new",
        epoch: "new-open",
        revision: "new-history",
      },
    });
    state.listener({ sessionId: actor, toolCallId: "after-switch", toolName: tool.name, args: {} });
    await vi.waitFor(() =>
      expect(state.error).toHaveBeenCalledWith(actor, "after-switch", expect.any(String), undefined)
    );
    expect(writes).toEqual([]);
    release.resolve();
    await vi.waitFor(() => expect(writes).toEqual(["original"]));
  } finally {
    release.resolve();
    unregisterPiToolSessionContext(actor);
    forgetPiSessionContext(actor, "process");
  }
});
