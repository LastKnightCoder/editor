import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type {
  AgentSessionEvent,
  InlineExtension,
  ToolDefinition,
  PromptOptions,
} from "@earendil-works/pi-coding-agent";
import type {
  AgentExecutionStamp,
  AgentSubmissionInput,
  AgentSubmissionUpdate,
} from "@tau/plugins/agent";
import { AgentInputSubmissions } from "../agent-runtime/submissions";
import {
  assembleHostSession,
  createFauxModelRuntime,
  createHostResourceLoader,
  userInputIdOf,
} from "../pi-session-host-core";

const scope = {
  runtimeId: "test-runtime",
  generation: "original-process",
  workspaceId: "library-a",
  sessionId: "conversation",
  epoch: "original-open",
};
const stamp = (id: string): AgentExecutionStamp => ({
  ...scope,
  requestId: `request-${id}`,
  inputId: id,
});
const barrier = () => Promise.withResolvers<void>();
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function setup(options?: { extensions?: InlineExtension[]; tools?: ToolDefinition[] }) {
  const directory = mkdtempSync(join(tmpdir(), "tau-pi-submissions-"));
  const agentDir = join(directory, ".pi");
  const faux = fauxProvider({});
  const models = await createFauxModelRuntime(join(agentDir, "auth.json"), faux);
  const session = await assembleHostSession({
    cwd: directory,
    agentDir,
    modelRuntime: models,
    modelRef: { providerId: faux.provider.id, modelId: faux.getModel().id },
    resourceLoader: await createHostResourceLoader({
      cwd: directory,
      agentDir,
      extensionFactories: options?.extensions ?? [],
    }),
    customTools: options?.tools,
  });
  const events: AgentSessionEvent[] = [];
  const updates: AgentSubmissionUpdate[] = [];
  const tracker = new AgentInputSubmissions(update => updates.push(update));
  const attachment = tracker.attach(session);
  session.subscribe(event => events.push(event));
  cleanup.push(async () => {
    tracker.dispose();
    attachment.dispose();
    await session.abort();
    await session.dispose();
    rmSync(directory, { recursive: true, force: true });
  });
  const submit = (
    id: string,
    text: string,
    extra?: Partial<AgentSubmissionInput>,
    dispatch?: (options: PromptOptions) => Promise<void>
  ) =>
    tracker.submit(
      session,
      { inputId: id, text, attachments: [], delivery: "normal", ...extra },
      stamp(id),
      dispatch ?? (options => session.prompt(text, options))
    );
  const delivered = () =>
    events.flatMap(event =>
      event.type === "message_start" && event.message.role === "user"
        ? [userInputIdOf(event.message)]
        : []
    );
  return { session, faux, tracker, events, updates, submit, delivered };
}

function blockingTool(
  entered: ReturnType<typeof barrier>,
  release: ReturnType<typeof barrier>
): ToolDefinition {
  return {
    name: "blocker",
    label: "blocker",
    description: "受控等待",
    parameters: { type: "object", properties: {} },
    execute: async () => {
      entered.resolve();
      await release.promise;
      return { content: [{ type: "text", text: "released" }], details: undefined };
    },
  } as unknown as ToolDefinition;
}

