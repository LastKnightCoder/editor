/**
 * 音频笔记：左栏上方是波形条（章节处断开、下沿钉着笔记时间点），下方是跟着播放滚动的转录；右栏是笔记。
 * 点波形或转录跳转，摘句生成带说话人的引用块，时间戳与书签落进笔记并在波形上出标记。
 * 示意把 1 秒压成 30 秒播放。结构按 features/projects 的 AudioNoteView 与 components/MediaNote 的 WaveformStrip、TranscriptColumn 重建。
 */
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  Bookmark,
  Check,
  Clock3,
  Copy,
  FastForward,
  NotebookPen,
  Pause,
  Play,
  Quote,
  RotateCcw,
  RotateCw,
} from "lucide-react";
import { cn } from "@tau/ui";
import { AppWindow } from "../AppWindow.tsx";

const DURATION = 2880;
/** 示意里一秒走 30 秒录音 */
const DEMO_SPEED = 30;
const TICK_MS = 100;
const SKIP_SECONDS = 15;
const RATES = [1, 1.25, 1.5, 2, 0.75];
const BAR_COUNT = 132;

interface Chapter {
  start: number;
  title: string;
}

const CHAPTERS: Chapter[] = [
  { start: 0, title: "从短时记忆说起" },
  { start: 600, title: "语音环路" },
  { start: 1380, title: "视空间画板" },
  { start: 2100, title: "中央执行系统" },
];

const SPEAKERS: Record<string, string> = { S1: "周老师", S2: "说话人 2" };

interface Segment {
  id: number;
  start: number;
  speaker: keyof typeof SPEAKERS;
  text: string;
}

const SEGMENTS: Segment[] = [
  {
    id: 1,
    start: 8,
    speaker: "S1",
    text: "上节课讲到短时记忆只能装七个左右的组块，今天换个角度看它。",
  },
  {
    id: 2,
    start: 160,
    speaker: "S1",
    text: "Baddeley 认为它不只是仓库，而是一边存一边加工的工作台。",
  },
  { id: 3, start: 372, speaker: "S1", text: "所以我们叫它工作记忆，心算、读长句子都离不开它。" },
  { id: 4, start: 605, speaker: "S1", text: "先看语音环路，它负责把听到的、默念的声音暂时留住。" },
  { id: 5, start: 870, speaker: "S1", text: "语音环路只能撑两秒左右，靠在心里默念才能续上。" },
  { id: 6, start: 1068, speaker: "S2", text: "那为什么电话号码要三四位一组地记？" },
  { id: 7, start: 1100, speaker: "S1", text: "分组以后每一组念得更快，两秒里就能塞下更多。" },
  { id: 8, start: 1385, speaker: "S1", text: "视空间画板管形状和位置，比如在脑子里转一个立方体。" },
  { id: 9, start: 1655, speaker: "S1", text: "边开车边听导航不太打架，因为两套系统各管各的。" },
  { id: 10, start: 1865, speaker: "S2", text: "那边开车边打电话为什么还是危险？" },
  { id: 11, start: 1900, speaker: "S1", text: "打电话要占用中央执行系统，注意力被分走了。" },
  { id: 12, start: 2105, speaker: "S1", text: "中央执行系统本身不存东西，它负责分配注意力。" },
  { id: 13, start: 2420, speaker: "S1", text: "它还要抑制干扰、在任务之间切换，所以最容易累。" },
  { id: 14, start: 2710, speaker: "S1", text: "下节课讲情景缓冲器，它把几套系统的信息绑在一起。" },
];

/** 1.5 秒以上的停顿：章节交界处的换片与提问前的沉默 */
const SILENCES: [number, number][] = [
  [588, 604],
  [1050, 1066],
  [1366, 1384],
  [2088, 2104],
];

type NoteKind = "timestamp" | "quote" | "bookmark";

interface NoteItem {
  id: number;
  /** 所在笔记标签：0 课堂笔记、1 疑问 */
  tab: number;
  kind: NoteKind;
  seconds: number;
  text: string;
  speaker?: string;
}

