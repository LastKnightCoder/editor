/**
 * 运行中插话：交 pi 原生 steer 队列的行为验证，真实 pi 会话 + faux provider。
 * 关注三件事：送达时机（当前步骤跑完、下一次请求模型之前，同一轮内）、
 * 会话空闲时不许偷偷起新一轮、中止后没送达的插话不能漏进下一轮。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type {
  AgentSession,
  AgentSessionEvent,
  InlineExtension,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  assembleHostSession,
  createFauxModelRuntime,
  createHostResourceLoader,
  steerHostSession,
  userInputIdOf,
} from "../pi-session-host-core";

// jsdom 环境的 AbortSignal 缺 any()（见 pi-session-host-core.test.ts）
if (typeof AbortSignal.any !== "function") {
  Object.assign(AbortSignal, {
    any(signals: AbortSignal[]): AbortSignal {
      const controller = new AbortController();
      for (const signal of signals) {
        if (signal.aborted) {
          controller.abort(signal.reason);
          break;
        }
        signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
      }
      return controller.signal;
    },
  });
}

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => {
    resolve = r;
  });
  return { promise, resolve };
};

/** 卡住的桥接工具：执行期间会话处于运行中，插话时机可控 */
const blockingTool = (gate: Promise<void>): ToolDefinition =>
  ({
    name: "blocker",
    label: "blocker",
    description: "等待外部放行",
    parameters: { type: "object", properties: {} },
    execute: async () => {
      await gate;
      return { content: [{ type: "text", text: "放行" }], details: undefined };
    },
  }) as unknown as ToolDefinition;

const userTextOf = (event: AgentSessionEvent): string =>
  event.type === "message_start" && event.message.role === "user"
    ? (event.message.content as Array<{ type: string; text?: string }>)
        .filter(block => block.type === "text")
        .map(block => block.text ?? "")
        .join("")
    : "";

const disposables: Array<{ session: AgentSession; workDir: string }> = [];
afterEach(async () => {
  for (const { session, workDir } of disposables.splice(0)) {
    await session.abort();
    session.dispose();
    rmSync(workDir, { recursive: true, force: true });
  }
});

const setupSession = async (options?: {
  customTools?: ToolDefinition[];
  extensionFactories?: InlineExtension[];
}) => {
  const workDir = mkdtempSync(join(tmpdir(), "pi-插话-"));
  const agentDir = join(workDir, ".pi-agent");
  const faux = fauxProvider({});
  const modelRuntime = await createFauxModelRuntime(join(agentDir, "auth.json"), faux);
  const session = await assembleHostSession({
    cwd: workDir,
    agentDir,
    modelRuntime,
    modelRef: { providerId: faux.provider.id, modelId: faux.getModel().id },
    ...(options?.extensionFactories
      ? {
          resourceLoader: await createHostResourceLoader({
            cwd: workDir,
            agentDir,
            extensionFactories: options.extensionFactories,
          }),
        }
      : {}),
    ...(options?.customTools ? { customTools: options.customTools } : {}),
  });
  disposables.push({ session, workDir });
  const events: AgentSessionEvent[] = [];
  session.subscribe(event => events.push(event));
  return { session, faux, events };
};

