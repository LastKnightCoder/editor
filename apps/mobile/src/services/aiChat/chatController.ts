// 对话控制器：页面之外持有运行订阅，离开对话页生成照常进行；页面与对话记录订阅同一份状态。
// 消息以运行快照为准（已投影成 ChatSessionMessage），收尾后重读会话文件校正。

import {
  Role,
  type AskQuestionSubmission,
  type MentionRef,
  type MessageContent,
  type ThinkingLevel,
} from "@tau/shared/chat-core";
import type { AiModelRef } from "@tau/ai/contracts";
import type { AiApproval, AiQuestion, MobileAiService } from "../ai";
import { useChatStore, type ChatState, type ContentChatTarget } from "./chatStore";
import { getQueryClient } from "../../router/query/PageQueryProvider";
import { registerHostCapabilities } from "./hostTools";
import { toolSourceOf } from "./tool";
import { INTERNAL_SKILL_SOURCE_ID } from "./skills";
import { isToolEnabled, libraryPreferences } from "./capabilityPreferences";
import { syncCustomMcpServers } from "./customMcp";

export { useChatStore, type ChatState };

export const CHAT_SCOPE = "main-chat";
/** 就近对话：domainRef 为 content:<contentId>，同一篇再次打开续上最近一次 */
export const CONTENT_CHAT_SCOPE = "content-chat";
export const contentDomainRef = (contentId: number) => `content:${contentId}`;

/** 一次发送：正文 + 引用（选中片段 / 整篇 / @ 笔记）+ 图片 data URL */
export interface ChatInput {
  text: string;
  mentions?: MentionRef[];
  images?: string[];
  skillIds?: string[];
}

const loadService = () => import("../ai").then(module => module.getMobileAiService());

/** 每个库一份宿主能力注册，切库时由 releaseChatLibrary 释放 */
const capabilities = new Map<
  string,
  Promise<{ service: MobileAiService; toolIds: string[]; dispose(): void }>
>();
/** 用户添加的远程 MCP 只在对话或 MCP 管理页用到时才连接，读 Skill 目录不触发网络 */
const customMcpSync = new Map<string, () => void>();

function capabilitiesFor(databaseName: string, options: { connectCustomMcp?: boolean } = {}) {
  let entry = capabilities.get(databaseName);
  if (!entry) {
    entry = loadService().then(service => ({
      service,
      ...registerHostCapabilities(service, databaseName),
    }));
    entry.catch(() => capabilities.delete(databaseName));
    capabilities.set(databaseName, entry);
  }
  if (options.connectCustomMcp !== false)
    void entry.then(
      ({ service }) => {
        if (capabilities.has(databaseName) && !customMcpSync.has(databaseName))
          customMcpSync.set(databaseName, syncCustomMcpServers(service, databaseName));
      },
      () => undefined
    );
  return entry;
}

export async function releaseChatLibrary(databaseName: string) {
  const entry = capabilities.get(databaseName);
  capabilities.delete(databaseName);
  customMcpSync.get(databaseName)?.();
  customMcpSync.delete(databaseName);
  (await entry?.catch(() => null))?.dispose();
}

/** 「选择 Skill」用：已按本机偏好去掉停用的 Skill */
export async function listChatSkills(databaseName: string, signal?: AbortSignal) {
  const { service } = await capabilitiesFor(databaseName, { connectCustomMcp: false });
  return service.skills.available(databaseName, signal);
}

/** 管理页用：包含停用的 Skill，使用方式由页面按偏好计算 */
export async function listAllSkills(databaseName: string, signal?: AbortSignal) {
  const { service } = await capabilitiesFor(databaseName, { connectCustomMcp: false });
  return service.skills.list(signal);
}

export async function readSkillDocument(databaseName: string, id: string, signal?: AbortSignal) {
  const { service } = await capabilitiesFor(databaseName, { connectCustomMcp: false });
  return service.skills.load(id, { manual: true, signal });
}

/** 管理页用：本库全部已注册工具（宿主工具 + 插件 MCP + 自定义 MCP） */
export async function chatCapabilities(databaseName: string) {
  return (await capabilitiesFor(databaseName)).service;
}

const toError = (error: unknown) => {
  const record = (error ?? {}) as { code?: unknown; message?: unknown };
  return {
    code: typeof record.code === "string" ? record.code : "AI_RUN_FAILED",
    message:
      typeof record.message === "string" && record.message
        ? record.message
        : error instanceof Error
          ? error.message
          : "对话失败",
  };
};

