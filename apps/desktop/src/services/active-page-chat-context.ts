/**
 * 当前活跃阅读页向唯一右侧 ChatDock 提供的上下文桥：
 * - PDF / 视频笔记 / 音频笔记挂载（且未处于 Activity 隐藏）时登记自身元信息、getTurnContext 构造器、
 *   以及页内引用回跳回调；
 * - 切页或卸载自动释放，绝不触碰 toolRegistry 或 systemPrompt，保证 Prompt Cache 稳定。
 */

import { useContext, useEffect, useRef } from "react";
import { create } from "zustand";
import { PageViewportContext } from "@/page/viewport";
import { queryClient } from "@/queryClient";
import { getChatDatabase } from "./chatDatabase";
import {
  bindDatabaseCommands,
  getWindowDatabaseConnection,
  type CommandScope,
} from "./command-context";
import { recordLineage } from "@/commands/lineage";
import { applyQuote } from "@/features/pdfs/reader/annotationModel";
import type { ChatSubmission } from "./chatSubmission";
import type { ChatMessage } from "@/types";
import type { MessageContentItem } from "@tau/shared";
import type { LineageNode } from "@/entity/lineage";
import type { AnnotationFilter, PdfQuote } from "@/features/pdfs/reader/annotationModel";
import type { PdfCitationTarget } from "@/utils/pdfCitation";
import type { EbookCitationTarget } from "@/utils/ebookCitation";
import { useShellStore } from "@/app/shellStore";
import useChatSessionStore, { MAIN_CHAT_BUCKET } from "@/stores/useChatSessionStore";

export interface PdfFollowUpContext {
  actionLabel: string;
  answer: string;
}

export interface EbookQuote {
  bookId: number;
  chapterIndex: number;
  chapterTitle: string;
  cfi: string;
  text: string;
  progress: number;
}

export type ChatQuote =
  | {
      kind: "pdf";
      quote: PdfQuote;
      followUp?: PdfFollowUpContext;
    }
  | {
      kind: "ebook";
      quote: EbookQuote;
      followUp?: PdfFollowUpContext;
    }
  | {
      kind: "media";
      media: "video" | "audio";
      text: string;
      timeSec: number;
    };

export type PendingChatQuote = ChatQuote & {
  source: ActivePageChatContext;
  database: CommandScope;
};

export interface ActivePageChatContext {
  databaseName: string;
  /** 注册该上下文的页面 key（用于按栈顶页面匹配） */
  pageKey: string;
  /** 实体唯一键（如 "pdf:12"、"video-note:88"、"audio-note:91"） */
  entityKey: string;
  /** 写入与反查 entity_lineage(discussed_in) 的源节点 */
  lineageNode: LineageNode;
  kind: "pdf" | "ebook" | "video" | "audio";
  entityId: number;
  title: string;
  /** 输入框上下文胶囊展示短文案，如 "Attention Is All You Need · P4" */
  badgeLabel: string;
  /** 本轮发送前按需触发（如 PDF 补建索引） */
  beforeSend?: () => Promise<boolean> | boolean;
  /** 构造当轮附加在 user prompt 上的上下文（绝不修改 systemPrompt） */
  buildTurnContext: (options: {
    includeAnnotations?: boolean;
    annotationScope?: AnnotationFilter;
  }) => string | null;
  /** PDF 专属：存在标注时在输入框上方提供「带入标注」胶囊 */
  pdfAnnotations?: {
    totalCount: number;
    matchedCount: (scope: AnnotationFilter) => number;
  };
  /** 索引等状态轻提示 */
  statusHint?: {
    state: "building" | "failed";
    label: string;
  } | null;
  /** 当前文档内精准跳转（命中同 PDF 时页内跳页闪烁，返回 true 表示已消费） */
  onNavigatePdfCitation?: (target: PdfCitationTarget) => boolean;
  /** 当前文档内按标注 ID 精准跳转闪烁（白板摘录卡回跳左侧 PDF 时使用） */
  onNavigatePdfAnnotation?: (annotationId: number) => boolean;
  /** 当前电子书内精准跳转（命中同书时跳章/跳 CFI，返回 true 表示已消费） */
  onNavigateEbookCitation?: (target: EbookCitationTarget) => boolean;
  /** 当前电子书内按标注 ID 精准跳转 */
  onNavigateEbookAnnotation?: (annotationId: number) => boolean;
  /** 音视频内精准跳转 */
  onSeekMediaTime?: (seconds: number) => boolean;
}

interface StoredPageContextEntry {
  instance: symbol;
  context: ActivePageChatContext;
  priority: number;
  isActive: () => boolean;
}

interface ActivePageChatContextState {
  /** pageKey -> 当前保活前台页面的上下文 */
  byPageKey: Record<string, StoredPageContextEntry[]>;
  lineageRevision: number;
  /** 外部动作（划词问 AI、轻量气泡转入深聊、音视频字幕问 AI）递交给 ChatDock 的一次性引用 */
  pendingQuote: PendingChatQuote | null;
  pendingQuoteSeq: number;
}

