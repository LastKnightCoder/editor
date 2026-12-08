/**
 * 音视频笔记 · 转录栏：顶部放宿主的播放器，下面是跟随播放的转录（章节作段头，点句跳播）。
 * 转录里划选弹工具条：摘到笔记 / 问 AI / 从这句播放 / 复制；已摘录的句子留浅色底。
 * 未转录时转录区即空状态入口；转录 / AI 断句进行中就地显示进度与流式结果；可拖入字幕文件。
 */

import { useMediaNoteI18n } from "./i18n";
import { mediaNoteT } from "./binding";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type DragEvent,
  type ReactNode,
} from "react";
import {
  Captions,
  Copy,
  LocateFixed,
  NotebookPen,
  Play,
  Sparkles,
  Upload,
  Users,
} from "lucide-react";
import { Button, Dialog, DialogBody, Textarea, Spinner, cn, toast } from "@tau/ui";
import { FadeScroll } from "@tau/ui";
import TranscriptPanel, {
  type TranscriptChapter,
} from "@/components/MediaTranscript/TranscriptPanel";
import { formatTime, useTranscriptSync } from "@/components/MediaTranscript/useTranscriptSync";
import type { StreamingTranscriptSegment } from "@/services/transcription-optimization";
import type { TranscriptSegment } from "@/types";
import type { MediaNoteKind } from "./types";
import {
  groupTranscriptExcerpts,
  readTranscriptExcerpts,
  type TranscriptExcerpt,
} from "./transcriptSelection";

/** 转录栏用到的转录状态与动作，由各媒体的转录 hook 提供 */
export interface MediaNoteTranscription {
  isTranscribing: boolean;
  progress: string;
  isOptimizing: boolean;
  streamingSegments: StreamingTranscriptSegment[];
  cancelOptimization: () => void;
  /** 不提供时空态不给「开始转录」 */
  transcribe?: () => Promise<void>;
  /** 不提供时不接受拖入字幕文件 */
  importSubtitleFiles?: (files: ArrayLike<File>) => Promise<void>;
  editSegment?: (segment: TranscriptSegment, text: string) => Promise<boolean>;
}

export type AttachMedia = (element: HTMLVideoElement | HTMLAudioElement | null) => void;

interface TranscriptColumnProps {
  media: MediaNoteKind;
  segments?: TranscriptSegment[];
  /** 没有分段时显示的整段转录文字 */
  transcript?: string;
  transcription: MediaNoteTranscription;
  /** 章节（毫秒起点）：转录分组 */
  chapters: TranscriptChapter[];
  chaptersGenerating: boolean;
  quotedIndexes: ReadonlySet<number>;
  /** 播放器：把媒体元素交给 attach，转录才能跟随播放 */
  renderPlayer: (attach: AttachMedia) => ReactNode;
  onQuote: (excerpts: TranscriptExcerpt[]) => void;
  /** 不提供时划选工具条不显示「问 AI」 */
  onAsk?: (text: string, segment: TranscriptSegment) => void;
  onPickSubtitle?: () => void;
  /** 区分了说话人时：换人处出名字行，点名字改名 */
  speakers?: ComponentProps<typeof TranscriptPanel>["speakers"];
  /** 划选工具条里「改归说话人」（区分了说话人时） */
  onReassign?: (segment: TranscriptSegment) => void;
}

interface TranscriptSelection {
  text: string;
  segment: TranscriptSegment;
  excerpts: TranscriptExcerpt[];
  /** 工具条位置：相对转录区 */
  left: number;
  top: number;
}

const ICON = { size: 15, strokeWidth: 1.75 } as const;