/** 首条消息截前 24 字作为标题，用户改过（titleDirty）后不再覆盖 */
const titleFrom = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 24) || "新对话";

function setChat(state: ChatState) {
  useChatStore.setState(store => ({ chats: { ...store.chats, [state.sessionId]: state } }));
}

function invalidateChatLists(databaseName: string) {
  return getQueryClient().invalidateQueries({
    queryKey: ["aiChat"],
    predicate: query => query.queryKey[2] === databaseName,
  });
}

export async function openChat(
  databaseName: string,
  sessionId: string,
  model: AiModelRef | null,
  content?: ContentChatTarget
) {
  const stored = useChatStore.getState().chats[sessionId];
  const existing = stored?.databaseName === databaseName ? stored : undefined;
  if (existing?.runId) {
    if (content) useChatStore.getState().patch(sessionId, { content });
    return useChatStore.getState().chats[sessionId];
  }
  const { service } = await capabilitiesFor(databaseName);
  const snapshot = await service.sessions.get({ databaseName, sessionId });
  const state: ChatState = {
    sessionId,
    databaseName,
    title: snapshot.row.title,
    revision: snapshot.revision,
    messages: snapshot.messages,
    runId: null,
    status: "idle",
    approvals: [],
    questions: [],
    error: null,
    model: existing?.model ?? model,
    ...(content ? { content } : existing?.content ? { content: existing.content } : {}),
  };
  setChat(state);
  return state;
}

/** 新对话：先在本机建会话目录行，id 由调用方生成以便立即进入页面 */
export async function createChat(
  databaseName: string,
  sessionId: string,
  model: AiModelRef,
  domain?: ContentChatTarget
) {
  const { service } = await capabilitiesFor(databaseName);
  const snapshot = await service.sessions.create({
    databaseName,
    id: sessionId,
    scope: domain ? CONTENT_CHAT_SCOPE : CHAT_SCOPE,
    domainRef: domain ? contentDomainRef(domain.contentId) : null,
    title: domain ? `关于「${domain.title}」` : "新对话",
  });
  setChat({
    sessionId,
    databaseName,
    title: snapshot.row.title,
    revision: snapshot.revision,
    messages: snapshot.messages,
    runId: null,
    status: "idle",
    approvals: [],
    questions: [],
    error: null,
    model,
    ...(domain && { content: domain }),
  });
  void invalidateChatLists(databaseName);
}

export function setChatModel(sessionId: string, model: AiModelRef) {
  useChatStore.getState().patch(sessionId, { model });
}

async function follow(service: MobileAiService, state: ChatState, runId: string) {
  const { patch } = useChatStore.getState();
  const unsubscribe = service.runs.subscribe(runId, notification => {
    if (notification.event.type === "snapshot") {
      const snapshot = notification.event.snapshot;
      patch(state.sessionId, {
        messages: snapshot.messages,
        status: snapshot.status,
        approvals: snapshot.approvals,
        questions: snapshot.questions,
        revision: snapshot.revision,
      });
      return;
    }
    const result = notification.event.result;
    unsubscribe();
    patch(state.sessionId, {
      runId: null,
      status: "idle",
      approvals: [],
      questions: [],
      messages: result.messages,
      revision: result.committedRevision,
      error:
        result.outcome === "failed" || result.outcome === "interrupted"
          ? toError(result.error)
          : null,
    });
    void invalidateChatLists(state.databaseName);
    void service.sessions
      .get({ databaseName: state.databaseName, sessionId: state.sessionId })
      .then(snapshot =>
        patch(state.sessionId, {
          messages: snapshot.messages,
          revision: snapshot.revision,
          title: snapshot.row.title,
        })
      )
      .catch(error =>
        console.warn(
          "[ai-chat] 生成结束后重读对话失败",
          { databaseName: state.databaseName, sessionId: state.sessionId },
          error
        )
      );
  });
}

