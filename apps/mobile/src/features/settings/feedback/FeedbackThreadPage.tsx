// 反馈对话页：原始反馈、开发者与用户的往来回复、状态变化事件，底部是回复框（跟随键盘抬起）。
// 数据只带当前对外状态，事件线由可确定的线索还原（见 eventsAfter）；打开即标为已读，
// 未发送的回复在离开前确认。

import {
  Activity,
  ArrowUp,
  Check,
  Image as ImageIcon,
  LoaderCircle,
  MessageCircleQuestion,
  Paperclip,
  Plus,
  ScrollText,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@tau/ui";
import { useEffect, useRef, useState } from "react";
import { MobileConfirmDialog } from "../../../components/MobileConfirmDialog";
import { PageHeader } from "../../../components/PageHeader";
import { useNavigator } from "../../../router";
import { usePageGuard } from "../../../router/pageLifecycle";
import { formatDateTimeCompact } from "../../../utils/formatTime";
import {
  APP_FEEDBACK_LIMITS,
  markFeedbackSeen,
  replyFeedback,
  type AppFeedbackAttachmentKind,
  type AppFeedbackReply,
} from "../../../services/appFeedback";
import type { FeedbackIssue } from "./errors";
import {
  feedbackIssueText,
  feedbackText,
  feedbackTranslator,
  useFeedbackI18n,
  type FeedbackMessageKey,
} from "./i18n";
import { formatFeedbackSize } from "./format";
import {
  applyInboxSnapshot,
  isNativeRuntime,
  loadFeedbackInbox,
  useFeedbackInboxStore,
} from "./inboxStore";
import { KindLabel, StatusTag } from "./InboxParts";
import { eventsAfter, openRequests } from "./inboxLogic";
import { ScreenshotTile } from "./ScreenshotTile";
import { useReplyDraft } from "./useReplyDraft";

const ATTACHMENT: Record<AppFeedbackAttachmentKind, [LucideIcon, FeedbackMessageKey]> = {
  image: [ImageIcon, "attachment.image"],
  log: [ScrollText, "logs.app"],
  perf: [Activity, "logs.perf"],
};

function AttachmentChip({
  kind,
  size,
  label,
  className,
}: {
  kind: AppFeedbackAttachmentKind;
  size?: number;
  label?: string;
  className?: string;
}) {
  const { locale } = useFeedbackI18n();
  const [Icon, messageKey] = ATTACHMENT[kind];
  return (
    <span
      className={cn(
        "bg-surface text-ink-1 inline-flex h-[22px] items-center gap-1 rounded-full px-2 text-[11.5px]",
        className
      )}
    >
      <Icon size={12} strokeWidth={1.9} aria-hidden="true" />
      {label ?? feedbackTranslator.t(messageKey)}
      {size !== undefined && (
        <span className="font-tau-mono text-tau-micro text-ink-3">
          {formatFeedbackSize(size, locale)}
        </span>
      )}
    </span>
  );
}

function ReplyBubble({ reply, time }: { reply: AppFeedbackReply; time: string }) {
  const staff = reply.author === "staff";
  return (
    <div
      className={cn(
        "flex max-w-[86%] flex-col gap-0.5",
        !staff ? "items-end self-end" : "items-start"
      )}
    >
      <div className="text-ink-3 flex gap-2 text-[11.5px]">
        <span>{feedbackTranslator.t(staff ? "thread.staff" : "thread.you")}</span>
        <span>{time}</span>
      </div>
      <div
        className={cn(
          "text-ink-1 rounded-[12px] px-3 py-2 text-[13.5px] whitespace-pre-wrap break-words",
          staff ? "bg-accent-soft rounded-tl-[4px]" : "bg-surface shadow-card rounded-tr-[4px]"
        )}
      >
        {reply.body}
        {reply.requests.length > 0 && (
          <p className="border-line-1 text-ink-2 mt-2 flex flex-wrap items-center gap-1.5 border-t border-dashed pt-1.5 text-[12px]">
            <Paperclip size={12} strokeWidth={1.9} aria-hidden="true" />
            {feedbackTranslator.t("thread.requested")}
            {reply.requests.map(kind => (
              <AttachmentChip key={kind} kind={kind} />
            ))}
          </p>
        )}
        {reply.attachments.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {reply.attachments.map(attachment => (
              <AttachmentChip
                key={attachment.id}
                kind={attachment.kind}
                size={attachment.size}
                className="border-line-1 bg-page h-[26px] border"
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function EventLine({ messageKey }: { messageKey: FeedbackMessageKey }) {
  return (
    <div className="text-ink-3 flex items-center gap-2 text-[11.5px]">
      <span className="bg-line-1 h-px flex-1" />
      {feedbackTranslator.t(messageKey)}
      <span className="bg-line-1 h-px flex-1" />
    </div>
  );
}

export function FeedbackThreadPage({ feedbackId }: { feedbackId: string }) {
  useFeedbackI18n();
  const navigator = useNavigator();
  const item = useFeedbackInboxStore(state => state.items.find(entry => entry.id === feedbackId));
  const loaded = useFeedbackInboxStore(state => state.loaded);
  // 开发者请求附带的日志默认勾上
  const draft = useReplyDraft(feedbackId, {
    includeLogs: (item ? openRequests(item) : []).includes("log"),
  });
  const [sending, setSending] = useState(false);
  const [issue, setIssue] = useState<FeedbackIssue | null>(null);
  const [leave, setLeave] = useState<{ resolve(value: boolean): void }>();
  const fileInput = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composeRef = useRef<HTMLTextAreaElement>(null);
  // 守卫与异步回调读取最新状态，不重建注册
  const state = useRef({ sending, dirty: draft.dirty });
  state.current = { sending, dirty: draft.dirty };

  // 冷启动点通知进对话时收件箱可能还没加载
  useEffect(() => {
    void loadFeedbackInbox();
  }, []);

  // 打开对话、以及正看着的对话来了新回复，都算看过
  const updatedAt = item?.publicUpdatedAt;
  useEffect(() => {
    if (!isNativeRuntime() || !updatedAt) return;
    void markFeedbackSeen(feedbackId)
      .then(applyInboxSnapshot)
      .catch(() => undefined);
  }, [feedbackId, updatedAt]);

  usePageGuard(() =>
    !state.current.dirty && !state.current.sending
      ? true
      : new Promise<boolean>(resolve => setLeave({ resolve }))
  );

  const replyCount = item?.replies.length ?? 0;
  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [replyCount]);

  // 回复框随内容增高，最高三行左右
  useEffect(() => {
    const node = composeRef.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 90)}px`;
  }, [draft.body]);

  const send = async () => {
    if (!draft.ready || state.current.sending) return;
    setSending(true);
    setIssue(null);
    try {
      const input = draft.toReply();
      const result = await replyFeedback(input);
      if (result.ok) {
        // Rust 已并入这条回复并标为已读，回读缓存即可
        draft.resetSubmitted(input.clientRequestId, input.imageIds);
        void loadFeedbackInbox();
      } else {
        setIssue({ kind: "response", response: result });
      }
    } catch (error) {
      setIssue({ kind: "cause", cause: error, fallback: "error.reply" });
    } finally {
      setSending(false);
    }
  };

  const full = draft.images.length >= APP_FEEDBACK_LIMITS.images;
  return (
    <div className="mobile-kb-screen bg-page fixed inset-0 z-50 flex flex-col">
      <PageHeader
        title={feedbackTranslator.t("thread.title")}
        onBack={() => void navigator.goBack("ui")}
        actions={item ? <StatusTag status={item.status} /> : undefined}
      />
      {/* 底部安全区由常显的回复框承载，滚动区末尾只留呼吸 */}
      <div
        ref={scrollRef}
        data-page-footer
        className="mobile-page-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 py-3"
      >
        {item ? (
          <>
            <article className="bg-surface shadow-card rounded-[14px] px-3.5 py-3">
              <p className="text-ink-1 text-[14px] break-words whitespace-pre-wrap">
                {item.message}
              </p>
              <div className="text-ink-3 mt-2 flex items-center gap-2.5 text-[11.5px]">
                <KindLabel kind={item.kind} />
                <span>{formatDateTimeCompact(Date.parse(item.createdAt))}</span>
                {item.imageCount > 0 && (
                  <span className="flex items-center gap-1">
                    <ImageIcon size={12} strokeWidth={1.9} aria-hidden="true" />
                    {feedbackText("thread.images", { count: item.imageCount })}
                  </span>
                )}
              </div>
            </article>
            {item.replies.map((reply, index) => (
              <div key={reply.id} className="contents">
                <ReplyBubble
                  reply={reply}
                  time={formatDateTimeCompact(Date.parse(reply.createdAt))}
                />
                {eventsAfter(item, index).map(messageKey => (
                  <EventLine key={messageKey} messageKey={messageKey} />
                ))}
              </div>
            ))}
            {!item.replies.length && <EventLine messageKey="thread.received" />}
          </>
        ) : loaded ? (
          // 快照到达前不下结论：冷启动点通知进对话时收件箱还在读
          <p className="text-ink-3 px-8 py-10 text-center text-[12.5px]">
            {feedbackTranslator.t("thread.missing")}
          </p>
        ) : null}
      </div>
      {item?.status === "waiting_user" && (
        <div className="border-warn bg-warn-soft mx-3.5 mb-2 flex items-start gap-2 rounded-[12px] border px-3 py-2">
          <MessageCircleQuestion
            size={15}
            strokeWidth={1.9}
            className="text-warn mt-0.5 shrink-0"
          />
          <span className="text-ink-1 text-[12.5px]">{feedbackTranslator.t("thread.ask")}</span>
        </div>
      )}
      {issue && (
        <p role="alert" className="text-danger px-4 pb-1 text-[12.5px]">
          {feedbackIssueText(issue)}
        </p>
      )}
      <div className="border-line-1 flex flex-wrap items-center gap-2 border-t px-3.5 pt-2.5">
        {draft.images.map(image => (
          <ScreenshotTile key={image.id} image={image} onRemove={draft.removeImage} compact />
        ))}
        <button
          type="button"
          aria-pressed={draft.includeLogs}
          onClick={() => draft.setIncludeLogs(!draft.includeLogs)}
          className={cn(
            "flex h-[30px] items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold transition-colors",
            draft.includeLogs
              ? "bg-accent-soft text-accent-text"
              : "bg-surface shadow-card text-ink-1"
          )}
        >
          <ScrollText size={13} strokeWidth={1.9} aria-hidden="true" />
          {feedbackTranslator.t("reply.includeLogs")}
          {draft.includeLogs && <Check size={13} strokeWidth={2.2} aria-hidden="true" />}
        </button>
        {draft.imageError && (
          <p className="text-warn basis-full text-[12px]">{feedbackIssueText(draft.imageError)}</p>
        )}
      </div>
      <div
        className="bg-surface flex items-end gap-2 px-2.5 pt-1.5"
        style={{
          paddingBottom: "calc(var(--mobile-screen-safe-bottom) + 10px)",
        }}
      >
        <button
          type="button"
          aria-label={feedbackTranslator.t("reply.addImage")}
          disabled={full || draft.processing > 0}
          onClick={() => fileInput.current?.click()}
          className="bg-hover text-ink-2 grid size-[38px] shrink-0 place-items-center rounded-full disabled:opacity-40"
        >
          <Plus size={18} strokeWidth={2.2} aria-hidden="true" />
        </button>
        <textarea
          ref={composeRef}
          aria-label={feedbackTranslator.t("reply.label")}
          rows={1}
          maxLength={APP_FEEDBACK_LIMITS.reply}
          placeholder={feedbackTranslator.t(
            item?.status === "done" ? "reply.placeholderDone" : "reply.placeholder"
          )}
          value={draft.body}
          onChange={event => draft.setBody(event.target.value)}
          onKeyDown={event => {
            // 连同回车一起交给输入法与换行；桌面类键盘用 ⌘/Ctrl+回车发送
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              void send();
            }
          }}
          className="input-base bg-page max-h-[90px] min-h-[38px] flex-1 resize-none rounded-[19px] px-3.5 py-2 leading-relaxed"
        />
        <button
          type="button"
          aria-label={feedbackTranslator.t("reply.send")}
          disabled={!draft.ready || sending}
          onClick={() => void send()}
          className="bg-accent text-ink-inverse grid size-[38px] shrink-0 place-items-center rounded-full transition-transform active:scale-95 disabled:opacity-50"
        >
          {sending ? (
            <LoaderCircle size={18} className="animate-spin" aria-hidden="true" />
          ) : (
            <ArrowUp size={18} strokeWidth={2.4} aria-hidden="true" />
          )}
        </button>
      </div>
      <input
        ref={fileInput}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        hidden
        onChange={async event => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          for (const file of files) await draft.addImage(file);
        }}
      />
      <MobileConfirmDialog
        open={!!leave}
        title={feedbackTranslator.t("reply.discardTitle")}
        confirmText={feedbackTranslator.t("reply.discardAction")}
        danger
        onCancel={() => {
          leave?.resolve(false);
          setLeave(undefined);
        }}
        onConfirm={() => {
          draft.reset();
          leave?.resolve(true);
          setLeave(undefined);
        }}
      />
    </div>
  );
}