export const useActivePageChatContextStore = create<ActivePageChatContextState>(() => ({
  byPageKey: {},
  lineageRevision: 0,
  pendingQuote: null,
  pendingQuoteSeq: 0,
}));

/** Activity 隐藏时释放该实例；抽屉关闭后恢复同页底层上下文。 */
export function useActivePageChatContext(
  context: ActivePageChatContext | null,
  active = true,
  priority = 0
): void {
  const instance = useRef(Symbol("page-chat-context")).current;
  const contextRef = useRef(context);
  contextRef.current = context;
  const viewport = useContext(PageViewportContext);
  const pageKey = context?.pageKey;
  useEffect(() => {
    if (!active || !pageKey || !contextRef.current) return;
    const entry = {
      instance,
      context: contextRef.current,
      priority,
      isActive: () => viewport?.active !== false,
    };
    useActivePageChatContextStore.setState(state => ({
      byPageKey: { ...state.byPageKey, [pageKey]: [...(state.byPageKey[pageKey] ?? []), entry] },
    }));
    return () => {
      useActivePageChatContextStore.setState(state => {
        const entries = (state.byPageKey[pageKey] ?? []).filter(item => item.instance !== instance);
        const next = { ...state.byPageKey };
        if (entries.length) next[pageKey] = entries;
        else delete next[pageKey];
        return { byPageKey: next };
      });
    };
  }, [active, pageKey, priority, instance, viewport]);
  useEffect(() => {
    if (!active || !pageKey || !context) return;
    useActivePageChatContextStore.setState(state => ({
      byPageKey: {
        ...state.byPageKey,
        [pageKey]: (state.byPageKey[pageKey] ?? []).map(entry =>
          entry.instance === instance ? { ...entry, context } : entry
        ),
      },
    }));
  }, [active, pageKey, context, instance]);
}

export function getActivePageChatContext(
  pageKey: string | undefined,
  state = useActivePageChatContextStore.getState()
): ActivePageChatContext | null {
  if (!pageKey) return null;
  let selected: StoredPageContextEntry | undefined;
  for (const entry of state.byPageKey[pageKey] ?? []) {
    if (!entry.isActive() || databaseKey(entry.context.databaseName) !== getChatDatabase())
      continue;
    if (!selected || entry.priority >= selected.priority) selected = entry;
  }
  return selected?.context ?? null;
}

const databaseKey = (name: string | undefined) => (name ?? "").replace(/\.db$/, "");

const isCurrentDatabase = (scope: CommandScope): boolean => {
  if (databaseKey(scope.databaseName) !== getChatDatabase()) return false;
  const connection = getWindowDatabaseConnection();
  return !scope.connectionId || connection?.connectionId === scope.connectionId;
};

export function getPendingChatQuote(
  state = useActivePageChatContextStore.getState()
): PendingChatQuote | null {
  return state.pendingQuote && isCurrentDatabase(state.pendingQuote.database)
    ? state.pendingQuote
    : null;
}

export function resetActivePageChatContexts(): void {
  useActivePageChatContextStore.setState(state => ({
    byPageKey: {},
    pendingQuote: null,
    pendingQuoteSeq: state.pendingQuoteSeq + 1,
  }));
}

/** 唤起唯一右侧 ChatDock 并挂载一次性引用 */
export function openChatWithQuote(pending: ChatQuote, source: ActivePageChatContext): void {
  const connection = getWindowDatabaseConnection();
  const database: CommandScope =
    connection && databaseKey(connection.databaseName) === databaseKey(source.databaseName)
      ? { ...connection }
      : { databaseName: source.databaseName };
  if (!isCurrentDatabase(database)) return;
  useActivePageChatContextStore.setState(state => ({
    pendingQuote: { ...pending, source, database },
    pendingQuoteSeq: state.pendingQuoteSeq + 1,
  }));
  useShellStore.getState().showAssist("chat");
}

export function clearPendingChatQuote(sequence?: number): void {
  useActivePageChatContextStore.setState(state =>
    sequence === undefined
      ? { pendingQuote: null, pendingQuoteSeq: state.pendingQuoteSeq + 1 }
      : sequence === state.pendingQuoteSeq
        ? { pendingQuote: null }
        : state
  );
}

/** 在唯一右侧 ChatDock 切换到指定历史会话 */
export function openChatSessionInDock(chatId: string, databaseName = getChatDatabase()): void {
  if (databaseKey(databaseName) !== getChatDatabase()) return;
  useChatSessionStore.getState().setCurrent(MAIN_CHAT_BUCKET, chatId);
  useShellStore.getState().showAssist("chat");
}

export const formatMediaTime = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
};

