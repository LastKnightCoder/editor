/**
 * 每页叠加层（挂在 Stage.children 页面坐标系内，随页面一起滚动、缩放、旋转）：
 * 页角书签、引用跳转闪烁、已有区域标注框、收起页边时的页内笔记图钉、已有区域标注的工具条、收起页边时的写笔记卡。
 * 新选区 / 框选 / 已有文本标注的工具条分别由 Stage.overlay 内的 SelectionMenu / SnapshotMenu / AnnotationMenu 承载；
 * 展开时的页边由 Stage.pageChrome 承载。坐标一律是 PDF 点坐标 × viewScale。
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Bookmark, MessageSquareText } from "lucide-react";
import { cn } from "@tau/ui";
import type { PdfAnnotation, PdfOriginRect } from "@/types";
import { pdfFormat, pdfText, pdfValue, usePdfI18n } from "../../i18n";
import {
  COLOR_SPECS,
  annotationColor,
  annotationPage,
  annotationRect,
  hasNote,
  isEngineAnnotation,
  isTextMarkup,
  layoutPins,
  noteContent,
} from "../annotationModel";
import { isValidOriginRect, quadToRect } from "../engineAdapter";
import { overlayProps, useReader } from "../readerContext";
import { FloatToolbar } from "./FloatToolbar";
import { NoteCard } from "./NoteCard";
import { NotePreview } from "./NotePreview";
import { ToolbarPluginActions } from "./PluginAnnotationActions";

interface PageLayerProps {
  pageIndex: number;
  scale: number;
  /** 页面内容显示宽高（已缩放，像素） */
  width: number;
}

const PIN_SIZE = 22;
const PIN_CARD_WIDTH = 340;
/** 离页顶不足这个距离时工具条放到下方 */
const ABOVE_MIN = 52;

const scaled = (rect: PdfOriginRect, scale: number) => ({
  left: rect.origin.x * scale,
  top: rect.origin.y * scale,
  width: rect.size.width * scale,
  height: rect.size.height * scale,
});

const recordRect = (record: PdfAnnotation): PdfOriginRect | null => {
  const r = annotationRect(record);
  return r ? { origin: { x: r.x, y: r.y }, size: { width: r.width, height: r.height } } : null;
};

const highlightRects = (record: PdfAnnotation): PdfOriginRect[] => {
  const stored = record.annotation;
  const segments = (stored.segmentRects ?? []).filter(isValidOriginRect);
  if (segments.length > 0) return segments;
  const quads = (stored.quadPoints ?? []).map(quadToRect).filter(isValidOriginRect);
  if (quads.length > 0) return quads;
  return isValidOriginRect(stored.rect) ? [stored.rect] : [];
};

/**
 * 把浮层挂在页内某个矩形的上方或下方，水平居中并夹在页宽之内（estimatedWidth 只用于夹边）。
 */
function Anchor({
  rect,
  scale,
  pageWidth,
  estimatedWidth,
  placement = "auto",
  children,
}: {
  rect: PdfOriginRect;
  scale: number;
  pageWidth: number;
  estimatedWidth: number;
  placement?: "auto" | "below";
  children: ReactNode;
}) {
  usePdfI18n();

  const box = scaled(rect, scale);
  const below = placement === "below" || box.top < ABOVE_MIN;
  const half = estimatedWidth / 2;
  const center = box.left + box.width / 2;
  const clamped =
    pageWidth > estimatedWidth + 16
      ? Math.min(Math.max(center, half + 8), pageWidth - half - 8)
      : center;
  const style: CSSProperties = {
    left: clamped - box.left,
    ...(below ? { top: "calc(100% + 8px)" } : { bottom: "calc(100% + 8px)" }),
  };
  return (
    <div className="absolute" style={box}>
      <div
        {...overlayProps}
        className="pointer-events-auto absolute z-20 -translate-x-1/2"
        style={style}
      >
        {children}
      </div>
    </div>
  );
}

