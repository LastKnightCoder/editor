/**
 * desktopMessagesToPi 的用户消息转换：读不到的图片换成文字占位，不能整条丢
 * （老对话迁移时不下载远程图，只发了一张图的用户消息原来会消失，前后两条回答连成一条）。
 */
import { describe, expect, it, vi } from "vitest";
import type { RequestMessage } from "@/types";
import { agentEditSignal } from "../agent-run-events";
import { desktopMessagesToPi, PiToolCallBridge } from "../pi-session-bridge";
import { must } from "../../test-support";
import { withPiHostExecution } from "../pi-host-tool";

const user = (content: RequestMessage["content"]) => ({ role: "user", content }) as RequestMessage;

it("成功结果将展示元数据放入 details，模型仅收到 content", async () => {
  const bridge = new PiToolCallBridge({ isDestroyed: () => false, send: () => {} }, "s");
  const tool = bridge.toToolDefinitions([{ name: "tool", description: "工具", parameters: {} }])[0];
  const pending = tool.execute("call", {}, new AbortController().signal);
  const metadata = { render: { rendererKey: "tool", version: 1, payload: { label: "展示" } } };
  bridge.handleResult("call", { content: "模型文本", metadata });
  await expect(pending).resolves.toEqual({
    content: [{ type: "text", text: "模型文本" }],
    details: metadata,
  });
});

it("中止会通知真实执行端，迟到结果不复活已取消调用", async () => {
  const send = vi.fn();
  const bridge = new PiToolCallBridge({ isDestroyed: () => false, send }, "s");
  const tool = bridge.toToolDefinitions([{ name: "tool", description: "工具", parameters: {} }])[0];
  const controller = new AbortController();
  const result = tool.execute("call", {}, controller.signal);
  controller.abort();
  bridge.handleResult("call", { content: "迟到" });
  await expect(result).rejects.toThrow("中止");
  expect(send.mock.calls.map(call => call[0])).toEqual(["pi-tool-call", "pi-tool-cancel"]);
});

it("工具桥传递不可变的原生执行身份，中止与原调用仍使用同一份快照", async () => {
  const sent: { channel: string; payload: unknown }[] = [];
  const bridge = new PiToolCallBridge(
    {
      isDestroyed: () => false,
      send: (channel, payload) => {
        sent.push({ channel, payload });
      },
    },
    "host"
  );
  const [tool] = bridge.toToolDefinitions([{ name: "tool", description: "tool", parameters: {} }]);
  const controller = new AbortController();
  const execution = {
    runtimeId: "runtime",
    generation: "process",
    workspaceId: "original",
    sessionId: "native",
    epoch: "original-open",
    requestId: "request",
    inputId: "input",
  };
  const original = { ...execution };
  const pending = withPiHostExecution(execution, () => tool.execute("call", {}, controller.signal));
  execution.workspaceId = "later-selected";
  execution.epoch = "later-open";
  controller.abort();
  await expect(pending).rejects.toThrow("中止");
  expect(sent.map(packet => packet.channel)).toEqual(["pi-tool-call", "pi-tool-cancel"]);
  for (const packet of sent) expect(packet.payload).toMatchObject({ execution: original });
});

it("正文工具中止时同步撤销主进程写入信号", async () => {
  const send = vi.fn();
  const bridge = new PiToolCallBridge({ isDestroyed: () => false, send }, "s");
  const [tool] = bridge.toToolDefinitions([
    { name: "apply_content_edit_operations", description: "修改正文", parameters: {} },
  ]);
  const controller = new AbortController();
  const pending = tool.execute("call", {}, controller.signal);
  const { executionId } = send.mock.calls[0][1];
  const signal = agentEditSignal(executionId);
  expect(signal.aborted).toBe(false);
  controller.abort();
  expect(signal.aborted).toBe(true);
  expect(agentEditSignal(executionId).aborted).toBe(true);
  await expect(pending).rejects.toThrow("中止");
});

it("参数错误、MCP 错误和执行异常均拒绝工具调用，pi 才会标记失败", async () => {
  const bridge = new PiToolCallBridge({ isDestroyed: () => false, send: () => {} }, "s");
  const tool = bridge.toToolDefinitions([{ name: "tool", description: "工具", parameters: {} }])[0];
  for (const result of [
    { content: "参数错误", isError: true },
    { content: "远端错误", metadata: { isError: true } },
  ]) {
    const pending = tool.execute("call", {}, new AbortController().signal);
    bridge.handleResult("call", result);
    await expect(pending).rejects.toThrow(result.content);
  }
  const pending = tool.execute("call", {}, new AbortController().signal);
  bridge.handleError("call", "磁盘错误");
  await expect(pending).rejects.toThrow("磁盘错误");
});

