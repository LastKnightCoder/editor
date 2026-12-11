import { FLASHCARD_TOOLS } from "../flashcardTools";
import { beforeEach, expect, it, vi } from "vitest";
import { setActiveDatabase } from "../../database-runtime";
import type { AiToolExecutionContext } from "@tau/ai/contracts";
import { AiToolRegistry } from "@tau/ai/tools";
import { AiSkillRegistry } from "@tau/ai/skills";

const reads = vi.hoisted(() => ({
  generation: vi.fn(),
  search: vi.fn(),
  flashcardListDecks: vi.fn(),
  flashcardCreateCards: vi.fn(),
  flashcardGetCard: vi.fn(),
  flashcardUpdateCard: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: reads.generation }));
beforeEach(() => {
  vi.clearAllMocks();
  setActiveDatabase("data.db");
  reads.generation.mockResolvedValue("generation-a");
});
vi.mock("../../tauri", () => ({
  searchAllContent: reads.search,
  flashcardListDecks: reads.flashcardListDecks,
  flashcardCreateCards: reads.flashcardCreateCards,
  flashcardGetCard: reads.flashcardGetCard,
  flashcardUpdateCard: reads.flashcardUpdateCard,
}));
vi.mock("../../image-generation", () => ({
  generateMobileImageResources: vi.fn(async () => [
    { url: "/resources/result.png", mimeType: "image/png", fileName: "result.png" },
  ]),
}));
vi.mock("../../editorMarkdown", () => ({ mobileMarkdown: {} }));
vi.mock("../../../features/calendar/cache", () => ({ invalidateCalendarQueries: vi.fn() }));
vi.mock("../../../router/query/PageQueryProvider", () => ({ getQueryClient: vi.fn() }));

import { buildChatSystemPrompt, registerHostCapabilities } from "../hostTools";
import { internalSkillSource } from "../skills";
import type { MobileAiService } from "../../ai";
import { generateMobileImageResources } from "../../image-generation";
import { searchKnowledgeTool } from "../readTools";

/** 用真实注册表与技能表装配，只替身 MobileAiService 的注册入口 */
function fakeService() {
  const registry = new AiToolRegistry();
  const skills = new AiSkillRegistry();
  const requestQuestion = vi.fn(async () => ({ content: "{}" }));
  const getSnapshot = vi.fn(() => ({
    session: { databaseName: "data.db", sessionId: "s" },
    messages: [{ role: "user", content: [{ type: "image", image: "current-attachment" }] }],
  }));
  const service = {
    runs: { getSnapshot },
    tools: { register: (spec: never, execute: never) => registry.register(spec, execute) },
    skills: { registerSource: (source: never) => skills.registerSource(source) },
    interactions: { requestQuestion },
  } as unknown as MobileAiService;
  return { service, registry, skills, requestQuestion, getSnapshot };
}

const context = (): AiToolExecutionContext => ({
  session: { databaseName: "data.db", sessionId: "s" },
  runId: "r",
  executionId: "e",
  toolCallId: "t",
  signal: new AbortController().signal,
  operationId: "o",
});

it("知识搜索显式限制可消费的结果类型，避免被待办日程挤占", async () => {
  reads.search.mockResolvedValue({
    total: 1,
    items: [{ id: 7, type: "article", title: "笔记", excerpt: "正文", contentId: 9 }],
  });
  const result = JSON.parse(
    (await searchKnowledgeTool.execute({ query: "项目" }, context())).content
  );
  const request = reads.search.mock.calls[0][0];
  expect(request.types.length).toBeGreaterThan(0);
  expect(request.types).not.toContain("todo");
  expect(request.types).not.toContain("calendar-event");
  expect(result.results).toEqual([
    expect.objectContaining({ id: 7, type: "article", contentId: 9 }),
  ]);
});

