/**
 * 右侧统一 ChatDock 的当前页上下文配件：
 * - 顶栏下方的克制续接提示条（仅在当前对话与文档无关且文档有历史关联对话时出现）
 * - 输入框上方的当前页上下文胶囊（可一键移除）、PDF「带入标注」胶囊与引用预览 chip
 */

import { formatMediaTime } from "@/services/active-page-chat-context";
import { BookOpen, FileText, Film, Highlighter, Mic, Plus, X } from "lucide-react";
import { IconButton, cn } from "@tau/ui";
import { PICKABLE_COLORS, type AnnotationFilter } from "@/features/pdfs/reader/annotationModel";
import type { ActivePageChatContext, PendingChatQuote } from "@/services/active-page-chat-context";

const COLOR_LABELS: Record<string, string> = {
  yellow: "黄色",
  blue: "蓝色",
  green: "绿色",
  red: "红色",
  purple: "紫色",
};

export function LinkedChatHintBar({
  count,
  onJumpLatest,
  onOpenAll,
  onDismiss,
}: {
  count: number;
  onJumpLatest: () => void;
  onOpenAll: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="border-line-2 bg-canvas/70 text-tau-meta text-ink-2 flex flex-none items-center gap-1.5 border-y px-3 py-1.5">
      <span className="min-w-0 flex-1 truncate">
        本文档有 <strong className="text-ink-1 font-medium tabular-nums">{count}</strong> 条历史对话
      </span>
      <button
        type="button"
        onClick={onJumpLatest}
        className="bg-accent-soft text-accent-text hover:bg-selected ease-tau-out shrink-0 rounded-[6px] px-2 py-0.5 text-[11.5px] font-medium transition-colors duration-[150ms]"
      >
        切到最近一条
      </button>
      <button
        type="button"
        onClick={onOpenAll}
        className="text-ink-2 hover:bg-hover hover:text-ink-1 ease-tau-out shrink-0 rounded-[5px] px-1.5 py-0.5 text-[11.5px] transition-colors duration-[150ms]"
      >
        全部 ▾
      </button>
      <IconButton
        title="忽略"
        aria-label="忽略历史对话提示"
        onClick={onDismiss}
        className="size-5 shrink-0"
      >
        <X size={12} strokeWidth={1.75} />
      </IconButton>
    </div>
  );
}

