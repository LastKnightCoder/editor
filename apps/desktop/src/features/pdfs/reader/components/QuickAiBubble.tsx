/**
 * 选区 / 区域截图轻量 AI 气泡（对齐 Tau 伴读 QuickBubble）：
 * - 锚定在选区或区域框下方，实时流式渲染 Markdown + KaTeX 公式；
 * - 完成后提供「复制」「存为页边批注（形成段落伴译 / 留存公式解读）」「转入右侧深聊 ↗」；
 * - 注册 Esc 关闭层，关闭或卸载时自动中断在途流式请求。
 */

import "katex/dist/katex.min.css";
import { ArrowUpRight, Copy, MessageSquareText, Sparkles, X } from "lucide-react";
import { Anchored } from "@embedpdf/react/anchored";
import { IconButton, cn } from "@tau/ui";
import { MarkdownProvider } from "@/components/ChatSidebar/MarkdownContext";
import MarkdownRenderer from "@/components/ChatSidebar/MarkdownRenderer";
import { useChatMarkdownComponents } from "@/components/ChatUI";
import useTheme from "@/hooks/useTheme";
import { useOverlayDismiss } from "@/page/PageProvider";
import { pdfText, usePdfI18n } from "../../i18n";
import type { QuickAiBubbleState } from "../pdfQuickAi";
import { overlayProps } from "../readerContext";

interface QuickAiBubbleProps {
  bubble: QuickAiBubbleState;
  canContinueInChat: boolean;
  busy: boolean;
  savingMargin: boolean;
  onCopy: () => void;
  onSaveAsMarginNote: () => void;
  onContinueInChat: () => void;
  onClose: () => void;
}

export function QuickAiBubble({
  bubble,
  canContinueInChat,
  busy,
  savingMargin,
  onCopy,
  onSaveAsMarginNote,
  onContinueInChat,
  onClose,
}: QuickAiBubbleProps) {
  usePdfI18n();
  const { isDark } = useTheme();
  const markdownComponents = useChatMarkdownComponents({ isDark, idPrefix: "pdf-quick-ai" });
  useOverlayDismiss(onClose, true);

  const actionLabel = pdfText(`quickAi.action.${bubble.action}`);
  const finished = bubble.status === "done" && bubble.text.trim().length > 0;

  return (
    <Anchored anchor={{ page: bubble.pageRef, bounds: bubble.bounds }} gap={10} placement="bottom">
      <div
        {...overlayProps}
        role="dialog"
        aria-label={actionLabel}
        onPointerDown={e => e.stopPropagation()}
        onMouseDown={e => e.stopPropagation()}
        className="bg-surface border-line-1 shadow-float rounded-tau-md pointer-events-auto flex w-[376px] max-w-[calc(100vw-32px)] flex-col gap-2 border px-3.5 pt-3 pb-2.5"
      >
        <div className="text-tau-meta text-ink-3 flex items-center gap-1.5">
          <Sparkles size={13} strokeWidth={1.85} className="text-accent shrink-0" />
          <span className="text-accent-text font-semibold">{actionLabel}</span>
          {bubble.modelLabel && <span className="truncate">· {bubble.modelLabel}</span>}
          <span className="flex-1" />
          <IconButton
            title={pdfText("action.closeShortcut")}
            aria-label={pdfText("action.closeShortcut")}
            onClick={onClose}
            className="size-6"
          >
            <X size={13} strokeWidth={1.8} />
          </IconButton>
        </div>

        <div className="text-tau-sm text-ink-1 max-h-[260px] overflow-y-auto overscroll-contain leading-relaxed select-text">
          {bubble.status === "error" ? (
            <p className="text-danger text-tau-sm">{bubble.error || pdfText("quickAi.failed")}</p>
          ) : bubble.text ? (
            <MarkdownProvider isDark={isDark} isVisible>
              <MarkdownRenderer
                content={bubble.text}
                markdownComponents={markdownComponents}
                shouldRender
                className="text-[13px] leading-relaxed"
              />
            </MarkdownProvider>
          ) : (
            <span
              aria-label={pdfText("quickAi.loading")}
              className="bg-accent inline-block h-3.5 w-[7px] animate-pulse rounded-[1px] align-[-2px]"
            />
          )}
          {bubble.status === "streaming" && bubble.text && (
            <span
              aria-hidden
              className="bg-accent ml-1 inline-block h-3 w-[6px] animate-pulse rounded-[1px] align-[-1px]"
            />
          )}
        </div>

        {finished && (
          <div className="border-line-2 -mx-1 flex items-center gap-1 border-t pt-2">
            <button
              type="button"
              onClick={onCopy}
              className="rounded-tau-sm text-tau-meta text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex h-[26px] items-center gap-1 px-2 transition-colors duration-150"
            >
              <Copy size={12.5} strokeWidth={1.8} />
              <span>{pdfText("action.copy")}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onSaveAsMarginNote}
              className={cn(
                "rounded-tau-sm text-tau-meta bg-accent-soft text-accent-text hover:bg-selected inline-flex h-[26px] items-center gap-1 px-2 font-medium transition-colors duration-150",
                savingMargin && "opacity-60"
              )}
            >
              <MessageSquareText size={12.5} strokeWidth={1.8} />
              <span>
                {savingMargin ? pdfText("quickAi.savingNote") : pdfText("quickAi.saveMarginNote")}
              </span>
            </button>
            <span className="flex-1" />
            {canContinueInChat && (
              <button
                type="button"
                disabled={busy}
                onClick={onContinueInChat}
                className="rounded-tau-sm text-tau-meta text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex h-[26px] items-center gap-1 px-2 transition-colors duration-150"
              >
                <span>{pdfText("quickAi.continueInChat")}</span>
                <ArrowUpRight size={13} strokeWidth={1.8} />
              </button>
            )}
          </div>
        )}
      </div>
    </Anchored>
  );
}