/** 将待发引用（PDF 选区/截图/轻气泡接续 或 音视频字幕选句）并入本轮用户消息 */
export function applyPendingChatQuote(
  content: MessageContentItem[],
  pending: ChatQuote
): MessageContentItem[] {
  if (pending.kind === "pdf") {
    const withQuote = applyQuote(content, pending.quote);
    const followUp = pending.followUp;
    if (!followUp?.answer.trim()) return withQuote;
    const contextPrefix = `[此前针对该片段的「${followUp.actionLabel}」结果]\n${followUp.answer.trim()}\n\n`;
    const idx = withQuote.findIndex(item => item.type === "text");
    if (idx >= 0 && withQuote[idx].type === "text") {
      const next = [...withQuote];
      next[idx] = { ...withQuote[idx], text: `${contextPrefix}${withQuote[idx].text}` };
      return next;
    }
    return [{ type: "text" as const, text: contextPrefix }, ...withQuote];
  }

  if (pending.kind === "ebook") {
    const loc = pending.quote.chapterTitle?.trim() || `第 ${pending.quote.chapterIndex + 1} 章`;
    const quoteLine = pending.quote.text.trim()
      ? `> [${loc}] ${pending.quote.text.trim()}\n\n`
      : "";
    const followUp = pending.followUp;
    const followUpPrefix = followUp?.answer.trim()
      ? `[此前针对该片段的「${followUp.actionLabel}」结果]\n${followUp.answer.trim()}\n\n`
      : "";
    const prefix = `${quoteLine}${followUpPrefix}`;
    if (!prefix) return content;
    const idx = content.findIndex(item => item.type === "text");
    if (idx >= 0 && content[idx].type === "text") {
      const next = [...content];
      next[idx] = { ...content[idx], text: `${prefix}${content[idx].text}` };
      return next;
    }
    return [{ type: "text" as const, text: prefix }, ...content];
  }

  const timeLabel = formatMediaTime(pending.timeSec);
  const mediaLabel = pending.media === "audio" ? "音频" : "视频";
  const prefix = `> [${mediaLabel} ${timeLabel}] ${pending.text.trim()}\n\n`;
  const idx = content.findIndex(item => item.type === "text");
  if (idx >= 0 && content[idx].type === "text") {
    const next = [...content];
    next[idx] = { ...content[idx], text: `${prefix}${content[idx].text}` };
    return next;
  }
  return [{ type: "text" as const, text: prefix }, ...content];
}

export function preparePageChatSubmission(
  content: MessageContentItem[],
  chat: ChatMessage,
  context: ActivePageChatContext | null,
  attached: boolean,
  options: { includeAnnotations?: boolean; annotationScope?: AnnotationFilter }
): ChatSubmission {
  const state = useActivePageChatContextStore.getState();
  const pending = getPendingChatQuote(state);
  const source = attached ? (pending?.source ?? context) : null;
  const connection = getWindowDatabaseConnection();
  const database: CommandScope =
    pending?.database ??
    (connection && databaseKey(connection.databaseName) === databaseKey(chat.databaseName)
      ? { ...connection }
      : { databaseName: chat.databaseName });
  if (
    !isCurrentDatabase(database) ||
    (source && databaseKey(source.databaseName) !== databaseKey(chat.databaseName))
  ) {
    throw new Error("资料库已切换，请重新提交问题");
  }
  const commands = bindDatabaseCommands({ recordLineage }, database);
  const consume = () => {
    if (pending) clearPendingChatQuote(state.pendingQuoteSeq);
  };
  let accepted = false;
  const submission: ChatSubmission = {
    content: pending ? applyPendingChatQuote(content, pending) : content,
    restoreContent: content,
    turnContext: source?.buildTurnContext(options) ?? null,
    beforeSend: async () => isCurrentDatabase(database) && ((await source?.beforeSend?.()) ?? true),
    onQueued: consume,
    onRejected: () => {
      if (accepted || !pending || !isCurrentDatabase(database)) return;
      useActivePageChatContextStore.setState(current =>
        current.pendingQuoteSeq === state.pendingQuoteSeq && !current.pendingQuote
          ? { pendingQuote: pending }
          : current
      );
    },
    onAccepted: () => {
      if (accepted) return;
      accepted = true;
      consume();
      if (!source) return;
      void commands
        .recordLineage({
          src: source.lineageNode,
          dst: { kind: "chat-session", id: chat.id },
          relation: "discussed_in",
        })
        .then(() => {
          if (source.lineageNode.kind === "pdf") {
            void queryClient.invalidateQueries({
              queryKey: ["pdf-related", source.databaseName, source.lineageNode.id],
            });
          } else if (source.lineageNode.kind === "ebook") {
            void queryClient.invalidateQueries({
              queryKey: ["ebook-related", source.databaseName, source.lineageNode.id],
            });
          }
          useActivePageChatContextStore.setState(current => ({
            lineageRevision: current.lineageRevision + 1,
          }));
        });
    },
  };
  submission.edit = editedContent => ({
    ...submission,
    content: editedContent,
    restoreContent: editedContent,
    // 引用已经在可编辑内容里，失败时随草稿恢复，不能再挂回外部引用。
    onRejected: undefined,
  });
  return submission;
}
