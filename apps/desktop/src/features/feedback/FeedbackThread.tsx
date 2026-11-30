/**
 * 一条反馈的对话：原始反馈、开发者与用户的往来回复、状态变化事件，底部是回复框。
 * 数据只带当前对外状态，事件线由可确定的线索还原（见 eventsAfter）。
 * 开发者请求补充时，回复框直接展开对方希望附带的截图或日志。
 */

import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ChevronLeft,
  Image,
  ImagePlus,
  MessageCircleQuestion,
  Paperclip,
  ScrollText,
  Send,
  type LucideIcon,
} from "lucide-react";
import { Button, IconButton, Textarea, cn } from "@tau/ui";
import { APP_FEEDBACK_LIMITS } from "@/types/app-feedback";
import type {
  AppFeedbackAttachmentKind,
  AppFeedbackReply,
  FeedbackCaptureSource,
} from "@/types/app-feedback";
import { replyFeedback } from "@/commands/feedback";
import { feedbackFirstLine, formatFeedbackSize, formatFeedbackTime } from "./format";
import {
  feedbackIssueText,
  feedbackText,
  feedbackTranslator,
  useFeedbackI18n,
  type FeedbackMessageKey,
} from "./i18n";
import type { FeedbackIssue } from "./errors";
import type { InboxItem } from "./inboxStore";
import type { FeedbackDraft } from "./useFeedbackDraft";
import { Logs, Screenshots } from "./FeedbackForm";
import { KindLabel, StatusTag } from "./InboxParts";

const ATTACHMENT: Record<AppFeedbackAttachmentKind, [LucideIcon, FeedbackMessageKey]> = {
  image: [Image, "attachment.image"],
  log: [ScrollText, "logs.app"],
  perf: [Activity, "logs.perf"],
};

/** 回复之后发生的状态变化：带 requests 的开发者回复即「请求补充」，紧随其后的用户补充让反馈
 *  回到已收到；已处理且最后一条是开发者回复即「已修复并告知」 */
function eventsAfter(item: InboxItem, index: number): FeedbackMessageKey[] {
  const reply = item.replies[index];
  const events: FeedbackMessageKey[] = [];
  if (reply.author === "staff" && reply.requests.length) events.push("thread.event.waiting_user");
  const previous = item.replies[index - 1];
  if (reply.author === "user" && previous?.author === "staff" && previous.requests.length)
    events.push("thread.event.replied");
  if (item.status === "done" && index === item.replies.length - 1 && reply.author === "staff")
    events.push("thread.event.done");
  return events;
}

function EventLine({ messageKey }: { messageKey: FeedbackMessageKey }) {
  return (
    <div className="text-tau-sm text-ink-3 flex items-center gap-2">
      <span className="bg-line-1 h-px flex-1" />
      {feedbackTranslator.t(messageKey)}
      <span className="bg-line-1 h-px flex-1" />
    </div>
  );
}

