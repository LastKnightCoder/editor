import { useVideoWatchI18n } from "./watch.i18n";
import { videoWatchT } from "./watch.binding";
import {
  useState,
  useMemo,
  memo,
  lazy,
  Suspense,
  useRef,
  forwardRef,
  useCallback,
  useImperativeHandle,
} from "react";
import { PanelRightClose, SquarePen, X } from "lucide-react";
import { IconButton, Loading, cn, toast } from "@tau/ui";
import { useMemoizedFn } from "ahooks";
import "katex/dist/katex.min.css";
import type { EditTextHandle } from "@tau/ui";
import ChatDropdownSelector from "@/components/ChatDropdownSelector";
import useTheme from "@/hooks/useTheme";
import useDatabaseConnected from "@/hooks/useDatabaseConnected";
import { useScopedChat } from "@/hooks/useScopedChat";
import { MarkdownProvider } from "@/components/ChatSidebar/MarkdownContext";
import { useChatMarkdownComponents } from "@/components/ChatUI";
import type { ChatContainerHandle } from "@/components/ChatSidebar/ChatContainer";
import {
  AUDIO_TOOL_TARGET,
  VIDEO_TOOL_TARGET,
  buildVideoNoteSystemPrompt,
} from "@/tools/videoNoteSearchTool";
import type { MediaNoteKind } from "@/components/MediaNote/types";
import type { MessageContentItem } from "@tau/shared";
import { formatTimestamp } from "./extensions/VideoTimestamp";

const ChatContainer = lazy(() => import("@/components/ChatSidebar/ChatContainer"));

interface VideoNoteChatPanelProps {
  isVisible?: boolean;
  /** 对话所属的媒体：决定会话分桶、提示词与文案；videoNoteId 为该媒体笔记的 ID */
  media?: MediaNoteKind;
  videoNoteId: number;
  toolScope: string;
  transcript: string;
  /** 停靠在右栏（窄）：水平留白收紧、输入区紧凑 */
  docked?: boolean;
  /** 传入即在栏头显示「新对话」与「收起」 */
  onClose?: () => void;
}

/** 从转录带过来的原句：随下一条消息作为引用发出 */
export interface TranscriptQuote {
  text: string;
  /** 秒 */
  time: number;
}

export interface VideoNoteChatPanelHandle {
  attachQuote: (quote: TranscriptQuote) => void;
}

const QUICK_ASKS = [
  { labelKey: "ask.explain", prompt: "解释一下这句话" },
  { labelKey: "ask.expand", prompt: "结合前后内容展开讲讲这里" },
  { labelKey: "ask.example", prompt: "举个例子说明这句话" },
] as const;

const applyQuote = (
  content: MessageContentItem[],
  quote: TranscriptQuote,
  media: MediaNoteKind
) => {
  const lines = `> ${media === "audio" ? "录音" : "视频"} ${formatTimestamp(quote.time)}\n> ${quote.text}`;
  const index = content.findIndex(item => item.type === "text");
  if (index < 0) return [{ type: "text" as const, text: lines }, ...content];
  const next = [...content];
  const item = next[index] as Extract<MessageContentItem, { type: "text" }>;
  next[index] = { ...item, text: `${lines}\n\n${item.text}` };
  return next;
};

/** 新对话的建议提问：总结不再是独立功能，交给对话 */
const summaryPrompt = (media: MediaNoteKind) =>
  media === "audio"
    ? ({ labelKey: "suggest.summary.audio", prompt: "总结这段录音的核心观点" } as const)
    : ({ labelKey: "suggest.summary", prompt: "总结这个视频的核心观点" } as const);
const OTHER_PROMPTS = [
  { labelKey: "suggest.chapters", prompt: "按章节列出要点和时间点" },
  { labelKey: "suggest.quiz", prompt: "出 5 道自测题" },
] as const;

function ChatEmptyState({
  media,
  hasTranscript,
  onPick,
}: {
  media: MediaNoteKind;
  hasTranscript: boolean;
  onPick: (prompt: string) => void;
}) {
  const { t } = useVideoWatchI18n();
  const audio = media === "audio";
  return (
    <div className="flex h-full flex-col items-center justify-center px-6 pb-10 text-center">
      <h2 className="text-tau-title text-ink-1 font-semibold">
        {t(audio ? "chat.empty.audio" : "chat.empty")}
      </h2>
      {hasTranscript ? (
        <div className="mt-4 flex w-full max-w-[320px] flex-col gap-2">
          {[summaryPrompt(media), ...OTHER_PROMPTS].map(suggestion => (
            <button
              key={suggestion.labelKey}
              type="button"
              onClick={() => onPick(suggestion.prompt)}
              className="border-line-1 text-tau-meta text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm ease-tau-out border px-3 py-2 text-left transition-colors duration-[160ms]"
            >
              {t(suggestion.labelKey)}
            </button>
          ))}
        </div>
      ) : (
        <p className="text-tau-meta text-ink-3 mt-2">
          {t(audio ? "chat.transcriptNeeded.audio" : "chat.transcriptNeeded")}
        </p>
      )}
    </div>
  );
}