export function PageLayer({ pageIndex, scale, width }: PageLayerProps) {
  usePdfI18n();

  const reader = useReader();
  const pageNumber = pageIndex + 1;
  const pageRecords = useMemo(
    () => reader.records.filter(record => annotationPage(record) === pageNumber),
    [reader.records, pageNumber]
  );
  const bookmarked = reader.bookmarkedPages.has(pageNumber);
  const overlay = reader.overlay;
  const flash = reader.flash?.pageIndex === pageIndex ? reader.flash : null;
  const landingFlash = reader.landingFlash?.pageIndex === pageIndex ? reader.landingFlash : null;
  const snapshot = reader.snapshot?.pageIndex === pageIndex ? reader.snapshot : null;
  const marginOpen = reader.marginWidth > 0;
  // 页边展开时写笔记卡由页边承载
  const note = !marginOpen && reader.noteTarget?.pageIndex === pageIndex ? reader.noteTarget : null;
  const noteRecord = note
    ? (reader.records.find(r => r.annotation.id === note.objectId) ?? null)
    : null;

  return (
    <div className="pointer-events-none absolute inset-0 z-[3]">
      {/* 页角书签：悬停页面出现，已加书签常显 */}
      <button
        {...overlayProps}
        type="button"
        title={bookmarked ? pdfText("bookmark.removeShortcut") : pdfText("bookmark.addShortcut")}
        aria-label={bookmarked ? pdfText("bookmark.remove") : pdfText("bookmark.add")}
        aria-pressed={bookmarked}
        onPointerDown={e => e.stopPropagation()}
        onMouseDown={e => e.stopPropagation()}
        onClick={() => reader.toggleBookmark(pageNumber)}
        className={cn(
          "rounded-tau-sm ease-tau-out pointer-events-auto absolute top-2 right-2 grid size-7 place-items-center transition-[opacity,background] duration-[160ms]",
          bookmarked
            ? "text-accent opacity-100"
            : "text-ink-3 hover:bg-hover hover:text-ink-2 opacity-0 group-hover/page:opacity-100"
        )}
      >
        <Bookmark size={16} strokeWidth={1.75} fill={bookmarked ? "currentColor" : "none"} />
      </button>

      {flash?.rects.map((rect, i) => (
        <div
          key={i}
          className="bg-info/25 ring-info/50 absolute rounded-[3px] ring-2"
          style={scaled(rect, scale)}
        />
      ))}
      {landingFlash && (
        <div
          aria-hidden
          className="bg-accent-soft pointer-events-none absolute inset-x-3 rounded-[4px]"
          style={{
            top: Math.max(0, landingFlash.y * scale - 4),
            height: Math.max(22, Math.round(18 * scale)),
          }}
        >
          <span className="bg-accent absolute inset-y-1 left-0 w-[3px] rounded-full" />
        </div>
      )}
      {snapshot && (
        <div
          className="bg-info/10 absolute border border-dashed border-current"
          style={scaled(snapshot.rect, scale)}
        />
      )}

      {reader.dragToBoard && !reader.disableAnnotationDrag && (
        <HighlightDragOverlays records={pageRecords} scale={scale} />
      )}

      {pageRecords
        .filter(record => record.type === "area")
        .map(record => (
          <AreaBox key={record.id} record={record} scale={scale} />
        ))}

      {!marginOpen && <NotePins records={pageRecords.filter(hasNote)} scale={scale} />}

      {overlay?.kind === "area" &&
        pageRecords
          .filter(record => record.id === overlay.recordId)
          .map(record => {
            const rect = recordRect(record);
            if (!rect) return null;
            return (
              <Anchor
                key={record.id}
                rect={rect}
                scale={scale}
                pageWidth={width}
                estimatedWidth={360}
              >
                <FloatToolbar
                  mode="area"
                  color={annotationColor(record)}
                  hasNote={hasNote(record)}
                  canAsk={reader.canAsk}
                  onColor={color => reader.recolor(record, color)}
                  onNote={() => reader.openNote(record)}
                  onToCard={() => reader.toCard(record)}
                  insertToDocLabel={reader.insertToDocLabel}
                  onInsertToDoc={
                    reader.insertRecordToDoc ? () => reader.insertRecordToDoc?.(record) : undefined
                  }
                  onSendToBoard={
                    reader.canSendToBoard ? () => reader.sendToBoard(record) : undefined
                  }
                  sendToBoardLabel={reader.sendToBoardLabel}
                  sendToBoardAccent={reader.sendToBoardAccent}
                  onSendDragStart={
                    reader.dragToBoard ? event => reader.dragToBoard?.(record, event) : undefined
                  }
                  onAsk={() => reader.ask(record)}
                  onQuickAsk={action => reader.quickAskRecord(record, action)}
                  onCopy={() => reader.copy(record)}
                  onDelete={() => reader.remove(record)}
                  extra={<ToolbarPluginActions recordId={record.id} />}
                />
              </Anchor>
            );
          })}

      {note && (
        <Anchor
          rect={note.rect}
          scale={scale}
          pageWidth={width}
          estimatedWidth={340}
          placement="below"
        >
          <NoteCard
            key={note.objectId ?? "draft"}
            record={noteRecord}
            onSave={notes => (noteRecord ? reader.saveNote(noteRecord, notes) : Promise.resolve())}
            onCancel={reader.closeNote}
          />
        </Anchor>
      )}
    </div>
  );
}

