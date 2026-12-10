/**
 * EPUB 脚注预读浮卡：点开脚注链接时不跳走，浮卡直接展示注脚原文，并提供「前往原注」与「关闭」。
 */

import { ArrowUpRight, Pin, PinOff, X } from "lucide-react";
import { IconButton, cn } from "@tau/ui";
import { useOverlayDismiss } from "@/page/PageProvider";
import { pdfText, usePdfI18n } from "@/features/pdfs/i18n";
import { ebookText, useEbookI18n } from "../../i18n";

export interface EbookFootnoteState {
  title: string;
  text: string;
  href: string;
  anchor: { x: number; y: number };
  pinned?: boolean;
}

export function EbookFootnoteCard({
  footnote,
  onTogglePin,
  onGoToOriginal,
  onClose,
}: {
  footnote: EbookFootnoteState;
  onTogglePin: () => void;
  onGoToOriginal: () => void;
  onClose: () => void;
}) {
  usePdfI18n();
  useEbookI18n();
  useOverlayDismiss(onClose, !footnote.pinned);

  return (
    <div
      role="dialog"
      aria-label={ebookText("reader.footnoteTitle")}
      onPointerDown={e => e.stopPropagation()}
      style={{
        left: `${Math.max(16, footnote.anchor.x)}px`,
        top: `${Math.max(16, footnote.anchor.y)}px`,
      }}
      className="bg-surface border-line-1 shadow-float rounded-tau-md absolute z-40 flex w-[340px] max-w-[calc(100%-32px)] flex-col gap-2 border p-3"
    >
      <div className="flex items-center justify-between gap-1">
        <span className="text-tau-micro text-accent-text min-w-0 flex-1 truncate font-semibold">
          {footnote.title || ebookText("reader.footnoteTitle")}
        </span>
        <IconButton
          title={footnote.pinned ? pdfText("link.unpin") : pdfText("link.pin")}
          aria-pressed={Boolean(footnote.pinned)}
          onClick={onTogglePin}
          className={cn("size-6", footnote.pinned && "bg-selected text-accent-text")}
        >
          {footnote.pinned ? <PinOff size={12.5} /> : <Pin size={12.5} />}
        </IconButton>
        <IconButton title="Esc" onClick={onClose} className="size-6">
          <X size={13} />
        </IconButton>
      </div>
      <p className="text-tau-sm text-ink-1 max-h-[200px] overflow-y-auto leading-relaxed whitespace-pre-wrap select-text">
        {footnote.text}
      </p>
      <div className="border-line-2 flex justify-end border-t pt-1.5">
        <button
          type="button"
          onClick={onGoToOriginal}
          className="text-tau-micro text-accent-text hover:bg-accent-soft inline-flex items-center gap-1 rounded-[6px] px-2 py-1 font-medium"
        >
          <span>{ebookText("reader.footnoteGo")}</span>
          <ArrowUpRight size={12.5} />
        </button>
      </div>
    </div>
  );
}
