import { beforeEach, describe, expect, it, vi } from "vitest";
import { importFromMarkdown } from "@/utils/markdown";
import {
  applyContentEditProposal,
  createPendingContentEditReview,
  createContentEditProposal,
  getContentEditReviewSessionStore,
  restoreContentCheckpoint,
  submitContentEditReviewDecisionByExecution,
  useContentEditReviewSessionStore,
  useContentEditReviewStore,
} from "../review-session";
import { createContentSnapshot } from "../snapshot";
import { writeCacheFile } from "@/commands/cache";

const cacheFiles = new Map<string, unknown>();
let currentContent = importFromMarkdown("hello world");

vi.mock("@/commands/cache", () => ({
  writeCacheFile: vi.fn(async (filePath: string, data: unknown) => {
    cacheFiles.set(filePath, data);
  }),
  readCacheFile: vi.fn(async (filePath: string) => cacheFiles.get(filePath)),
  cacheFileExists: vi.fn(async (filePath: string) => cacheFiles.has(filePath)),
  deleteCacheFile: vi.fn(async (filePath: string) => {
    cacheFiles.delete(filePath);
  }),
  migrateContentEditCaches: vi.fn(),
}));

vi.mock("../resolver", () => ({
  resolveContentTarget: vi.fn(async () => ({
    contentId: 1,
    source: "active-session",
  })),
  loadSnapshotForContent: vi.fn(async () => ({
    snapshot: createContentSnapshot(currentContent, "active-session"),
    source: "active-session",
  })),
}));

vi.mock("../persist", () => ({
  persistContentFromMarkdown: vi.fn(async ({ contentId, markdown }) => {
    currentContent = importFromMarkdown(markdown);
    return {
      updated: {
        id: contentId,
        updateTime: Date.now(),
        count: markdown.length,
      },
      content: currentContent,
    };
  }),
  persistContentValue: vi.fn(async ({ contentId, content }) => {
    currentContent = content;
    return {
      updated: {
        id: contentId,
        updateTime: Date.now(),
        count: JSON.stringify(content).length,
      },
      content,
    };
  }),
}));

vi.mock("../active-editor-session", () => ({
  getActiveEditingSessionByContentId: vi.fn(() => ({
    id: "session-1",
    selection: null,
  })),
  updateActiveEditingSessionContent: vi.fn(),
}));

const resetReviewStore = () => {
  useContentEditReviewStore.setState({
    proposals: {},
    checkpoints: {},
  });
  useContentEditReviewSessionStore.setState({
    records: {},
  });
  localStorage.removeItem("content-edit-review-session");
  localStorage.removeItem("content-edit-review-tool-session");
};

const nextTick = () => new Promise(resolve => setTimeout(resolve, 0));