/** 消息内容：图片在前（与桌面一致），文本带引用；只有引用没写字时补一句缺省问法 */
export function buildMessage(input: ChatInput): MessageContent[] {
  const mentions = input.mentions ?? [];
  // 内置 Skill 沿用桌面的目录名，运行时再补来源限定。
  const prefix = `${INTERNAL_SKILL_SOURCE_ID}:`;
  const skills = [
    ...new Set(
      (input.skillIds ?? []).map(id => (id.startsWith(prefix) ? id.slice(prefix.length) : id))
    ),
  ];
  const text = input.text.trim() || (mentions.length ? "请看看这些内容" : "");
  return [
    ...(input.images ?? []).map(image => ({ type: "image" as const, image })),
    ...(text || mentions.length || skills.length
      ? [
          {
            type: "text" as const,
            text,
            ...(mentions.length ? { mentions } : {}),
            ...(skills.length ? { skills } : {}),
          },
        ]
      : []),
  ];
}

export async function sendMessage(
  sessionId: string,
  input: ChatInput | string,
  thinkingLevel?: ThinkingLevel
) {
  const value = typeof input === "string" ? { text: input } : input;
  const message = buildMessage(value);
  if (!message.length) return;
  const text = value.text.trim();
  await runChat(sessionId, message, thinkingLevel, async (service, state, ref) => {
    // 就近对话的标题是「关于《篇名》」，不随首句改名
    if (state.messages.length || state.title !== "新对话") return;
    const titled = await service.sessions.patch(ref, state.revision, {
      title: titleFrom(text || value.mentions?.[0]?.title || "图片提问"),
    });
    useChatStore
      .getState()
      .patch(sessionId, { title: titled.row.title, revision: titled.revision });
    void invalidateChatLists(state.databaseName);
  });
}

/** 重新生成最后一个问题的回答：会话回退到这条问题之前再原样发出，旧回答留在会话树上 */
export async function regenerateLast(sessionId: string, thinkingLevel?: ThinkingLevel) {
  const state = useChatStore.getState().chats[sessionId];
  const question = [...(state?.messages ?? [])].reverse().find(item => item.role === Role.User);
  const entryId = question?.piEntryIds?.[0];
  if (!question || !entryId) return;
  const message: MessageContent[] =
    typeof question.content === "string"
      ? [{ type: "text", text: question.content }]
      : structuredClone(question.content);
  await runChat(sessionId, message, thinkingLevel, async (service, current, ref) => {
    const rewound = await service.sessions.editHistory(ref, current.revision, {
      kind: "rewind",
      entryId,
    });
    useChatStore.getState().patch(sessionId, { revision: rewound.revision });
  });
}

/** 删除一条消息：一条回答由多个 entry 组成，要一起省略；生成中不可删 */
export async function deleteMessage(sessionId: string, index: number) {
  const state = useChatStore.getState().chats[sessionId];
  const entryIds = state?.messages[index]?.piEntryIds ?? [];
  if (!state || state.runId || !entryIds.length) return false;
  const { service } = await capabilitiesFor(state.databaseName);
  const ref = { databaseName: state.databaseName, sessionId };
  const edited = await service.sessions.editHistory(ref, state.revision, {
    kind: "omit",
    entryIds,
  });
  useChatStore
    .getState()
    .patch(sessionId, { messages: edited.messages, revision: edited.revision, error: null });
  void invalidateChatLists(state.databaseName);
  return true;
}

/** 发起一次运行：prepare 在运行前改写会话（命名、回退），失败统一落到 error；未给档位时用模型默认 */
async function runChat(
  sessionId: string,
  message: MessageContent[],
  thinkingLevel: ThinkingLevel | undefined,
  prepare: (
    service: MobileAiService,
    state: ChatState,
    ref: { databaseName: string; sessionId: string }
  ) => Promise<void>
) {
  const state = useChatStore.getState().chats[sessionId];
  if (!state || state.runId) return;
  if (!state.model) {
    useChatStore.getState().patch(sessionId, {
      error: { code: "AI_MODEL_UNAVAILABLE", message: "还没有为对话选择模型" },
    });
    return;
  }
  const { service, toolIds } = await capabilitiesFor(state.databaseName);
  const runId = crypto.randomUUID();
  const ref = { databaseName: state.databaseName, sessionId };
  useChatStore.getState().patch(sessionId, { runId, status: "preparing", error: null });
  try {
    await prepare(service, state, ref);
    const current = useChatStore.getState().chats[sessionId] ?? state;
    await service.runs.start({
      runId,
      session: ref,
      expectedRevision: current.revision,
      message,
      model: state.model,
      ...(thinkingLevel && { thinkingLevel }),
      toolIds: enabledToolIds(service, state.databaseName, toolIds),
      skillIds: [
        ...new Set(
          message
            .flatMap(block => (block.type === "text" ? (block.skills ?? []) : []))
            .map(id => (id.includes(":") ? id : `${INTERNAL_SKILL_SOURCE_ID}:${id}`))
        ),
      ],
      interactionMode: "host",
    });
    await follow(service, current, runId);
  } catch (error) {
    useChatStore
      .getState()
      .patch(sessionId, { runId: null, status: "idle", error: toError(error) });
  }
}