describe("运行中插话（pi 原生 steer）", () => {
  it.each(["host", "extension"] as const)(
    "输入钩子等待期间由 %s 停止，迟到输入不能重新启动",
    async origin => {
      const entered = deferred<void>();
      const release = deferred<void>();
      const { session, faux, events } = await setupSession({
        extensionFactories: [
          pi => {
            pi.on("input", async (event, context) => {
              if (event.text !== "迟到的原输入") return;
              entered.resolve();
              if (origin === "extension") context.abort();
              await release.promise;
            });
          },
        ],
      });
      faux.setResponses([
        fauxAssistantMessage([fauxText("新输入已处理")]),
        fauxAssistantMessage([fauxText("旧输入不应运行")]),
      ]);
      const pending = session.prompt("迟到的原输入", { inputId: "old-input" }).then(
        () => "started",
        () => "canceled"
      );
      try {
        await entered.promise;
        if (origin === "host") await session.abort();
        expect(await pending).toBe("canceled");
        await session.prompt("后续输入", { inputId: "new-input" });
        release.resolve();
        expect(
          events
            .filter(event => event.type === "message_start" && event.message.role === "user")
            .map(event =>
              event.type === "message_start" ? userInputIdOf(event.message) : undefined
            )
        ).toEqual(["new-input"]);
      } finally {
        release.resolve();
        await pending;
      }
    }
  );

  it("同文跟进和插话经输入转换后仍按消息身份出队，互不认领", async () => {
    const gates = [deferred<void>(), deferred<void>()];
    const entered = [deferred<void>(), deferred<void>()];
    let calls = 0;
    const blocker = blockingTool(gates[0].promise);
    blocker.execute = async () => {
      const index = calls++;
      entered[index].resolve();
      await gates[index].promise;
      return { content: [{ type: "text", text: "放行" }], details: undefined };
    };
    const { session, faux, events } = await setupSession({
      customTools: [blocker],
      extensionFactories: [
        pi => {
          pi.on("input", event =>
            event.text === "相同输入"
              ? { action: "transform", text: "转换后的相同输入" }
              : undefined
          );
        },
      ],
    });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("blocker", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("blocker", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("插话已处理")]),
      fauxAssistantMessage([fauxText("跟进已处理")]),
    ]);
    const run = session.prompt("开始", { inputId: "initial" });
    try {
      await entered[0].promise;
      await session.prompt("相同输入", { inputId: "follow", streamingBehavior: "followUp" });
      await session.prompt("相同输入", { inputId: "steer", streamingBehavior: "steer" });
      gates[0].resolve();
      await entered[1].promise;
      expect(session.getQueuedInputs()).toEqual({
        steering: [],
        followUp: [{ inputId: "follow", text: "转换后的相同输入" }],
      });
      gates[1].resolve();
      await run;
      const users = events.filter(
        event => event.type === "message_start" && event.message.role === "user"
      );
      expect(
        users.map(event =>
          event.type === "message_start" ? userInputIdOf(event.message) : undefined
        )
      ).toEqual(["initial", "steer", "follow"]);
      expect(session.getQueuedInputs()).toEqual({ steering: [], followUp: [] });
    } finally {
      for (const gate of gates) gate.resolve();
      await run;
    }
  });

  it("工具执行中插话：在下一次请求模型前送达，仍属同一轮（只有一次 agent_settled）", async () => {
    const gate = deferred<void>();
    const { session, faux, events } = await setupSession({
      customTools: [blockingTool(gate.promise)],
    });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("blocker", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("按插话调整后的回答")]),
    ]);

    const run = session.prompt("原始问题");
    // 等工具真的开始执行（会话进入运行中且卡在工具里）
    while (!events.some(event => event.type === "tool_execution_start")) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }

    expect(await steerHostSession(session, "顺便也看下这个")).toEqual({ ok: true });
    expect(session.getSteeringMessages()).toEqual(["顺便也看下这个"]);

    gate.resolve();
    await run;

    const order = events.map(event =>
      event.type === "message_start" ? `message_start:${event.message.role}` : event.type
    );
    const toolEnd = order.indexOf("tool_execution_end");
    const steerAt = events.findIndex(event => userTextOf(event) === "顺便也看下这个");
    expect(steerAt).toBeGreaterThan(toolEnd);
    // 插话之后才是下一条 assistant 消息（即下一次请求模型）
    expect(order.slice(steerAt).indexOf("message_start:assistant")).toBeGreaterThan(0);
    expect(events.filter(event => event.type === "agent_settled")).toHaveLength(1);
    expect(session.getSteeringMessages()).toEqual([]);
  });

  it("会话空闲时拒绝插话，不偷偷起新一轮", async () => {
    const { session, faux, events } = await setupSession();
    faux.setResponses([fauxAssistantMessage([fauxText("空闲中的回答")])]);

    expect(await steerHostSession(session, "空闲插话")).toEqual({
      ok: false,
      reason: "not-streaming",
    });
    expect(events).toHaveLength(0);
    expect(session.getSteeringMessages()).toEqual([]);
  });

  it.each([false, true])("输入预检期间原轮结束，下一轮已开始=%s 时均退回插话", async hasNextRun => {
    const firstTool = deferred<void>();
    const nextTool = deferred<void>();
    const firstToolEntered = deferred<void>();
    const nextToolEntered = deferred<void>();
    const inputEntered = deferred<void>();
    const input = deferred<void>();
    const inputText = "预检期间迟到的插话";
    let executions = 0;
    const blocker = blockingTool(firstTool.promise);
    blocker.execute = async () => {
      if (executions++ === 0) {
        firstToolEntered.resolve();
        await firstTool.promise;
      } else {
        nextToolEntered.resolve();
        await nextTool.promise;
      }
      return { content: [{ type: "text", text: "放行" }], details: undefined };
    };
    const { session, faux, events } = await setupSession({
      customTools: [blocker],
      extensionFactories: [
        pi => {
          pi.on("input", async event => {
            if (event.text !== inputText) return;
            inputEntered.resolve();
            await input.promise;
          });
        },
      ],
    });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("blocker", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("原轮结束")]),
      fauxAssistantMessage([fauxToolCall("blocker", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("下一轮结束")]),
    ]);
    const first = session.prompt("第一轮");
    let next: Promise<void> | undefined;
    try {
      await firstToolEntered.promise;
      const steer = steerHostSession(session, inputText);
      await inputEntered.promise;
      firstTool.resolve();
      await first;
      if (hasNextRun) {
        next = session.prompt("第二轮");
        await nextToolEntered.promise;
      }
      input.resolve();
      expect(await steer).toEqual({ ok: false, reason: "not-streaming" });
      expect(session.getSteeringMessages()).toEqual([]);
      expect(events.filter(event => event.type === "agent_start")).toHaveLength(hasNextRun ? 2 : 1);
      expect(events.map(userTextOf)).not.toContain(inputText);
    } finally {
      firstTool.resolve();
      nextTool.resolve();
      input.resolve();
      await Promise.all([first, next]);
    }
  });

  it("中止会清空未送达的插话，不会漏进下一轮", async () => {
    const gate = deferred<void>();
    const { session, faux, events } = await setupSession({
      customTools: [blockingTool(gate.promise)],
    });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("blocker", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("不应到达")]),
    ]);

    const run = session.prompt("原始问题");
    while (!events.some(event => event.type === "tool_execution_start")) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect(await steerHostSession(session, "来不及送达的插话")).toEqual({ ok: true });

    gate.resolve();
    await session.abort();
    await run;
    // 主进程 abort 处理器的收尾动作：把滞留的插话清出去交给渲染端退回队列
    expect(session.clearQueue()).toMatchObject({ steering: expect.any(Array) });
    expect(session.getSteeringMessages()).toEqual([]);

    faux.setResponses([fauxAssistantMessage([fauxText("下一轮的回答")])]);
    const nextEventsFrom = events.length;
    await session.prompt("下一个问题");
    const deliveredAfter = events
      .slice(nextEventsFrom)
      .map(event => userTextOf(event))
      .filter(Boolean);
    expect(deliveredAfter).toEqual(["下一个问题"]);
  });
});
