import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  activeDb: "libA.db",
  diary: {
    getAllDiaryTagSettings: vi.fn(),
    upsertDiaryTagSetting: vi.fn(),
    createDiaryMoment: vi.fn(),
    getDiaryMoment: vi.fn(),
    updateDiarySegment: vi.fn(),
    deleteDiarySegment: vi.fn(),
    deleteDiaryTagSetting: vi.fn(),
    getAllDiarySegmentsFlat: vi.fn(),
  },
  pomodoro: {
    listPomodoroPresets: vi.fn(),
    startPomodoroSession: vi.fn(),
    pausePomodoroSession: vi.fn(),
    summaryPomodoroToday: vi.fn(),
    summaryPomodoroTotal: vi.fn(),
  },
  flashcard: {
    getFlashcardDeck: vi.fn(),
    createFlashcards: vi.fn(),
    getFlashcardsByIds: vi.fn(),
    getFlashcardDiagnosis: vi.fn(),
    invalidateViews: vi.fn(),
  },
  whiteboard: {
    getWhiteboardById: vi.fn(),
    updateWhiteboardMeta: vi.fn(),
    createWhiteboard: vi.fn(),
    deleteWhiteboard: vi.fn(),
    getAllWhiteboards: vi.fn(),
  },
  prepareContentMarkdown: vi.fn(),
}));

vi.mock("@/stores/useSettingStore", () => ({
  default: {
    getState: () => ({ setting: { database: { active: mocks.activeDb } } }),
  },
}));

vi.mock("@/services/editorKit", () => ({
  prepareContentMarkdown: mocks.prepareContentMarkdown,
}));

vi.mock("@/commands/diary", () => mocks.diary);

vi.mock("@/commands/pomodoro", () => ({
  ...mocks.pomodoro,
  advancePomodoroPhase: vi.fn(),
  archivePomodoroPreset: vi.fn(),
  createPomodoroPreset: vi.fn(),
  deletePomodoroPreset: vi.fn(),
  getActivePomodoroSession: vi.fn(),
  getBackgroundSound: vi.fn(),
  listPomodoroSessions: vi.fn(),
  resumePomodoroSession: vi.fn(),
  setBackgroundSound: vi.fn(),
  skipPomodoroBreak: vi.fn(),
  stopPomodoroSession: vi.fn(),
  summaryPomodoroByTodo: vi.fn(),
  updatePomodoroBinding: vi.fn(),
  updatePomodoroPreset: vi.fn(),
}));

vi.mock("@/commands/flashcard", () => ({
  getFlashcardDeck: mocks.flashcard.getFlashcardDeck,
  createFlashcards: mocks.flashcard.createFlashcards,
  createFlashcardDeck: vi.fn(),
  deleteFlashcard: vi.fn(),
  deleteFlashcardDeck: vi.fn(),
  getFlashcard: vi.fn(),
  getFlashcardsByIds: mocks.flashcard.getFlashcardsByIds,
  getFlashcardDiagnosis: mocks.flashcard.getFlashcardDiagnosis,
  getFlashcardReviewQueue: vi.fn(),
  getFlashcardReviewStats: vi.fn(),
  listFlashcardDecks: vi.fn(),
  listFlashcards: vi.fn(),
  updateFlashcard: vi.fn(),
  updateFlashcardDeck: vi.fn(),
}));

vi.mock("@/features/flashcards/queries", () => ({
  invalidateFlashcardViews: mocks.flashcard.invalidateViews,
}));

vi.mock("@/commands/white-board", () => mocks.whiteboard);

import { diaryToolsProvider } from "../diary-tools";
import { pomodoroToolsProvider } from "../pomodoro-tools";
import { flashcardToolsProvider } from "../flashcard-tools";
import { parseFlashcardQueryOutput } from "@/tool-call-renderers/FlashcardQueryRenderer";
import { whiteboardToolsProvider } from "../whiteboard-tools";
import type { ToolExecutionResult } from "@/types";
import type { MCPProviderDefinition } from "../types";