it("注册与桌面同名的宿主工具，读写风险分级，释放后全部移除", () => {
  const { service, registry } = fakeService();
  const { toolIds, dispose } = registerHostCapabilities(service, "data.db");
  const specs = registry.list();
  expect(specs.map(spec => spec.name)).toEqual(
    expect.arrayContaining([
      "get_current_date",
      "search_knowledge",
      "get_content_markdown",
      "sql_query",
      "query_todos",
      "create_todo",
      "delete_calendar_event",
      "flashcard_query",
      "flashcard_prepare_practice",
      "flashcard_manage",
      "ask-question",
      "generate_image",
      "edit_image",
    ])
  );
  expect(toolIds).toHaveLength(specs.length);
  const risk = Object.fromEntries(specs.map(spec => [spec.name, spec.risk]));
  expect(risk).toMatchObject({
    search_knowledge: "read",
    sql_query: "read",
    query_todos: "read",
    create_todo: "write",
    update_todo: "write",
    delete_todo: "write",
    create_calendar_event: "write",
    flashcard_query: "read",
    flashcard_prepare_practice: "read",
    flashcard_manage: "write",
  });
  dispose();
  expect(registry.list()).toEqual([]);
});

it("写入工具在 manual 模式下先走审批，拒绝则不执行", async () => {
  const { service, registry } = fakeService();
  const { toolIds } = registerHostCapabilities(service, "data.db");
  const snapshot = registry.capture(toolIds);
  const id = snapshot.specs.find(spec => spec.name === "create_todo")!.id;
  const approve = vi.fn(async () => "deny" as const);
  await expect(
    snapshot.execute(id, { title: "x" }, context(), {
      interactionMode: "host",
      permissionMode: "manual",
      approve,
    })
  ).rejects.toThrow();
  expect(approve).toHaveBeenCalledTimes(1);

  const readId = snapshot.specs.find(spec => spec.name === "get_current_date")!.id;
  await snapshot.execute(readId, {}, context(), {
    interactionMode: "host",
    permissionMode: "manual",
    approve,
  });
  expect(approve).toHaveBeenCalledTimes(1);
});

it("ask-question 交给运行时承载提问", async () => {
  const { service, registry, requestQuestion } = fakeService();
  const { toolIds } = registerHostCapabilities(service, "data.db");
  const snapshot = registry.capture(toolIds);
  const id = snapshot.specs.find(spec => spec.name === "ask-question")!.id;
  await snapshot.execute(id, { questions: [] }, context(), {
    interactionMode: "host",
    permissionMode: "manual",
  });
  expect(requestQuestion).toHaveBeenCalledWith({ questions: [] }, expect.anything());
});

it("图片编辑从注册服务的当前运行快照读取附件，不重读会话文件", async () => {
  const { service, registry, getSnapshot } = fakeService();
  const { toolIds } = registerHostCapabilities(service, "data.db");
  const snapshot = registry.capture(toolIds);
  await snapshot.execute("host:edit_image", { prompt: "换背景" }, context(), {
    interactionMode: "host",
    permissionMode: "manual",
  });
  expect(getSnapshot).toHaveBeenCalledWith("r");
  expect(generateMobileImageResources).toHaveBeenCalledWith(
    expect.objectContaining({ imagePaths: ["current-attachment"], database: "data.db" })
  );
});

it("内置技能可被技能注册表解析，含 database-schema 与 tau-docs 参考文档", async () => {
  const skills = new AiSkillRegistry();
  skills.registerSource(internalSkillSource);
  const list = await skills.list();
  expect(list.map(skill => skill.name)).toContain("主数据库结构与只读 SQL 查询");
  expect(list.map(skill => skill.id)).toContain("internal:tau-docs");
  const mobileDoc = await skills.readResource("internal:tau-docs", "references/mobile.md");
  expect(mobileDoc).toContain("# 手机端");
  expect(mobileDoc).not.toContain("::demo{");
});

it("系统提示带会话日期，并说明写入需确认", () => {
  const prompt = buildChatSystemPrompt(new Date(2026, 9, 30, 9, 5));
  expect(prompt).toContain("今天日期：2026-10-30");
  expect(prompt).toContain("星期五");
  expect(prompt).toContain("请用户确认");
});