function ReplyBubble({ reply, locale }: { reply: AppFeedbackReply; locale: string }) {
  const staff = reply.author === "staff";
  return (
    <div className={cn("flex max-w-[86%] flex-col gap-0.5", !staff && "self-end")}>
      <div className="text-tau-sm text-ink-3 flex gap-2">
        <span>{feedbackTranslator.t(staff ? "thread.staff" : "thread.you")}</span>
        <span>{formatFeedbackTime(reply.createdAt, locale)}</span>
      </div>
      <div
        className={cn(
          "text-tau-body text-ink-1 rounded-[12px] px-3 py-2 whitespace-pre-wrap break-words",
          staff ? "bg-accent-soft rounded-tl-[4px]" : "bg-page rounded-tr-[4px]"
        )}
      >
        {reply.body}
        {reply.requests.length > 0 && (
          <p className="border-line-1 text-ink-2 mt-2 flex flex-wrap items-center gap-1.5 border-t border-dashed pt-1.5">
            <Paperclip size={12} strokeWidth={1.75} />
            {feedbackTranslator.t("thread.requested")}
            {reply.requests.map(kind => {
              const [Icon, label] = ATTACHMENT[kind];
              return (
                <span
                  key={kind}
                  className="border-line-1 bg-surface text-tau-sm text-ink-1 inline-flex h-[22px] items-center gap-1 rounded-full border px-2"
                >
                  <Icon size={12} strokeWidth={1.75} />
                  {feedbackTranslator.t(label)}
                </span>
              );
            })}
          </p>
        )}
        {reply.attachments.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {reply.attachments.map(attachment => {
              const [Icon, label] = ATTACHMENT[attachment.kind];
              return (
                <span
                  key={attachment.id}
                  className="border-line-1 bg-surface text-tau-sm text-ink-2 inline-flex h-[26px] items-center gap-1.5 rounded-[8px] border px-2.5"
                >
                  <Icon size={13} strokeWidth={1.75} className="text-ink-3" />
                  {feedbackTranslator.t(label)}
                  <span className="font-tau-mono text-tau-micro">
                    {formatFeedbackSize(attachment.size, locale)}
                  </span>
                </span>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function FeedbackThread({
  item,
  draft,
  attachOpen,
  onAttachOpenChange,
  onBack,
  onCapture,
  onAnnotate,
  onError,
  issue,
}: {
  item: InboxItem;
  draft: FeedbackDraft;
  /** 附件区是否展开：由窗口持有，进标注再回来不丢 */
  attachOpen: boolean;
  onAttachOpenChange: (open: boolean) => void;
  onBack: () => void;
  onCapture: (source?: FeedbackCaptureSource) => void;
  onAnnotate: (id: string) => void;
  onError: (issue: FeedbackIssue) => void;
  issue: FeedbackIssue | null;
}) {
  const { locale } = useFeedbackI18n();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const submission = useRef(0);

  // 离开对话后迟到的回执不再改动界面
  useEffect(
    () => () => {
      submission.current++;
    },
    []
  );
  useEffect(() => {
    const node = scroll.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [item.replies.length]);

  const send = async () => {
    if (sending || !draft.replyReady) return;
    const current = ++submission.current;
    setSending(true);
    setError(null);
    try {
      const input = draft.toReply(item.id);
      const result = await replyFeedback(input);
      if (current !== submission.current) return;
      // 主进程已并入这条回复并广播，这里只清空草稿
      if (result.ok) draft.resetSubmitted(input.clientRequestId);
      else setError(feedbackIssueText({ kind: "response", response: result }));
    } catch (cause) {
      if (current === submission.current)
        setError(feedbackIssueText({ kind: "cause", cause, fallback: "error.reply" }));
    } finally {
      if (current === submission.current) setSending(false);
    }
  };

  return (
    <>
      <div className="border-line-1 flex shrink-0 items-center gap-1.5 border-b py-1.5 pr-3.5 pl-2">
        <IconButton aria-label={feedbackTranslator.t("thread.back")} onClick={onBack}>
          <ChevronLeft size={15} />
        </IconButton>
        <span className="text-tau-body text-ink-1 min-w-0 flex-1 truncate font-medium">
          {feedbackFirstLine(item.message)}
        </span>
        <StatusTag status={item.status} />
      </div>
      <div
        ref={scroll}
        className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-[18px] py-3.5"
      >
        <article className="bg-page rounded-tau-md px-3 py-2.5">
          <p className="text-tau-body text-ink-1 break-words whitespace-pre-wrap">{item.message}</p>
          <div className="text-tau-sm text-ink-3 mt-1.5 flex items-center gap-2.5">
            <KindLabel kind={item.kind} />
            <span>{formatFeedbackTime(item.createdAt, locale)}</span>
            {item.imageCount > 0 && (
              <span className="flex items-center gap-1">
                <Image size={12} strokeWidth={1.75} />
                {feedbackText("thread.images", { count: item.imageCount })}
              </span>
            )}
          </div>
        </article>
        {item.replies.map((reply, index) => (
          <div key={reply.id} className="contents">
            <ReplyBubble reply={reply} locale={locale} />
            {eventsAfter(item, index).map(messageKey => (
              <EventLine key={messageKey} messageKey={messageKey} />
            ))}
          </div>
        ))}
        {!item.replies.length && <EventLine messageKey="thread.received" />}
      </div>
      <div className="border-line-1 flex max-h-[58%] shrink-0 flex-col gap-2 overflow-y-auto border-t px-3.5 pt-2.5 pb-3">
        {(error || issue) && (
          <p role="alert" className="text-tau-sm text-danger">
            {error || (issue && feedbackIssueText(issue))}
          </p>
        )}
        {item.status === "waiting_user" && (
          <div className="border-warn bg-warn-soft rounded-tau-sm flex gap-2 border px-3 py-2">
            <MessageCircleQuestion
              size={15}
              strokeWidth={1.75}
              className="text-warn mt-0.5 shrink-0"
            />
            <span className="text-tau-sm text-ink-1">{feedbackTranslator.t("thread.ask")}</span>
          </div>
        )}
        <Textarea
          aria-label={feedbackTranslator.t("reply.label")}
          rows={3}
          maxLength={APP_FEEDBACK_LIMITS.reply}
          placeholder={feedbackTranslator.t(
            item.status === "done" ? "reply.placeholderDone" : "reply.placeholder"
          )}
          value={draft.fields.message}
          onChange={event => draft.update({ message: event.target.value })}
        />
        {attachOpen && (
          <>
            <Screenshots
              draft={draft}
              onCapture={onCapture}
              onAnnotate={onAnnotate}
              onError={onError}
            />
            <Logs draft={draft} />
          </>
        )}
        <div className="flex items-center gap-1">
          {!attachOpen && (
            <>
              <Button
                variant="ghost"
                size="sm"
                icon={ImagePlus}
                onClick={() => onAttachOpenChange(true)}
              >
                {feedbackTranslator.t("reply.addScreenshot")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                icon={ScrollText}
                onClick={() => onAttachOpenChange(true)}
              >
                {feedbackTranslator.t("reply.attachLogs")}
              </Button>
            </>
          )}
          <Button
            variant="primary"
            size="sm"
            icon={Send}
            className="ml-auto"
            loading={sending}
            disabled={!draft.replyReady}
            onClick={() => void send()}
          >
            {feedbackTranslator.t("reply.action")}
          </Button>
        </div>
      </div>
    </>
  );
}
