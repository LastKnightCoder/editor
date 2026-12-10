// 对话运行态轻量 store：仅依赖 zustand 与纯类型，不引入 AI 运行时或宿主工具，
// 供首屏壳层（AppDock / AppRail / ChatActivityBar）零开销订阅后台生成与待确认状态。

import { create } from "zustand";
import type { ChatSessionMessage, MentionRef } from "@tau/shared/chat-core";
import type { AiModelRef } from "@tau/ai/contracts";
import type { AiApproval, AiQuestion, AiRunSnapshot } from "../ai";

export interface ContentChatTarget {
  contentId: number;
  entityType: MentionRef["entityType"];
  entityId: number;
  title: string;
  quote?: string;
}

export interface ChatState {
  sessionId: string;
  databaseName: string;
  title: string;
  revision: string;
  messages: ChatSessionMessage[];
  runId: string | null;
  status: AiRunSnapshot["status"] | "idle";
  approvals: AiApproval[];
  questions: AiQuestion[];
  error: { code: string; message: string } | null;
  model: AiModelRef | null;
  content?: ContentChatTarget;
}

interface ChatStore {
  chats: Record<string, ChatState>;
  patch(sessionId: string, next: Partial<ChatState>): void;
}

export const useChatStore = create<ChatStore>(set => ({
  chats: {},
  patch: (sessionId, next) =>
    set(state => {
      const current = state.chats[sessionId];
      if (!current) return state;
      return { chats: { ...state.chats, [sessionId]: { ...current, ...next } } };
    }),
}));

export type ChatActivityKind = "approval" | "question" | "running";

export interface ChatActivitySummary {
  sessionId: string;
  title: string;
  kind: ChatActivityKind;
  activeCount: number;
  content?: ContentChatTarget;
}

const PRIORITY: Record<ChatActivityKind, number> = {
  approval: 0,
  question: 1,
  running: 2,
};

function activityKindOf(chat: ChatState): ChatActivityKind | null {
  if (chat.approvals.length > 0) return "approval";
  if (chat.questions.length > 0) return "question";
  if (chat.runId !== null) return "running";
  return null;
}

/** 从当前库中挑选优先级最高的活跃会话：待确认审批 > AI 提问 > 后台生成中 */
export function selectActiveChatActivity(
  chats: Record<string, ChatState>,
  databaseName: string
): ChatActivitySummary | null {
  if (!databaseName) return null;
  let picked: { chat: ChatState; kind: ChatActivityKind } | null = null;
  let activeCount = 0;
  for (const chat of Object.values(chats)) {
    if (chat.databaseName !== databaseName) continue;
    const kind = activityKindOf(chat);
    if (!kind) continue;
    activeCount += 1;
    if (!picked || PRIORITY[kind] < PRIORITY[picked.kind]) {
      picked = { chat, kind };
    }
  }
  if (!picked) return null;
  return {
    sessionId: picked.chat.sessionId,
    title: picked.chat.title,
    kind: picked.kind,
    activeCount,
    ...(picked.chat.content && { content: picked.chat.content }),
  };
}
