import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Check, ChevronDown, Loader2, Plus, Quote, Sparkles } from "lucide-react";
import { Popover } from "@tau/ui";
import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import type { VLNote } from "@/types/vibe-learning";
import type { NotebookChatQuote } from "../ChatPanel";
import type { ExcerptTargetOption, ReadingExcerptPayload } from "./readingExcerpt";

const t = notebookTranslator.t;

export interface SelectionPillState {
  text: string;
  startLine?: number;
  endLine?: number;
  timeMs?: number;
  x: number;
  y: number;
  bottom: number;
}

interface SelectionActionBarProps {
  selection: SelectionPillState | null;
  hostRef: RefObject<HTMLDivElement | null>;
  resourceId: number;
  resourceName: string;
  notes: VLNote[];
  preferredExcerptNoteId: number | null;
  onAskQuote?: (quote: NotebookChatQuote) => void;
  onExcerptQuote?: (
    excerpt: ReadingExcerptPayload,
    target: ExcerptTargetOption
  ) => Promise<boolean> | boolean;
  onDismiss: () => void;
}

export function SelectionActionBar({
  selection,
  hostRef,
  resourceId,
  resourceName,
  notes,
  preferredExcerptNoteId,
  onAskQuote,
  onExcerptQuote,
  onDismiss,
}: SelectionActionBarProps) {
  useNotebookI18n();
  const pillRef = useRef<HTMLDivElement>(null);
  const [excerptMenuOpen, setExcerptMenuOpen] = useState(false);
  const [excerptSaving, setExcerptSaving] = useState(false);

  useEffect(() => {
    setExcerptMenuOpen(false);
  }, [resourceId, selection]);

  // 点击浮条外部、按 Esc 或滚动阅读区时收起浮条，菜单内部操作不收起
  useEffect(() => {
    if (!selection || (!onAskQuote && !onExcerptQuote)) return;
    const hide = () => {
      setExcerptMenuOpen(false);
      onDismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-vl-selection-pill], [data-vl-excerpt-menu]")) return;
      hide();
    };
    const onScroll = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("[data-vl-selection-pill], [data-vl-excerpt-menu]")) return;
      hide();
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [selection, onAskQuote, onExcerptQuote, onDismiss]);

  useLayoutEffect(() => {
    const pill = pillRef.current;
    const host = hostRef.current;
    if (!pill || !host || !selection) return;
    const bounds = host.getBoundingClientRect();
    const width = pill.offsetWidth;
    const height = pill.offsetHeight;
    const left = Math.max(8, bounds.left + 8);
    const right = Math.min(window.innerWidth - 8, bounds.right - 8);
    pill.style.left = `${Math.max(left, Math.min(right - width, selection.x - width / 2))}px`;
    const top = selection.y - height - 8;
    pill.style.top = `${Math.max(bounds.top, Math.min(window.innerHeight - height - 8, top >= bounds.top ? top : selection.bottom + 8))}px`;
  }, [selection, hostRef]);

  if (!selection || (!onAskQuote && !onExcerptQuote)) return null;

  const editableNotes = notes.filter(note => note.type === "note" && note.contentId > 0);
  const defaultExcerptTitle = t("excerpt.defaultNoteTitle");
  const resolvedExcerptNote =
    (typeof preferredExcerptNoteId === "number"
      ? editableNotes.find(note => note.id === preferredExcerptNoteId)
      : undefined) ?? editableNotes.find(note => note.title.trim() === defaultExcerptTitle.trim());
  const excerptTargetLabel = resolvedExcerptNote?.title || defaultExcerptTitle;

  const triggerExcerpt = async (target: ExcerptTargetOption) => {
    if (!onExcerptQuote || excerptSaving) return;
    setExcerptSaving(true);
    try {
      const saved = await onExcerptQuote(
        {
          resourceId,
          resourceName,
          text: selection.text,
          startLine: selection.startLine,
          endLine: selection.endLine,
          timeMs: selection.timeMs,
        },
        target
      );
      if (!saved) return;
      setExcerptMenuOpen(false);
      onDismiss();
      window.getSelection()?.removeAllRanges();
    } finally {
      setExcerptSaving(false);
    }
  };

  return (
    <div
      ref={pillRef}
      data-vl-selection-pill
      style={{
        left: `${selection.x}px`,
        top: `${selection.y}px`,
      }}
      className="bg-surface border-line-1 rounded-tau-md shadow-float fixed z-50 flex items-center gap-0.5 border p-1"
    >
      {onAskQuote && (
        <button
          type="button"
          onMouseDown={event => event.preventDefault()}
          onClick={() => {
            onAskQuote({
              resourceId,
              sourceName: resourceName,
              text: selection.text.slice(0, 600),
            });
            setExcerptMenuOpen(false);
            onDismiss();
            window.getSelection()?.removeAllRanges();
          }}
          className="text-tau-sm text-accent-text hover:bg-accent-soft inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 font-medium transition-colors"
        >
          <Sparkles className="size-3.5" strokeWidth={1.75} />
          {t("reading.askAi")}
        </button>
      )}
      {onAskQuote && onExcerptQuote && (
        <span className="bg-line-1 mx-0.5 h-4 w-px shrink-0" aria-hidden="true" />
      )}
      {onExcerptQuote && (
        <div className="relative flex items-center">
          <button
            type="button"
            disabled={excerptSaving}
            onMouseDown={event => event.preventDefault()}
            onClick={() => void triggerExcerpt({ kind: "default" })}
            className="text-tau-sm text-ink-1 hover:bg-hover inline-flex h-7 max-w-[190px] cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 font-medium transition-colors disabled:opacity-60"
          >
            {excerptSaving ? (
              <Loader2
                className="text-accent-text size-3.5 shrink-0 animate-spin"
                strokeWidth={1.75}
              />
            ) : (
              <Quote className="text-accent-text size-3.5 shrink-0" strokeWidth={1.75} />
            )}
            <span className="truncate">{t("excerpt.action", { title: excerptTargetLabel })}</span>
          </button>
          <Popover
            open={excerptMenuOpen}
            onOpenChange={setExcerptMenuOpen}
            placement="bottom-end"
            arrow={false}
            trigger={
              <button
                type="button"
                disabled={excerptSaving}
                aria-label={t("excerpt.chooseTarget")}
                title={t("excerpt.chooseTarget")}
                onMouseDown={event => event.preventDefault()}
                className="text-ink-3 hover:bg-hover hover:text-ink-1 grid h-7 w-6 cursor-pointer place-items-center rounded-[7px] transition-colors disabled:opacity-60"
              >
                <ChevronDown className="size-3.5" strokeWidth={1.75} />
              </button>
            }
          >
            <div data-vl-excerpt-menu className="w-[228px] p-1.5">
              <div className="text-tau-micro text-ink-3 px-2 pt-0.5 pb-1.5 font-medium">
                {t("excerpt.menuTitle")}
              </div>
              <div className="max-h-[180px] overflow-y-auto">
                {editableNotes.length === 0 ? (
                  <button
                    type="button"
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => void triggerExcerpt({ kind: "default" })}
                    className="hover:bg-hover text-tau-sm text-ink-1 flex w-full cursor-pointer items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 text-left transition-colors"
                  >
                    <span className="truncate">{defaultExcerptTitle}</span>
                    <span className="text-tau-tiny text-accent-text shrink-0">
                      {t("excerpt.defaultBadge")}
                    </span>
                  </button>
                ) : (
                  editableNotes.map(note => {
                    const isTarget = resolvedExcerptNote?.id === note.id;
                    return (
                      <button
                        key={note.id}
                        type="button"
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => void triggerExcerpt({ kind: "note", noteId: note.id })}
                        className="hover:bg-hover text-tau-sm text-ink-1 flex w-full cursor-pointer items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 text-left transition-colors"
                      >
                        <span className="min-w-0 flex-1 truncate">
                          {note.title || t("common.untitledNote")}
                        </span>
                        {isTarget && (
                          <Check className="text-accent-text size-3.5 shrink-0" strokeWidth={2} />
                        )}
                      </button>
                    );
                  })
                )}
              </div>
              <div className="border-line-2 my-1 border-t" />
              <button
                type="button"
                onMouseDown={event => event.preventDefault()}
                onClick={() => void triggerExcerpt({ kind: "new" })}
                className="hover:bg-hover text-tau-sm text-accent-text flex w-full cursor-pointer items-center gap-1.5 rounded-[7px] px-2 py-1.5 text-left font-medium transition-colors"
              >
                <Plus className="size-3.5 shrink-0" strokeWidth={1.75} />
                <span>{t("excerpt.newNoteAction")}</span>
              </button>
            </div>
          </Popover>
        </div>
      )}
    </div>
  );
}
