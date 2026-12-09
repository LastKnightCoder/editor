import { useSidebarI18n } from "@/components/ChatSidebar/sidebar.i18n";
import {
  memo,
  lazy,
  Suspense,
  useRef,
  forwardRef,
  useImperativeHandle,
  type ReactNode,
} from "react";
import { useMemoizedFn } from "ahooks";
import { AtSign, CornerDownLeft, FileText, SquarePen } from "lucide-react";
import { IconButton, Loading, toast } from "@tau/ui";
import "katex/dist/katex.min.css";

import type { EditTextHandle } from "@tau/ui";
import { MAIN_CHAT_BUCKET } from "@/stores/useChatSessionStore";
import { useScopedChat } from "@/hooks/useScopedChat";
import useTheme from "@/hooks/useTheme";
import { MarkdownProvider } from "@/components/ChatSidebar/MarkdownContext";
import ChatDropdownSelector from "@/components/ChatDropdownSelector";
import { useChatMarkdownComponents } from "@/components/ChatUI";
import type { ChatContainerHandle } from "@/components/ChatSidebar/ChatContainer";
import type { BlockData } from "@/types/block-preview";
import { PiTerminalToggle } from "./PiTerminalDock";
import { usePiTerminalSessionId } from "./PiTerminalHost";
import { WorkspaceBar } from "./WorkspaceBar";
import { useChatStartConsumer } from "../chatStart";
import { useChatSendConsumer } from "../chatSend";

const ChatContainer = lazy(() => import("@/components/ChatSidebar/ChatContainer"));

/** 阅读列宽：消息、提示条与输入框同一列（同文章正文 ~72ch 口径） */
const READING_WIDTH = 760;

export type ChatAreaHandle = {
  scrollToTop: () => void;
};

type ChatAreaProps = {
  entry?: string;
  onEntryLocated?: () => void;
  /** 当前对话 id（页面参数）；null = 新对话草稿 */
  selectedChatId: string | null;
  onSelectChat: (chatId: string | null) => void;
  sendLoading: boolean;
  setSendLoading: (loading: boolean) => void;
  /** 可预览块的打开方式（缺省走块预览上下文） */
  onOpenBlock?: (block: BlockData) => void;
  onOpenLibrary?: () => void;
  /** 草稿槽（每个页面实例各自的新对话） */
  draftSlot?: string;
  /** 标题行右侧的附加操作 */
  headerActions?: ReactNode;
};

function EmptyHint() {
  const { t } = useSidebarI18n();
  return (
    <div className="flex h-full flex-col items-center justify-center px-6 pb-10 text-center">
      <h2 className="text-tau-title-lg text-ink-1 font-semibold">{t("empty.title")}</h2>
      <p className="text-tau-meta text-ink-3 mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1">
          <CornerDownLeft size={13} strokeWidth={1.75} />
          {t("empty.send")}
        </span>
        <span className="inline-flex items-center gap-1">
          <AtSign size={13} strokeWidth={1.75} />
          {t("empty.reference")}
        </span>
        <span className="inline-flex items-center gap-1">
          <FileText size={13} strokeWidth={1.75} />
          {t("empty.drop")}
        </span>
      </p>
    </div>
  );
}

/**
 * 对话页纸面：标题行（会话切换 / 分支 / 更多）+ ChatContainer（760 阅读列居中）。
 * 会话选择由页面参数驱动，本组件只回调 onSelectChat。
 */
const ChatArea = memo(
  forwardRef<ChatAreaHandle, ChatAreaProps>(
    (
      {
        selectedChatId,
        entry,
        onEntryLocated,
        onSelectChat,
        sendLoading,
        setSendLoading,
        onOpenBlock,
        onOpenLibrary,
        draftSlot = "chat-page",
        headerActions,
      },
      ref
    ) => {
      const { t } = useSidebarI18n();
      const { isDark } = useTheme();
      const editTitleRef = useRef<EditTextHandle>(null);
      const chatContainerRef = useRef<ChatContainerHandle>(null);

      // 当前对话由页面参数驱动；列表由应用启动时加载（主聊天）
      const { rows, currentChat, transcriptReady, newChat, rename, remove } = useScopedChat(
        MAIN_CHAT_BUCKET,
        {
          draftSlot,
          selectedId: selectedChatId,
          onSelect: onSelectChat,
          autoLoad: false,
        }
      );

      const onTitleChange = useMemoizedFn(async (title: string) => {
        try {
          await rename(currentChat.id, title);
        } catch (error) {
          toast.error(t("chat.renameFailed"));
          console.error(error);
        }
      });

      const markdownComponents = useChatMarkdownComponents({
        isDark,
        onOpenBlock,
        idPrefix: "page-block",
        liveChat: true,
      });

      const isDraft = !currentChat.sessionFile;
      const terminalSessionId = usePiTerminalSessionId(
        "main-chat",
        currentChat.id,
        currentChat.databaseName
      );

      const startedChat = useChatStartConsumer("page", {
        active: true,
        currentChatId: currentChat.id,
        isDraft,
        newChat,
        container: chatContainerRef,
      });

      const onChatCreated = useMemoizedFn((chatId: string) => {
        startedChat(chatId);
        onSelectChat(chatId);
      });
      const selectChat = useMemoizedFn((chatId: string) => onSelectChat(chatId));
      useChatSendConsumer({
        active: true,
        currentChatId: currentChat.id,
        select: selectChat,
        container: chatContainerRef,
      });

      useImperativeHandle(ref, () => ({
        scrollToTop: () => chatContainerRef.current?.scrollToTop(),
      }));

      return (
        <MarkdownProvider isDark={isDark} isVisible={true}>
          <div className="flex h-full min-w-0 flex-col overflow-hidden">
            <div className="flex h-12 flex-none items-center gap-1 pr-3 pl-5">
              <div className="min-w-0 flex-1">
                <ChatDropdownSelector
                  chats={rows}
                  currentChat={currentChat}
                  onChatSelect={onSelectChat}
                  onTitleChange={onTitleChange}
                  onChatDelete={remove}
                  titleRef={editTitleRef}
                  // 运行中（含等待作答）不禁用切换/改名/删除：运行态在模块级 runtime，
                  // 后台继续归约；删除会一并释放会话与归约条目（与停靠栏一致）
                  onOpenLibrary={onOpenLibrary}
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

            <div className="min-h-0 flex-1">
              <Suspense fallback={<Loading minHeight={0} className="h-full" />}>
                <ChatContainer
                  ref={chatContainerRef}
                  currentChat={currentChat}
                  entry={entry}
                  transcriptReady={transcriptReady}
                  onEntryLocated={onEntryLocated}
                  isDark={isDark}
                  markdownComponents={markdownComponents}
                  isVisible={true}
                  sendLoading={sendLoading}
                  setSendLoading={setSendLoading}
                  titleRef={editTitleRef}
                  onCreateNewMessage={newChat}
                  createMessageLoading={false}
                  onChatCreated={onChatCreated}
                  contentMaxWidth={READING_WIDTH}
                  emptyState={<EmptyHint />}
                  composerAccessory={
                    <WorkspaceBar
                      chatId={currentChat.id}
                      busy={sendLoading}
                      trailing={
                        terminalSessionId ? (
                          <PiTerminalToggle sessionId={terminalSessionId} />
                        ) : undefined
                      }
                    />
                  }
                />
              </Suspense>
            </div>
          </div>
        </MarkdownProvider>
      );
    }
  )
);

ChatArea.displayName = "ChatArea";

export default ChatArea;