const INITIAL_NOTES: NoteItem[] = [
  { id: 1, tab: 0, kind: "timestamp", seconds: 372, text: "工作记忆 = 存储 + 加工，不只是仓库" },
  {
    id: 2,
    tab: 0,
    kind: "quote",
    seconds: 870,
    text: "语音环路只能撑两秒左右，靠在心里默念才能续上。",
    speaker: "周老师",
  },
  { id: 3, tab: 0, kind: "bookmark", seconds: 1655, text: "" },
  {
    id: 4,
    tab: 1,
    kind: "timestamp",
    seconds: 2105,
    text: "中央执行系统和注意力是一回事吗？课后问 AI",
  },
];

const NOTE_TABS = ["课堂笔记", "疑问"];
const NOTE_TITLES = ["第 6 讲 课堂笔记", "没听懂的地方"];

const KIND_LABEL: Record<NoteKind, string> = {
  timestamp: "时间戳",
  quote: "摘录",
  bookmark: "书签",
};

const clock = (seconds: number) => {
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
};

const ratio = (seconds: number) => `${(seconds / DURATION) * 100}%`;

/** 讲课录音的起伏：句子处高、句间低，提问的同学离麦远声音小，换章处近乎无声 */
function buildPeaks() {
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  return Array.from({ length: BAR_COUNT }, (_, index) => {
    const at = ((index + 0.5) / BAR_COUNT) * DURATION;
    if (SILENCES.some(([from, to]) => at >= from - 8 && at <= to + 4))
      return 0.06 + random() * 0.05;
    const speaker = [...SEGMENTS].reverse().find(segment => segment.start <= at)?.speaker;
    const phrase = 0.55 + 0.3 * Math.sin(index * 0.9) * Math.sin(index * 0.23);
    const level = phrase * (0.55 + random() * 0.5) * (speaker === "S2" ? 0.55 : 1);
    return Math.min(1, Math.max(0.12, level));
  });
}