function HighlightDragOverlays({ records, scale }: { records: PdfAnnotation[]; scale: number }) {
  usePdfI18n();

  const reader = useReader();
  const markups = useMemo(
    () => records.filter(record => isEngineAnnotation(record) && isTextMarkup(record.annotation)),
    [records]
  );

  if (markups.length === 0) return null;

  return (
    <>
      {markups.map(record => {
        const rects = highlightRects(record);
        if (rects.length === 0) return null;
        const snippet = pdfFormat.annotationSnippet(record);
        return (
          <div key={record.id} className="group/hl pointer-events-none absolute inset-0">
            {rects.map((rect, i) => (
              <div
                key={i}
                {...overlayProps}
                role="button"
                tabIndex={-1}
                draggable
                title={pdfText("board.dragHighlightHint")}
                aria-label={snippet}
                onPointerDown={e => e.stopPropagation()}
                onMouseDown={e => e.stopPropagation()}
                onClick={e => {
                  e.stopPropagation();
                  reader.selectAnnotation(record);
                }}
                onDragStart={e => {
                  e.stopPropagation();
                  reader.dragToBoard?.(record, e);
                }}
                className="group-hover/hl:bg-accent/[0.08] group-hover/hl:ring-accent/35 pointer-events-auto absolute cursor-grab rounded-[2px] transition-colors duration-100 select-none group-hover/hl:ring-1 active:cursor-grabbing"
                style={scaled(rect, scale)}
              />
            ))}
          </div>
        );
      })}
    </>
  );
}

