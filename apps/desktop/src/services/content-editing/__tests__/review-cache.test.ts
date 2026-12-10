import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ContentEditProposalRecord, ContentEditReviewSessionRecord } from "../types";

const transport = vi.hoisted(() => ({ migrate: vi.fn(), remove: vi.fn() }));
const readIndex = (key: string) => {
  const raw = localStorage.getItem(key);
  if (raw === null) throw new Error(`缺少持久化索引：${key}`);
  return JSON.parse(raw);
};
vi.mock("@/commands/cache", () => ({
  migrateContentEditCaches: transport.migrate,
  deleteCacheFile: transport.remove,
  readCacheFile: vi.fn(),
  writeCacheFile: vi.fn(),
}));

const proposal = (id: string, updatedAt = Date.now()): ContentEditProposalRecord => ({
  databaseName: "library",
  proposalId: id,
  conversationKey: "chat",
  contentId: 1,
  sourceToolName: "apply_content_edit_operations",
  status: "applied",
  beforeMarkdown: "应保留在磁盘上的旧文",
  beforeHash: "before",
  afterHash: "after",
  snapshotId: "snapshot",
  snapshotSource: "database",
  targetSource: "explicit",
  proposalFilePath: `content-edit/proposals/${id}.json`,
  diffSummary: { patchCount: 1, insertedChars: 2, deletedChars: 2, changePreviews: [] },
  patches: [
    {
      operationId: "replace",
      op: "replace",
      start: 0,
      end: 2,
      beforeText: "旧文",
      afterText: "新文",
      charDelta: 0,
    },
  ],
  feedbackHistory: ["应保留的修改意见"],
  createdAt: updatedAt,
  updatedAt,
});

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  transport.migrate.mockReset().mockResolvedValue(undefined);
  transport.remove.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it("旧正文迁移失败时保留原索引，重试成功后才移除大字段并保留撤销关联", async () => {
  const legacy = proposal("legacy");
  const checkpoints = {
    checkpoint: {
      checkpointId: "checkpoint",
      proposalId: legacy.proposalId,
      contentId: 1,
      filePath: "content-edit/checkpoints/checkpoint.json",
      beforeHash: "before",
      afterHash: "after",
      createdAt: legacy.createdAt,
      updatedAt: legacy.updatedAt,
    },
  };
  const raw = JSON.stringify({ version: 1, state: { proposals: { legacy }, checkpoints } });
  localStorage.setItem("content-edit-review-session", raw);
  transport.migrate.mockRejectedValueOnce(new Error("磁盘暂不可用"));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { ensureContentEditReviewReady, useContentEditReviewStore: store } =
    await import("../proposal-store");
  await expect(ensureContentEditReviewReady()).rejects.toThrow("历史提案缓存暂时无法读取");
  expect(localStorage.getItem("content-edit-review-session")).toBe(raw);
  expect(store.getState().proposals.legacy).toBeUndefined();
  await ensureContentEditReviewReady();
  const saved = readIndex("content-edit-review-session");
  expect(saved.state.proposals.legacy).toMatchObject({
    proposalId: legacy.proposalId,
    proposalFilePath: legacy.proposalFilePath,
  });
  expect(saved.state.proposals.legacy).not.toHaveProperty("beforeMarkdown");
  expect(saved.state.proposals.legacy).not.toHaveProperty("patches");
  expect(saved.state.proposals.legacy).not.toHaveProperty("feedbackHistory");
  expect(store.getState().checkpoints).toEqual(checkpoints);
});

it("旧审阅会话去掉正文、diff 与完整输入后仍能按原工具调用定位和提交意见", async () => {
  const legacy = proposal("legacy");
  const record: ContentEditReviewSessionRecord = {
    sessionId: "review",
    toolCallId: "tool",
    toolName: legacy.sourceToolName,
    conversationKey: legacy.conversationKey,
    proposalId: legacy.proposalId,
    rawInput: JSON.stringify({ document: legacy.beforeMarkdown }),
    payload: { ...legacy, kind: "content-edit-proposal", proposedMarkdown: "修改后的整篇正文" },
    status: "pending",
    createdAt: legacy.createdAt,
    updatedAt: legacy.updatedAt,
  };
  localStorage.setItem(
    "content-edit-review-tool-session",
    JSON.stringify({ version: 1, state: { records: { review: record } } })
  );
  const { useContentEditReviewSessionStore: store } = await import("../review-session-store");
  expect(
    store.getState().findRecordByExecution({ toolCallId: "tool", rawInput: record.rawInput })
      ?.proposalId
  ).toBe(legacy.proposalId);
  const decision = {
    action: "feedback" as const,
    feedback: "新的修改意见",
    submittedAt: Date.now(),
  };
  expect(store.getState().submitDecisionByExecution({ toolCallId: "tool" }, decision)).toBe(
    "stored"
  );
  expect(store.getState().records.review.decision).toEqual(decision);
  const saved = readIndex("content-edit-review-tool-session");
  expect(saved.state.records.review.payload).not.toHaveProperty("beforeMarkdown");
  expect(saved.state.records.review.payload).not.toHaveProperty("proposedMarkdown");
  expect(saved.state.records.review.payload.patches).toEqual([]);
  expect(saved.state.records.review.rawInput).not.toContain(legacy.beforeMarkdown);
});

it("淘汰已结束的历史及检查点，保留待处理、未确认、正在撤销和其他库的记录，删除失败可重试", async () => {
  const timestamp = Date.now();
  const old = timestamp - 365 * 86400000;
  const { ensureContentEditReviewReady, useContentEditReviewStore: store } =
    await import("../proposal-store");
  await ensureContentEditReviewReady();
  const { cleanupContentEditHistory, retainContentEditProposal } =
    await import("../review-history");
  const records = [
    proposal("expired", old),
    proposal("fresh", timestamp),
    { ...proposal("pending", old), status: "pending_review" as const },
    { ...proposal("uncertain", old), commitPending: true },
    { ...proposal("partial", old), pendingSuggestions: true },
    proposal("restoring", old),
    { ...proposal("other-library", old), databaseName: "other" },
  ];
  for (const item of records) store.getState().upsertProposal(item);
  store.getState().upsertCheckpoint({
    checkpointId: "checkpoint",
    databaseName: "library",
    proposalId: "expired",
    contentId: 1,
    filePath: "content-edit/checkpoints/checkpoint.json",
    beforeHash: "before",
    afterHash: "after",
    createdAt: old,
    updatedAt: old,
  });
  const release = retainContentEditProposal("restoring");
  transport.remove.mockRejectedValueOnce(new Error("文件暂时被占用"));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await cleanupContentEditHistory("library", timestamp);
  expect(store.getState().proposals.expired).toBeUndefined();
  expect(store.getState().checkpoints.checkpoint).toBeUndefined();
  for (const id of ["fresh", "pending", "uncertain", "partial", "restoring", "other-library"])
    expect(store.getState().proposals[id]?.proposalId).toBe(id);
  expect(store.getState().garbage).toContainEqual({
    databaseName: "library",
    filePath: "content-edit/proposals/expired.json",
  });
  release();
  await cleanupContentEditHistory("library", timestamp);
  expect(store.getState().proposals.restoring).toBeUndefined();
  expect(store.getState().garbage).toEqual([]);
});
