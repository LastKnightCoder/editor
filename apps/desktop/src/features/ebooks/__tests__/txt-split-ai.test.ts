import { beforeEach, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({ shot: vi.fn(), cancel: vi.fn() }));
vi.mock("@/commands/piAi", () => ({
  piAiSingleShot: transport.shot,
  piAiCancel: transport.cancel,
}));
vi.mock("@/features/pdfs/reader/pdfQuickAi", () => ({
  resolveDefaultChatModel: () => ({ providerId: "test", modelId: "test" }),
}));

import { generateTxtSplitRuleWithAi } from "../txtSplitAi";
beforeEach(() => {
  transport.shot.mockReset().mockResolvedValue({
    ok: true,
    message: {
      role: "assistant",
      content: [
        {
          type: "text",
          text: JSON.stringify({
            chapterPattern: "^第.+章",
            ruleLabel: "x".repeat(1000),
            explanation: "理由".repeat(1000),
          }),
        },
      ],
    },
  });
  transport.cancel.mockReset().mockResolvedValue(undefined);
});

it("超长文件名、追问摘要和规则名不会突破模型输入及持久化预算", async () => {
  const result = await generateTxtSplitRuleWithAi({
    fileName: "x".repeat(200_000) + ".txt",
    text: "第1章 开端\n正文",
    encoding: "auto",
    mainDbName: "source.db",
    userPrompt: "分章要求".repeat(10_000),
    previous: {
      pattern: "x".repeat(100_000),
      chapterCount: Infinity,
      matchedByRule: true,
      sampleTitles: Array(30).fill("标题".repeat(100_000)),
    },
  });
  const request = transport.shot.mock.calls[0][0];
  // 单次调用的上下文预算包括文件名和追问，不能仅约束书内采样。
  expect(request.system.length + request.messages[0].content.length).toBeLessThan(8000);
  expect(request.source.entityId.length).toBeLessThan(100);
  expect(result.ok).toBe(true);
  expect(result.options?.ruleLabel?.length).toBeLessThanOrEqual(80);
  expect(result.explanation?.length).toBeLessThanOrEqual(240);
});

it("已经取消的会话不发起模型请求", async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await generateTxtSplitRuleWithAi({
    fileName: "book.txt",
    text: "正文",
    encoding: "auto",
    mainDbName: "source.db",
    signal: controller.signal,
  });
  expect(result.aborted).toBe(true);
  expect(transport.shot).not.toHaveBeenCalled();
});
