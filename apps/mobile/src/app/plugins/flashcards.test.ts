// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { definePlugin, type PluginContext, type PluginFlashcardDraft } from "@tau/plugins";
import { PluginHost, createMemoryStorage } from "@tau/plugins/host";
import { createMobileFlashcards } from "./flashcards";
import { validateMobileFlashcard } from "../../features/flashcard/validateDraft";
import type { MobileDataAdapter } from "./data";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../services/editorMarkdown", () => ({
  mobileMarkdown: {
    getMarkdown: (nodes: typeof draft.prompt) => (JSON.stringify(nodes) === "[]" ? "" : "资料"),
  },
  mobileImportFromMarkdown: vi.fn(async (text: string) => [
    { type: "paragraph", children: [{ type: "formatted", text }] },
  ]),
}));
const draft: PluginFlashcardDraft & { deckId: number } = {
  deckId: 1,
  type: "qa",
  prompt: [{ type: "paragraph", children: [{ type: "formatted", text: "题干" }] }],
  data: { answer: "答案" },
};
const cleanups: (() => void | Promise<void>)[] = [];
function setup() {
  const lifetime = new AbortController();
  const query = vi.fn(async () => "granted" as const);
  const read = vi.fn(async () => ({ nodes: draft.prompt }));
  const chat = vi.fn<(request: unknown) => Promise<{ text: string }>>().mockResolvedValue({
    text: JSON.stringify([{ ...draft, prompt: "题干" }]),
  });
  const requestCapability = vi
    .fn<(capability: string) => Promise<{ chat: typeof chat }>>()
    .mockResolvedValue({ chat });
  const context = {
    pluginId: "test.flashcards",
    workspaceId: "one.db",
    signal: lifetime.signal,
    permissions: { query },
    content: { read },
    ai: { requestCapability },
  } as unknown as PluginContext;
  const prepareContent = vi.fn(async () => ({ nodes: draft.prompt, contracts: {}, count: 2 }));
  const push = vi.fn();
  const changed = vi.fn();
  const service = createMobileFlashcards(
    "one.db",
    "session-one",
    { prepareContent } as unknown as MobileDataAdapter,
    { push },
    changed
  );
  cleanups.push(service.dispose);
  return {
    service,
    context,
    lifetime,
    query,
    read,
    prepareContent,
    push,
    changed,
    chat,
    requestCapability,
  };
}
function request(service: ReturnType<typeof createMobileFlashcards>) {
  const value = service.getSnapshot();
  if (!value) throw new Error("建卡请求缺失");
  return value;
}
beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.stubGlobal("navigator", { userActivation: { isActive: true } });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

it("牌组查询只返回公开字段，创建固定工作区并刷新", async () => {
  const { service, context, changed } = setup();
  const deck = { id: 1, name: "学习", description: "", emoji: "书", stats: { totalCards: 10 } };
  vi.mocked(invoke).mockResolvedValueOnce([deck]).mockResolvedValueOnce(deck);
  expect(await service.adapter.listDecks(context)).toEqual([
    { id: 1, name: "学习", description: "", emoji: "书" },
  ]);
  await service.adapter.createDeck(context, { name: " 学习 " });
  expect(invoke).toHaveBeenLastCalledWith("plugin_flashcards", {
    database: "one.db",
    token: "session-one",
    pluginId: context.pluginId,
    method: "createDeck",
    payload: { name: "学习", description: undefined, emoji: undefined },
  });
  expect(changed).toHaveBeenCalledOnce();
});
it("创建闪卡复验写权限，正确映射正文引用身份和自定义正文", async () => {
  const { service, context, read } = setup();
  vi.mocked(invoke).mockResolvedValue({
    ...draft,
    id: 9,
    detail: [],
    tags: [],
    difficulty: "standard",
    dueTime: 123,
    references: [{ secret: true }],
  });
  const references = [
    { refType: "content" as const, contentRef: "3:4", title: "正文" },
    { refType: "custom" as const, customContent: draft.prompt, title: "资料" },
  ];
  const result = await service.adapter.createCard(context, { ...draft, references });
  expect(read).toHaveBeenCalledWith("3:4", { format: "nodes" });
  expect(invoke).toHaveBeenCalledWith(
    "plugin_flashcards",
    expect.objectContaining({
      payload: expect.objectContaining({
        references: [
          { refType: "content", contentId: 3, contentCreatedAt: 4, title: "正文" },
          {
            refType: "custom",
            customContent: draft.prompt,
            contracts: {},
            count: 2,
            title: "资料",
          },
        ],
      }),
    })
  );
  expect(result).toMatchObject({ id: 9, deckId: 1, references });
  expect(result).not.toHaveProperty("dueTime");
});
it("准备资料期间停用，拒绝迟到写入", async () => {
  const { service, context, lifetime, read } = setup();
  read.mockImplementationOnce(async () => {
    lifetime.abort();
    return { nodes: draft.prompt };
  });
  await expect(
    service.adapter.createCard(context, {
      ...draft,
      references: [{ refType: "content", contentRef: "1:2", title: "正文" }],
    })
  ).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});