export function TranscriptColumn({
  media,
  segments,
  transcript,
  transcription,
  chapters,
  chaptersGenerating,
  quotedIndexes,
  renderPlayer,
  onQuote,
  onAsk,
  onPickSubtitle,
  speakers,
  onReassign,
}: TranscriptColumnProps) {
  const { t, locale } = useMediaNoteI18n();
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const {
    currentSegmentIndex,
    currentOutOfView,
    jumpToCurrent,
    transcriptContainerRef,
    segmentRefsMap,
    handleSegmentClick,
    setMediaRef,
  } = useTranscriptSync({ segments, mediaRef });

  // ---- 划选工具条：只认转录区内的选区，滚动时跟着重新定位 ----
  const wrapRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<TranscriptSelection | null>(null);
  const [editing, setEditing] = useState<{ segment: TranscriptSegment; text: string } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const selectionOpenRef = useRef(false);
  selectionOpenRef.current = !!selection;
  const readSelection = useCallback(() => {
    const wrap = wrapRef.current;
    const native = window.getSelection();
    const text = native?.toString().trim();
    if (!wrap || !native || native.isCollapsed || !text || !native.rangeCount) {
      setSelection(null);
      return;
    }
    const range = native.getRangeAt(0);
    if (!wrap.contains(range.commonAncestorContainer)) {
      setSelection(null);
      return;
    }
    const excerpts = readTranscriptExcerpts(wrap, range, segments ?? []);
    const segment = excerpts[0]?.segment;
    const rect = range.getBoundingClientRect();
    const box = wrap.getBoundingClientRect();
    if (!segment || rect.bottom < box.top || rect.top > box.bottom) {
      setSelection(null);
      return;
    }
    const above = rect.top - box.top - 44;
    setSelection({
      text: excerpts.map(excerpt => excerpt.text).join("\n"),
      segment,
      excerpts,
      left: rect.left - box.left,
      top: above >= 4 ? above : rect.bottom - box.top + 6,
    });
  }, [segments]);

  useEffect(() => {
    const onChange = () => {
      if (window.getSelection()?.isCollapsed) setSelection(null);
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, []);

  const hasSegments = !!segments?.length;
  useEffect(() => {
    const container = transcriptContainerRef.current;
    if (!container || !hasSegments) return;
    const onScroll = () => {
      if (selectionOpenRef.current) readSelection();
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => container.removeEventListener("scroll", onScroll);
  }, [hasSegments, readSelection, transcriptContainerRef]);

  const finishSelection = () => {
    window.getSelection()?.removeAllRanges();
    setSelection(null);
  };

  const { isTranscribing, progress, isOptimizing, streamingSegments } = transcription;
  const dragDepthRef = useRef(0);
  const [isDragOver, setIsDragOver] = useState(false);

  const hasFiles = (event: DragEvent) =>
    !!transcription.importSubtitleFiles && Array.from(event.dataTransfer.types).includes("Files");
  const handleDragEnter = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  };
  const handleDragOver = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };
  const handleDragLeave = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragOver(false);
  };
  const handleDrop = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragOver(false);
    void transcription.importSubtitleFiles?.(event.dataTransfer.files);
  };

  return (
    // pb-4：转录视口与纸面下缘留出间距（同文档 / 网页条目正文），列表在视口边缘渐隐而非贴边硬切
    <div className="flex h-full min-h-0 flex-col pb-4">
      {renderPlayer(setMediaRef)}

      <div className="text-tau-sm text-ink-3 flex h-9 shrink-0 items-center gap-1.5 px-6">
        <span className="text-tau-body text-ink-1 font-semibold">{t("transcript.title")}</span>
        {hasSegments && !isTranscribing && (
          <span>
            ·{" "}
            {t("transcript.segments", {
              count: segments?.length ?? 0,
              number: (segments?.length ?? 0).toLocaleString(locale),
            })}
            {chaptersGenerating
              ? ` · ${t("transcript.chaptersGenerating")}`
              : chapters.length
                ? ` · ${t("transcript.chapters", { count: chapters.length, number: chapters.length.toLocaleString(locale) })}`
                : ""}
          </span>
        )}
        {isTranscribing && (
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Spinner className="size-3" />
            <span className="truncate">{progress}</span>
          </span>
        )}
        <span className="flex-1" />
        {isOptimizing && (
          <button
            type="button"
            onClick={transcription.cancelOptimization}
            className="text-ink-2 hover:text-ink-1 cursor-pointer"
          >
            {t("transcript.cancel")}
          </button>
        )}
      </div>

      <div
        className="relative flex min-h-0 flex-1 flex-col"
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {isOptimizing && streamingSegments.length > 0 ? (
          <FadeScroll className="tau-sheet-scroll min-h-0 flex-1 [--edge-fade-bottom-size:24px] [--edge-fade-top-size:24px]">
            <div className="flex flex-col gap-px px-3 pt-1 pb-6">
              {streamingSegments.map((segment, index) => (
                <div
                  key={index}
                  className="grid grid-cols-[56px_1fr] gap-3 rounded-[8px] px-3 py-1.5"
                >
                  <span className="text-tau-sm text-ink-3 pt-px font-mono tabular-nums">
                    {formatTime(segment.start)}
                  </span>
                  <span className="text-tau-body text-ink-2 leading-relaxed break-words">
                    {segment.text}
                  </span>
                </div>
              ))}
            </div>
          </FadeScroll>
        ) : hasSegments ? (
          <div
            ref={wrapRef}
            className="relative flex min-h-0 flex-1 flex-col"
            onMouseUp={() => requestAnimationFrame(readSelection)}
          >
            <TranscriptPanel
              segments={segments}
              currentSegmentIndex={currentSegmentIndex}
              containerRef={transcriptContainerRef}
              segmentRefsMap={segmentRefsMap}
              onSegmentClick={handleSegmentClick}
              chapters={chapters}
              quotedIndexes={quotedIndexes}
              speakers={speakers}
              edit={
                transcription.editSegment && !isTranscribing
                  ? {
                      label: t("transcript.edit"),
                      onEdit: segment => setEditing({ segment, text: segment.text }),
                    }
                  : undefined
              }
              innerClassName="px-3 pb-6 pt-1"
              className="tau-sheet-scroll [--edge-fade-bottom-size:24px] [--edge-fade-top-size:24px]"
            />
            {selection && (
              <div
                role="toolbar"
                aria-label={t("transcript.selection")}
                className="bg-surface shadow-float rounded-tau-md absolute z-20 flex h-9 items-center gap-0.5 px-1.5"
                style={{
                  left: `clamp(8px, ${selection.left}px, calc(100% - 300px))`,
                  top: selection.top,
                }}
                onMouseDown={event => event.preventDefault()}
              >
                <SelectionButton
                  accent
                  label={t("transcript.quote")}
                  icon={<NotebookPen {...ICON} />}
                  onClick={() => {
                    onQuote(groupTranscriptExcerpts(selection.excerpts));
                    finishSelection();
                  }}
                >
                  {t("transcript.quote")}
                </SelectionButton>
                {onAsk && (
                  <SelectionButton
                    label={t("transcript.ask")}
                    icon={<Sparkles {...ICON} />}
                    onClick={() => {
                      onAsk(selection.text, selection.segment);
                      finishSelection();
                    }}
                  >
                    {t("transcript.ask")}
                  </SelectionButton>
                )}
                {onReassign && (
                  <SelectionButton
                    label={t("transcript.reassign")}
                    icon={<Users {...ICON} />}
                    onClick={() => {
                      onReassign(selection.segment);
                      finishSelection();
                    }}
                  />
                )}
                <span aria-hidden className="bg-line-1 mx-1 h-4 w-px shrink-0" />
                <SelectionButton
                  label={t("transcript.play")}
                  icon={<Play {...ICON} />}
                  onClick={() => {
                    handleSegmentClick(selection.segment);
                    finishSelection();
                  }}
                />
                <SelectionButton
                  label={t("transcript.copy")}
                  icon={<Copy {...ICON} />}
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(selection.text)
                      .then(() => toast.success(mediaNoteT("transcript.copied")));
                    finishSelection();
                  }}
                />
              </div>
            )}
            {currentOutOfView && (
              <button
                type="button"
                onClick={jumpToCurrent}
                className="bg-surface shadow-lift text-tau-sm text-ink-1 absolute right-4 bottom-3 z-10 flex h-[30px] cursor-pointer items-center gap-1.5 rounded-full px-3"
              >
                <LocateFixed className="text-accent-text size-3.5" strokeWidth={1.75} />
                {t("transcript.current")}
              </button>
            )}
          </div>
        ) : transcript ? (
          <FadeScroll className="tau-sheet-scroll min-h-0 flex-1 px-6">
            <p className="text-tau-body text-ink-1 whitespace-pre-wrap">{transcript}</p>
          </FadeScroll>
        ) : isTranscribing ? (
          <div className="text-tau-meta text-ink-3 flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
            <span>{t("transcript.pending")}</span>
            <span className="text-tau-sm">{t(`transcript.pendingHint.${media}`)}</span>
            {onPickSubtitle && (
              <Button
                size="sm"
                variant="secondary"
                icon={Upload}
                className="mt-1"
                onClick={onPickSubtitle}
              >
                {t("transcript.switchToSubtitle")}
              </Button>
            )}
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 pb-10 text-center">
            <Captions className="text-ink-3 size-6" strokeWidth={1.5} />
            <p className="text-tau-meta text-ink-2">
              {t("transcript.empty")}
              <br />
              {t(`transcript.emptyAi.${media}`)}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {transcription.transcribe && (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void transcription.transcribe?.()}
                >
                  {t("transcript.start")}
                </Button>
              )}
              {onPickSubtitle && (
                <Button size="sm" variant="secondary" icon={Upload} onClick={onPickSubtitle}>
                  {t("transcript.importSubtitle")}
                </Button>
              )}
            </div>
            {transcription.importSubtitleFiles && (
              <p className="text-tau-sm text-ink-3">{t("transcript.languageHint")}</p>
            )}
          </div>
        )}

        {isDragOver && (
          <div className="bg-surface border-accent shadow-card rounded-tau-md pointer-events-none absolute inset-x-4 inset-y-2 z-30 flex flex-col items-center justify-center gap-2 border border-dashed px-6 text-center">
            <div className="bg-accent-soft text-accent-text grid size-10 place-items-center rounded-[12px]">
              <Upload className="size-5" strokeWidth={1.75} />
            </div>
            <p className="text-tau-body text-ink-1 font-semibold">
              {hasSegments ? t("transcript.dropReplaceHint") : t("transcript.dropHint")}
            </p>
            <p className="text-tau-sm text-ink-3">{t("transcript.dropFormats")}</p>
          </div>
        )}
      </div>
      <Dialog
        open={editing != null}
        onOpenChange={open => !open && !savingEdit && setEditing(null)}
        title={t("transcript.edit")}
        footer={
          <>
            <Button
              size="sm"
              variant="secondary"
              disabled={savingEdit}
              onClick={() => setEditing(null)}
            >
              {t("speakers.cancel")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={savingEdit || !editing?.text.trim()}
              onClick={async () => {
                if (!editing || savingEdit) return;
                setSavingEdit(true);
                try {
                  if (await transcription.editSegment?.(editing.segment, editing.text))
                    setEditing(null);
                } finally {
                  setSavingEdit(false);
                }
              }}
            >
              {t("speakers.save")}
            </Button>
          </>
        }
      >
        <DialogBody>
          <Textarea
            data-autofocus
            aria-label={t("transcript.edit")}
            rows={5}
            value={editing?.text ?? ""}
            disabled={savingEdit}
            onChange={event =>
              setEditing(current => current && { ...current, text: event.target.value })
            }
          />
        </DialogBody>
      </Dialog>
    </div>
  );
}

function SelectionButton({
  label,
  icon,
  children,
  onClick,
  accent,
}: {
  label: string;
  icon: React.ReactNode;
  children?: React.ReactNode;
  onClick: () => void;
  accent?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={children ? undefined : label}
      onClick={onClick}
      className={cn(
        "rounded-tau-sm text-tau-sm ease-tau-out flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap transition-[background,color] duration-[160ms]",
        children ? "px-2" : "w-7 justify-center",
        accent
          ? "text-accent-text hover:bg-accent-soft"
          : "text-ink-2 hover:bg-hover hover:text-ink-1"
      )}
    >
      {icon}
      {children}
    </button>
  );
}
