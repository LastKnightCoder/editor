/**
 * 正文与 AI 协作演示：串起三个核心场景——
 * 1. 划词「交给 Agent」：悬浮工具栏点 @，选已有 Agent 或输入要求并带引用发进对话；
 * 2. 原位修订与提问：正文里以删除线 + 幽灵新字标出改动（按 ScopedEditMarks 重建），原位回答 AI 提问；
 * 3. 按篇权限（只读 / 建议 / 直接改）：顶栏点开「这篇的协作者」切换权限，直接改模式可模拟你进入段落打字让 AI 礼让停手。
 */
import { useEffect, useState, type CSSProperties } from "react";
import {
  AtSign,
  Bold,
  Check,
  Highlighter,
  Italic,
  RotateCcw,
  Send,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { cn } from "@tau/ui";
import { AppWindow } from "../AppWindow.tsx";

type Tab = "comment" | "review" | "permission";
type PermissionLevel = "readonly" | "suggest" | "direct";

const LEVELS: { value: PermissionLevel; label: string; hint: string }[] = [
  { value: "readonly", label: "只读", hint: "只能读，不能改这篇" },
  { value: "suggest", label: "建议", hint: "改动落成建议，等你接受" },
  { value: "direct", label: "直接改", hint: "实时落地，你进场它会停手" },
];

const AGENT_STYLE = { "--agent": "var(--tau-accent)" } as CSSProperties;
const PROOF_STYLE = { "--agent": "var(--tau-info)" } as CSSProperties;

const OLD_P2 =
  "很多时候我们以为自己在工作，其实只是在回邮件、开会和刷消息，这些事情让人感觉很忙，却很少真正推进什么。";
const NEW_P2 = "忙碌不等于产出：回邮件、开会和刷消息让人感觉很忙，却很少推进真正重要的事。";

function Avatar({
  letter,
  style,
  status,
  size = 22,
}: {
  letter: string;
  style: CSSProperties;
  status?: "busy" | "waiting" | "idle";
  size?: number;
}) {
  return (
    <span
      style={{ ...style, width: size, height: size, fontSize: Math.round(size * 0.46) }}
      className="relative inline-grid flex-none place-items-center rounded-full bg-[color-mix(in_oklch,var(--agent)_16%,transparent)] leading-none font-semibold text-[var(--agent)] select-none"
    >
      {letter}
      <span
        aria-hidden="true"
        className="bg-surface absolute -right-[2px] -bottom-[2px] grid size-3 place-items-center rounded-full"
      >
        <Sparkles className="size-[8px]" strokeWidth={2} />
      </span>
      {status === "busy" && (
        <span
          aria-hidden="true"
          className="absolute -inset-[3px] animate-spin rounded-full border-[1.5px] border-[var(--agent)] border-r-transparent [animation-duration:1.3s]"
        />
      )}
      {status === "waiting" && (
        <span
          aria-hidden="true"
          className="bg-warn ring-surface absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2"
        />
      )}
    </span>
  );
}

export default function AiWritingDemo() {
  const [tab, setTab] = useState<Tab>("comment");
  const [permission, setPermission] = useState<PermissionLevel>("suggest");
  const [permOpen, setPermOpen] = useState(false);

  // 场景 1：划词「交给 Agent」
  const [composerOpen, setComposerOpen] = useState(false);
  const [pickedAgent, setPickedAgent] = useState<string | null>(null);
  const [instruction, setInstruction] = useState("把这句改得更紧凑，保留「忙碌」和「产出」的对比");
  const [commentStage, setCommentStage] = useState<"idle" | "working" | "ready">("idle");

  // 场景 2：原位修订与提问
  const [editStatus, setEditStatus] = useState<"pending" | "accepted" | "rejected">("pending");
  const [questionChoice, setQuestionChoice] = useState<string | null>(null);

  // 场景 3：按篇权限与礼让停手
  const [permRun, setPermRun] = useState<
    "idle" | "readonly-note" | "suggest-ready" | "streaming" | "yielded" | "direct-done"
  >("idle");
  const [streamLen, setStreamLen] = useState(0);

  useEffect(() => {
    if (commentStage !== "working") return;
    const timer = setTimeout(() => setCommentStage("ready"), 1150);
    return () => clearTimeout(timer);
  }, [commentStage]);

  useEffect(() => {
    if (permRun !== "streaming") return;
    if (streamLen >= NEW_P2.length) {
      setPermRun("direct-done");
      return;
    }
    const timer = setTimeout(() => setStreamLen(n => Math.min(NEW_P2.length, n + 2)), 70);
    return () => clearTimeout(timer);
  }, [permRun, streamLen]);

  const agentBusy = commentStage === "working" || permRun === "streaming";
  const agentWaiting =
    (tab === "comment" && commentStage === "ready") ||
    (tab === "review" && (editStatus === "pending" || !questionChoice)) ||
    (tab === "permission" && (permRun === "suggest-ready" || permRun === "yielded"));

  const statusPill = agentBusy
    ? "Tau 正在改第 2 段"
    : permRun === "yielded"
      ? "你进入段落，Tau 已停手"
      : agentWaiting
        ? "Tau 有改动等你过目"
        : `Tau · ${LEVELS.find(item => item.value === permission)?.label}`;

  const runPermissionDemo = () => {
    setPermOpen(false);
    if (permission === "readonly") {
      setPermRun("readonly-note");
    } else if (permission === "suggest") {
      setPermRun("suggest-ready");
    } else {
      setStreamLen(0);
      setPermRun("streaming");
    }
  };

  return (
    <AppWindow active="articles" crumb="文章 / 《深度工作》读书笔记" height={470}>
      <div className="flex h-full flex-col">
        {/* 正文顶栏：场景切换 + Agent 协作者头像组与权限 Popover */}
        <div className="border-line-2 relative flex flex-wrap items-center gap-2 border-b px-5 py-2.5 max-sm:px-3.5">
          <div
            role="tablist"
            aria-label="正文协作场景"
            className="bg-hover inline-flex rounded-[9px] p-0.5 text-[12px]"
          >
            {(
              [
                ["comment", "划词交给 Agent"],
                ["review", "原位审阅与提问"],
                ["permission", "按篇设权限"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => {
                  setTab(key);
                  setPermOpen(false);
                }}
                className={cn(
                  "h-7 cursor-pointer rounded-[7px] px-2.5 transition-colors",
                  tab === key
                    ? "bg-surface text-ink-1 shadow-card font-medium"
                    : "text-ink-2 hover:text-ink-1"
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative ml-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPermOpen(value => !value)}
              aria-expanded={permOpen}
              aria-label="设置这篇的 Agent 权限"
              className="hover:bg-hover flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] px-1.5 transition-colors"
            >
              <span className="flex items-center [&>*+*]:-ml-1.5">
                <Avatar
                  letter="T"
                  style={AGENT_STYLE}
                  status={agentBusy ? "busy" : agentWaiting ? "waiting" : "idle"}
                  size={20}
                />
                <Avatar letter="校" style={PROOF_STYLE} size={20} />
              </span>
              <span className="border-line-1 bg-surface text-ink-2 hidden h-6 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] sm:inline-flex">
                <span>{statusPill}</span>
                {agentBusy && (
                  <span className="inline-flex gap-0.5" style={AGENT_STYLE}>
                    {[0, 150, 300].map(delay => (
                      <i
                        key={delay}
                        className="size-1 animate-pulse rounded-full bg-[var(--agent)]"
                        style={{ animationDelay: `${delay}ms` }}
                      />
                    ))}
                  </span>
                )}
              </span>
            </button>

            {permOpen && (
              <div className="bg-surface border-line-1 shadow-float animate-doc-in absolute top-full right-0 z-20 mt-1.5 w-[310px] rounded-[14px] border p-3.5">
                <div className="text-tau-meta text-ink-2 mb-2.5 flex items-center gap-1.5 font-medium">
                  <Users className="size-3.5" strokeWidth={1.75} />
                  这篇的协作者
                </div>
                <div className="flex items-center gap-2.5">
                  <Avatar letter="T" style={AGENT_STYLE} size={26} />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-semibold" style={AGENT_STYLE}>
                      <span className="text-[var(--agent)]">Tau</span>
                    </div>
                    <div className="text-ink-3 truncate text-[11.5px]">
                      {LEVELS.find(item => item.value === permission)?.hint}
                    </div>
                  </div>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Tau 在这篇的权限"
                  className="bg-hover mt-2.5 grid grid-cols-3 rounded-[8px] p-0.5 text-[12px]"
                >
                  {LEVELS.map(level => (
                    <button
                      key={level.value}
                      type="button"
                      role="radio"
                      aria-checked={permission === level.value}
                      onClick={() => {
                        setPermission(level.value);
                        setPermRun("idle");
                      }}
                      className={cn(
                        "h-7 cursor-pointer rounded-[6px] transition-colors",
                        permission === level.value
                          ? "bg-surface text-ink-1 shadow-card font-medium"
                          : "text-ink-2 hover:text-ink-1"
                      )}
                    >
                      {level.label}
                    </button>
                  ))}
                </div>
                <p className="text-ink-3 mt-2.5 text-[11.5px] leading-[1.6]">
                  「建议」等你接受；「直接改」实时写入，你点进它正改的段落打字时它会停手。
                </p>
              </div>
            )}
          </div>
        </div>

        {/* 正文纸面 */}
        <div className="scrollbar-hide min-h-0 flex-1 overflow-y-auto px-7 pt-5 pb-6 max-sm:px-4">
          <div className="mx-auto max-w-[560px]">
            <h3 className="text-[20px] font-semibold">《深度工作》读书笔记</h3>

            {tab === "comment" && (
              <div className="mt-4 space-y-3.5 text-[14px] leading-[1.85]">
                <p className="text-ink-2">
                  深度工作并不是一味延长工时，而是留出不被打断的时间块，专心推进真正重要的事。
                </p>

                <div className="relative">
                  {/* 悬浮工具栏：选中原文时浮在上方 */}
                  {commentStage === "idle" && (
                    <div className="bg-surface border-line-1 shadow-float mb-2 inline-flex items-center gap-0.5 rounded-[10px] border p-1">
                      {[
                        [Bold, "加粗"],
                        [Italic, "斜体"],
                        [Highlighter, "高亮"],
                      ].map(([Icon, label]) => {
                        const Comp = Icon as typeof Bold;
                        return (
                          <span
                            key={label as string}
                            title={label as string}
                            className="text-ink-3 grid size-7 place-items-center rounded-[7px]"
                          >
                            <Comp className="size-3.5" strokeWidth={2} />
                          </span>
                        );
                      })}
                      <span className="bg-line-1 mx-0.5 h-4 w-px" />
                      <button
                        type="button"
                        onClick={() => setComposerOpen(value => !value)}
                        className={cn(
                          "inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[12px] font-medium transition-colors",
                          composerOpen
                            ? "bg-accent text-ink-inverse"
                            : "bg-accent-soft text-accent-text hover:bg-accent hover:text-ink-inverse"
                        )}
                      >
                        <AtSign className="size-3.5" strokeWidth={2.2} />
                        交给 Agent
                      </button>
                    </div>
                  )}

                  <p>
                    <span
                      style={AGENT_STYLE}
                      className={cn(
                        "rounded-[3px] px-0.5 transition-colors",
                        commentStage === "idle" && "bg-accent/[0.16]",
                        commentStage === "working" &&
                          "bg-[color-mix(in_oklch,var(--agent)_12%,transparent)] underline decoration-[var(--agent)] decoration-dotted underline-offset-[5px]",
                        commentStage === "ready" &&
                          "text-ink-3 line-through decoration-[var(--agent)] decoration-[1.5px]"
                      )}
                    >
                      {OLD_P2}
                    </span>
                    {commentStage === "ready" && (
                      <span
                        style={AGENT_STYLE}
                        className="animate-doc-in ml-1 rounded-[3px] bg-[color-mix(in_oklch,var(--agent)_10%,transparent)] px-1 text-[var(--agent)] underline decoration-[var(--agent)] decoration-[1.5px] underline-offset-4"
                      >
                        {NEW_P2}
                      </span>
                    )}
                  </p>

                  {/* 锚在选区下方的「交给 Agent」输入框 */}
                  {composerOpen && commentStage === "idle" && (
                    <div className="bg-surface border-line-1 shadow-float animate-doc-in mt-2.5 rounded-[14px] border p-3.5">
                      <div className="text-ink-2 mb-2 flex items-center gap-1.5 text-[12.5px] font-medium">
                        <AtSign className="size-3.5" strokeWidth={1.75} />
                        交给 Agent
                      </div>
                      <div className="border-line-1 text-ink-3 line-clamp-2 border-l-2 pl-2 text-[12px] leading-[1.6]">
                        {OLD_P2}
                      </div>
                      <div className="mt-2.5 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setPickedAgent(prev => (prev === "校对" ? null : "校对"))}
                          style={PROOF_STYLE}
                          className={cn(
                            "border-line-1 hover:bg-hover flex h-6 cursor-pointer items-center gap-1.5 rounded-full border pr-2.5 pl-1 text-[11.5px]",
                            pickedAgent === "校对" &&
                              "border-[var(--agent)] bg-[color-mix(in_oklch,var(--agent)_10%,transparent)]"
                          )}
                        >
                          <Avatar letter="校" style={PROOF_STYLE} size={16} />
                          校对
                        </button>
                        <span className="text-ink-3 text-[11.5px]">
                          点选已有 Agent 或默认主助手
                        </span>
                      </div>
                      <textarea
                        rows={2}
                        value={instruction}
                        onChange={event => setInstruction(event.target.value)}
                        className="border-line-1 bg-page focus:border-accent mt-2.5 w-full resize-none rounded-[9px] border px-2.5 py-2 text-[13px] leading-[1.6] outline-none select-text"
                      />
                      <div className="mt-2.5 flex items-center gap-2">
                        <span className="text-ink-3 mr-auto text-[11.5px]">
                          {pickedAgent ?? "Tau"} 的改动会落成建议，等你接受
                        </span>
                        <button
                          type="button"
                          disabled={!instruction.trim()}
                          onClick={() => {
                            setComposerOpen(false);
                            setCommentStage("working");
                          }}
                          className="bg-accent text-ink-inverse hover:bg-accent-hover inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] px-3 text-[12.5px] font-medium disabled:opacity-50"
                        >
                          <Send className="size-3" strokeWidth={2} />
                          发送
                        </button>
                      </div>
                    </div>
                  )}

                  {commentStage === "ready" && (
                    <div className="bg-hover animate-doc-in mt-3 flex flex-wrap items-center gap-2 rounded-[10px] px-3 py-2 text-[12.5px]">
                      <span className="text-ink-2">
                        已带着原文引用发进对话，{pickedAgent ?? "Tau"} 已在正文标出建议
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setCommentStage("idle");
                          setComposerOpen(false);
                        }}
                        className="text-accent-text ml-auto inline-flex cursor-pointer items-center gap-1 hover:underline"
                      >
                        <RotateCcw className="size-3" strokeWidth={1.75} />
                        再试一次
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === "review" && (
              <div className="mt-4 space-y-4 text-[14px] leading-[1.85]">
                {/* 第一处：原位修订痕迹 */}
                <div>
                  <p>
                    {editStatus === "pending" && (
                      <>
                        <span
                          style={AGENT_STYLE}
                          className="text-ink-3 line-through decoration-[var(--agent)] decoration-[1.5px]"
                        >
                          {OLD_P2}
                        </span>
                        <span
                          style={AGENT_STYLE}
                          className="ml-1 rounded-[3px] bg-[color-mix(in_oklch,var(--agent)_10%,transparent)] px-1 text-[var(--agent)] underline decoration-[var(--agent)] decoration-[1.5px] underline-offset-4"
                        >
                          {NEW_P2}
                        </span>
                      </>
                    )}
                    {editStatus === "accepted" && (
                      <span
                        style={AGENT_STYLE}
                        className="animate-doc-flash rounded-[3px] bg-[color-mix(in_oklch,var(--agent)_12%,transparent)] px-0.5"
                      >
                        {NEW_P2}
                      </span>
                    )}
                    {editStatus === "rejected" && <span>{OLD_P2}</span>}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {editStatus === "pending" ? (
                      <>
                        <span className="text-ink-3 text-[12px]">Tau 建议精简这句</span>
                        <button
                          type="button"
                          onClick={() => setEditStatus("accepted")}
                          className="bg-accent text-ink-inverse hover:bg-accent-hover inline-flex h-6 cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-[12px] font-medium"
                        >
                          <Check className="size-3" strokeWidth={2.2} />
                          接受
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditStatus("rejected")}
                          className="bg-danger-soft text-danger inline-flex h-6 cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-[12px]"
                        >
                          <X className="size-3" strokeWidth={2.2} />
                          退回
                        </button>
                      </>
                    ) : (
                      <span className="text-ink-3 inline-flex items-center gap-2 text-[12px]">
                        <span>{editStatus === "accepted" ? "已接受改动" : "已退回，保留原文"}</span>
                        <button
                          type="button"
                          onClick={() => setEditStatus("pending")}
                          className="text-accent-text inline-flex cursor-pointer items-center gap-1 hover:underline"
                        >
                          <RotateCcw className="size-3" strokeWidth={1.75} />
                          撤销
                        </button>
                      </span>
                    )}
                  </div>
                </div>

                {/* 第二处：AI 在原句旁提问 */}
                <div className="border-line-2 border-t pt-3.5">
                  <p>
                    所以我给自己定了一条规矩：
                    <span
                      style={PROOF_STYLE}
                      className={cn(
                        "rounded-[3px] px-0.5",
                        !questionChoice &&
                          "bg-[color-mix(in_oklch,var(--agent)_14%,transparent)] underline decoration-[var(--agent)] decoration-2 underline-offset-[5px]"
                      )}
                    >
                      每天深度工作不超过四小时
                    </span>
                    {questionChoice === "cite" && (
                      <span className="animate-doc-flash text-ink-2">
                        （卡尔·纽波特在《深度工作》第二章提到的训练上限）
                      </span>
                    )}
                    ，留出精力恢复。
                  </p>

                  {!questionChoice ? (
                    <div className="bg-surface-hover border-line-1 animate-doc-in mt-2.5 rounded-[12px] border px-3.5 py-2.5">
                      <div className="flex items-center gap-1.5 text-[12px]">
                        <Avatar letter="校" style={PROOF_STYLE} size={18} />
                        <span className="font-semibold" style={PROOF_STYLE}>
                          <span className="text-[var(--agent)]">校对</span>
                        </span>
                        <span className="text-ink-2">拿不准这里要不要补出处：</span>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => setQuestionChoice("cite")}
                          className="border-line-1 bg-surface hover:border-accent hover:text-accent-text h-7 cursor-pointer rounded-[8px] border px-2.5 text-[12px] transition-colors"
                        >
                          附上原书出处
                        </button>
                        <button
                          type="button"
                          onClick={() => setQuestionChoice("keep")}
                          className="border-line-1 bg-surface hover:bg-hover text-ink-2 h-7 cursor-pointer rounded-[8px] border px-2.5 text-[12px] transition-colors"
                        >
                          保持简洁不加
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="text-ink-3 mt-1.5 flex items-center gap-2 text-[12px]">
                      <span>
                        已回答：{questionChoice === "cite" ? "附上原书出处" : "保持简洁不加"}
                      </span>
                      <button
                        type="button"
                        onClick={() => setQuestionChoice(null)}
                        className="text-accent-text cursor-pointer hover:underline"
                      >
                        重选
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === "permission" && (
              <div className="mt-4 space-y-4 text-[14px] leading-[1.85]">
                <div className="bg-surface-hover flex flex-wrap items-center gap-2 rounded-[12px] px-3.5 py-2.5 text-[12.5px]">
                  <span className="text-ink-2">当前权限：</span>
                  <div className="bg-surface border-line-1 inline-flex rounded-[8px] border p-0.5">
                    {LEVELS.map(level => (
                      <button
                        key={level.value}
                        type="button"
                        onClick={() => {
                          setPermission(level.value);
                          setPermRun("idle");
                        }}
                        className={cn(
                          "h-6 cursor-pointer rounded-[6px] px-2.5 text-[12px] transition-colors",
                          permission === level.value
                            ? "bg-accent text-ink-inverse font-medium"
                            : "text-ink-2 hover:text-ink-1"
                        )}
                      >
                        {level.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={runPermissionDemo}
                    className="border-line-1 bg-surface hover:border-accent hover:text-accent-text ml-auto h-7 cursor-pointer rounded-[8px] border px-3 text-[12px] font-medium transition-colors"
                  >
                    让 AI 改下面这段
                  </button>
                </div>

                {/* 目标段落 */}
                <p
                  style={AGENT_STYLE}
                  className={cn(
                    "rounded-[10px] px-3 py-2.5 transition-colors",
                    permRun === "streaming" &&
                      "bg-[color-mix(in_oklch,var(--agent)_10%,transparent)] shadow-[0_0_0_2px_color-mix(in_oklch,var(--agent)_12%,transparent)]"
                  )}
                >
                  {permRun === "idle" && OLD_P2}
                  {permRun === "readonly-note" && OLD_P2}
                  {permRun === "suggest-ready" && (
                    <>
                      <span className="text-ink-3 line-through decoration-[var(--agent)] decoration-[1.5px]">
                        {OLD_P2}
                      </span>
                      <span className="ml-1 rounded-[3px] bg-[color-mix(in_oklch,var(--agent)_10%,transparent)] px-1 text-[var(--agent)] underline decoration-[var(--agent)] decoration-[1.5px] underline-offset-4">
                        {NEW_P2}
                      </span>
                    </>
                  )}
                  {permRun === "streaming" && (
                    <>
                      <span>{NEW_P2.slice(0, streamLen)}</span>
                      <span className="bg-accent ml-0.5 inline-block h-[1em] w-[2px] animate-pulse align-middle" />
                    </>
                  )}
                  {permRun === "yielded" && (
                    <>
                      <span>{NEW_P2.slice(0, Math.max(10, streamLen))}</span>
                      <span className="bg-ok-soft text-ok mx-1 rounded-[3px] px-1">
                        （你刚输入的内容）
                      </span>
                      <span className="text-ink-3 text-[13px]">
                        {NEW_P2.slice(Math.max(10, streamLen))}
                      </span>
                    </>
                  )}
                  {permRun === "direct-done" && (
                    <span className="animate-doc-flash rounded-[3px]">{NEW_P2}</span>
                  )}
                </p>

                {/* 权限结果说明与交互 */}
                {permRun === "readonly-note" && (
                  <div className="border-line-1 bg-page animate-doc-in rounded-[10px] border px-3.5 py-2.5 text-[12.5px]">
                    <span className="text-ink-1 font-medium">只读模式：</span>
                    <span className="text-ink-2">
                      正文保持原样，AI 只在右侧对话里贴出改写参考，不写入正文。
                    </span>
                  </div>
                )}
                {permRun === "suggest-ready" && (
                  <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                    <span className="text-ink-2">建议模式（默认）：改动落成建议，等你接受</span>
                    <button
                      type="button"
                      onClick={() => setPermRun("direct-done")}
                      className="bg-accent text-ink-inverse h-7 cursor-pointer rounded-[8px] px-3 text-[12px] font-medium"
                    >
                      接受
                    </button>
                    <button
                      type="button"
                      onClick={() => setPermRun("idle")}
                      className="bg-danger-soft text-danger h-7 cursor-pointer rounded-[8px] px-3 text-[12px]"
                    >
                      退回
                    </button>
                  </div>
                )}
                {permRun === "streaming" && (
                  <div className="bg-warn-soft animate-doc-in flex flex-wrap items-center gap-2 rounded-[10px] px-3.5 py-2 text-[12.5px]">
                    <span className="text-ink-1">Tau 正在直接写入这段…</span>
                    <button
                      type="button"
                      onClick={() => setPermRun("yielded")}
                      className="bg-surface border-line-1 hover:bg-hover ml-auto h-7 cursor-pointer rounded-[8px] border px-2.5 text-[12px] font-medium"
                    >
                      点进段落打字（试礼让停手）
                    </button>
                  </div>
                )}
                {permRun === "yielded" && (
                  <div className="bg-hover animate-doc-in flex flex-wrap items-center gap-2 rounded-[10px] px-3.5 py-2 text-[12.5px]">
                    <span className="text-ink-2">
                      检测到你在当前段落输入，Tau 已立即停手，未写完的部分退回为待确认建议。
                    </span>
                    <button
                      type="button"
                      onClick={() => setPermRun("idle")}
                      className="text-accent-text ml-auto cursor-pointer hover:underline"
                    >
                      恢复原文
                    </button>
                  </div>
                )}
                {permRun === "direct-done" && (
                  <div className="text-ink-3 flex items-center gap-2 text-[12.5px]">
                    <span>改动已落进正文，事后随时可以在对话里撤销。</span>
                    <button
                      type="button"
                      onClick={() => setPermRun("idle")}
                      className="text-accent-text ml-auto inline-flex cursor-pointer items-center gap-1 hover:underline"
                    >
                      <RotateCcw className="size-3" strokeWidth={1.75} />
                      撤销这次修改
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </AppWindow>
  );
}