it("同一 toolCallId 重用时，旧执行的迟到错误与结果不会污染新执行", async () => {
  const send = vi.fn();
  const bridge = new PiToolCallBridge({ isDestroyed: () => false, send }, "s");
  const tool = bridge.toToolDefinitions([{ name: "tool", description: "工具", parameters: {} }])[0];
  const firstController = new AbortController();
  const first = tool.execute("reused", {}, firstController.signal);
  const oldId = send.mock.calls[0][1].executionId;
  firstController.abort();
  await expect(first).rejects.toThrow("中止");
  const second = tool.execute("reused", {}, new AbortController().signal);
  const nextId = must(send.mock.calls.at(-1), "send.mock.calls.at(-1)")[1].executionId;
  bridge.handleError("reused", "旧错误", oldId);
  bridge.handleResult("reused", { content: "旧结果" }, oldId);
  bridge.handleResult("reused", { content: "新结果" }, nextId);
  await expect(second).resolves.toMatchObject({ content: [{ type: "text", text: "新结果" }] });
});

it("同一工具调用身份并发出现时，取消旧执行不会丢掉新执行的进度与结果", async () => {
  const packets: Array<{ channel: string; payload: { executionId?: string } }> = [];
  const bridge = new PiToolCallBridge(
    {
      isDestroyed: () => false,
      send: (channel, payload) => {
        packets.push({ channel, payload });
      },
    },
    "same-host"
  );
  const [tool] = bridge.toToolDefinitions([{ name: "tool", description: "tool", parameters: {} }]);
  const first = new AbortController(),
    second = new AbortController();
  const observed: string[] = [];
  const firstResult = tool.execute("shared-id", {}, first.signal).then(
    () => "unexpected success",
    error => error.message as string
  );
  const firstId = packets[0].payload.executionId;
  const secondResult = tool.execute("shared-id", {}, second.signal, update => {
    const details = update.details;
    if (details && typeof details === "object" && "phase" in details)
      observed.push(String(details.phase));
  });
  const secondId = packets[1].payload.executionId;
  try {
    bridge.handleUpdate("shared-id", { phase: "second-progress" }, secondId);
    first.abort();
    expect(await firstResult).toContain("中止");
    bridge.handleError("shared-id", "late first error", firstId);
    bridge.handleResult("shared-id", { content: "second completed" }, secondId);
    expect(observed).toEqual(["second-progress"]);
    await expect(secondResult).resolves.toMatchObject({
      content: [{ type: "text", text: "second completed" }],
    });
    expect(
      packets
        .filter(packet => packet.channel === "pi-tool-cancel")
        .map(packet => packet.payload.executionId)
    ).toEqual([firstId]);
  } finally {
    first.abort();
    second.abort();
    bridge.dispose();
  }
});

describe("desktopMessagesToPi 用户消息", () => {
  it("只有一张远程图、不允许联网：保留这条消息，图换成带地址的文字占位", async () => {
    const [message] = await desktopMessagesToPi(
      [user([{ type: "image", image: "http://example.com/a.webp" } as never])],
      "p",
      "m",
      { allowNetwork: false }
    );
    expect(message).toMatchObject({
      role: "user",
      content: [{ type: "text", text: "[图片：http://example.com/a.webp]" }],
    });
  });

  it("本地图文件已不在：占位说明原文件不可用；data URL 照常转成图片", async () => {
    const messages = await desktopMessagesToPi(
      [
        user([
          { type: "text", text: "看图" },
          { type: "image", image: "tau://missing.png", path: "D:/不存在/missing.png" } as never,
          { type: "image", image: "data:image/png;base64,AAAA" } as never,
        ]),
      ],
      "p",
      "m",
      { allowNetwork: false }
    );
    expect(messages).toHaveLength(1);
    expect(messages[0].content).toEqual([
      { type: "text", text: "看图" },
      { type: "text", text: "[图片（原文件已不可用）]" },
      { type: "image", data: "AAAA", mimeType: "image/png" },
    ]);
  });
});
