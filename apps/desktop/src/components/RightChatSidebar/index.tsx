import { useSidebarI18n } from "@/components/ChatSidebar/sidebar.i18n";
import { useShallow } from "zustand/react/shallow";
import { useState, useEffect, useMemo, memo, lazy, Suspense, useRef, type ReactNode } from "react";
import { IconButton, Loading, toast } from "@tau/ui";
import { SquarePen } from "lucide-react";
import { useMemoizedFn } from "ahooks";
import "katex/dist/katex.min.css";

import type { EditTextHandle } from "@tau/ui";
import type { MessageContentItem } from "@tau/shared";
import type { ChatMessage } from "@/types";
import { bindDatabaseCommands, getWindowDatabaseConnection } from "@/services/command-context";
import type { BlockData } from "@/types/block-preview";
import type { AnnotationFilter } from "@/features/pdfs/reader/annotationModel";

import { findDiscussedChatIds } from "@/commands/lineage";
import { usePageOptional } from "@/page/PageProvider";
import {
  clearPendingChatQuote,
  getActivePageChatContext,
  getPendingChatQuote,
  preparePageChatSubmission,
  useActivePageChatContextStore,
} from "@/services/active-page-chat-context";
import useChatSessionStore, { MAIN_CHAT_BUCKET, bucketKeyOf } from "@/stores/useChatSessionStore";
import { useScopedChat } from "@/hooks/useScopedChat";
import { useChatStartConsumer } from "@/features/chat/chatStart";
import { useChatSendConsumer } from "@/features/chat/chatSend";
import useTheme from "@/hooks/useTheme";

import { MarkdownProvider } from "@/components/ChatSidebar/MarkdownContext";
import { useChatMarkdownComponents } from "@/components/ChatUI";

import type { ChatContainerHandle } from "@/components/ChatSidebar/ChatContainer";
import ChatDropdownSelector from "@/components/ChatDropdownSelector";
import { PiTerminalToggle } from "@/features/chat/components/PiTerminalDock";
import { usePiTerminalSessionId } from "@/features/chat/components/PiTerminalHost";
import { WorkspaceBar } from "@/features/chat/components/WorkspaceBar";
import { clearDockEntry, useDockEntryStore } from "@/features/chat/openInDock";
import { ActivePageComposerPills, LinkedChatHintBar } from "./ActivePageContextBar";

const ChatContainer = lazy(() => import("@/components/ChatSidebar/ChatContainer"));

export interface RightChatPanelProps {
  /** 面板是否可见（收起时不渲染对话流，保留滚动位置） */
  open: boolean;
  /** 可预览块的打开方式；缺省在 legacy 标签页中打开 */
  onOpenBlock?: (block: BlockData) => void;
  /** 标题行右侧的附加操作（新壳层停靠栏的开页 / 关闭按钮） */
  headerActions?: ReactNode;
  /** 会话列表末行「全部会话…」 */
  onOpenLibrary?: () => void;
}

/**
 * 右侧对话面板主体（全应用唯一 ChatDock）：会话下拉 + 当前页上下文胶囊 + ChatContainer。
 * 当前会话统一记在 useChatSessionStore.currentIds（main-chat 桶）；打开 PDF / 音视频页时，
 * 自动通过 ActivePageChatContext 注入当轮 getTurnContext（不改 systemPrompt、不破缓存）。
 */
