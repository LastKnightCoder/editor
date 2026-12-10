import { useReadingI18n } from "../reading.i18n";
import { Fragment } from "react";
import { NotebookPen, Pencil } from "lucide-react";
import { cn } from "@tau/ui";
import { FadeScroll } from "@tau/ui";
import { formatTime } from "./useTranscriptSync";

interface TranscriptSegment {
  text: string;
  start: number;
  end: number;
  speakerId?: string;
}

/** 章节段头：起点毫秒 + 标题 */
export interface TranscriptChapter {
  start: number;
  title: string;
}

interface TranscriptPanelProps {
  segments: TranscriptSegment[] | null | undefined;
  currentSegmentIndex: number | null;
  containerRef: React.RefObject<HTMLDivElement | null>;
  segmentRefsMap: React.MutableRefObject<Map<number, HTMLDivElement | null>>;
  onSegmentClick: (segment: TranscriptSegment) => void;
  /** 按章节分组，章节名作吸顶段头 */
  chapters?: TranscriptChapter[];
  /** 已摘到笔记的句子：留浅色底 */
  quotedIndexes?: ReadonlySet<number>;
  /** 引用跳转定位到的句子：左侧陶土橙竖线 + 暖底高亮 */
  citedIndex?: number | null;
  /** 列表内层的宽度 / 留白（缺省为阅读区居中 760 列） */
  innerClassName?: string;
  /** 滚动视口的附加类（如纸面内视口内缩：tau-sheet-scroll、渐隐尺寸） */
  className?: string;
  /** 区分了说话人时：换人处出名字行，点名字改名 */
  speakers?: {
    nameOf: (speakerId: string) => string;
    onRename: (speakerId: string) => void;
  };
  edit?: { label: string; onEdit: (segment: TranscriptSegment) => void };
}

interface ChapterGroup {
  chapter: TranscriptChapter | null;
  chapterIndex: number;
  items: Array<{ segment: TranscriptSegment; index: number }>;
}

/** 每句所属章节下标（章节按 start 升序） */
const chapterIndexes = (segments: TranscriptSegment[], chapters: TranscriptChapter[]) => {
  let chapter = -1;
  return segments.map(segment => {
    while (chapter + 1 < chapters.length && chapters[chapter + 1].start <= segment.start) chapter++;
    return Math.max(chapter, 0);
  });
};

const groupSegmentsByChapter = (
  segments: TranscriptSegment[],
  chapters?: TranscriptChapter[]
): { groups: ChapterGroup[]; owners: number[] | null } => {
  if (!chapters?.length) {
    return {
      owners: null,
      groups: [
        {
          chapter: null,
          chapterIndex: -1,
          items: segments.map((segment, index) => ({ segment, index })),
        },
      ],
    };
  }
  const owners = chapterIndexes(segments, chapters);
  const groups: ChapterGroup[] = [];
  for (let index = 0; index < segments.length; index++) {
    const chapterIndex = owners[index];
    const last = groups[groups.length - 1];
    if (!last || last.chapterIndex !== chapterIndex) {
      groups.push({
        chapter: chapters[chapterIndex],
        chapterIndex,
        items: [{ segment: segments[index], index }],
      });
    } else {
      last.items.push({ segment: segments[index], index });
    }
  }
  return { groups, owners };
};