it("手动流程预填 Markdown，取消不保存且返回 cancelled", async () => {
  const { service, context, push } = setup();
  const pending = service.adapter.openCreate(context, { content: "题干", title: "来源" });
  const current = request(service);
  expect(push).toHaveBeenCalledWith("pluginFlashcardCreate", { requestId: current.id });
  expect(await current.prepare()).toEqual(draft.prompt);
  current.close();
  await expect(pending).resolves.toEqual({ status: "cancelled", cards: [] });
  expect(invoke).not.toHaveBeenCalled();
});
it("手动保存不要求插件整类写权限，completed 返回真实已保存卡片", async () => {
  const { service, context, query } = setup();
  vi.mocked(invoke).mockResolvedValue({
    ...draft,
    id: 5,
    detail: [],
    tags: [],
    difficulty: "standard",
  });
  const pending = service.adapter.openCreate(context);
  const current = request(service);
  await current.save(draft);
  current.complete();
  const result = await pending;
  expect(result.status).toBe("completed");
  expect(result.cards[0].id).toBe(5);
  expect(query).not.toHaveBeenCalled();
});
it("手动题干默认作为自定义来源保存，用户可在流程中创建卡组", async () => {
  const { service, context } = setup();
  const pending = service.adapter.openCreate(context, { content: "题干", title: "来源" });
  const current = request(service);
  await current.prepare();
  vi.mocked(invoke)
    .mockResolvedValueOnce({ id: 2 })
    .mockResolvedValueOnce({
      ...draft,
      id: 5,
      deckId: 2,
      detail: [],
      tags: [],
      difficulty: "standard",
    });
  await expect(current.createDeck({ name: "新组" })).resolves.toEqual({ id: 2 });
  await current.save({ ...draft, deckId: 2 });
  current.complete();
  await expect(pending).resolves.toMatchObject({
    cards: [{ references: [{ refType: "custom", title: "来源", customContent: draft.prompt }] }],
  });
});
it.each(["abort", "dispose"])("%s 关闭未完成请求并阻止旧回调", async operation => {
  const { service, context, lifetime } = setup();
  const pending = service.adapter.openCreate(context);
  const current = request(service);
  if (operation === "abort") lifetime.abort();
  else service.dispose();
  await expect(pending).resolves.toEqual({ status: "cancelled", cards: [] });
  await expect(current.save(draft)).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});