function enabledToolIds(service: MobileAiService, databaseName: string, hostToolIds: string[]) {
  const preferences = libraryPreferences(databaseName);
  const tools = service.tools.list({ databaseName });
  const byId = new Map(tools.map(tool => [tool.id, tool]));
  return [...new Set([...hostToolIds, ...tools.map(tool => tool.id)])].filter(id => {
    const tool = byId.get(id);
    return !tool || isToolEnabled(preferences, { id, sourceId: toolSourceOf(tool) });
  });
}

export async function stopRun(sessionId: string) {
  const state = useChatStore.getState().chats[sessionId];
  if (!state?.runId) return;
  const { service } = await capabilitiesFor(state.databaseName);
  await service.runs.abort(state.runId);
}

export async function resolveApproval(
  sessionId: string,
  approval: AiApproval,
  choice: "allow" | "allow-session" | "deny"
) {
  const state = useChatStore.getState().chats[sessionId];
  if (!state?.runId) return;
  const { service } = await capabilitiesFor(state.databaseName);
  service.interactions.resolveApproval({
    runId: state.runId,
    requestId: approval.requestId,
    executionId: approval.executionId,
    revision: approval.revision,
    choice,
  });
}

export async function answerQuestion(
  sessionId: string,
  question: AiQuestion,
  submission: AskQuestionSubmission
) {
  const state = useChatStore.getState().chats[sessionId];
  if (!state?.runId) return;
  const { service } = await capabilitiesFor(state.databaseName);
  service.interactions.answerQuestion({
    runId: state.runId,
    requestId: question.requestId,
    executionId: question.executionId,
    revision: question.revision,
    submission,
  });
}

const CHAT_SCOPES = new Set([CHAT_SCOPE, CONTENT_CHAT_SCOPE]);

/** 对话记录：不分作用域按更新时间取一页，只留主对话与就近对话（其余作用域属于其他功能） */
export async function listChats(databaseName: string, offset = 0) {
  const { service } = await capabilitiesFor(databaseName);
  const page = await service.sessions.list(databaseName, { offset, limit: 30 });
  return { ...page, items: page.items.filter(item => CHAT_SCOPES.has(item.scope)) };
}

export async function listRecentChats(databaseName: string, limit = 3) {
  const items: Awaited<ReturnType<typeof listChats>>["items"] = [];
  let offset = 0;
  while (items.length < limit) {
    const page = await listChats(databaseName, offset);
    items.push(...page.items.slice(0, limit - items.length));
    if (!page.hasMore) break;
    if (page.nextOffset <= offset) throw new Error("对话记录分页未前进");
    offset = page.nextOffset;
  }
  return items;
}

/** 这篇内容最近一次就近对话；没有则返回 null */
export async function findContentChat(databaseName: string, contentId: number) {
  const { service } = await capabilitiesFor(databaseName);
  const page = await service.sessions.list(databaseName, {
    scope: CONTENT_CHAT_SCOPE,
    domainRef: contentDomainRef(contentId),
    limit: 1,
  });
  return page.items[0] ?? null;
}

/** 用户改名：记 titleDirty，之后不再按首句自动命名 */
export async function renameChat(databaseName: string, sessionId: string, title: string) {
  const { service } = await capabilitiesFor(databaseName);
  const ref = { databaseName, sessionId };
  const snapshot = await service.sessions.get(ref);
  const patched = await service.sessions.patch(ref, snapshot.revision, { title, titleDirty: true });
  useChatStore
    .getState()
    .patch(sessionId, { title: patched.row.title, revision: patched.revision });
  await invalidateChatLists(databaseName);
}

export async function removeChat(databaseName: string, sessionId: string) {
  const { service } = await capabilitiesFor(databaseName);
  const ref = { databaseName, sessionId };
  const snapshot = await service.sessions.get(ref);
  await service.sessions.remove(ref, snapshot.revision);
  useChatStore.setState(store => {
    const chats = { ...store.chats };
    delete chats[sessionId];
    return { chats };
  });
  await invalidateChatLists(databaseName);
}
