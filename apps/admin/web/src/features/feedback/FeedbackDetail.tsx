import { useState } from "react";
import {
  Archive,
  AtSign,
  Check,
  CircleDashed,
  CloudOff,
  Download,
  Eye,
  MessageCircleQuestion,
  Paperclip,
  Send,
  Fingerprint,
  MonitorSmartphone,
  NotebookPen,
  RotateCcw,
  ScrollText,
  VenetianMask,
} from "lucide-react";
import {
  Button,
  Checkbox,
  ImagePreview,
  Loading,
  Panel,
  Popover,
  Tag,
  Textarea,
  cn,
} from "@tau/ui";
import type {
  AppFeedbackAttachment,
  AppFeedbackContext,
  AppFeedbackDetail,
  AppFeedbackReply,
  AppFeedbackStatus,
} from "@tau/plugin-portal/contracts";
import { api, errorMessage } from "../../api";
import { formatTime } from "../../components/format";
import { ErrorState } from "../../components/states";
import {
  KIND_COLORS,
  KIND_LABELS,
  PUBLIC_STATUS_COLORS,
  PUBLIC_STATUS_LABELS,
  STATUS_COLORS,
  STATUS_LABELS,
  formatBytes,
  platformLabel,
} from "./labels";
import {
  attachmentPath,
  useAppFeedbackDetail,
  useAttachmentUrl,
  useReplyAppFeedback,
  useUpdateAppFeedback,
} from "./queries";

const CONTEXT_LABELS: [keyof AppFeedbackContext, string][] = [
  ["appVersion", "版本"],
  ["platform", "系统"],
  ["osVersion", "系统版本"],
  ["arch", "架构"],
  ["page", "当前页面"],
  ["theme", "外观"],
  ["locale", "语言"],
];
const LOG_LABELS: Record<Exclude<AppFeedbackAttachment["kind"], "image">, string> = {
  log: "普通日志",
  perf: "性能日志",
};

function Section({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof ScrollText;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Panel pad="compact" className="flex flex-col gap-2">
      <h3 className="text-tau-sm text-ink-3 flex items-center gap-1.5 font-medium">
        <Icon size={13} />
        {title}
      </h3>
      {children}
    </Panel>
  );
}

function Screenshot({
  feedbackId,
  attachment,
  index,
  total,
  onOpen,
}: {
  feedbackId: string;
  attachment: AppFeedbackAttachment;
  index: number;
  total: number;
  onOpen: (url: string) => void;
}) {
  const { url, isError } = useAttachmentUrl(feedbackId, attachment.id);
  return (
    <figure className="flex flex-col gap-1">
      <button
        type="button"
        disabled={!url}
        onClick={() => url && onOpen(url)}
        className="border-line-1 bg-surface rounded-tau-sm grid h-[170px] cursor-zoom-in place-items-center overflow-hidden border"
      >
        {url ? (
          <img src={url} alt={`截图 ${index + 1}`} className="size-full object-cover object-top" />
        ) : isError ? (
          <span className="text-tau-sm text-ink-3">截图读取失败</span>
        ) : (
          <Loading minHeight={0} />
        )}
      </button>
      <figcaption className="text-tau-micro text-ink-3 flex gap-2">
        <span>
          {index + 1} / {total}
        </span>
        <span className="font-tau-mono">
          {formatBytes(attachment.size)} · {attachment.mime.replace("image/", "")}
        </span>
      </figcaption>
    </figure>
  );
}

interface AttachmentsProps {
  feedbackId: string;
  attachments: AppFeedbackAttachment[];
}

function Gallery({ feedbackId, attachments }: AttachmentsProps) {
  const images = attachments.filter(item => item.kind === "image");
  const [urls, setUrls] = useState<Record<number, string>>({});
  const [preview, setPreview] = useState<number | null>(null);
  if (!images.length) return null;
  const loaded = images.map((_, index) => urls[index]).filter(Boolean);
  return (
    <div className="grid grid-cols-2 gap-3">
      {images.map((attachment, index) => (
        <Screenshot
          key={attachment.id}
          feedbackId={feedbackId}
          attachment={attachment}
          index={index}
          total={images.length}
          onOpen={url => {
            setUrls(current => ({ ...current, [index]: url }));
            setPreview(index);
          }}
        />
      ))}
      <ImagePreview
        images={images.map((_, index) => ({
          src: urls[index] ?? "",
          alt: `截图 ${index + 1}`,
        }))}
        index={preview ?? 0}
        onIndexChange={setPreview}
        open={preview !== null && loaded.length > 0}
        onOpenChange={open => !open && setPreview(null)}
      />
    </div>
  );
}