const run = async (
  provider: MCPProviderDefinition,
  name: string,
  args: Record<string, unknown>,
  databaseName = "libA.db"
) => {
  const tool = provider.tools().find(item => item.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  const raw = await tool.executor(args, {
    databaseName,
    toolCallId: "call-1",
    toolName: name,
    source: provider.id,
  });
  if (!raw || typeof raw === "string") {
    throw new Error(`expected ToolExecutionResult for ${name}`);
  }
  const result: ToolExecutionResult = raw;
  return { result, data: JSON.parse(result.content) };
};

describe("新增内置 MCP 工具核心边界", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.activeDb = "libA.db";
  });

  it("日记写入仅补齐缺失标签配置，不覆盖已有标签配色", async () => {
    mocks.prepareContentMarkdown.mockResolvedValue({
      importDocument: async () => ({
        content: [{ type: "paragraph", children: [{ type: "formatted", text: "今天完成评审" }] }],
        contracts: {},
      }),
    });
    mocks.diary.getAllDiaryTagSettings.mockResolvedValue([
      { name: "反思", color: "blue", sort: 0, createTime: 1, updateTime: 1 },
    ]);
    mocks.diary.createDiaryMoment.mockResolvedValue({
      id: 11,
      diaryId: 3,
      contentId: 88,
      entryDate: "2026-12-06",
      createTime: 1700000000000,
      updateTime: 1700000000000,
      wordCount: 6,
      content: [],
      tags: ["反思", "项目"],
    });

    const { data } = await run(diaryToolsProvider, "create_diary_moment", {
      markdown: "今天完成评审",
      date: "2026-12-06",
      tags: ["反思", "项目"],
    });

    expect(data).toMatchObject({ success: true, segmentId: 11, contentId: 88 });
    expect(mocks.diary.upsertDiaryTagSetting).toHaveBeenCalledTimes(1);
    expect(mocks.diary.upsertDiaryTagSetting).toHaveBeenCalledWith(
      expect.objectContaining({ name: "项目", sort: 1 })
    );
  });

  it("番茄计时控制拒绝非活动资料库，只读预设查询仍允许", async () => {
    mocks.activeDb = "libB.db";
    mocks.pomodoro.listPomodoroPresets.mockResolvedValue([
      {
        id: 1,
        name: "标准 25m",
        mode: "countdown",
        durationMin: 25,
        archived: false,
        sortOrder: 0,
      },
    ]);

    const { data: controlRes } = await run(
      pomodoroToolsProvider,
      "pomodoro_control",
      { action: "start", presetId: 1 },
      "libA.db"
    );
    expect(controlRes.success).toBe(false);
    expect(mocks.pomodoro.startPomodoroSession).not.toHaveBeenCalled();

    const { data: queryRes } = await run(
      pomodoroToolsProvider,
      "pomodoro_query",
      { scope: "presets" },
      "libA.db"
    );
    expect(queryRes.success).toBe(true);
    expect(queryRes.presets).toHaveLength(1);
  });

  it("闪卡批量创建按题型校验并在部分成功时仍刷新活动库缓存", async () => {
    mocks.flashcard.getFlashcardDeck.mockResolvedValue({ id: 2, name: "架构" });
    mocks.flashcard.createFlashcards.mockResolvedValue([
      {
        id: 101,
        deckId: 2,
        type: "cloze",
        prompt: [{ type: "paragraph", children: [{ type: "formatted", text: "OK" }] }],
        detail: [],
        data: {},
        tags: [],
        difficulty: "standard",
        status: "new",
        dueTime: 0,
        lastReviewTime: null,
        reviewCount: 0,
        memoryStability: null,
        memoryDifficulty: null,
        references: [],
        createTime: 1,
        updateTime: 1,
      },
    ]);

    const { data } = await run(flashcardToolsProvider, "flashcard_manage", {
      action: "create_cards",
      deckId: 2,
      cards: [
        { type: "cloze", prompt: "HTTP 幂等方法包含 {{blank:GET}} 与 {{blank:PUT}}" },
        { type: "cloze", prompt: "没有挖空的无效填空题" },
      ],
    });

    expect(data).toMatchObject({ createdCount: 1, failedCount: 1 });
    expect(mocks.flashcard.createFlashcards).toHaveBeenCalledTimes(1);
    expect(mocks.flashcard.invalidateViews).toHaveBeenCalledTimes(1);
  });

  it("闪卡专项练习准备工具校验真实卡片 ID 且拒绝全不存在的幻觉 ID", async () => {
    mocks.flashcard.getFlashcardsByIds.mockResolvedValueOnce([]);
    const { result: badRes, data: badData } = await run(
      flashcardToolsProvider,
      "flashcard_prepare_practice",
      { title: "虚构练习", cardIds: [999, 1000] }
    );
    expect(badData.success).toBe(false);
    expect(badRes.isParameterError).toBe(true);

    mocks.flashcard.getFlashcardsByIds.mockResolvedValueOnce([{ id: 12 }, { id: 15 }]);
    const { result: okRes, data: okData } = await run(
      flashcardToolsProvider,
      "flashcard_prepare_practice",
      { title: "易忘卡专攻", cardIds: [12, 999, 15, 12], reason: "高频遗忘" }
    );
    expect(okData).toMatchObject({ success: true, cardIds: [12, 15], count: 2 });
    expect(okRes.metadata).toMatchObject({
      render: {
        rendererKey: "flashcard_practice",
        payload: { title: "易忘卡专攻", cardIds: [12, 15], count: 2 },
      },
    });
  });

  it("闪卡诊断查询只读透传聚合报告且渲染器按真实字段解析留存率与易忘卡", async () => {
    mocks.flashcard.getFlashcardDiagnosis.mockResolvedValueOnce({
      scopeDeckId: 2,
      scopeDeckName: "OS",
      windowDays: 30,
      targetRetention: 0.9,
      retention: {
        "7d": {
          young: { pass: 8, fail: 2, total: 10, rate: 80 },
          mature: { pass: 0, fail: 0, total: 0, rate: null },
          total: { pass: 8, fail: 2, total: 10, rate: 80 },
        },
        "30d": {
          young: { pass: 20, fail: 5, total: 25, rate: 80 },
          mature: { pass: 11, fail: 4, total: 15, rate: 73 },
          total: { pass: 31, fail: 9, total: 40, rate: 78 },
        },
        all: {
          young: { pass: 20, fail: 5, total: 25, rate: 80 },
          mature: { pass: 11, fail: 4, total: 15, rate: 73 },
          total: { pass: 31, fail: 9, total: 40, rate: 78 },
        },
        recentWrongCardIds: [12],
      },
      leechThreshold: 8,
      leeches: [
        {
          id: 12,
          deckId: 2,
          deckName: "OS",
          type: "qa",
          promptPreview: "TLB 缺失处理流程",
          lapses: 9,
          reviewCount: 15,
          stability: 3.2,
          status: "review",
          tags: ["os"],
        },
      ],
      weakTags: [{ tag: "os", wrongCount: 4, leechCount: 1 }],
      recentWrongCardIds: [12],
      recentWrongCards: [
        {
          id: 12,
          deckId: 2,
          deckName: "OS",
          promptPreview: "TLB 缺失处理流程",
          wrongCount: 4,
          lapses: 9,
        },
      ],
    });
    const { result, data } = await run(flashcardToolsProvider, "flashcard_query", {
      scope: "diagnosis",
      deckId: 2,
      windowDays: 30,
    });
    expect(data.success).toBe(true);
    expect(data.diagnosis.leeches).toHaveLength(1);
    expect(mocks.flashcard.getFlashcardDiagnosis).toHaveBeenCalledWith({
      deckId: 2,
      windowDays: 30,
    });

    // 回归校验：FlashcardQueryRenderer 必须读取真实 retention.30d.total.rate 与 leeches[].promptPreview
    const parsed = parseFlashcardQueryOutput(result.content);
    expect(parsed).not.toBeNull();
    expect(parsed?.summary).toContain("78%");
    expect(parsed?.items).toEqual([{ label: "TLB 缺失处理流程", meta: "9×" }]);
  });

  it("flashcard_manage create_cards 自动拆分分组填空与双向问答联卡", async () => {
    mocks.flashcard.getFlashcardDeck.mockResolvedValue({ id: 2, name: "OS" });
    let nextId = 200;
    mocks.flashcard.createFlashcards.mockImplementation(
      async (inputs: Array<Record<string, unknown>>) =>
        inputs.map(input => ({
          id: ++nextId,
          deckId: input.deckId,
          type: input.type,
          prompt: input.prompt,
          detail: [],
          data: input.data,
          tags: input.tags ?? [],
          difficulty: input.difficulty ?? "standard",
          status: "new",
          dueTime: 0,
          lastReviewTime: null,
          reviewCount: 0,
          memoryStability: null,
          memoryDifficulty: null,
          references: [],
          createTime: 1,
          updateTime: 1,
        }))
    );

    const { data } = await run(flashcardToolsProvider, "flashcard_manage", {
      action: "create_cards",
      deckId: 2,
      cards: [
        { type: "cloze", prompt: "TLB 命中时访问 {{c1::页表缓存}}，未命中触发 {{c2::页表遍历}}" },
        { type: "qa", prompt: "LRU", answer: "最近最少使用淘汰算法", reversible: true },
      ],
    });

    expect(data).toMatchObject({ success: true, createdCount: 4, failedCount: 0 });
    const calls = mocks.flashcard.createFlashcards.mock.calls.flatMap(c => c[0]);
    expect(calls).toHaveLength(4);
    expect(calls[0].data.clozeGroup).toBe(1);
    expect(calls[1].data.clozeGroup).toBe(2);
    expect(calls[0].data.siblingGroupId).toBe(calls[1].data.siblingGroupId);
    expect(calls[2].data.reversiblePair?.direction).toBe("forward");
    expect(calls[3].data.reversiblePair?.direction).toBe("reverse");
    expect(calls[2].data.siblingGroupId).toBe(calls[3].data.siblingGroupId);
  });

  it("新版白板拒绝离线修改标题，但允许修改简介与标签", async () => {
    mocks.whiteboard.getWhiteboardById.mockResolvedValue({
      id: 5,
      documentId: "doc-v2-5",
      title: "旧标题",
      description: "",
      tags: [],
      whiteboardContentIds: [10],
      whiteboardContentList: [{ id: 10, name: "页1" }],
      activeWhiteboardContentId: 10,
      createTime: 1,
      updateTime: 1,
      snapshot: "",
    });
    mocks.whiteboard.updateWhiteboardMeta.mockResolvedValue({
      id: 5,
      documentId: "doc-v2-5",
      title: "旧标题",
      description: "新简介",
      tags: ["架构"],
      whiteboardContentIds: [10],
      whiteboardContentList: [{ id: 10, name: "页1" }],
      activeWhiteboardContentId: 10,
      createTime: 1,
      updateTime: 2,
      snapshot: "",
    });

    const { result: rejectedRes, data: rejected } = await run(
      whiteboardToolsProvider,
      "manage_whiteboard",
      { action: "update_meta", whiteboardId: 5, title: "改名" }
    );
    expect(rejected.success).toBe(false);
    expect(rejectedRes.isParameterError).toBe(true);
    expect(mocks.whiteboard.updateWhiteboardMeta).not.toHaveBeenCalled();

    const { data: ok } = await run(whiteboardToolsProvider, "manage_whiteboard", {
      action: "update_meta",
      whiteboardId: 5,
      description: "新简介",
      tags: ["架构"],
    });
    expect(ok).toMatchObject({
      success: true,
      whiteboard: { whiteboardId: 5, description: "新简介", tags: ["架构"] },
    });
  });
});
