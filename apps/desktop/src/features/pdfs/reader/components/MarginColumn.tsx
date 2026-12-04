/**
 * 页边（承载在 Stage 的 pageChrome 右侧预留带内，与页面同一张纸，虚线隔开；颜色取 PDF 纸色，取不到时用主题色）：
 * 本页笔记按锚点高度常显富文本，超出上限高度时渐隐截断；点笔记就地弹写笔记卡，点空白处在该高度写页边批注。
 * 悬停笔记时给原文标注描边。排不下的笔记不显示，底部给出条数，点开左侧标注列表。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import type { PageContextValue } from "@embedpdf/react/runtime";
import { cn } from "@tau/ui";
import type { PdfAnnotation } from "@/types";
import { pdfText, pdfValue, usePdfI18n } from "../../i18n";
import {
  COLOR_SPECS,
  annotationColor,
  annotationPage,
  annotationRect,
  hasNote,
  isMarginNote,
  layoutMarginNotes,
  noteContent,
  noteText,
  sortAnnotations,
} from "../annotationModel";
import type { PaperPalette } from "../paper";
import { overlayProps, useReader } from "../readerContext";
import { useReaderPrefs } from "../readerPrefs";
import { NoteCard } from "./NoteCard";
import { NotePreview } from "./NotePreview";

interface MarginColumnProps {
  page: PageContextValue;
  paper: PaperPalette | null;
}

/** 未测到高度前按两行估算 */
const ESTIMATED_NOTE_HEIGHT = 44;
/** 写笔记卡的大致高度：靠近页底时上移，免得压到下一页 */
const CARD_HEIGHT = 230;
/** 页边单条富文本超出上限高度时，底部用透明渐隐提示未显示完 */
const CLIP_MASK: CSSProperties = {
  maskImage: "linear-gradient(to bottom, black calc(100% - 20px), transparent)",
};

/** 页边着色经这组变量：有纸色用纸色推出的颜色，否则回到主题 token */
function marginVars(paper: PaperPalette | null): CSSProperties {
  return {
    "--margin-ink": paper?.ink ?? "var(--tau-ink-2)",
    "--margin-ink-strong": paper?.inkStrong ?? "var(--tau-ink-1)",
    "--margin-muted": paper?.muted ?? "var(--tau-ink-3)",
    "--margin-line": paper?.line ?? "var(--tau-line-1)",
    "--margin-hover": paper?.hover ?? "var(--tau-bg-hover)",
  } as CSSProperties;
}