it("拒绝无手势和重复打开", async () => {
  const { service, context } = setup();
  vi.stubGlobal("navigator", { userActivation: { isActive: false } });
  expect(() => service.adapter.openCreate(context)).toThrow("用户点击");
  vi.stubGlobal("navigator", { userActivation: { isActive: true } });
  const pending = service.adapter.openCreate(context);
  expect(() => service.adapter.openCreate(context)).toThrow("当前建卡");
  request(service).close();
  await pending;
});
it("AI 生成沿用宿主授权，草稿校验后返回且不落库", async () => {
  const { service, context, chat, requestCapability, query } = setup();
  chat.mockResolvedValueOnce({
    text: '```json\n[{"type":"cloze","prompt":"首都是{{blank:北京}}","data":{}}]\n```',
  });
  const cards = await service.adapter.generate(context, { content: "资料", references: [] });
  expect(requestCapability).toHaveBeenCalledWith("flashcardGeneration");
  expect(cards[0].prompt).toMatchObject([
    { children: [{ text: "首都是" }, { type: "flashcard-blank", answer: "北京" }, { text: "" }] },
  ]);
  expect(cards[0].references).toEqual([]);
  expect(query).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});
it("AI 审阅流程以修改后的资料为默认来源，取消保留已保存卡片", async () => {
  const { service, context, prepareContent } = setup();
  const pending = service.adapter.openCreate(context, { mode: "ai", content: "资料" });
  const current = request(service);
  const cards = await current.generate("修订后的资料");
  const source = [
    {
      type: "paragraph" as const,
      children: [{ type: "formatted" as const, text: "修订后的资料" }],
    },
  ];
  expect(cards[0].references).toMatchObject([{ refType: "custom", customContent: source }]);
  prepareContent.mockResolvedValue({ nodes: source, contracts: {}, count: 6 });
  vi.mocked(invoke).mockResolvedValue({ ...draft, id: 7 });
  await current.save({ ...cards[0], deckId: 1 });
  current.close();
  await expect(pending).resolves.toMatchObject({
    status: "cancelled",
    cards: [
      { id: 7, references: [{ refType: "custom", title: "参考资料", customContent: source }] },
    ],
  });
});
it.each(["abort", "dispose", "close"])("AI 生成期间 %s 中止调用并拒收迟到结果", async operation => {
  const { service, context, lifetime, chat } = setup();
  let release!: (value: { text: string }) => void;
  chat.mockImplementationOnce(
    async () =>
      new Promise(resolve => {
        release = resolve;
      })
  );
  const pending = service.adapter.openCreate(context, { mode: "ai", references: [] });
  const current = request(service);
  const generating = current.generate("资料");
  await vi.waitFor(() => expect(chat).toHaveBeenCalledOnce());
  const signal = (chat.mock.calls[0][0] as { signal: AbortSignal }).signal;
  if (operation === "abort") lifetime.abort();
  else if (operation === "dispose") service.dispose();
  else current.close();
  expect(signal.aborted).toBe(true);
  release({ text: JSON.stringify([draft]) });
  await expect(generating).rejects.toThrow();
  await expect(pending).resolves.toEqual({ status: "cancelled", cards: [] });
  expect(invoke).not.toHaveBeenCalled();
});
it("生成后批量保存逐张复验权限并返回部分失败", async () => {
  const { service, context, chat, query } = setup();
  chat.mockResolvedValueOnce({ text: JSON.stringify([draft, draft]) });
  vi.mocked(invoke)
    .mockResolvedValueOnce({ ...draft, id: 8 })
    .mockRejectedValueOnce(new Error("卡组不可用"));
  const result = await service.adapter.generateAndSave(context, {
    content: "资料",
    deckId: 1,
    references: [],
  });
  expect(result.cards.map(card => card.id)).toEqual([8]);
  expect(result.failed).toEqual([{ index: 1, message: "卡组不可用" }]);
  expect(query).toHaveBeenCalledTimes(2);
});
it("无模型或输出无效时明确失败且不落库", async () => {
  const { service, context, requestCapability, chat } = setup();
  requestCapability.mockRejectedValueOnce(new Error("AI_MODEL_NOT_CONFIGURED"));
  await expect(service.adapter.generate(context, { content: "资料" })).rejects.toThrow(
    "AI_MODEL_NOT_CONFIGURED"
  );
  chat.mockResolvedValueOnce({ text: JSON.stringify([{ ...draft, data: {} }]) });
  await expect(
    service.adapter.generateAndSave(context, { content: "资料", deckId: 1 })
  ).rejects.toThrow("参考答案");
  expect(invoke).not.toHaveBeenCalled();
});
it("写权限撤销后不落库，已保存后取消保留真实结果", async () => {
  const { service, context } = setup();
  const denied = {
    ...context,
    permissions: { ...context.permissions, query: async () => "denied" as const },
  } as PluginContext;
  await expect(service.adapter.createCard(denied, draft)).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
  vi.mocked(invoke).mockResolvedValue({
    ...draft,
    id: 5,
    detail: [],
    tags: [],
    difficulty: "standard",
  });
  const pending = service.adapter.openCreate(context);
  const current = request(service);
  await current.save(draft);
  current.close();
  await expect(pending).resolves.toMatchObject({ status: "cancelled", cards: [{ id: 5 }] });
});
it("SDK 未声明权限时不进入原生读写，手动入口不要求闪卡授权", async () => {
  const { service } = setup();
  let context!: PluginContext;
  const host = new PluginHost({
    workspaceId: "one.db",
    storage: createMemoryStorage(),
    flashcards: service.adapter,
    permissions: {
      query: async () => "granted",
      ensure: async () => undefined,
      request: async () => true,
    },
  });
  cleanups.push(() => host.dispose());
  host.registerTrusted(
    definePlugin({
      id: "test.flashcards",
      name: "测试",
      version: "1.0.0",
      create: () => ({
        activate(value) {
          context = value;
        },
      }),
    })
  );
  await host.enable("test.flashcards");
  await expect(context.flashcards.listDecks()).rejects.toThrow();
  await expect(context.flashcards.createDeck({ name: "学习" })).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
  const pending = context.flashcards.openCreate();
  request(service).close();
  await expect(pending).resolves.toEqual({ status: "cancelled", cards: [] });
});
it.each([
  { ...draft, deckId: 0 },
  { ...draft, prompt: [] },
  { ...draft, data: { answer: "" } },
  { ...draft, type: "boolean", data: {} },
  {
    ...draft,
    type: "single-choice",
    data: {
      options: [
        { id: "a", label: "甲", isCorrect: true },
        { id: "b", label: "乙", isCorrect: true },
      ],
    },
  },
  { ...draft, type: "cloze" },
])("无效题型数据不允许落库 %j", input => {
  expect(() =>
    validateMobileFlashcard(input as PluginFlashcardDraft & { deckId: number })
  ).toThrow();
});

