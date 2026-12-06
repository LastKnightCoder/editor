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
    createFlashcard: vi.fn(),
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
  createFlashcard: mocks.flashcard.createFlashcard,
  createFlashcardDeck: vi.fn(),
  deleteFlashcard: vi.fn(),
  deleteFlashcardDeck: vi.fn(),
  getFlashcard: vi.fn(),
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
    mocks.flashcard.createFlashcard.mockResolvedValue({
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
    });

    const { data } = await run(flashcardToolsProvider, "flashcard_manage", {
      action: "create_cards",
      deckId: 2,
      cards: [
        { type: "cloze", prompt: "HTTP 幂等方法包含 {{blank:GET}} 与 {{blank:PUT}}" },
        { type: "cloze", prompt: "没有挖空的无效填空题" },
      ],
    });

    expect(data).toMatchObject({ createdCount: 1, failedCount: 1 });
    expect(mocks.flashcard.createFlashcard).toHaveBeenCalledTimes(1);
    expect(mocks.flashcard.invalidateViews).toHaveBeenCalledTimes(1);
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