function AreaBox({ record, scale }: { record: PdfAnnotation; scale: number }) {
  usePdfI18n();

  const reader = useReader();
  const rect = recordRect(record);
  if (!rect) return null;
  const color = COLOR_SPECS[annotationColor(record)];
  const selected = reader.overlay?.kind === "area" && reader.overlay.recordId === record.id;
  const canDrag = Boolean(
    reader.dragToBoard && !reader.disableAnnotationDrag && record.areaData?.captureUrl
  );
  return (
    <button
      {...overlayProps}
      type="button"
      draggable={canDrag}
      title={canDrag ? pdfText("board.dragHighlightHint") : undefined}
      aria-label={pdfText("annotation.areaPage", { page: pdfValue(annotationPage(record)) })}
      onPointerDown={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      onClick={() => reader.selectArea(selected ? null : record.id)}
      onDragStart={
        canDrag
          ? e => {
              e.stopPropagation();
              reader.dragToBoard?.(record, e);
            }
          : undefined
      }
      className={cn(
        "rounded-tau-sm absolute border-2",
        reader.disableAnnotationDrag ? "pointer-events-none" : "pointer-events-auto",
        canDrag
          ? "cursor-grab hover:ring-accent/50 hover:ring-1 active:cursor-grabbing"
          : "cursor-pointer",
        color.border,
        color.areaFill,
        selected && "ring-accent ring-2 ring-offset-1"
      )}
      style={scaled(rect, scale)}
    />
  );
}

/** 页边笔记图钉：悬停浮出笔记卡，点击钉住（再点或点别处取消） */
function NotePins({ records, scale }: { records: PdfAnnotation[]; scale: number }) {
  usePdfI18n();

  const reader = useReader();
  const [hovered, setHovered] = useState<number | null>(null);
  const hideTimer = useRef<number | null>(null);
  const slots = useMemo(() => layoutPins(records, scale, PIN_SIZE), [records, scale]);

  const cancelHide = () => {
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = null;
  };
  const scheduleHide = () => {
    cancelHide();
    hideTimer.current = window.setTimeout(() => setHovered(null), 160);
  };
  useEffect(() => cancelHide, []);

  if (slots.length === 0) return null;
  const openId = reader.pinned ?? hovered;
  const editingObjectId = reader.noteTarget?.objectId ?? null;

  return (
    <>
      {slots.map(({ record, top }) => {
        const spec = COLOR_SPECS[annotationColor(record)];
        const on = reader.pinned === record.id;
        return (
          <button
            {...overlayProps}
            key={record.id}
            type="button"
            title={pdfText("note.pinHint")}
            aria-label={pdfText("note.named", {
              text: pdfValue(pdfFormat.annotationSnippet(record)),
            })}
            aria-pressed={on}
            onPointerDown={e => e.stopPropagation()}
            onMouseDown={e => e.stopPropagation()}
            onMouseEnter={() => {
              cancelHide();
              setHovered(record.id);
            }}
            onMouseLeave={scheduleHide}
            onClick={() => reader.setPinned(on ? null : record.id)}
            className={cn(
              "rounded-tau-sm ease-tau-out pointer-events-auto absolute right-2.5 grid place-items-center transition-shadow duration-[160ms]",
              spec.text,
              "bg-surface/80 hover:ring-1 hover:ring-current",
              on && "ring-1 ring-current",
              reader.flashPin === record.id && "ring-2 ring-current"
            )}
            style={{ top, width: PIN_SIZE, height: PIN_SIZE }}
          >
            <span
              aria-hidden
              className={cn("rounded-tau-sm absolute inset-0 opacity-20", spec.swatch)}
            />
            <MessageSquareText size={13} strokeWidth={1.9} className="relative" />
          </button>
        );
      })}
      {slots
        .filter(slot => slot.record.id === openId && slot.record.annotation.id !== editingObjectId)
        .map(({ record, top }) => (
          <PinCard
            key={record.id}
            record={record}
            top={top}
            onMouseEnter={cancelHide}
            onMouseLeave={scheduleHide}
          />
        ))}
    </>
  );
}

function PinCard({
  record,
  top,
  onMouseEnter,
  onMouseLeave,
}: {
  record: PdfAnnotation;
  top: number;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  usePdfI18n();

  const reader = useReader();
  const spec = COLOR_SPECS[annotationColor(record)];
  const content = noteContent(record);
  return (
    <div
      {...overlayProps}
      role="note"
      onPointerDown={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={cn(
        "bg-surface shadow-float rounded-tau-md text-ink-1 pointer-events-auto absolute z-20 flex flex-col gap-2 border-l-[3px] p-3",
        spec.border
      )}
      style={{ top: top - 4, right: 40, width: PIN_CARD_WIDTH, maxWidth: "calc(100% - 48px)" }}
    >
      <div className="text-tau-meta text-ink-3 truncate">{pdfFormat.annotationSnippet(record)}</div>
      {content && (
        <div className="text-tau-body max-h-[240px] overflow-y-auto overscroll-contain">
          <NotePreview value={content} />
        </div>
      )}
      <div className="text-tau-meta text-ink-3 flex items-center gap-2">
        <span className="tabular-nums">
          {pdfText("page.number", { page: pdfValue(annotationPage(record)) })}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          className="hover:text-ink-1 rounded-tau-sm px-1"
          onClick={() => {
            reader.setPinned(null);
            reader.openNote(record);
          }}
        >
          {pdfText("action.edit")}
        </button>
        <button
          type="button"
          className="hover:text-danger rounded-tau-sm px-1"
          onClick={() => reader.clearNote(record)}
        >
          {pdfText("note.delete")}
        </button>
      </div>
    </div>
  );
}