export function ActivePageComposerPills({
  context,
  attached,
  onToggleAttached,
  includeAnnotations,
  onToggleIncludeAnnotations,
  annotationScope,
  onAnnotationScopeChange,
  pendingQuote,
  onClearPendingQuote,
}: {
  context: ActivePageChatContext | null;
  attached: boolean;
  onToggleAttached: () => void;
  includeAnnotations: boolean;
  onToggleIncludeAnnotations: () => void;
  annotationScope: AnnotationFilter;
  onAnnotationScopeChange: (scope: AnnotationFilter) => void;
  pendingQuote: PendingChatQuote | null;
  onClearPendingQuote: () => void;
}) {
  if (!context && !pendingQuote) return null;

  const KindIcon =
    context?.kind === "video"
      ? Film
      : context?.kind === "audio"
        ? Mic
        : context?.kind === "ebook"
          ? BookOpen
          : FileText;
  const pdfAnnTotal = context?.pdfAnnotations?.totalCount ?? 0;
  const pdfAnnMatched = context?.pdfAnnotations?.matchedCount(annotationScope) ?? 0;

  return (
    <div className="mb-1.5 flex flex-col gap-1.5">
      {context && (
        <div className="flex flex-wrap items-center gap-1.5">
          {attached ? (
            <button
              type="button"
              onClick={onToggleAttached}
              title="本轮对话自动感知当前打开的文档；点击可暂时移出"
              className="border-accent/30 bg-accent-soft text-accent-text hover:bg-selected ease-tau-out inline-flex h-6 max-w-full items-center gap-1.5 rounded-[7px] border px-2 text-[11.5px] font-medium transition-colors duration-[150ms]"
            >
              <KindIcon size={12} strokeWidth={1.75} className="shrink-0" />
              <span className="max-w-[200px] truncate">{context.badgeLabel}</span>
              <X size={11} strokeWidth={2} className="shrink-0 opacity-75" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onToggleAttached}
              title="附带当前打开的文档作为本轮上下文"
              className="border-line-1 text-ink-3 hover:bg-hover hover:text-ink-2 ease-tau-out inline-flex h-6 items-center gap-1 rounded-[7px] border border-dashed px-2 text-[11.5px] transition-colors duration-[150ms]"
            >
              <Plus size={11} strokeWidth={1.8} />
              <span>附带当前页</span>
            </button>
          )}

          {(context.kind === "pdf" || context.kind === "ebook") && attached && pdfAnnTotal > 0 && (
            <>
              <button
                type="button"
                aria-pressed={includeAnnotations}
                onClick={onToggleIncludeAnnotations}
                className={cn(
                  "ease-tau-out inline-flex h-6 items-center gap-1 rounded-[7px] border px-2 text-[11.5px] transition-colors duration-[150ms]",
                  includeAnnotations
                    ? "border-accent/30 bg-accent-soft text-accent-text font-medium"
                    : "border-line-1 bg-surface text-ink-2 hover:bg-hover hover:text-ink-1"
                )}
              >
                <Highlighter size={11} strokeWidth={1.75} />
                <span className="tabular-nums">
                  {includeAnnotations
                    ? `已带入 ${pdfAnnMatched} 条标注`
                    : `带入标注 (${pdfAnnTotal})`}
                </span>
              </button>
              {includeAnnotations && (
                <select
                  aria-label="标注范围"
                  value={annotationScope}
                  onChange={event =>
                    onAnnotationScopeChange(event.target.value as AnnotationFilter)
                  }
                  className="border-line-1 bg-surface text-ink-2 hover:text-ink-1 h-6 rounded-[7px] border px-1.5 text-[11.5px] outline-none"
                >
                  <option value="all">全部标注</option>
                  <option value="notes">仅含批注</option>
                  {PICKABLE_COLORS.map(color => (
                    <option key={color} value={color}>
                      {COLOR_LABELS[color] ?? color}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}

          {context.statusHint && attached && (
            <span
              className={cn(
                "text-[11px]",
                context.statusHint.state === "failed" ? "text-danger" : "text-ink-3"
              )}
            >
              {context.statusHint.label}
            </span>
          )}
        </div>
      )}

      {pendingQuote && (
        <div className="border-accent bg-canvas/80 text-tau-meta text-ink-2 flex items-start gap-2 rounded-[8px] border-l-2 px-2.5 py-1.5">
          <div className="min-w-0 flex-1">
            {pendingQuote.kind === "pdf" ? (
              <>
                <div className="text-accent-text text-[11.5px] font-medium">
                  引用第 {pendingQuote.quote.pageNumber} 页
                  {pendingQuote.followUp ? ` · 接续「${pendingQuote.followUp.actionLabel}」` : ""}
                </div>
                {pendingQuote.quote.text && (
                  <p className="text-ink-2 mt-0.5 line-clamp-2 text-[12px]">
                    {pendingQuote.quote.text}
                  </p>
                )}
              </>
            ) : pendingQuote.kind === "ebook" ? (
              <>
                <div className="text-accent-text text-[11.5px] font-medium">
                  引用{" "}
                  {pendingQuote.quote.chapterTitle ||
                    `第 ${pendingQuote.quote.chapterIndex + 1} 章`}
                  {pendingQuote.followUp ? ` · 接续「${pendingQuote.followUp.actionLabel}」` : ""}
                </div>
                {pendingQuote.quote.text && (
                  <p className="text-ink-2 mt-0.5 line-clamp-2 text-[12px]">
                    {pendingQuote.quote.text}
                  </p>
                )}
              </>
            ) : (
              <>
                <div className="text-accent-text text-[11.5px] font-medium tabular-nums">
                  引用{pendingQuote.media === "audio" ? "音频" : "视频"}{" "}
                  {formatMediaTime(pendingQuote.timeSec)}
                </div>
                <p className="text-ink-2 mt-0.5 line-clamp-2 text-[12px]">{pendingQuote.text}</p>
              </>
            )}
          </div>
          <IconButton
            title="移除引用"
            aria-label="移除引用"
            onClick={onClearPendingQuote}
            className="size-5 shrink-0"
          >
            <X size={12} strokeWidth={1.75} />
          </IconButton>
        </div>
      )}
    </div>
  );
}
