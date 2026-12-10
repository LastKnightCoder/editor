/**
 * 电子书单栏页边批注栏（快捷键 M）：展示当前章节含批注的标注卡片，点击定位或编辑。
 */

import { MessageSquare, X } from "lucide-react";
import { FadeScroll, IconButton, cn } from "@tau/ui";
import type { EbookAnnotation } from "@/types";
import { COLOR_SPECS } from "@/features/pdfs/reader/annotationModel";
import { pdfText, usePdfI18n } from "@/features/pdfs/i18n";
import { ebookText, useEbookI18n } from "../../i18n";
import { ebookNotePlainText, sortEbookAnnotations } from "../../model";

interface EbookMarginColumnProps {
  spineIndex: number;
  annotations: EbookAnnotation[];
  onJump: (ann: EbookAnnotation) => void;
  onEdit: (ann: EbookAnnotation) => void;
  onClose: () => void;
}

export function EbookMarginColumn({
  spineIndex,
  annotations,
  onJump,
  onEdit,
  onClose,
}: EbookMarginColumnProps) {
  usePdfI18n();
  useEbookI18n();
  const chapterItems = sortEbookAnnotations(
    annotations.filter(a => a.spineIndex === spineIndex && ebookNotePlainText(a.notes).length > 0)
  );

  return (
    <aside className="border-line-2 bg-canvas/50 flex h-full w-[240px] shrink-0 flex-col border-l">
      <div className="border-line-2 flex h-[40px] shrink-0 items-center justify-between border-b px-3">
        <span className="text-tau-micro text-ink-2 font-medium">
          {pdfText("note.margin")} ({chapterItems.length})
        </span>
        <IconButton title={pdfText("action.closeShortcut")} onClick={onClose} className="size-6">
          <X size={13} />
        </IconButton>
      </div>
      <FadeScroll className="min-h-0 flex-1 p-2.5">
        {chapterItems.length === 0 ? (
          <p className="text-tau-micro text-ink-3 px-2 py-8 text-center">
            {ebookText("reader.marginEmpty")}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {chapterItems.map(ann => (
              <div
                key={ann.id}
                onClick={() => onJump(ann)}
                className="group bg-surface border-line-2 hover:border-accent/40 cursor-pointer rounded-[10px] border p-2.5 shadow-xs transition-colors"
              >
                <div
                  className={cn(
                    "text-tau-micro text-ink-3 line-clamp-2 border-l-2 pl-2",
                    COLOR_SPECS[ann.color]?.border ?? "border-tag-4"
                  )}
                >
                  {ann.quoteText}
                </div>
                <p className="text-tau-sm text-ink-1 mt-1.5 whitespace-pre-wrap">
                  {ebookNotePlainText(ann.notes)}
                </p>
                <div className="mt-1.5 flex justify-end opacity-0 transition-opacity group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      onEdit(ann);
                    }}
                    className="text-tau-micro text-accent-text hover:bg-accent-soft inline-flex items-center gap-1 rounded px-1.5 py-0.5"
                  >
                    <MessageSquare size={11} />
                    <span>{pdfText("action.edit")}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </FadeScroll>
    </aside>
  );
}