function Logs({ feedbackId, attachments }: AttachmentsProps) {
  const [error, setError] = useState<string | null>(null);
  const logs = attachments.filter(item => item.kind !== "image");
  if (!logs.length) return null;
  const download = async (attachment: AppFeedbackAttachment) => {
    setError(null);
    try {
      const blob = await api.blob(attachmentPath(feedbackId, attachment.id));
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `feedback-${feedbackId.slice(0, 8)}-${attachment.kind}.${attachment.kind === "perf" ? "json" : "log"}.gz`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };
  return (
    <Section icon={ScrollText} title="日志">
      {logs.map(attachment => (
        <div key={attachment.id} className="text-tau-meta flex items-center gap-2">
          <span className="text-ink-1">
            {LOG_LABELS[attachment.kind as keyof typeof LOG_LABELS]}
          </span>
          <span className="text-ink-3 font-tau-mono text-tau-micro">
            {formatBytes(attachment.size)} · gzip
          </span>
          <Button
            size="sm"
            variant="ghost"
            icon={Download}
            className="ml-auto"
            onClick={() => void download(attachment)}
          >
            下载
          </Button>
        </div>
      ))}
      {error && (
        <p role="alert" className="text-tau-sm text-danger">
          {error}
        </p>
      )}
    </Section>
  );
}

function Note({ feedback }: { feedback: AppFeedbackDetail }) {
  const update = useUpdateAppFeedback(feedback.id);
  const [note, setNote] = useState(feedback.note);
  const dirty = note !== feedback.note;
  return (
    <Section icon={NotebookPen} title="内部备注 · 只有管理员可见">
      <Textarea
        aria-label="内部备注"
        placeholder="复现结论、关联 issue…"
        maxLength={4000}
        value={note}
        onChange={event => setNote(event.target.value)}
      />
      <div className="flex items-center gap-2">
        {update.isError && (
          <span role="alert" className="text-tau-sm text-danger">
            {errorMessage(update.error)}
          </span>
        )}
        <Button
          size="sm"
          className="ml-auto"
          disabled={!dirty}
          loading={update.isPending}
          onClick={() => update.mutate({ note, revision: feedback.revision })}
        >
          保存备注
        </Button>
      </div>
    </Section>
  );
}

const NEXT_STEPS: Record<
  AppFeedbackStatus,
  { status: AppFeedbackStatus; label: string; icon: typeof Check }[]
> = {
  new: [
    { status: "doing", label: "标为处理中", icon: CircleDashed },
    { status: "done", label: "已解决", icon: Check },
    { status: "ignored", label: "忽略", icon: Archive },
  ],
  doing: [
    { status: "done", label: "已解决", icon: Check },
    { status: "ignored", label: "忽略", icon: Archive },
  ],
  waiting_user: [
    { status: "doing", label: "标为处理中", icon: CircleDashed },
    { status: "ignored", label: "忽略", icon: Archive },
  ],
  done: [{ status: "doing", label: "重新打开", icon: RotateCcw }],
  ignored: [{ status: "new", label: "恢复为新反馈", icon: RotateCcw }],
};

function Content({
  feedback,
  onFilterVisitor,
}: {
  feedback: AppFeedbackDetail;
  onFilterVisitor: (visitorId: string) => void;
}) {
  const update = useUpdateAppFeedback(feedback.id);
  const context = feedback.context;
  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <Tag color={KIND_COLORS[feedback.kind]} showDot={false}>
            {KIND_LABELS[feedback.kind]}
          </Tag>
          <Tag color={STATUS_COLORS[feedback.status]}>{STATUS_LABELS[feedback.status]}</Tag>
          <span className="text-tau-sm text-ink-3">{formatTime(feedback.createdAt)}</span>
          <span className="text-tau-micro text-ink-3 font-tau-mono">{feedback.id.slice(0, 8)}</span>
        </div>
        <div className="flex shrink-0 gap-1.5">
          {NEXT_STEPS[feedback.status].map(step => (
            <Button
              key={step.status}
              size="sm"
              icon={step.icon}
              variant={step.status === "ignored" ? "ghost" : "secondary"}
              disabled={update.isPending}
              onClick={() =>
                update.mutate({
                  status: step.status,
                  revision: feedback.revision,
                })
              }
            >
              {step.label}
            </Button>
          ))}
        </div>
      </header>
      {update.isError && (
        <p role="alert" className="text-tau-sm text-danger">
          {errorMessage(update.error)}
        </p>
      )}
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_260px]">
        <div className="flex min-w-0 flex-col gap-4">
          <p className="text-tau-body text-ink-1 leading-[1.8] break-words whitespace-pre-wrap">
            {feedback.message}
          </p>
          <Gallery feedbackId={feedback.id} attachments={feedback.attachments} />
          <Logs feedbackId={feedback.id} attachments={feedback.attachments} />
          {feedback.replies.length > 0 && (
            <ol aria-label="回复" className="border-line-1 flex flex-col gap-3 border-t pt-4">
              {feedback.replies.map(reply => (
                <ReplyItem key={reply.id} feedbackId={feedback.id} reply={reply} />
              ))}
            </ol>
          )}
          <Composer feedback={feedback} />
        </div>
        <aside className="flex flex-col gap-3">
          <Section icon={MonitorSmartphone} title="环境">
            {context ? (
              <dl className="text-tau-meta grid grid-cols-[72px_1fr] gap-x-3 gap-y-1">
                {CONTEXT_LABELS.filter(([key]) => context[key]).map(([key, label]) => (
                  <div key={key} className="contents">
                    <dt className="text-ink-3">{label}</dt>
                    <dd className="text-ink-1 font-tau-mono text-tau-micro break-all">
                      {key === "platform" ? platformLabel(context[key]) : context[key]}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-tau-sm text-ink-3">用户没有附带环境信息。</p>
            )}
          </Section>
          <Section icon={AtSign} title="联系方式">
            <p className="text-tau-meta text-ink-1 break-all">{feedback.contact ?? "—"}</p>
          </Section>
          <Section icon={Fingerprint} title="匿名身份">
            <div className="flex items-center gap-2">
              <span className="text-tau-micro text-ink-2 font-tau-mono">
                {feedback.visitorId.slice(0, 12)}
              </span>
              <Button
                size="sm"
                variant="ghost"
                icon={VenetianMask}
                className="ml-auto"
                onClick={() => onFilterVisitor(feedback.visitorId)}
              >
                只看该身份
              </Button>
            </div>
          </Section>
          {/* 以 revision 作 key：别处改过备注后重新载入草稿 */}
          <Note key={feedback.revision} feedback={feedback} />
        </aside>
      </div>
    </div>
  );
}

const REQUEST_LABELS: Record<AppFeedbackAttachment["kind"], string> = {
  image: "截图",
  log: "普通日志",
  perf: "性能日志",
};

function ReplyItem({ feedbackId, reply }: { feedbackId: string; reply: AppFeedbackReply }) {
  const staff = reply.author === "staff";
  return (
    <li className={cn("flex max-w-[85%] flex-col gap-1.5", !staff && "self-end items-end")}>
      <span className="text-tau-micro text-ink-3 flex gap-2">
        {staff ? (reply.staffLogin ? `管理员 @${reply.staffLogin}` : "管理员") : "反馈者"}
        <span>{formatTime(reply.createdAt)}</span>
      </span>
      {(reply.body || reply.requests.length > 0) && (
        <div
          className={cn(
            "rounded-tau-md text-tau-body text-ink-1 px-3 py-2 break-words whitespace-pre-wrap",
            staff
              ? "bg-accent-soft rounded-tl-[4px]"
              : "border-line-1 bg-surface rounded-tr-[4px] border"
          )}
        >
          {reply.body}
          {reply.requests.length > 0 && (
            <p className="border-line-1 text-tau-sm text-ink-2 mt-2 flex items-center gap-1.5 border-t border-dashed pt-1.5">
              <Paperclip size={12} />
              请对方附带：
              {reply.requests.map(kind => REQUEST_LABELS[kind]).join("、")}
            </p>
          )}
        </div>
      )}
      {reply.attachments.length > 0 && (
        <div className="flex w-[420px] max-w-full flex-col gap-2">
          <Gallery feedbackId={feedbackId} attachments={reply.attachments} />
          <Logs feedbackId={feedbackId} attachments={reply.attachments} />
        </div>
      )}
    </li>
  );
}

function Composer({ feedback }: { feedback: AppFeedbackDetail }) {
  const reply = useReplyAppFeedback(feedback.id);
  const [body, setBody] = useState("");
  const [asking, setAsking] = useState(false);
  const [requests, setRequests] = useState<AppFeedbackAttachment["kind"][]>([]);
  // 同一份草稿重试沿用请求 ID，发送成功后换新
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const text = body.trim();
  const send = (status?: AppFeedbackStatus) =>
    reply.mutate(
      {
        body: text,
        status,
        requests: status === "waiting_user" ? requests : [],
        revision: feedback.revision,
        clientRequestId: requestId,
      },
      {
        onSuccess: () => {
          setBody("");
          setRequests([]);
          setAsking(false);
          setRequestId(crypto.randomUUID());
        },
      }
    );
  return (
    <Section icon={Send} title="回复反馈者">
      <Textarea
        aria-label="回复内容"
        placeholder="对方会在客户端「我的反馈」里看到"
        maxLength={2000}
        value={body}
        onChange={event => setBody(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-tau-micro text-ink-3 mr-auto flex items-center gap-1.5">
          <Eye size={12} />
          反馈者看到
          <Tag color={PUBLIC_STATUS_COLORS[feedback.publicStatus]}>
            {PUBLIC_STATUS_LABELS[feedback.publicStatus]}
          </Tag>
        </span>
        {reply.isError && (
          <span role="alert" className="text-tau-sm text-danger">
            {errorMessage(reply.error)}
          </span>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={!text || reply.isPending}
          onClick={() => send()}
        >
          仅回复
        </Button>
        <Popover
          open={asking}
          onOpenChange={open => {
            setAsking(open);
            if (!open) setRequests([]);
          }}
          placement="top-end"
          trigger={
            <Button size="sm" icon={MessageCircleQuestion} disabled={!text || reply.isPending}>
              请求补充
            </Button>
          }
        >
          {/* 浮层关闭时仍挂载（inert），只在打开时渲染勾选项，关闭即清空选择 */}
          {asking && (
            <div className="flex w-[240px] flex-col gap-2 p-3">
              <p className="text-tau-sm text-ink-3">希望对方附带（可不选）</p>
              {(["image", "log", "perf"] as const).map(kind => (
                <Checkbox
                  key={kind}
                  label={REQUEST_LABELS[kind]}
                  checked={requests.includes(kind)}
                  onChange={event =>
                    setRequests(current =>
                      event.target.checked
                        ? [...current, kind]
                        : current.filter(item => item !== kind)
                    )
                  }
                />
              ))}
              <p className="text-tau-micro text-ink-3">
                对方的回复框会展开这些项，状态改为「等待补充」。
              </p>
              <Button
                size="sm"
                variant="primary"
                icon={Send}
                className="self-end"
                loading={reply.isPending}
                onClick={() => send("waiting_user")}
              >
                发送并请求
              </Button>
            </div>
          )}
        </Popover>
        <Button
          size="sm"
          variant="primary"
          icon={Check}
          disabled={!text}
          loading={reply.isPending}
          onClick={() => send("done")}
        >
          已修复并告知
        </Button>
      </div>
    </Section>
  );
}

export function FeedbackDetail({
  id,
  onFilterVisitor,
}: {
  id: string | null;
  onFilterVisitor: (visitorId: string) => void;
}) {
  const detail = useAppFeedbackDetail(id);
  if (!id) return <p className="text-tau-sm text-ink-3 py-16 text-center">在左侧选择一条反馈。</p>;
  if (detail.isPending) return <Loading minHeight={240} />;
  if (detail.isError)
    return (
      <ErrorState
        icon={CloudOff}
        title="反馈读取失败"
        error={detail.error}
        onRetry={() => void detail.refetch()}
      />
    );
  return <Content feedback={detail.data} onFilterVisitor={onFilterVisitor} />;
}
