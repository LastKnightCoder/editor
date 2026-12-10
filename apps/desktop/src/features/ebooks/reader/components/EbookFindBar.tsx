/**
 * 电子书全书查找浮条（⌘F）：调用 foliate-js view.search() 异步生成器，按章分组展示结果并支持上一条/下一条。
 */

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { IconButton, Input, cn } from "@tau/ui";
import { useOverlayDismiss } from "@/page/PageProvider";
import { pdfText, usePdfI18n } from "@/features/pdfs/i18n";
import { ebookText, useEbookI18n } from "../../i18n";

export interface EbookFindMatch {
  cfi: string;
  chapterLabel: string;
  pre: string;
  match: string;
  post: string;
}

interface EbookFindBarProps {
  open: boolean;
  searching: boolean;
  matches: EbookFindMatch[];
  activeIndex: number;
  onSearch: (query: string) => void;
  onSelectMatch: (index: number) => void;
  onClose: () => void;
}

export function EbookFindBar({
  open,
  searching,
  matches,
  activeIndex,
  onSearch,
  onSelectMatch,
  onClose,
}: EbookFindBarProps) {
  usePdfI18n();
  useEbookI18n();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useOverlayDismiss(onClose, open);

  useEffect(() => {
    if (!open) return;
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => onSearch(query.trim()), 260);
    return () => window.clearTimeout(timer);
  }, [query, open, onSearch]);

  if (!open) return null;

  const step = (delta: number) => {
    if (matches.length === 0) return;
    const next = (activeIndex + delta + matches.length) % matches.length;
    onSelectMatch(next);
  };

  return (
    <div
      onPointerDown={e => e.stopPropagation()}
      className="bg-surface border-line-1 shadow-float rounded-tau-md absolute top-3 right-4 z-35 flex w-[340px] max-w-[calc(100%-32px)] flex-col border"
    >
      <div className="flex items-center gap-1 p-2">
        <Input
          ref={inputRef}
          size="sm"
          lead={Search}
          clearable
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter") {
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            }
          }}
          placeholder={ebookText("reader.findPlaceholder")}
          wrapperClassName="min-w-0 flex-1"
        />
        <span className="text-tau-micro text-ink-3 shrink-0 px-1 tabular-nums">
          {searching
            ? "…"
            : matches.length > 0
              ? `${activeIndex + 1}/${matches.length}`
              : query.trim()
                ? "0"
                : ""}
        </span>
        <IconButton
          title={pdfText("find.previous")}
          disabled={matches.length === 0}
          onClick={() => step(-1)}
          className="size-7"
        >
          <ChevronUp size={14} />
        </IconButton>
        <IconButton
          title={pdfText("find.next")}
          disabled={matches.length === 0}
          onClick={() => step(1)}
          className="size-7"
        >
          <ChevronDown size={14} />
        </IconButton>
        <IconButton title={pdfText("action.closeShortcut")} onClick={onClose} className="size-7">
          <X size={14} />
        </IconButton>
      </div>

      {query.trim().length > 0 && (
        <div className="border-line-2 max-h-[260px] overflow-y-auto border-t p-1.5">
          {searching && matches.length === 0 ? (
            <p className="text-tau-micro text-ink-3 px-2 py-4 text-center">
              {ebookText("reader.findSearching")}
            </p>
          ) : matches.length === 0 ? (
            <p className="text-tau-micro text-ink-3 px-2 py-4 text-center">
              {ebookText("reader.findEmpty")}
            </p>
          ) : (
            <div className="flex flex-col gap-0.5">
              {matches.map((item, idx) => (
                <button
                  key={`${item.cfi}-${idx}`}
                  type="button"
                  onClick={() => onSelectMatch(idx)}
                  className={cn(
                    "hover:bg-hover flex flex-col gap-0.5 rounded-[7px] px-2 py-1.5 text-left transition-colors",
                    idx === activeIndex && "bg-selected"
                  )}
                >
                  <span className="text-tau-micro text-ink-3 truncate">{item.chapterLabel}</span>
                  <span className="text-tau-sm text-ink-1 line-clamp-2 leading-snug">
                    {item.pre}
                    <mark className="bg-accent-soft text-accent-text rounded px-0.5 font-medium">
                      {item.match}
                    </mark>
                    {item.post}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