describe("公开提交与原生输入生命期", () => {
  it("回执先于整轮完成，取消同文队列的一条仍送达另一条和扩展消息", async () => {
    const entered = barrier(),
      release = barrier();
    const { session, faux, tracker, submit, delivered, events } = await setup({
      tools: [blockingTool(entered, release)],
    });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("blocker", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("first")]),
      fauxAssistantMessage([fauxText("second")]),
      fauxAssistantMessage([fauxText("third")]),
    ]);
    try {
      const receipt = submit("root", "start");
      expect(receipt.disposition).toBe("accepted");
      await entered.promise;
      expect(tracker.status(receipt.requestId, scope).terminal).toBe(false);
      submit("keep", "same", { delivery: "followUp" });
      submit("cancel", "same", { delivery: "followUp" });
      await session.sendCustomMessage(
        { customType: "extension-owned", content: "preserve", display: true },
        { deliverAs: "followUp" }
      );
      await vi.waitFor(() =>
        expect(session.getQueuedInputs().followUp.map(input => input.inputId)).toEqual([
          "keep",
          "cancel",
        ])
      );
      expect((await tracker.cancel("request-cancel", scope)).target).toMatchObject({
        state: "canceled",
        delivered: false,
        terminal: true,
      });
      expect(session.getQueuedInputs().followUp.map(input => input.inputId)).toEqual(["keep"]);
      release.resolve();
      expect(await tracker.wait("request-root", scope)).toMatchObject({
        state: "completed",
        delivered: true,
      });
      expect(await tracker.wait("request-keep", scope)).toMatchObject({
        state: "completed",
        delivered: true,
      });
      expect(delivered()).toEqual(["root", "keep"]);
      expect(
        events.some(
          event =>
            event.type === "message_start" &&
            event.message.role === "custom" &&
            event.message.customType === "extension-owned"
        )
      ).toBe(true);
    } finally {
      release.resolve();
    }
  });

  it("取消一个等待输入钩子的请求不会停止另一个输入，迟到结果不能重启原请求", async () => {
    const entered = barrier(),
      release = barrier();
    const { faux, tracker, submit, delivered, session } = await setup({
      extensions: [
        pi => {
          pi.on("input", async event => {
            if (event.text === "slow") {
              entered.resolve();
              await release.promise;
            }
          });
        },
      ],
    });
    faux.setResponses([fauxAssistantMessage([fauxText("new input")])]);
    try {
      submit("slow", "slow");
      await entered.promise;
      submit("next", "next");
      expect((await tracker.cancel("request-slow", scope)).target.state).toBe("canceled");
      expect((await tracker.wait("request-next", scope)).state).toBe("completed");
      release.resolve();
      await session.waitForIdle();
      expect(delivered()).toEqual(["next"]);
    } finally {
      release.resolve();
    }
  });

  it("插话已经进入共享运行时拒绝单独撤回，原运行仍可继续完成", async () => {
    const first = barrier(),
      second = barrier(),
      firstRelease = barrier(),
      secondRelease = barrier();
    let executions = 0;
    const tool = blockingTool(first, firstRelease);
    tool.execute = async () => {
      const index = executions++;
      (index === 0 ? first : second).resolve();
      await (index === 0 ? firstRelease : secondRelease).promise;
      return { content: [{ type: "text", text: "released" }], details: undefined };
    };
    const { faux, tracker, submit, delivered } = await setup({ tools: [tool] });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("blocker", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("blocker", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("done")]),
    ]);
    try {
      submit("root", "start");
      await first.promise;
      submit("steer", "continue", { delivery: "steer" });
      await vi.waitFor(() => expect(tracker.status("request-steer", scope).state).toBe("queued"));
      firstRelease.resolve();
      await second.promise;
      await expect(tracker.cancel("request-steer", scope)).rejects.toMatchObject({
        code: "CANCEL_TOO_LATE",
        executionState: "unknown",
      });
      expect(tracker.status("request-root", scope).terminal).toBe(false);
      secondRelease.resolve();
      expect((await tracker.wait("request-root", scope)).state).toBe("completed");
      expect((await tracker.wait("request-steer", scope)).state).toBe("completed");
      expect(delivered()).toEqual(["root", "steer"]);
    } finally {
      firstRelease.resolve();
      secondRelease.resolve();
    }
  });

  it("启动钩子中取消后不会发送模型输入或提交迟到系统提示", async () => {
    const entered = barrier(),
      release = barrier();
    const { faux, tracker, submit, delivered } = await setup({
      extensions: [
        pi => {
          pi.on("before_agent_start", async event => {
            if (event.messageType !== "user" || event.prompt !== "slow") return;
            entered.resolve();
            await release.promise;
            return { systemPrompt: "late prompt must not commit" };
          });
        },
      ],
    });
    faux.setResponses([fauxAssistantMessage([fauxText("next")])]);
    try {
      submit("slow", "slow");
      await entered.promise;
      expect((await tracker.cancel("request-slow", scope)).target).toMatchObject({
        terminal: true,
        delivered: false,
        state: "canceled",
      });
      submit("next", "next");
      expect((await tracker.wait("request-next", scope)).state).toBe("completed");
      release.resolve();
      expect(delivered()).toEqual(["next"]);
    } finally {
      release.resolve();
    }
  });

  it("取消整轮拥有者明确退回尚未送达的受管输入，保留扩展自有队列", async () => {
    const entered = barrier(),
      release = barrier();
    const { session, faux, tracker, submit, delivered } = await setup({
      tools: [blockingTool(entered, release)],
    });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("blocker", {})], { stopReason: "toolUse" }),
    ]);
    try {
      submit("root", "start");
      await entered.promise;
      submit("later", "same", { delivery: "followUp" });
      await session.sendCustomMessage(
        { customType: "extension-owned", content: "preserve", display: true },
        { deliverAs: "followUp" }
      );
      await vi.waitFor(() => expect(tracker.status("request-later", scope).state).toBe("queued"));
      const cancellation = tracker.cancel("request-root", scope);
      release.resolve();
      expect((await cancellation).target).toMatchObject({
        state: "canceled",
        returnedInputs: [{ requestId: "request-later", inputId: "later" }],
      });
      expect(tracker.status("request-later", scope)).toMatchObject({
        state: "returned",
        delivered: false,
        terminal: true,
      });
      expect(session.agent.hasQueuedMessages()).toBe(true);
      expect(delivered()).toEqual(["root"]);
    } finally {
      release.resolve();
    }
  });

  it("等待回执的调用方取消只结束等待，已接收输入仍正常执行", async () => {
    const entered = barrier(),
      release = barrier();
    const { faux, tracker, submit } = await setup({ tools: [blockingTool(entered, release)] });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("blocker", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("done")]),
    ]);
    try {
      submit("root", "start");
      await entered.promise;
      const waiting = new AbortController();
      const pending = tracker.wait("request-root", scope, waiting.signal);
      waiting.abort(new Error("observer stopped"));
      await expect(pending).rejects.toThrow("observer stopped");
      expect(tracker.status("request-root", scope).terminal).toBe(false);
      release.resolve();
      expect((await tracker.wait("request-root", scope)).state).toBe("completed");
    } finally {
      release.resolve();
    }
  });

  it("扩展在排队通知中立即清空队列，输入不会重新入队且等待者收到退回回执", async () => {
    const entered = barrier(),
      release = barrier();
    const { session, faux, tracker, submit, delivered } = await setup({
      tools: [blockingTool(entered, release)],
    });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("blocker", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("done")]),
    ]);
    const remove = session.subscribe(event => {
      if (
        event.type === "queue_update" &&
        event.inputs.followUp.some(input => input.inputId === "returned")
      )
        session.clearQueue();
    });
    try {
      submit("root", "start");
      await entered.promise;
      submit("returned", "same", { delivery: "followUp" });
      expect(await tracker.wait("request-returned", scope)).toMatchObject({
        state: "returned",
        delivered: false,
        terminal: true,
      });
      expect(session.agent.hasQueuedMessages()).toBe(false);
      release.resolve();
      expect((await tracker.wait("request-root", scope)).state).toBe("completed");
      expect(delivered()).toEqual(["root"]);
    } finally {
      remove();
      release.resolve();
    }
  });

  it("接收后但尚未分派时发生全局停止，不会启动新一轮", async () => {
    const { session, tracker, submit, delivered } = await setup();
    submit("root", "start");
    await session.abort();
    expect(await tracker.wait("request-root", scope)).toMatchObject({
      state: "interrupted",
      terminal: true,
      delivered: false,
    });
    expect(delivered()).toEqual([]);
  });

  it("结算时延后输入保留各自异步上下文，一个命令失败不会丢掉后一个命令", async () => {
    const attribution = new AsyncLocalStorage<string>();
    const observed: string[] = [];
    let firstSettled = true;
    const firstDispatched = barrier(),
      secondDispatched = barrier();
    const state: Awaited<ReturnType<typeof setup>> = await setup({
      extensions: [
        pi => {
          pi.registerCommand("fail", {
            description: "controlled error",
            handler: async () => {
              observed.push(attribution.getStore() ?? "missing");
              throw new Error("actual command failure");
            },
          });
          pi.registerCommand("keep", {
            description: "next command",
            handler: async () => {
              observed.push(attribution.getStore() ?? "missing");
            },
          });
          pi.on("agent_settled", async () => {
            if (!firstSettled) return;
            firstSettled = false;
            attribution.run("first-submission", () =>
              state.submit("fail", "/fail", {}, options => {
                firstDispatched.resolve();
                return state.session.prompt("/fail", options);
              })
            );
            attribution.run("second-submission", () =>
              state.submit("keep", "/keep", {}, options => {
                secondDispatched.resolve();
                return state.session.prompt("/keep", options);
              })
            );
            await Promise.all([firstDispatched.promise, secondDispatched.promise]);
          });
        },
      ],
    });
    state.faux.setResponses([fauxAssistantMessage([fauxText("root complete")])]);
    await state.session.prompt("root");
    expect(await state.tracker.wait("request-fail", scope)).toMatchObject({
      state: "failed",
      terminal: true,
      failure: { message: "actual command failure" },
    });
    expect(await state.tracker.wait("request-keep", scope)).toMatchObject({
      state: "handled",
      terminal: true,
    });
    expect(observed).toEqual(["first-submission", "second-submission"]);
  });

  it("同一代次的输入身份不能重复消费，旧会话查询不能改归新资料库", async () => {
    const { faux, tracker, submit, session } = await setup();
    faux.setResponses([fauxAssistantMessage([fauxText("done")])]);
    submit("root", "start");
    await tracker.wait("request-root", scope);
    expect(() => tracker.status("request-root", { ...scope, workspaceId: "library-b" })).toThrow(
      "该会话代次"
    );
    expect(() => submit("root", "start again")).toThrow("身份已经使用");
    expect(() =>
      tracker.submit(
        session,
        { inputId: "root", text: "another delivery", attachments: [], delivery: "normal" },
        { ...stamp("root"), requestId: "another-request" },
        options => session.prompt("another delivery", options)
      )
    ).toThrow("输入身份已经使用");
  });
});