export const RightChatPanel = memo(
  ({ open, onOpenBlock, headerActions, onOpenLibrary }: RightChatPanelProps) => {
    const { t } = useSidebarI18n();
    const { isDark } = useTheme();
    const message = toast;
    const editTitleRef = useRef<EditTextHandle>(null);
    const chatContainerRef = useRef<ChatContainerHandle>(null);
    const page = usePageOptional();
    const currentPageKey = page?.state.back[page.state.back.length - 1]?.key;

    const { activePageContext, pendingQuote, pendingQuoteSeq, lineageRevision } =
      useActivePageChatContextStore(
        useShallow(state => ({
          activePageContext: getActivePageChatContext(currentPageKey, state),
          pendingQuote: getPendingChatQuote(state),
          lineageRevision: state.lineageRevision,
          pendingQuoteSeq: state.pendingQuoteSeq,
        }))
      );

    const { currentChatId, setCurrent } = useChatSessionStore(
      useShallow(state => ({
        currentChatId: state.currentIds[bucketKeyOf(MAIN_CHAT_BUCKET)] ?? null,
        setCurrent: state.setCurrent,
      }))
    );
    const setCurrentChatId = (id: string | null) => setCurrent(MAIN_CHAT_BUCKET, id);

    const { rows, currentChat, transcriptReady, select, newChat, rename, remove } = useScopedChat(
      MAIN_CHAT_BUCKET,
      {
        draftSlot: "dock",
        selectedId: currentChatId,
        onSelect: setCurrentChatId,
        autoLoad: false,
      }
    );

    const [dropdownOpen, setDropdownOpen] = useState(false);
    const [attachActivePage, setAttachActivePage] = useState(true);
    const [includeAnnotations, setIncludeAnnotations] = useState(false);
    const [annotationScope, setAnnotationScope] = useState<AnnotationFilter>("all");
    const [dismissedHints, setDismissedHints] = useState<Record<string, boolean>>({});
    const [relatedChatIds, setRelatedChatIds] = useState<string[]>([]);

    // 切换到新文档时恢复默认附带该页上下文，并反查 entity_lineage(discussed_in) 历史关联会话
    const composerContext = pendingQuote?.source ?? activePageContext;
    const composerEntityKey = composerContext?.entityKey ?? null;
    const entityKey = activePageContext?.entityKey ?? null;
    useEffect(() => {
      setAttachActivePage(true);
      setIncludeAnnotations(false);
      setAnnotationScope("all");
    }, [composerEntityKey]);
    useEffect(() => {
      const lineageNode = getActivePageChatContext(currentPageKey)?.lineageNode;
      setRelatedChatIds([]);
      if (!lineageNode) {
        setRelatedChatIds([]);
        return;
      }
      let cancelled = false;
      const commands = bindDatabaseCommands(
        { findDiscussedChatIds },
        getWindowDatabaseConnection()
      );
      void commands
        .findDiscussedChatIds(lineageNode)
        .then(ids => {
          if (!cancelled) setRelatedChatIds(ids);
        })
        .catch(() => {
          if (!cancelled) setRelatedChatIds([]);
        });
      return () => {
        cancelled = true;
      };
    }, [entityKey, currentPageKey, lineageRevision]);

    const attachedQuoteSeq = useRef<number | null>(null);
    useEffect(() => {
      if (!pendingQuote || attachedQuoteSeq.current === pendingQuoteSeq) return;
      attachedQuoteSeq.current = pendingQuoteSeq;
      setAttachActivePage(true);
    }, [pendingQuote, pendingQuoteSeq]);

    // 重新展开只恢复焦点，不撤销用户本轮移出上下文的选择。
    useEffect(() => {
      if (!pendingQuote || !open) return;
      const timer = window.setTimeout(() => chatContainerRef.current?.focusInput(), 80);
      return () => window.clearTimeout(timer);
    }, [pendingQuote, pendingQuoteSeq, open]);

    const relatedRows = useMemo(() => {
      if (relatedChatIds.length === 0) return [];
      const idSet = new Set(relatedChatIds);
      return rows
        .filter(row => !row.archived && idSet.has(row.id))
        .sort((a, b) => b.updateTime - a.updateTime);
    }, [rows, relatedChatIds]);

    const showLinkedHint = Boolean(
      entityKey &&
      relatedRows.length > 0 &&
      !relatedRows.some(row => row.id === currentChat.id) &&
      !dismissedHints[entityKey]
    );

    const dockEntry = useDockEntryStore(state =>
      state.intent?.sessionId === currentChat.id &&
      state.intent.database === currentChat.databaseName
        ? state.intent
        : null
    );

    const [sendLoading, setSendLoading] = useState(false);
    const startedChat = useChatStartConsumer("dock", {
      active: open,
      currentChatId: currentChat.id,
      isDraft: !currentChat.sessionFile,
      newChat,
      container: chatContainerRef,
    });
    const onChatCreated = useMemoizedFn((chatId: string) => {
      startedChat(chatId);
      select(chatId);
    });
    useChatSendConsumer({
      active: open,
      currentChatId: currentChat.id,
      select,
      container: chatContainerRef,
    });

    const prepareSubmission = useMemoizedFn((content: MessageContentItem[], chat: ChatMessage) =>
      preparePageChatSubmission(content, chat, activePageContext, attachActivePage, {
        includeAnnotations,
        annotationScope,
      })
    );

    const getTurnContext = useMemoizedFn(() => {
      if (!activePageContext || !attachActivePage) return null;
      return activePageContext.buildTurnContext({
        includeAnnotations,
        annotationScope,
      });
    });

    const onTitleChange = useMemoizedFn(async (title: string) => {
      try {
        await rename(currentChat.id, title);
      } catch (error) {
        message.error(t("chat.renameFailed"));
        console.error(error);
      }
    });

    const handleChatSelect = useMemoizedFn((chatId: string) => {
      chatContainerRef.current?.scrollToTop();
      select(chatId);
    });

    const handleChatDelete = useMemoizedFn((chatId: string) => remove(chatId));

    const handleOpenInTab = useMemoizedFn((block: BlockData) => {
      onOpenBlock?.(block);
    });

    const markdownComponents = useChatMarkdownComponents({
      isDark,
      onOpenBlock: handleOpenInTab,
      idPrefix: "dock-block",
      liveChat: true,
    });

    const terminalSessionId = usePiTerminalSessionId(
      "main-chat",
      currentChat.id,
      currentChat.databaseName
    );

    const composerAccessory = (
      <div className="flex flex-col">
        <ActivePageComposerPills
          context={composerContext}
          attached={attachActivePage}
          onToggleAttached={() => setAttachActivePage(v => !v)}
          includeAnnotations={includeAnnotations}
          onToggleIncludeAnnotations={() => setIncludeAnnotations(v => !v)}
          annotationScope={annotationScope}
          onAnnotationScopeChange={setAnnotationScope}
          pendingQuote={pendingQuote}
          onClearPendingQuote={() => clearPendingChatQuote()}
        />
        <WorkspaceBar
          chatId={currentChat.id}
          busy={sendLoading}
          trailing={
            terminalSessionId ? (
              <PiTerminalToggle sessionId={terminalSessionId} compact />
            ) : undefined
          }
        />
      </div>
    );

    return (
      <MarkdownProvider isDark={isDark} isVisible={open}>
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex h-11 flex-none items-center gap-0.5 pr-2 pl-3">
            <div className="min-w-0 flex-1">
              <ChatDropdownSelector
                chats={rows}
                currentChat={currentChat}
                onChatSelect={handleChatSelect}
                onTitleChange={onTitleChange}
                onChatDelete={handleChatDelete}
                titleRef={editTitleRef}
                onOpenLibrary={onOpenLibrary}
                relatedChatIds={relatedChatIds}
                listOpen={dropdownOpen}
                onListOpenChange={setDropdownOpen}
              />
            </div>
            <IconButton
              title={t("chat.new")}
              aria-label={t("chat.new")}
              onClick={newChat}
              className="size-7"
            >
              <SquarePen size={15} strokeWidth={1.75} />
            </IconButton>
            {headerActions}
          </div>

          {showLinkedHint && entityKey && relatedRows[0] && (
            <LinkedChatHintBar
              count={relatedRows.length}
              onJumpLatest={() => handleChatSelect(relatedRows[0].id)}
              onOpenAll={() => setDropdownOpen(true)}
              onDismiss={() => setDismissedHints(prev => ({ ...prev, [entityKey]: true }))}
            />
          )}

          <div className={open ? "min-h-0 flex-1" : "hidden"}>
            <Suspense fallback={<Loading minHeight={0} className="h-full" />}>
              <ChatContainer
                ref={chatContainerRef}
                currentChat={currentChat}
                entry={dockEntry?.entry}
                entryRequestId={dockEntry?.requestId}
                transcriptReady={transcriptReady}
                onEntryLocated={dockEntry ? () => clearDockEntry(dockEntry) : undefined}
                isDark={isDark}
                markdownComponents={markdownComponents}
                isVisible={open}
                sendLoading={sendLoading}
                setSendLoading={setSendLoading}
                titleRef={editTitleRef}
                onCreateNewMessage={newChat}
                createMessageLoading={false}
                preserveScrollPosition
                scrollPositionScope="right-chat-sidebar"
                onChatCreated={onChatCreated}
                prepareSubmission={prepareSubmission}
                hasExternalContent={Boolean(pendingQuote)}
                getTurnContext={getTurnContext}
                compact
                composerAccessory={composerAccessory}
              />
            </Suspense>
          </div>
        </div>
      </MarkdownProvider>
    );
  }
);

RightChatPanel.displayName = "RightChatPanel";