function currentSegmentAt(seconds: number) {
  return [...SEGMENTS].reverse().find(segment => segment.start <= seconds) ?? SEGMENTS[0];
}
export default function AudioNotesDemo() {
  const [current, setCurrent] = useState(892);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [skipSilence, setSkipSilence] = useState(false);
  const [notes, setNotes] = useState<NoteItem[]>(INITIAL_NOTES);
  const [quoted, setQuoted] = useState<number[]>([5]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [flashId, setFlashId] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState(0);

  const peaks = useMemo(buildPeaks, []);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<number, HTMLDivElement>());
  const notesRef = useRef<HTMLDivElement>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const nextId = useRef(100);

  const activeSegment = currentSegmentAt(current);
  const activeChapter = CHAPTERS.filter(chapter => chapter.start <= current).at(-1) ?? CHAPTERS[0];

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      setCurrent(value => {
        const next = Math.min(DURATION, value + (DEMO_SPEED * rate * TICK_MS) / 1000);
        const silence = skipSilence && SILENCES.find(([from, to]) => next >= from && next < to);
        return silence ? silence[1] : next;
      });
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [playing, rate, skipSilence]);

  useEffect(() => {
    if (current >= DURATION) setPlaying(false);
  }, [current]);

  useEffect(() => {
    setSelectedId(id => (id === activeSegment.id ? id : null));
    const container = transcriptRef.current;
    const row = rowRefs.current.get(activeSegment.id);
    if (!container || !row) return;
    container.scrollTo({ top: row.offsetTop - container.clientHeight / 3, behavior: "smooth" });
  }, [activeSegment.id]);

  useEffect(() => {
    const container = notesRef.current;
    if (container) container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
  }, [notes.length]);

  useEffect(() => () => clearTimeout(flashTimer.current), []);

  const seek = (seconds: number) => setCurrent(Math.max(0, Math.min(DURATION, seconds)));

  const addNote = (note: Omit<NoteItem, "id" | "tab">) => {
    const id = nextId.current++;
    setNotes(list => [...list, { ...note, id, tab: activeTab }]);
    flash(id);
  };

  const flash = (id: number) => {
    setFlashId(id);
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlashId(null), 1400);
  };

  const quoteSegment = (segment: Segment) => {
    setQuoted(list => (list.includes(segment.id) ? list : [...list, segment.id]));
    addNote({
      kind: "quote",
      seconds: segment.start,
      text: segment.text,
      speaker: SPEAKERS[segment.speaker],
    });
  };

  const playFrom = (segment: Segment) => {
    seek(segment.start);
    setPlaying(true);
    setSelectedId(id => (id === segment.id ? null : segment.id));
  };

  const jumpToNote = (note: NoteItem) => {
    seek(note.seconds);
    flash(note.id);
  };

  const pointerRatio = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  };

  const played = current / DURATION;
  const tabNotes = notes.filter(note => note.tab === activeTab);
  return (
    <AppWindow active="projects" crumb="认知心理学 / 第 6 讲 工作记忆" height={460}>
      <div className="grid h-full grid-cols-[1.12fr_1fr] max-sm:grid-cols-1">
        {/* 左栏：波形条与转录 */}
        <div className="border-line-2 flex min-h-0 flex-col border-r">
          <div className="shrink-0 px-3 pt-3">
            <div className="bg-surface shadow-card rounded-tau-md px-3.5 pt-2.5 pb-1">
              <div className="text-tau-sm text-ink-1 h-[18px] truncate font-medium">
                {activeChapter.title}
              </div>
              <div
                role="slider"
                aria-label="播放进度"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(played * 100)}
                className="relative h-12 cursor-pointer touch-none"
                onPointerDown={event => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  seek(pointerRatio(event) * DURATION);
                }}
                onPointerMove={event => {
                  const next = pointerRatio(event);
                  setHover(next);
                  if (event.buttons === 1) seek(next * DURATION);
                }}
                onPointerLeave={() => setHover(null)}
              >
                {[false, true].map(isPlayed => (
                  <div
                    key={String(isPlayed)}
                    aria-hidden
                    className="pointer-events-none absolute inset-0 flex items-center gap-[1.5px]"
                    style={
                      isPlayed ? { clipPath: `inset(0 ${(1 - played) * 100}% 0 0)` } : undefined
                    }
                  >
                    {peaks.map((peak, index) => (
                      <i
                        key={index}
                        className={cn(
                          "min-w-px flex-1 rounded-full",
                          isPlayed ? "bg-accent" : "bg-track"
                        )}
                        style={{ height: `${peak * 100}%` }}
                      />
                    ))}
                  </div>
                ))}
                {CHAPTERS.slice(1).map(chapter => (
                  <span
                    key={chapter.start}
                    aria-hidden
                    className="bg-surface pointer-events-none absolute -inset-y-0.5 w-0.5 -translate-x-1/2"
                    style={{ left: ratio(chapter.start) }}
                  />
                ))}
                {hover !== null && (
                  <>
                    <span
                      aria-hidden
                      className="bg-ink-2/50 pointer-events-none absolute inset-y-0 w-px"
                      style={{ left: `${hover * 100}%` }}
                    />
                    <span
                      className="bg-ink-1 text-ink-inverse font-tau-mono pointer-events-none absolute -top-6 -translate-x-1/2 rounded-[5px] px-1.5 py-0.5 text-[10.5px] tabular-nums"
                      style={{ left: `${hover * 100}%` }}
                    >
                      {clock(hover * DURATION)}
                    </span>
                  </>
                )}
              </div>
              <div className="relative h-4">
                {tabNotes.map(note => (
                  <button
                    key={note.id}
                    type="button"
                    title={`${KIND_LABEL[note.kind]} ${clock(note.seconds)}${note.text ? ` · ${note.text}` : ""}`}
                    aria-label={clock(note.seconds)}
                    onClick={() => jumpToNote(note)}
                    className={cn(
                      "group absolute top-0.5 grid h-3 w-3.5 -translate-x-1/2 cursor-pointer place-items-center transition-transform duration-300",
                      flashId === note.id && "scale-[1.6]"
                    )}
                    style={{ left: ratio(note.seconds) }}
                  >
                    <MarkerGlyph kind={note.kind} />
                  </button>
                ))}
              </div>
              <div className="flex h-10 items-center gap-0.5">
                <ControlButton label="后退 15 秒" onClick={() => seek(current - SKIP_SECONDS)}>
                  <RotateCcw className="size-4" strokeWidth={1.75} />
                </ControlButton>
                <button
                  type="button"
                  aria-label={playing ? "暂停" : "播放"}
                  onClick={() => {
                    if (current >= DURATION) seek(0);
                    setPlaying(value => !value);
                  }}
                  className="bg-accent text-ink-inverse mx-1 grid size-8 shrink-0 cursor-pointer place-items-center rounded-full"
                >
                  {playing ? (
                    <Pause className="size-4" strokeWidth={2} />
                  ) : (
                    <Play className="size-4 translate-x-[1px]" strokeWidth={2} />
                  )}
                </button>
                <ControlButton label="前进 15 秒" onClick={() => seek(current + SKIP_SECONDS)}>
                  <RotateCw className="size-4" strokeWidth={1.75} />
                </ControlButton>
                <span className="text-tau-sm text-ink-2 font-tau-mono ml-2 whitespace-nowrap tabular-nums">
                  {clock(current)} <span className="text-ink-3">/ {clock(DURATION)}</span>
                </span>
                <span className="flex-1" />
                <button
                  type="button"
                  title="播放时跳过 1.5 秒以上的停顿"
                  aria-pressed={skipSilence}
                  onClick={() => setSkipSilence(value => !value)}
                  className={cn(
                    "text-tau-sm rounded-tau-sm flex h-[26px] cursor-pointer items-center gap-1 px-2 whitespace-nowrap transition-colors max-sm:hidden",
                    skipSilence
                      ? "bg-accent-soft text-accent-text"
                      : "text-ink-2 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  <FastForward className="size-3.5" strokeWidth={1.75} />
                  跳过静音
                </button>
                <button
                  type="button"
                  title="倍速"
                  aria-label="倍速"
                  onClick={() => setRate(value => RATES[(RATES.indexOf(value) + 1) % RATES.length])}
                  className="text-tau-sm text-ink-2 hover:bg-hover rounded-tau-sm font-tau-mono h-[26px] min-w-[42px] cursor-pointer px-1.5 tabular-nums"
                >
                  {rate}×
                </button>
              </div>
            </div>
          </div>

          <div className="text-tau-sm text-ink-3 flex h-9 shrink-0 items-center gap-1.5 px-5">
            <span className="text-tau-body text-ink-1 font-semibold">转录</span>
            <span>
              · {SEGMENTS.length} 段 · {CHAPTERS.length} 章
            </span>
          </div>
          <div
            ref={transcriptRef}
            className="scrollbar-hide relative min-h-0 flex-1 overflow-y-auto px-2 pb-10"
          >
            <div className="flex flex-col gap-px">
              {SEGMENTS.map((segment, index) => {
                const previous = SEGMENTS[index - 1];
                const chapter = CHAPTERS.find(
                  item => item.start <= segment.start && (!previous || item.start > previous.start)
                );
                const speakerChanged = !!chapter || previous?.speaker !== segment.speaker;
                const isCurrent = activeSegment.id === segment.id;
                const isQuoted = quoted.includes(segment.id);
                return (
                  <Fragment key={segment.id}>
                    {chapter && (
                      <div className="bg-surface text-tau-sm text-ink-1 sticky top-0 z-[1] flex items-baseline gap-2 px-2.5 pt-3 pb-1.5 font-semibold">
                        <span className="text-ink-3 font-tau-mono font-normal tabular-nums">
                          {clock(chapter.start)}
                        </span>
                        <span className="min-w-0 truncate">{chapter.title}</span>
                      </div>
                    )}
                    {speakerChanged && (
                      <div className="text-tau-sm text-ink-2 flex items-center gap-1.5 pt-2 pb-0.5 pl-[64px] font-medium">
                        <span aria-hidden className="bg-accent-text size-1.5 rounded-full" />
                        {SPEAKERS[segment.speaker]}
                      </div>
                    )}
                    <div
                      ref={element => {
                        if (element) rowRefs.current.set(segment.id, element);
                        else rowRefs.current.delete(segment.id);
                      }}
                      onClick={() => playFrom(segment)}
                      className={cn(
                        "relative grid cursor-pointer grid-cols-[44px_1fr] gap-2.5 rounded-[8px] px-2.5 py-1.5 transition-colors",
                        isCurrent ? "bg-selected" : "hover:bg-hover"
                      )}
                    >
                      <span
                        className={cn(
                          "text-tau-sm font-tau-mono pt-px tabular-nums",
                          isCurrent ? "text-accent-text" : "text-ink-3"
                        )}
                      >
                        {clock(segment.start)}
                      </span>
                      <span
                        className={cn(
                          "text-tau-body leading-relaxed break-words",
                          isCurrent ? "text-ink-1" : "text-ink-2"
                        )}
                      >
                        <span className={cn(isQuoted && "bg-accent-soft rounded-[3px]")}>
                          {segment.text}
                        </span>
                        {isQuoted && (
                          <NotebookPen
                            aria-label="已摘到笔记"
                            className="text-accent-text ml-1 inline-block size-3 align-[-1px]"
                            strokeWidth={1.75}
                          />
                        )}
                      </span>
                      {selectedId === segment.id && (
                        <div
                          role="toolbar"
                          aria-label="转录选区"
                          onClick={event => event.stopPropagation()}
                          className="bg-surface shadow-float rounded-tau-md animate-doc-in absolute right-2 -bottom-8 z-20 flex h-8 items-center gap-0.5 px-1"
                        >
                          <ToolbarButton
                            accent
                            label="摘到笔记"
                            onClick={() => {
                              quoteSegment(segment);
                              setSelectedId(null);
                            }}
                          >
                            <NotebookPen className="size-3.5" strokeWidth={1.75} />
                            摘到笔记
                          </ToolbarButton>
                          <span aria-hidden className="bg-line-1 mx-0.5 h-4 w-px" />
                          <ToolbarButton
                            label={copiedId === segment.id ? "已复制" : "复制"}
                            onClick={() => setCopiedId(segment.id)}
                          >
                            {copiedId === segment.id ? (
                              <Check className="size-3.5" strokeWidth={1.75} />
                            ) : (
                              <Copy className="size-3.5" strokeWidth={1.75} />
                            )}
                          </ToolbarButton>
                        </div>
                      )}
                    </div>
                  </Fragment>
                );
              })}
            </div>
          </div>
        </div>
        {/* 右栏：笔记 */}
        <div className="flex min-h-0 flex-col max-sm:hidden">
          <div className="flex h-[46px] shrink-0 items-center gap-0.5 pr-2 pl-3">
            <div className="flex min-w-0 flex-1 items-center gap-0.5">
              {NOTE_TABS.map((tab, index) => (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={activeTab === index}
                  onClick={() => setActiveTab(index)}
                  className={cn(
                    "text-tau-sm h-[26px] shrink-0 cursor-pointer rounded-full px-2.5 transition-colors",
                    activeTab === index
                      ? "bg-selected text-ink-1 font-medium"
                      : "text-ink-2 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  {tab}
                </button>
              ))}
            </div>
            <NoteTool
              label="时间戳"
              hint="插入当前时间戳（⌘⇧T）"
              onClick={() => addNote({ kind: "timestamp", seconds: current, text: "" })}
            >
              <Clock3 className="size-3.5" strokeWidth={1.75} />
            </NoteTool>
            <NoteTool
              label="书签"
              hint="在当前时间打书签（⌘⇧B）"
              onClick={() => addNote({ kind: "bookmark", seconds: current, text: "" })}
            >
              <Bookmark className="size-3.5" strokeWidth={1.75} />
            </NoteTool>
            <NoteTool
              label="摘当前句"
              hint="把正在播放的这一句摘进笔记（⌘⇧U）"
              onClick={() => quoteSegment(activeSegment)}
            >
              <Quote className="size-3.5" strokeWidth={1.75} />
            </NoteTool>
          </div>

          <div
            ref={notesRef}
            className="scrollbar-hide min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-6"
          >
            <h3 className="text-ink-1 mb-3 text-[17px] font-semibold">{NOTE_TITLES[activeTab]}</h3>
            <div className="space-y-2.5 text-[12.5px] leading-relaxed">
              {tabNotes.map(note => (
                <NoteBlock
                  key={note.id}
                  note={note}
                  flashing={flashId === note.id}
                  onJump={() => jumpToNote(note)}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    </AppWindow>
  );
}

function ControlButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm grid size-[30px] cursor-pointer place-items-center transition-colors"
    >
      {children}
    </button>
  );
}

function ToolbarButton({
  label,
  accent,
  onClick,
  children,
}: {
  label: string;
  accent?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      onClick={onClick}
      className={cn(
        "rounded-tau-sm text-tau-sm flex h-6 shrink-0 cursor-pointer items-center gap-1.5 px-2 whitespace-nowrap transition-colors",
        accent
          ? "text-accent-text hover:bg-accent-soft"
          : "text-ink-2 hover:bg-hover hover:text-ink-1"
      )}
    >
      {children}
    </button>
  );
}

function NoteTool({
  label,
  hint,
  onClick,
  children,
}: {
  label: string;
  hint: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={hint}
      onClick={onClick}
      className="text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm inline-flex h-[28px] shrink-0 cursor-pointer items-center gap-1 px-1.5 text-[11.5px] whitespace-nowrap transition-colors"
    >
      {children}
      {label}
    </button>
  );
}

function NoteBlock({
  note,
  flashing,
  onJump,
}: {
  note: NoteItem;
  flashing: boolean;
  onJump: () => void;
}) {
  const chip = (
    <button
      type="button"
      title={`跳到 ${clock(note.seconds)}`}
      onClick={onJump}
      className={cn(
        "bg-accent-soft text-accent-text font-tau-mono mr-1.5 inline-flex cursor-pointer items-center gap-1 rounded-[5px] px-1.5 py-px align-[1px] text-[11px] font-medium tabular-nums transition-shadow hover:opacity-80",
        flashing && "ring-accent ring-1"
      )}
    >
      {note.kind === "bookmark" && <Bookmark className="size-3" strokeWidth={2} />}
      {clock(note.seconds)}
    </button>
  );

  if (note.kind === "quote")
    return (
      <blockquote className="border-accent animate-doc-in border-l-2 py-0.5 pl-3">
        {chip}
        <span className="text-ink-1">{note.text}</span>
        {note.speaker && <span className="text-ink-3"> —— {note.speaker}</span>}
      </blockquote>
    );

  return (
    <p className="animate-doc-in">
      {chip}
      {note.text ? (
        <span className="text-ink-1">{note.text}</span>
      ) : note.kind === "timestamp" ? (
        <span className="text-ink-3">
          <span
            aria-hidden
            className="bg-accent mr-0.5 inline-block h-[13px] w-px animate-pulse align-[-2px]"
          />
          边听边记…
        </span>
      ) : null}
    </p>
  );
}

/** 刻度形状：时间戳空心圆、摘录实心圆、书签三角 */
function MarkerGlyph({ kind }: { kind: NoteKind }) {
  if (kind === "bookmark")
    return (
      <span
        aria-hidden
        className="group-hover:border-b-accent border-x-[4.5px] border-b-[8px] border-x-transparent border-b-[var(--tau-accent-text)]"
      />
    );
  return (
    <span
      aria-hidden
      className={cn(
        "size-[7px] rounded-full shadow-[inset_0_0_0_1.5px_var(--tau-accent-text)]",
        kind === "quote"
          ? "bg-accent-text group-hover:bg-accent"
          : "bg-surface group-hover:bg-accent-soft"
      )}
    />
  );
}