it("管理工具拒绝无挖空题干，恢复暂停时携带匹配令牌", async () => {
  const manage = FLASHCARD_TOOLS.find(tool => tool.name === "flashcard_manage");
  if (!manage) throw new Error("manage missing");
  reads.flashcardListDecks.mockResolvedValue([{ id: 1, name: "OS" }]);
  const rejected = await manage.execute(
    { action: "create_cards", deckId: 1, cards: [{ type: "cloze", prompt: "没有挖空" }] },
    context()
  );
  expect(JSON.parse(rejected.content)).toMatchObject({ success: false });
  expect(reads.flashcardCreateCards).not.toHaveBeenCalled();
  const card = {
    id: 9,
    deckId: 1,
    type: "qa",
    prompt: [],
    detail: [],
    tags: [],
    reviewCount: 1,
    memoryStability: 3,
    status: "suspended",
    data: {
      srs: { lapses: 0, learning: null, suspendedStatus: "review", suspensionToken: "pause-1" },
    },
  };
  reads.flashcardGetCard.mockResolvedValue(card);
  reads.flashcardUpdateCard.mockResolvedValue({ ...card, status: "review" });
  const resumed = await manage.execute(
    { action: "set_suspended", cardId: 9, suspended: false },
    context()
  );
  expect(JSON.parse(resumed.content)).toMatchObject({ success: true });
  expect(reads.flashcardUpdateCard).toHaveBeenCalledWith(
    9,
    {
      status: "review",
      suspensionToken: "pause-1",
    },
    expect.objectContaining({ database: "data.db", generation: "generation-a" })
  );
});

it.each(["取消", "切库"])("卡组查询期间%s后不再执行写入", async action => {
  const manage = FLASHCARD_TOOLS.find(tool => tool.name === "flashcard_manage");
  if (!manage) throw new Error("manage missing");
  const controller = new AbortController();
  let release: (decks: unknown[]) => void = () => undefined;
  reads.flashcardListDecks.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        release = resolve;
      })
  );
  const run = manage.execute(
    { action: "create_cards", deckId: 1, cards: [{ type: "qa", prompt: "问题", answer: "答案" }] },
    { ...context(), signal: controller.signal }
  );
  await vi.waitFor(() => expect(reads.flashcardListDecks).toHaveBeenCalledOnce());
  if (action === "取消") controller.abort();
  else setActiveDatabase("other.db");
  release([{ id: 1, name: "原卡组" }]);
  expect(JSON.parse((await run).content)).toMatchObject({ success: false });
  expect(reads.flashcardCreateCards).not.toHaveBeenCalled();
});

it("助手更新纯文本答案与解析后，显示内容不再沿用旧富文本", async () => {
  const manage = FLASHCARD_TOOLS.find(tool => tool.name === "flashcard_manage");
  if (!manage) throw new Error("manage missing");
  const rich = (text: string) => [{ type: "paragraph", children: [{ type: "formatted", text }] }];
  reads.flashcardGetCard.mockResolvedValue({
    id: 9,
    deckId: 1,
    type: "qa",
    prompt: rich("问题"),
    detail: [],
    difficulty: "standard",
    tags: [],
    data: {
      answer: "旧答案",
      answerRich: rich("旧答案"),
      explanation: "旧解析",
      explanationRich: rich("旧解析"),
    },
  });
  reads.flashcardUpdateCard.mockImplementation(async (id, payload) => ({ id, ...payload }));
  const result = await manage.execute(
    { action: "update_card", cardId: 9, cardPatch: { answer: "新答案", explanation: "新解析" } },
    context()
  );
  const saved = JSON.parse(result.content).card.data;
  const visibleText = (key: "answer" | "explanation") =>
    saved[`${key}Rich`]
      ?.map((node: { children: { text: string }[] }) =>
        node.children.map(child => child.text).join("")
      )
      .join("\n") ?? saved[key];
  expect(visibleText("answer")).toBe("新答案");
  expect(visibleText("explanation")).toBe("新解析");
});
