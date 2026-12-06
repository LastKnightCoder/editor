import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { extractPromptExchange, readPromptExchanges } from "../chat-prompt-exchanges";
import type { PiTranscriptEntry } from "../pi-session-transcript";

const entry = (
  id: string,
  role: "user" | "assistant" | "toolResult",
  content: unknown,
  timestamp = 1000
): PiTranscriptEntry =>
  ({
    type: "message",
    id,
    parentId: null,
    timestamp: new Date(timestamp).toISOString(),
    message: { role, content, timestamp },
  }) as unknown as PiTranscriptEntry;

describe("extractPromptExchange", () => {
  it("提取用户提问与紧邻的助手文本回复，跳过纯工具调用消息", () => {
    const entries: PiTranscriptEntry[] = [
      entry("m1", "user", [{ type: "text", text: "为什么 AI 建议难转化成行动？" }], 2000),
      entry("m2", "assistant", [{ type: "toolCall", name: "search" }], 2100),
      entry("m3", "toolResult", "ok", 2200),
      entry("m4", "assistant", [{ type: "text", text: "因为点击行动后上下文丢失了。" }], 2300),
      entry("m5", "user", "下一轮问题", 3000),
    ];

    const result = extractPromptExchange(entries, {
      sessionId: "s1",
      messageId: "m1",
      text: "兜底提问",
      time: 1000,
    });

    expect(result).toEqual({
      sessionId: "s1",
      messageId: "m1",
      time: 2000,
      question: "为什么 AI 建议难转化成行动？",
      answer: "因为点击行动后上下文丢失了。",
      available: true,
    });
  });

  it("原会话转录缺失或消息已被删时单条降级返回提问原文且 available=false", () => {
    const result = extractPromptExchange([], {
      sessionId: "deleted-session",
      messageId: "missing",
      text: "旧提问文本",
      time: 5000,
    });

    expect(result).toEqual({
      sessionId: "deleted-session",
      messageId: "missing",
      time: 5000,
      question: "旧提问文本",
      answer: "",
      available: false,
    });
  });

  it("紧接着进入下一轮用户消息（助手未回复）时不串读后续轮次的回答", () => {
    const entries: PiTranscriptEntry[] = [
      entry("m1", "user", "第一问", 1000),
      entry("m2", "user", "第二问", 2000),
      entry("m3", "assistant", "第二问的回答", 2500),
    ];

    const result = extractPromptExchange(entries, {
      sessionId: "s1",
      messageId: "m1",
      text: "第一问",
      time: 1000,
    });

    expect(result.available).toBe(true);
    expect(result.answer).toBe("");
  });
});

it("工具调用前的过渡语不替代最终回答，后续用户轮次不串入摘录", () => {
  const result = extractPromptExchange(
    [
      entry("u", "user", "问题"),
      entry("p", "assistant", [
        { type: "text", text: "我先查一下。" },
        { type: "toolCall", name: "search" },
      ]),
      entry("t", "toolResult", "资料"),
      entry("a", "assistant", "最终结论"),
      entry("u2", "user", "下一问"),
      entry("a2", "assistant", "下一轮回答"),
    ],
    { sessionId: "s", messageId: "u", text: "问题", time: 1 }
  );
  expect(result.answer).toBe("最终结论");
});

it("坏记录逐项降级，路径式身份不会触发文件读取，批次与摘录有界", () => {
  const db = new Database(":memory:");
  try {
    const result = readPromptExchanges(db, [
      null,
      { sessionId: "../outside", messageId: "m", text: "旧提问", time: 1 },
      { sessionId: "s", messageId: "m", text: "保留提问", time: 1 },
    ]);
    expect(result.map(item => item.available)).toEqual([false, false, false]);
    expect(result[2].question).toBe("保留提问");
    const huge = extractPromptExchange(
      [entry("u", "user", "问".repeat(10000)), entry("a", "assistant", "答".repeat(10000))],
      { sessionId: "s", messageId: "u", text: "问题", time: 1 }
    );
    expect(huge.question.length).toBeLessThan(10000);
    expect(huge.answer.length).toBeLessThan(10000);
    expect(
      readPromptExchanges(
        db,
        Array.from({ length: 1000 }, () => null)
      ).length
    ).toBeLessThan(1000);
  } finally {
    db.close();
  }
});