describe("content-editing/review-session", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    currentContent = importFromMarkdown("hello world");
    cacheFiles.clear();
    resetReviewStore();
  });

  it("应生成提案、应用提案并建立检查点，再支持恢复", async () => {
    const created = await createContentEditProposal({
      conversationKey: "main-chat:1",
      sourceToolName: "replace_content_by_text",
      operations: [
        {
          id: "replace-world",
          op: "replace",
          locator: {
            kind: "markdown-range",
            start: { line: 0, ch: 6 },
            end: { line: 0, ch: 11 },
          },
          text: "tau",
        },
      ],
    });

    expect(created.success).toBe(true);
    if (!created.success) {
      throw new Error("expected create success");
    }

    const proposalId = created.proposal.proposalId;
    expect(created.proposal.status).toBe("pending_review");
    expect(cacheFiles.size).toBe(1);

    const applied = await applyContentEditProposal({ proposalId });
    expect(applied.success).toBe(true);
    if (!applied.success || !applied.checkpoint) {
      throw new Error("expected apply success and checkpoint");
    }

    expect(applied.proposal.status).toBe("applied");
    expect(applied.checkpoint.beforeHash).toBe(
      createContentSnapshot(importFromMarkdown("hello world"), "active-session").hash
    );
    expect(createContentSnapshot(currentContent, "active-session").markdown.trim()).toBe(
      "hello tau"
    );

    const restored = await restoreContentCheckpoint({
      checkpointId: applied.checkpoint.checkpointId,
    });
    expect(restored.success).toBe(true);
    if (!restored.success) {
      throw new Error("expected restore success");
    }

    expect(createContentSnapshot(currentContent, "active-session").markdown.trim()).toBe(
      "hello world"
    );
    expect(restored.proposal?.status).toBe("restored");
  });

  it("应创建待审会话，并在用户确认应用后返回结构化工具结果", async () => {
    const created = await createContentEditProposal({
      conversationKey: "main-chat:404",
      sourceToolName: "replace_content_by_text",
      operations: [
        {
          id: "replace-world",
          op: "replace",
          locator: {
            kind: "markdown-range",
            start: { line: 0, ch: 6 },
            end: { line: 0, ch: 11 },
          },
          text: "tau",
        },
      ],
    });

    expect(created.success).toBe(true);
    if (!created.success) {
      throw new Error("expected create success");
    }

    const executionPromise = createPendingContentEditReview({
      context: {
        toolCallId: "tool-call-1",
        toolName: "replace_content_by_text",
        source: "content-edit-tools",
        conversationKey: "main-chat:404",
      },
      proposal: created.proposal,
    });
    await nextTick();

    const session = Object.values(getContentEditReviewSessionStore().records)[0];
    expect(session?.status).toBe("pending");

    const submitResult = submitContentEditReviewDecisionByExecution(
      {
        toolCallId: "tool-call-1",
        timestamp: session.createdAt,
      },
      {
        action: "apply",
        submittedAt: Date.now(),
      }
    );
    expect(submitResult).toBe("resolved");

    const result = await executionPromise;
    expect(JSON.parse(result.content)).toMatchObject({
      type: "content-edit-review-result",
      action: "applied",
      contentId: 1,
    });
    expect(
      useContentEditReviewStore.getState().proposals[created.proposal.proposalId]?.status
    ).toBe("applied");
  });

  it("应在用户提交修改意见后返回 feedback 结果并保留反馈内容", async () => {
    const created = await createContentEditProposal({
      conversationKey: "main-chat:2",
      sourceToolName: "replace_content_by_text",
      operations: [
        {
          id: "replace-world",
          op: "replace",
          locator: {
            kind: "markdown-range",
            start: { line: 0, ch: 6 },
            end: { line: 0, ch: 11 },
          },
          text: "tau",
        },
      ],
    });

    expect(created.success).toBe(true);
    if (!created.success) {
      throw new Error("expected create success");
    }

    const executionPromise = createPendingContentEditReview({
      context: {
        toolCallId: "tool-call-2",
        toolName: "replace_content_by_text",
        source: "content-edit-tools",
        conversationKey: "main-chat:2",
      },
      proposal: created.proposal,
    });
    await nextTick();

    const session = Object.values(getContentEditReviewSessionStore().records).find(
      item => item.toolCallId === "tool-call-2"
    );
    expect(session?.payload.proposedMarkdown?.trim()).toBe("hello tau");

    submitContentEditReviewDecisionByExecution(
      {
        toolCallId: "tool-call-2",
        timestamp: session?.createdAt,
      },
      {
        action: "feedback",
        feedback: "请更简洁一些",
        submittedAt: Date.now(),
      }
    );

    const result = await executionPromise;
    expect(JSON.parse(result.content)).toMatchObject({
      type: "content-edit-review-result",
      action: "feedback",
      feedback: "请更简洁一些",
    });
    expect(cacheFiles.get(created.proposal.proposalFilePath)).toMatchObject({
      feedbackHistory: ["请更简洁一些"],
    });
  });

  it("replace 场景的 diff summary 应分别累计新增与删除字符", async () => {
    currentContent = importFromMarkdown("hello world");

    const created = await createContentEditProposal({
      conversationKey: "main-chat:summary",
      sourceToolName: "replace_content_by_text",
      operations: [
        {
          id: "replace-world",
          op: "replace",
          locator: {
            kind: "markdown-range",
            start: { line: 0, ch: 6 },
            end: { line: 0, ch: 11 },
          },
          text: "tau note",
        },
      ],
    });

    expect(created.success).toBe(true);
    if (!created.success) {
      throw new Error("expected create success");
    }

    expect(created.proposal.diffSummary.insertedChars).toBe(8);
    expect(created.proposal.diffSummary.deletedChars).toBe(5);
  });

  it("长正文在受限索引存储下仍可审阅、应用和撤销，重载后从磁盘恢复完整 diff", async () => {
    // 用户曾因提案反复复制全文耗尽 localStorage，连局部修改也无法提交。
    const original = "规则".repeat(6000);
    currentContent = importFromMarkdown(original);
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      name,
      value
    ) {
      if (name.startsWith("content-edit-") && value.length > 8192)
        throw new DOMException("索引配额已满", "QuotaExceededError");
      return setItem.call(this, name, value);
    });
    const created = await createContentEditProposal({
      databaseName: "library",
      conversationKey: "long-note",
      sourceToolName: "apply_content_edit_operations",
      operations: [
        {
          op: "replace",
          locator: { kind: "markdown-range", start: { line: 0, ch: 0 }, end: { line: 0, ch: 2 } },
          text: "约定",
        },
      ],
    });
    if (!created.success) throw new Error("expected create success");
    await useContentEditReviewStore.persist.rehydrate();
    const proposal = useContentEditReviewStore.getState().proposals[created.proposal.proposalId];
    expect(proposal).not.toHaveProperty("beforeMarkdown");
    expect(proposal).not.toHaveProperty("patches");
    const pending = createPendingContentEditReview({
      proposal,
      context: {
        toolCallId: "long-edit",
        toolName: "apply_content_edit_operations",
        source: "content-edit-tools",
      },
    });
    await vi.waitFor(() =>
      expect(
        Object.values(getContentEditReviewSessionStore().records).some(
          record => record.toolCallId === "long-edit"
        )
      ).toBe(true)
    );
    const session = Object.values(getContentEditReviewSessionStore().records).find(
      record => record.toolCallId === "long-edit"
    );
    expect(session?.payload.beforeMarkdown?.trim()).toBe(original);
    expect(session?.payload.patches[0]).toMatchObject({ beforeText: "规则", afterText: "约定" });
    for (const key of ["content-edit-review-session", "content-edit-review-tool-session"])
      expect(localStorage.getItem(key)).not.toContain(original);
    submitContentEditReviewDecisionByExecution(
      { toolCallId: "long-edit" },
      { action: "apply", submittedAt: Date.now() }
    );
    const result = JSON.parse((await pending).content);
    expect(result.action).toBe("applied");
    expect(createContentSnapshot(currentContent, "active-session").markdown.trim()).toBe(
      "约定" + original.slice(2)
    );
    expect((await restoreContentCheckpoint({ checkpointId: result.checkpointId })).success).toBe(
      true
    );
    expect(createContentSnapshot(currentContent, "active-session").markdown.trim()).toBe(original);
  });

  it("磁盘缓存写入失败时不创建提案或改动正文", async () => {
    vi.mocked(writeCacheFile).mockRejectedValueOnce(new Error("磁盘已满"));
    await expect(
      createContentEditProposal({
        sourceToolName: "apply_content_edit_operations",
        operations: [{ op: "replace", locator: { kind: "full-document" }, text: "不能写入的正文" }],
      })
    ).rejects.toThrow("磁盘已满");
    expect(Object.values(useContentEditReviewStore.getState().proposals)).toEqual([]);
    expect(createContentSnapshot(currentContent, "active-session").markdown.trim()).toBe(
      "hello world"
    );
  });

  it("索引存储配额耗尽时不把已提交的正文修改报告为失败", async () => {
    const created = await createContentEditProposal({
      sourceToolName: "apply_content_edit_operations",
      operations: [
        {
          op: "replace",
          locator: { kind: "markdown-range", start: { line: 0, ch: 6 }, end: { line: 0, ch: 11 } },
          text: "saved",
        },
      ],
    });
    if (!created.success) throw new Error("expected create success");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("配额已满", "QuotaExceededError");
    });
    const applied = await applyContentEditProposal({ proposalId: created.proposal.proposalId });
    expect(applied.success).toBe(true);
    expect(createContentSnapshot(currentContent, "active-session").markdown.trim()).toBe(
      "hello saved"
    );
    if (!applied.success || !applied.checkpoint) throw new Error("expected checkpoint");
    expect(
      (await restoreContentCheckpoint({ checkpointId: applied.checkpoint.checkpointId })).success
    ).toBe(true);
    expect(createContentSnapshot(currentContent, "active-session").markdown.trim()).toBe(
      "hello world"
    );
  });
});
