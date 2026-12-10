/**
 * 电子书选区 / 插图轻量 AI 气泡：流式 Markdown + KaTeX，完成后可「复制」「存为页边批注」「转入右侧深聊 ↗」。
 */

import "katex/dist/katex.min.css";
import { ArrowUpRight, Copy, MessageSquareText, Sparkles, X } from "lucide-react";
import { IconButton, cn } from "@tau/ui";
import { MarkdownProvider } from "@/components/ChatSidebar/MarkdownContext";
import MarkdownRenderer from "@/components/ChatSidebar/MarkdownRenderer";
import { useChatMarkdownComponents } from "@/components/ChatUI";
import useTheme from "@/hooks/useTheme";
import { useOverlayDismiss } from "@/page/PageProvider";
import { pdfText, usePdfI18n } from "@/features/pdfs/i18n";
import type { EbookQuickAiBubbleState } from "../ebookQuickAi";

interface EbookQuickAiBubbleProps {
  bubble: EbookQuickAiBubbleState;
  savingMargin: boolean;
  onCopy: () => void;
  onSaveAsMarginNote: () => void;
  onContinueInChat: () => void;
  onClose: () => void;
}

export function EbookQuickAiBubble({
  bubble,
  savingMargin,
  onCopy,
  onSaveAsMarginNote,
  onContinueInChat,
  onClose,
}: EbookQuickAiBubbleProps) {
  usePdfI18n();
  const { isDark } = useTheme();
  const markdownComponents = useChatMarkdownComponents({ isDark, idPrefix: "ebook-quick-ai" });
  useOverlayDismiss(onClose, true);

  const actionLabel = pdfText(`quickAi.action.${bubble.action}`);
  const finished = bubble.status === "done" && bubble.text.trim().length > 0;

  return (
    <div
      role="dialog"
      aria-label={actionLabel}
      onPointerDown={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      style={{
        left: `${Math.max(16, bubble.anchor.x)}px`,
        top: `${Math.max(16, bubble.anchor.y)}px`,
      }}
      className="bg-surface border-line-1 shadow-float rounded-tau-md absolute z-40 flex w-[376px] max-w-[calc(100%-32px)] flex-col gap-2 border px-3.5 pt-3 pb-2.5"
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
            disabled={savingMargin}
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
          <button
            type="button"
            onClick={onContinueInChat}
            className="rounded-tau-sm text-tau-meta text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex h-[26px] items-center gap-1 px-2 transition-colors duration-150"
          >
            <span>{pdfText("quickAi.continueInChat")}</span>
            <ArrowUpRight size={13} strokeWidth={1.8} />
          </button>
        </div>
      )}
    </div>
  );
}