it.each(["dismiss", "dispose"])("合并原卡读取期间 %s 请求后不再写入", async action => {
  const { service, context } = setup();
  const pending = service.adapter.openCreate(context, { mode: "ai" });
  const current = request(service);
  let finish: (value: unknown) => void = () => undefined;
  vi.mocked(invoke).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const merging = current.merge(9, draft);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledWith(
    "plugin_flashcards",
    expect.objectContaining({ database: "one.db", token: "session-one", method: "getCard" })
  );
  if (action === "dismiss") current.dismiss();
  else service.dispose();
  finish({ ...draft, id: 9, tags: [] });
  await expect(merging).rejects.toThrow();
  await expect(pending).resolves.toMatchObject({ status: "cancelled" });
  expect(vi.mocked(invoke).mock.calls.map(call => (call[1] as { method: string }).method)).toEqual([
    "getCard",
  ]);
});

it("多张同源子卡只经一次带工作区身份的原子创建提交", async () => {
  const { service, context } = setup();
  const pending = service.adapter.openCreate(context);
  const current = request(service);
  vi.mocked(invoke).mockResolvedValue([
    { ...draft, id: 9 },
    { ...draft, id: 10 },
  ]);
  await current.saveMany([draft, draft]);
  expect(invoke).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledWith(
    "plugin_flashcards",
    expect.objectContaining({
      database: "one.db",
      token: "session-one",
      method: "createCards",
      payload: [expect.objectContaining({ deckId: 1 }), expect.objectContaining({ deckId: 1 })],
    })
  );
  current.complete();
  await expect(pending).resolves.toMatchObject({
    status: "completed",
    cards: [{ id: 9 }, { id: 10 }],
  });
});