const TranscriptPanel: React.FC<TranscriptPanelProps> = ({
  segments,
  currentSegmentIndex,
  containerRef,
  segmentRefsMap,
  onSegmentClick,
  chapters,
  quotedIndexes,
  citedIndex,
  innerClassName = "mx-auto max-w-[760px] px-6 pb-10 pt-2",
  className,
  speakers,
  edit,
}) => {
  const { t } = useReadingI18n();
  if (!segments || segments.length === 0) {
    return (
      <div className="text-tau-meta text-ink-3 flex items-center justify-center py-10">
        {t("transcript.empty")}
      </div>
    );
  }

  const { groups, owners } = groupSegmentsByChapter(segments, chapters);
  const hasChapters = owners !== null;
  const activeChapterIndex =
    owners && currentSegmentIndex != null ? (owners[currentSegmentIndex] ?? -1) : -1;

  const renderSegment = (segment: TranscriptSegment, index: number, forceSpeaker: boolean) => {
    const current = currentSegmentIndex === index;
    const quoted = quotedIndexes?.has(index);
    const speakerId = segment.speakerId;
    const speakerChanged =
      !!speakers && !!speakerId && (forceSpeaker || speakerId !== segments[index - 1]?.speakerId);

    return (
      <Fragment key={index}>
        {speakerChanged && speakerId && (
          <button
            type="button"
            onClick={() => speakers.onRename(speakerId)}
            className="text-tau-sm text-ink-2 hover:text-ink-1 flex cursor-pointer items-center gap-1.5 self-start pt-2.5 pr-3 pb-0.5 pl-[80px] font-medium"
          >
            <span aria-hidden className="bg-accent-text size-1.5 rounded-full" />
            {speakers.nameOf(speakerId)}
          </button>
        )}
        <div
          ref={el => {
            if (el) segmentRefsMap.current.set(index, el);
            else segmentRefsMap.current.delete(index);
          }}
          data-segment-index={index}
          className={cn(
            "group grid cursor-pointer gap-3 rounded-[8px] px-3 py-1.5 transition-colors",
            edit ? "grid-cols-[56px_1fr_24px]" : "grid-cols-[56px_1fr]",
            citedIndex === index
              ? "border-accent bg-accent-soft border-l-2"
              : current
                ? "bg-selected"
                : "hover:bg-hover"
          )}
          onClick={() => {
            // 划选文字的 mouseup 也会触发 click：有选区时不跳播
            if (window.getSelection()?.toString()) return;
            onSegmentClick(segment);
          }}
        >
          <span
            className={cn(
              "text-tau-sm pt-px font-mono tabular-nums",
              current ? "text-accent-text" : "text-ink-3"
            )}
          >
            {formatTime(segment.start)}
          </span>
          <span
            className={cn(
              "text-tau-body break-words leading-relaxed",
              current ? "text-ink-1" : "text-ink-2"
            )}
          >
            <span data-transcript-text className={cn(quoted && "bg-accent-soft rounded-[3px]")}>
              {segment.text}
            </span>
            {quoted && (
              <span
                title={t("transcript.quoted")}
                className="text-accent-text ml-1 inline-block align-[-1px]"
              >
                <NotebookPen className="size-3" strokeWidth={1.75} />
              </span>
            )}
          </span>
          {edit && (
            <button
              type="button"
              aria-label={edit.label}
              title={edit.label}
              className="text-ink-3 hover:bg-hover hover:text-ink-1 rounded-tau-sm invisible grid size-6 place-items-center group-hover:visible focus:visible"
              onClick={event => {
                event.stopPropagation();
                edit.onEdit(segment);
              }}
            >
              <Pencil className="size-3.5" strokeWidth={1.75} />
            </button>
          )}
        </div>
      </Fragment>
    );
  };

  return (
    // 有吸顶章节头时关闭顶部 edge fade，避免渐隐带把吸顶标题一起淡掉
    <FadeScroll
      scrollRef={containerRef}
      topFade={!hasChapters}
      className={cn("min-h-0 flex-1", className)}
    >
      <div className={cn("flex flex-col gap-px", innerClassName)}>
        {hasChapters
          ? groups.map((group, groupIndex) => {
              const isActiveChapter = group.chapterIndex === activeChapterIndex;
              return (
                // 每章独立成 section：新章推入时旧吸顶头自然顶出，不叠在渐透底缘后面
                <section
                  key={group.chapterIndex}
                  className={cn("flex flex-col gap-px", groupIndex > 0 && "mt-5")}
                >
                  {group.chapter && (
                    <div className="sticky top-0 z-[1] bg-[linear-gradient(180deg,var(--tau-bg-surface)_calc(100%_-_10px),transparent)] pt-1 pb-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          if (window.getSelection()?.toString()) return;
                          onSegmentClick(group.items[0].segment);
                        }}
                        className="group/chapter hover:bg-hover ease-tau-out grid w-full cursor-pointer grid-cols-[56px_1fr] items-baseline gap-3 rounded-[8px] px-3 py-1 text-left transition-[background-color,color] duration-[160ms]"
                      >
                        <span
                          className={cn(
                            "text-tau-sm font-mono tabular-nums",
                            isActiveChapter
                              ? "text-accent-text font-semibold"
                              : "text-ink-3 font-normal"
                          )}
                        >
                          {formatTime(group.chapter.start)}
                        </span>
                        <span className="text-tau-title text-ink-1 group-hover/chapter:text-accent-text min-w-0 truncate font-semibold tracking-[-0.01em] transition-colors">
                          {group.chapter.title}
                        </span>
                      </button>
                    </div>
                  )}
                  {group.items.map(({ segment, index }, itemPos) =>
                    renderSegment(segment, index, itemPos === 0)
                  )}
                </section>
              );
            })
          : groups[0].items.map(({ segment, index }) => renderSegment(segment, index, false))}
      </div>
    </FadeScroll>
  );
};

export default TranscriptPanel;