const VideoNoteChatPanel = forwardRef<VideoNoteChatPanelHandle, VideoNoteChatPanelProps>(
  function VideoNoteChatPanel(
    {
      media = "video",
      videoNoteId,
      toolScope,
      transcript,
      docked = false,
      onClose,
      isVisible = true,
    },
    ref
  ) {
    const { t } = useVideoWatchI18n();
    const { isDark } = useTheme();
    const editTitleRef = useRef<EditTextHandle>(null);
    const chatContainerRef = useRef<ChatContainerHandle>(null);

    const isConnected = useDatabaseConnected();

    const systemPrompt = useMemo(
      () =>
        buildVideoNoteSystemPrompt({
          transcript,
          target: media === "audio" ? AUDIO_TOOL_TARGET : VIDEO_TOOL_TARGET,
        }),
      [transcript, media]
    );

    // 本笔记的对话（统一会话 store 按媒体对应的 scope + 笔记 ID 分桶）
    const scope = media === "audio" ? ("audio-note-chat" as const) : ("video-note-chat" as const);
    const bucket = useMemo(() => ({ scope, domainRef: String(videoNoteId) }), [scope, videoNoteId]);
    const { rows, loaded, currentChat, select, newChat, rename, remove } = useScopedChat(bucket, {
      draftSlot: `${media}-note`,
      autoLoad: isConnected,
    });

    const [sendLoading, setSendLoading] = useState(false);

    const onTitleChange = useMemoizedFn(async (title: string) => {
      try {
        await rename(currentChat.id, title);
      } catch (error) {
        toast.error(videoWatchT("chat.renameFailed"));
        console.error(error);
      }
    });

    const handleChatSelect = useMemoizedFn((chatId: string) => {
      chatContainerRef.current?.scrollToTop();
      select(chatId);
    });

    // 代码 / 链接渲染与对话页共用
    const markdownComponents = useChatMarkdownComponents({ isDark, idPrefix: "video-note-block" });

    const [quote, setQuote] = useState<TranscriptQuote | null>(null);
    const quoteRef = useRef(quote);
    quoteRef.current = quote;
    useImperativeHandle(ref, () => ({
      attachQuote: next => {
        setQuote(next);
        window.setTimeout(() => chatContainerRef.current?.focusInput(), 60);
      },
    }));
    // 引用随这一条消息发出，发出即清掉
    const prepareUserContent = useCallback(
      (content: MessageContentItem[]) => {
        const current = quoteRef.current;
        if (!current) return content;
        setQuote(null);
        return applyQuote(content, current, media);
      },
      [media]
    );
    const fillInput = (text: string) => {
      chatContainerRef.current?.setInputValue(text);
      chatContainerRef.current?.focusInput();
    };

    const accessory = quote ? (
      <div className="mb-2 flex flex-col gap-1.5">
        <div className="bg-surface border-line-1 rounded-tau-md flex items-start gap-2 border px-2.5 py-2">
          <div className="min-w-0 flex-1">
            <div className="text-tau-meta text-ink-3 tabular-nums">
              {t(media === "audio" ? "chat.quote.audio" : "chat.quote", {
                time: formatTimestamp(quote.time),
              })}
            </div>
            <div className="text-tau-sm text-ink-2 line-clamp-2">{quote.text}</div>
          </div>
          <IconButton
            title={t("chat.removeQuote")}
            aria-label={t("chat.removeQuote")}
            onClick={() => setQuote(null)}
            className="-mt-0.5 -mr-1 size-6"
          >
            <X size={13} strokeWidth={1.75} />
          </IconButton>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {QUICK_ASKS.map(ask => (
            <button
              key={ask.labelKey}
              type="button"
              onClick={() => fillInput(ask.prompt)}
              className="border-line-1 text-tau-meta text-ink-2 hover:bg-hover hover:text-ink-1 ease-tau-out h-6 rounded-full border px-2.5 transition-colors duration-[160ms]"
            >
              {t(ask.labelKey)}
            </button>
          ))}
        </div>
      </div>
    ) : null;

    if (!loaded) {
      return <Loading minHeight={0} />;
    }

    return (
      <MarkdownProvider isDark={isDark} isVisible={isVisible}>
        <div
          className={cn("box-border flex h-full min-h-0 flex-col pb-3", docked ? "px-3" : "px-5")}
        >
          <div className="flex h-[52px] shrink-0 items-center gap-1">
            <div className="min-w-0 flex-1">
              <ChatDropdownSelector
                chats={rows}
                currentChat={currentChat}
                onChatSelect={handleChatSelect}
                onTitleChange={onTitleChange}
                onChatDelete={remove}
                titleRef={editTitleRef}
              />
            </div>
            {onClose && (
              <>
                <IconButton
                  title={t("chat.new")}
                  aria-label={t("chat.new")}
                  onClick={newChat}
                  className="size-7"
                >
                  <SquarePen size={15} strokeWidth={1.75} />
                </IconButton>
                <IconButton
                  title={t("chat.collapseShortcut")}
                  aria-label={t("chat.collapse")}
                  onClick={onClose}
                  className="size-7"
                >
                  <PanelRightClose size={15} strokeWidth={1.75} />
                </IconButton>
              </>
            )}
          </div>

          <Suspense fallback={<Loading minHeight={0} />}>
            <ChatContainer
              ref={chatContainerRef}
              currentChat={currentChat}
              isDark={isDark}
              markdownComponents={markdownComponents}
              isVisible={isVisible}
              chatScope={`${scope}:${videoNoteId}`}
              toolScope={toolScope}
              sendLoading={sendLoading}
              setSendLoading={setSendLoading}
              titleRef={editTitleRef}
              onCreateNewMessage={newChat}
              createMessageLoading={false}
              onChatCreated={select}
              customSystemPrompt={systemPrompt}
              composerAccessory={accessory}
              prepareUserContent={prepareUserContent}
              compact={docked}
              contentMaxWidth={docked ? undefined : 760}
              emptyState={
                <ChatEmptyState
                  media={media}
                  hasTranscript={!!transcript}
                  onPick={prompt => {
                    void chatContainerRef.current?.sendUserMessage([
                      { type: "text", text: prompt },
                    ]);
                  }}
                />
              }
            />
          </Suspense>
        </div>
      </MarkdownProvider>
    );
  }
);

const VideoNoteChatPanelMemo = memo(VideoNoteChatPanel);
export default VideoNoteChatPanelMemo;