export function MarginColumn({ page, paper }: MarginColumnProps) {
  usePdfI18n();

  const reader = useReader();
  const setLeftTab = useReaderPrefs(s => s.setLeftTab);
  const pageIndex = page.pageIndex;
  const height = page.transform.viewHeight;
  const marginWidth = page.frame.right;

  const pageRecords = useMemo(
    () => reader.records.filter(record => annotationPage(record) === pageIndex + 1),
    [reader.records, pageIndex]
  );
  const notes = useMemo(() => sortAnnotations(pageRecords.filter(hasNote)), [pageRecords]);
  const [heights, setHeights] = useState<Record<number, number>>({});
  const [clipped, setClipped] = useState<Record<number, boolean>>({});
  const [hovered, setHovered] = useState<number | null>(null);
  const [ghostY, setGhostY] = useState<number | null>(null);

  const observer = useMemo(
    () =>
      new ResizeObserver(entries => {
        setHeights(prev => {
          let next = prev;
          for (const entry of entries) {
            const el = entry.target as HTMLElement;
            const id = Number(el.dataset.noteId);
            if (prev[id] === el.offsetHeight) continue;
            if (next === prev) next = { ...prev };
            next[id] = el.offsetHeight;
          }
          return next;
        });
        setClipped(prev => {
          let next = prev;
          for (const entry of entries) {
            const el = entry.target as HTMLElement;
            const id = Number(el.dataset.noteId);
            const clip = el.querySelector<HTMLElement>("[data-note-clip]");
            const isClipped = Boolean(clip && clip.scrollHeight > clip.clientHeight + 1);
            if (Boolean(prev[id]) === isClipped) continue;
            if (next === prev) next = { ...prev };
            next[id] = isClipped;
          }
          return next;
        });
      }),
    []
  );
  useEffect(() => () => observer.disconnect(), [observer]);
  const measure = useCallback(
    (el: HTMLElement | null) => {
      if (el) observer.observe(el);
    },
    [observer]
  );

  const anchorOf = (record: PdfAnnotation) => {
    const rect = annotationRect(record);
    return rect ? page.transform.pageToViewRect(rect).y : 0;
  };
  const { slots, hidden } = layoutMarginNotes(
    notes
      .map(record => ({
        id: record.id,
        anchor: anchorOf(record),
        height: heights[record.id] ?? ESTIMATED_NOTE_HEIGHT,
      }))
      .sort((left, right) => left.anchor - right.anchor),
    height
  );
  const topOf = new Map(slots.map(slot => [slot.id, slot.top]));

  const target = reader.noteTarget?.pageIndex === pageIndex ? reader.noteTarget : null;
  const targetRecord = target?.objectId
    ? (reader.records.find(r => r.annotation.id === target.objectId) ?? null)
    : null;
  const cardTop = target
    ? Math.max(
        0,
        Math.min(
          (targetRecord ? topOf.get(targetRecord.id) : undefined) ??
            page.transform.pageToView(target.rect.origin).y,
          height - CARD_HEIGHT
        )
      )
    : 0;

  const hoveredRecord = notes.find(r => r.id === hovered && !isMarginNote(r));
  const hoveredViewRect = hoveredRecord
    ? (() => {
        const rect = annotationRect(hoveredRecord);
        return rect ? page.transform.pageToViewRect(rect) : null;
      })()
    : null;

  const onBlank = (e: MouseEvent<HTMLDivElement>) => e.target === e.currentTarget;

  if (marginWidth <= 0) return null;

  return (
    <>
      {hoveredRecord && hoveredViewRect && (
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute rounded-[3px] ring-2 ring-current",
            COLOR_SPECS[annotationColor(hoveredRecord)].text
          )}
          style={{
            left: page.frame.left + hoveredViewRect.x - 2,
            top: page.frame.top + hoveredViewRect.y - 2,
            width: hoveredViewRect.width + 4,
            height: hoveredViewRect.height + 4,
          }}
        />
      )}
      <div
        {...overlayProps}
        role="region"
        aria-label={pdfText("margin.page", { page: pdfValue(pageIndex + 1) })}
        onPointerDown={e => e.stopPropagation()}
        onMouseDown={e => e.stopPropagation()}
        onMouseMove={e => setGhostY(onBlank(e) ? e.nativeEvent.offsetY : null)}
        onMouseLeave={() => setGhostY(null)}
        onClick={e => {
          // 已有写笔记卡开着时不另起草稿，免得丢掉没保存的内容
          if (!onBlank(e) || reader.noteTarget) return;
          reader.draftMargin(
            pageIndex,
            page.transform.viewToPage({ x: page.transform.viewWidth, y: e.nativeEvent.offsetY })
          );
          setGhostY(null);
        }}
        className={cn(
          "shadow-card pointer-events-auto absolute top-0 right-0 bottom-0 cursor-text border-l border-dashed border-[var(--margin-line)]",
          !paper && "bg-surface"
        )}
        style={{
          ...marginVars(paper),
          width: marginWidth,
          backgroundColor: paper?.paper,
        }}
      >
        {notes.map(record => {
          const top = topOf.get(record.id);
          const margin = isMarginNote(record);
          const content = noteContent(record);
          return (
            <div
              key={record.id}
              ref={measure}
              data-note-id={record.id}
              role="button"
              tabIndex={top === undefined ? -1 : 0}
              aria-label={pdfText("note.named", { text: pdfValue(noteText(record)) })}
              onClick={() => reader.openNote(record)}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) reader.openNote(record);
              }}
              onMouseEnter={() => setHovered(record.id)}
              onMouseLeave={() => setHovered(null)}
              className={cn(
                "rounded-tau-sm text-tau-sm ease-tau-out absolute inset-x-2.5 cursor-pointer py-0.5 pr-1.5 pl-3 leading-relaxed text-[var(--margin-ink)] transition-colors duration-[160ms] hover:bg-[var(--margin-hover)] hover:text-[var(--margin-ink-strong)]",
                top === undefined && "invisible",
                reader.pinned === record.id && "bg-selected text-[var(--margin-ink-strong)]",
                reader.flashPin === record.id && "ring-accent ring-1"
              )}
              style={{ top: top ?? anchorOf(record) }}
            >
              <span
                aria-hidden
                className={cn(
                  "absolute top-1.5 bottom-1.5 left-1",
                  margin
                    ? "border-l-2 border-dotted border-[var(--margin-muted)]"
                    : cn("w-0.5 rounded-full", COLOR_SPECS[annotationColor(record)].swatch)
                )}
              />
              {content && (
                <div
                  data-note-clip=""
                  className="pointer-events-none max-h-[140px] overflow-hidden [--block-distance:0.65em]"
                  style={clipped[record.id] ? CLIP_MASK : undefined}
                >
                  <NotePreview value={content} themeMode={paper?.mode} />
                </div>
              )}
            </div>
          );
        })}

        {ghostY !== null && !reader.noteTarget && (
          <span
            aria-hidden
            className="text-tau-meta pointer-events-none absolute left-5 text-[var(--margin-muted)]"
            style={{ top: ghostY - 9 }}
          >
            {pdfText("note.addMargin")}
          </span>
        )}

        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setLeftTab("anns")}
            className="text-tau-meta rounded-tau-sm absolute bottom-2 left-5 px-1 text-[var(--margin-muted)] hover:text-[var(--margin-ink-strong)]"
          >
            {pdfText("margin.moreNotes", { count: pdfValue(hidden) })}
          </button>
        )}

        {target && (
          <div className="absolute right-2 z-20" style={{ top: cardTop }}>
            <NoteCard
              key={target.objectId ?? `draft-${target.rect.origin.y}`}
              record={targetRecord}
              draftPage={target.objectId === null ? pageIndex + 1 : undefined}
              onSave={notes =>
                targetRecord
                  ? reader.saveNote(targetRecord, notes)
                  : target.objectId === null
                    ? reader.saveMarginDraft(notes)
                    : Promise.resolve()
              }
              onCancel={reader.closeNote}
              onDelete={
                targetRecord && hasNote(targetRecord)
                  ? () => {
                      reader.closeNote();
                      reader.clearNote(targetRecord);
                    }
                  : undefined
              }
              onAsk={
                reader.canAsk && targetRecord && hasNote(targetRecord)
                  ? () => {
                      reader.closeNote();
                      reader.ask(targetRecord);
                    }
                  : undefined
              }
            />
          </div>
        )}
      </div>
    </>
  );
}
