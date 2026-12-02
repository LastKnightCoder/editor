/**
 * 在其他文档里看视频引用：文章正文里的时间戳带着来源视频，悬停看来源卡，点击或 ↵ 在右栏打开视频；
 * 「本文中的这段视频」列出本文对同一视频的全部引用。
 * 时间戳与悬停卡按 editor-extensions/video-ref 的 VideoTimestamp、VideoRefCard 重建，
 * 右栏按 features/video-note-share 的 VideoDock 与 VideoUnavailable 重建。
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowUpRight,
  HardDriveDownload,
  LoaderCircle,
  PanelRight,
  Pause,
  Play,
  X,
} from "lucide-react";
import { Button, IconButton, cn } from "@tau/ui";
import { AppWindow } from "../AppWindow.tsx";

type VideoId = "chunk" | "modes";
type CacheState = "none" | "downloading" | "ready";

interface Video {
  title: string;
  kind: string;
  duration: number;
  /** 文档里引用了多个视频时，时间戳前小圆点的颜色 */
  dot: string;
}

interface VideoRef {
  id: string;
  video: VideoId;
  time: number;
  /** 那一刻的画面：幻灯片标题，或思维模式示意 */
  scene: string;
  caption: string;
}

type Piece = string | { ref: string };

interface Paragraph {
  id: string;
  heading?: string;
  pieces: Piece[];
}

const VIDEOS: Record<VideoId, Video> = {
  chunk: {
    title: "学会如何学习 · 第 2 讲",
    kind: "Bilibili",
    duration: 1260,
    dot: "var(--tau-accent-text)",
  },
  modes: {
    title: "专注模式与发散模式",
    kind: "本地文件",
    duration: 900,
    dot: "var(--tau-tag-2)",
  },
};

/** 按在正文里出现的顺序排列 */
const REFS: VideoRef[] = [
  {
    id: "r1",
    video: "modes",
    time: 135,
    scene: "focus",
    caption: "专注模式像手电筒的光束，照亮熟悉的路径",
  },
  {
    id: "r2",
    video: "modes",
    time: 252,
    scene: "diffuse",
    caption: "发散模式放松控制，在更广的区域建立连接",
  },
  {
    id: "r3",
    video: "chunk",
    time: 772,
    scene: "什么是组块",
    caption: "组块是用意义把零散的信息绑在一起",
  },
  {
    id: "r4",
    video: "chunk",
    time: 930,
    scene: "组块的三步",
    caption: "先专注，再理解，最后放进不同情境里练习",
  },
  {
    id: "r5",
    video: "modes",
    time: 450,
    scene: "diffuse",
    caption: "卡住的时候先离开一会儿，交给发散模式",
  },
  {
    id: "r6",
    video: "chunk",
    time: 1085,
    scene: "回忆胜过重读",
    caption: "合上书回忆一遍，比重读有效得多",
  },
];

const REF_BY_ID = new Map(REFS.map(item => [item.id, item]));

const PARAGRAPHS: Paragraph[] = [
  {
    id: "p1",
    heading: "两种思维模式",
    pieces: [
      "学习新东西时，两种思维模式要交替使用。专注模式像手电筒的光束",
      { ref: "r1" },
      "，适合沿着熟悉的路径深入；发散模式则在放松时把远处的想法连起来",
      { ref: "r2" },
      "。",
    ],
  },
  {
    id: "p2",
    heading: "组块",
    pieces: [
      "把零散的知识压成组块，才能腾出工作记忆去想新的问题",
      { ref: "r3" },
      "。组块分三步：专注、理解、在不同情境里练习",
      { ref: "r4" },
      "，少了哪一步都只是记住了形状。",
    ],
  },
  {
    id: "p3",
    pieces: [
      "做题卡住时，先离开一会儿去散步",
      { ref: "r5" },
      "。这和《深度工作》里的停工仪式是一回事：放下不等于放弃。",
    ],
  },
  {
    id: "p4",
    heading: "复习",
    pieces: [
      "复习时别急着重读，合上书试着把要点讲一遍",
      { ref: "r6" },
      "。讲不出来的地方，就是下一轮要回头看的地方。",
    ],
  },
];

const CARD_WIDTH = 264;
const OPEN_DELAY = 300;
const CLOSE_GRACE = 160;
/** 压缩时间：每 100ms 推进 1 秒视频 */
const TICK = 100;

function formatTime(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function paragraphText(paragraph: Paragraph) {
  return paragraph.pieces.filter(piece => typeof piece === "string").join("");
}

const CONTEXT_OF = new Map(
  PARAGRAPHS.flatMap(paragraph =>
    paragraph.pieces.flatMap(piece =>
      typeof piece === "string" ? [] : [[piece.ref, paragraphText(paragraph).slice(0, 40)] as const]
    )
  )
);

/** 思维模式示意：专注时点聚成一束，发散时散开并连线 */
function ModesScene({ diffuse }: { diffuse: boolean }) {
  const dots = Array.from({ length: 12 }, (_, index) => {
    const col = index % 4;
    const row = Math.floor(index / 4);
    return diffuse
      ? { x: 34 + col * 30 + (row % 2) * 12, y: 18 + row * 22 + ((col * 7) % 5) }
      : { x: 92 + col * 7, y: 32 + row * 7 };
  });
  return (
    <svg viewBox="0 0 160 90" className="absolute inset-0 size-full" aria-hidden>
      {!diffuse && (
        <polygon
          points="8,40 8,46 90,24 90,62"
          style={{ fill: "var(--tau-tag-2)" }}
          opacity={0.18}
        />
      )}
      {diffuse &&
        dots
          .slice(1)
          .map((dot, index) => (
            <line
              key={index}
              x1={dots[index].x}
              y1={dots[index].y}
              x2={dot.x}
              y2={dot.y}
              style={{ stroke: "var(--tau-tag-2)" }}
              strokeWidth={0.6}
              opacity={0.45}
            />
          ))}
      {dots.map((dot, index) => (
        <circle
          key={index}
          cx={dot.x}
          cy={dot.y}
          r={diffuse ? 2.6 : 2}
          style={{ fill: index % 3 === 0 ? "var(--tau-tag-4)" : "var(--tau-tag-2)" }}
        />
      ))}
    </svg>
  );
}

/** 课程幻灯片示意：标题 + 三个连起来的组块，右下角是讲者小窗 */
function SlideScene({ title }: { title: string }) {
  return (
    <>
      <span className="bg-surface absolute inset-x-[10%] top-[9%] bottom-[24%] flex flex-col justify-center gap-[6%] rounded-[4px] px-[8%]">
        <span className="text-ink-3 text-[8px] tracking-[0.08em] uppercase">
          Learning How to Learn
        </span>
        <span className="text-ink-1 text-[13px] leading-tight font-semibold">{title}</span>
        <span className="flex items-center">
          {["bg-tag-1", "bg-tag-3", "bg-tag-5"].map((color, index) => (
            <span key={color} className="flex items-center">
              {index > 0 && <span className="bg-line-2 h-px w-2.5" />}
              <span className={cn("h-2.5 w-7 rounded-[2px]", color)} />
            </span>
          ))}
        </span>
      </span>
      <span className="bg-surface/15 absolute right-[5%] bottom-[27%] grid size-[17%] place-items-center overflow-hidden rounded-full">
        <span className="bg-surface/40 mt-[45%] h-[70%] w-[70%] rounded-full" />
      </span>
    </>
  );
}

/** 视频某一刻的画面，悬停卡的截图与右栏播放器共用 */
function Frame({ at, caption }: { at: VideoRef; caption?: string }) {
  return (
    <span className="bg-ink-1 text-ink-inverse relative block aspect-video w-full overflow-hidden">
      {at.video === "modes" ? (
        <ModesScene diffuse={at.scene === "diffuse"} />
      ) : (
        <SlideScene title={at.scene} />
      )}
      {caption && (
        <span className="absolute inset-x-3 bottom-[6%] text-center text-[10.5px] leading-snug opacity-90">
          {caption}
        </span>
      )}
    </span>
  );
}

interface CardState {
  id: string;
  below: boolean;
  alignRight: boolean;
}

export default function MediaReferenceDemo() {
  const [open, setOpen] = useState(false);
  const [video, setVideo] = useState<VideoId>("chunk");
  const [current, setCurrent] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [cache, setCache] = useState<Record<VideoId, CacheState>>({
    chunk: "none",
    modes: "ready",
  });
  const [downloaded, setDownloaded] = useState(0);
  const [located, setLocated] = useState<{ id: string; revision: number } | null>(null);
  const [card, setCard] = useState<CardState | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const chips = useRef(new Map<string, HTMLSpanElement>());
  const hoverTimer = useRef(0);

  const info = VIDEOS[video];
  const refs = REFS.filter(item => item.video === video);
  const ready = cache[video] === "ready";
  const activeId = refs.find(item => Math.abs(item.time - current) < 0.5)?.id;
  const frameAt = [...refs].reverse().find(item => item.time <= current) ?? refs[0];
  const showCaption = current - frameAt.time < 25 && current >= frameAt.time;

  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setCurrent(value => value + 1), TICK);
    return () => clearInterval(timer);
  }, [playing]);

  useEffect(() => {
    if (current >= info.duration) {
      setPlaying(false);
      setCurrent(info.duration);
    }
  }, [current, info.duration]);

  const downloading = cache.chunk === "downloading";
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(() => setDownloaded(value => Math.min(100, value + 6)), TICK);
    return () => clearInterval(timer);
  }, [downloading]);

  useEffect(() => {
    if (downloading && downloaded >= 100) setCache(state => ({ ...state, chunk: "ready" }));
  }, [downloading, downloaded]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(timer);
  }, [toast]);

  const placeCard = (id: string): CardState | null => {
    const chip = chips.current.get(id);
    const box = scrollRef.current;
    if (!chip || !box) return null;
    const chipRect = chip.getBoundingClientRect();
    const boxRect = box.getBoundingClientRect();
    return {
      id,
      below: chipRect.top - boxRect.top < 230,
      alignRight: chipRect.left + CARD_WIDTH > boxRect.right - 8,
    };
  };

  const scheduleCard = (id: string | null, wait: number) => {
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => setCard(id ? placeCard(id) : null), wait);
  };

  const flash = (id: string) => setLocated(state => ({ id, revision: (state?.revision ?? 0) + 1 }));

  const locate = (id: string) => {
    const target = REF_BY_ID.get(id);
    if (!target) return;
    window.clearTimeout(hoverTimer.current);
    setCard(null);
    setVideo(target.video);
    setCurrent(target.time);
    setPlaying(false);
    setOpen(true);
    flash(id);
    // 焦点移到右栏，空格直接控制播放
    requestAnimationFrame(() => dockRef.current?.focus({ preventScroll: true }));
  };

  const jumpTo = (target: VideoRef) => {
    setCurrent(target.time);
    flash(target.id);
    const chip = chips.current.get(target.id);
    const box = scrollRef.current;
    if (!chip || !box) return;
    const offset =
      chip.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    box.scrollTo({ top: offset - box.clientHeight / 2, behavior: "smooth" });
  };

  const togglePlay = () => {
    if (!ready) return;
    if (!playing && current >= info.duration) setCurrent(0);
    setPlaying(value => !value);
  };

  const openVideoPage = (target: VideoId, time: number) => {
    setCard(null);
    setToast(`会打开「${VIDEOS[target].title}」的视频页，从 ${formatTime(time)} 接着看`);
  };

  const onDockKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== " " || event.target !== event.currentTarget) return;
    event.preventDefault();
    togglePlay();
  };

  const renderChip = (id: string) => {
    const target = REF_BY_ID.get(id)!;
    const source = VIDEOS[target.video];
    const time = formatTime(target.time);
    const isLocated = located?.id === id && open;
    return (
      <span
        key={id}
        className="relative"
        onMouseEnter={() => scheduleCard(id, card ? 0 : OPEN_DELAY)}
        onMouseLeave={() => scheduleCard(null, CLOSE_GRACE)}
      >
        <span
          ref={element => {
            if (element) chips.current.set(id, element);
            else chips.current.delete(id);
          }}
          role="button"
          tabIndex={0}
          aria-label={`${source.title} ${time}`}
          onClick={() => locate(id)}
          onKeyDown={event => {
            if (event.key === "Enter") {
              event.preventDefault();
              locate(id);
            }
          }}
          onFocus={event => {
            if (event.currentTarget.matches(":focus-visible")) setCard(placeCard(id));
          }}
          onBlur={() => scheduleCard(null, CLOSE_GRACE)}
          className={cn(
            "text-tau-sm ease-tau-out bg-accent-soft text-accent-text mx-0.5 inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 align-baseline leading-none font-medium tabular-nums outline-none transition-colors duration-[160ms]",
            "hover:bg-[color-mix(in_srgb,var(--tau-accent)_18%,transparent)] focus-visible:shadow-[var(--tau-focus-ring)]",
            isLocated && "shadow-[var(--tau-focus-ring)]"
          )}
        >
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full"
            style={{ background: source.dot }}
          />
          {time}
        </span>
        {card?.id === id && (
          <span
            className={cn(
              "bg-surface border-line-1 shadow-float animate-doc-in absolute z-20 block overflow-hidden rounded-[12px] border text-left leading-normal",
              card.below ? "top-full mt-1.5" : "bottom-full mb-1.5",
              card.alignRight ? "right-0" : "left-0"
            )}
            style={{ width: CARD_WIDTH }}
          >
            <Frame at={target} caption={target.caption} />
            <span className="block px-3 pt-2.5 pb-2">
              <span className="text-tau-sm text-ink-1 line-clamp-2 block font-medium">
                {source.title}
              </span>
              <span className="text-tau-meta text-ink-3 mt-0.5 block tabular-nums">
                {source.kind} · {time}
              </span>
            </span>
            <span className="flex gap-1 px-2 pb-2">
              <Button size="sm" variant="ghost" icon={PanelRight} onClick={() => locate(id)}>
                预览
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={ArrowUpRight}
                onClick={() => openVideoPage(target.video, target.time)}
              >
                在视频页打开
              </Button>
            </span>
          </span>
        )}
      </span>
    );
  };

  let stage;
  if (cache[video] === "none")
    stage = (
      <div
        role="status"
        className="bg-hover rounded-tau-md flex aspect-video w-full flex-col items-center justify-center gap-2 px-5 text-center"
      >
        <HardDriveDownload className="text-ink-3 size-5" strokeWidth={1.75} />
        <div className="text-tau-sm text-ink-1 font-medium">视频还没有缓存到本机</div>
        <div className="text-tau-meta text-ink-3 leading-[1.6]">
          打开文档不会自动下载。下载后可以离线播放。
        </div>
        <div className="mt-1 flex flex-wrap justify-center gap-2">
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              setDownloaded(0);
              setCache(state => ({ ...state, chunk: "downloading" }));
            }}
          >
            下载并播放
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setCache(state => ({ ...state, chunk: "ready" }))}
          >
            在线播放
          </Button>
        </div>
      </div>
    );
  else if (cache[video] === "downloading")
    stage = (
      <div
        role="status"
        className="bg-hover rounded-tau-md flex aspect-video w-full flex-col items-center justify-center gap-2.5 px-8 text-center"
      >
        <LoaderCircle className="text-ink-3 size-5 animate-spin" strokeWidth={1.75} />
        <div className="text-tau-sm text-ink-1 font-medium tabular-nums">
          正在下载视频… {downloaded}%
        </div>
        <div className="bg-line-1 h-1 w-full overflow-hidden rounded-full">
          <div
            className="bg-accent h-full rounded-full transition-[width] duration-100"
            style={{ width: `${downloaded}%` }}
          />
        </div>
      </div>
    );
  else
    stage = (
      <div className="bg-ink-1 text-ink-inverse rounded-tau-md overflow-hidden">
        <button
          type="button"
          tabIndex={-1}
          aria-label={playing ? "暂停" : "播放"}
          onClick={togglePlay}
          className="relative block w-full cursor-pointer"
        >
          <Frame at={frameAt} caption={showCaption ? frameAt.caption : undefined} />
          {!playing && (
            <span className="bg-ink-1/55 absolute top-1/2 left-1/2 grid size-10 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full">
              <Play className="size-4 translate-x-[1px]" strokeWidth={2} />
            </span>
          )}
        </button>
        <div className="flex items-center gap-2.5 px-2.5 py-2">
          <button
            type="button"
            tabIndex={-1}
            onClick={togglePlay}
            aria-label={playing ? "暂停" : "播放"}
            className="bg-surface/15 hover:bg-surface/25 grid size-6 shrink-0 place-items-center rounded-full"
          >
            {playing ? (
              <Pause className="size-3" strokeWidth={2} />
            ) : (
              <Play className="size-3 translate-x-[0.5px]" strokeWidth={2} />
            )}
          </button>
          <div
            className="bg-surface/25 relative h-1.5 flex-1 cursor-pointer rounded-full"
            onClick={event => {
              const rect = event.currentTarget.getBoundingClientRect();
              const ratio = (event.clientX - rect.left) / rect.width;
              setCurrent(Math.round(Math.max(0, Math.min(1, ratio)) * info.duration));
            }}
          >
            <div
              className="bg-accent h-full rounded-full"
              style={{ width: `${(current / info.duration) * 100}%` }}
            />
            {refs.map(item => (
              <button
                key={item.id}
                type="button"
                tabIndex={-1}
                title={formatTime(item.time)}
                onClick={event => {
                  event.stopPropagation();
                  jumpTo(item);
                }}
                className="bg-surface absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform hover:scale-125"
                style={{ left: `${(item.time / info.duration) * 100}%` }}
              />
            ))}
          </div>
          <span className="font-tau-mono shrink-0 text-[10.5px] tabular-nums opacity-80">
            {formatTime(current)} / {formatTime(info.duration)}
          </span>
        </div>
      </div>
    );

  return (
    <AppWindow
      active="articles"
      crumb="文章 / 学习方法读书笔记"
      height={430}
      paper={false}
      assistOn={open}
    >
      <div className="flex h-full">
        <div className="bg-surface shadow-paper relative min-w-0 flex-1 overflow-hidden rounded-[12px]">
          <div ref={scrollRef} className="scrollbar-hide h-full overflow-y-auto">
            <article className="mx-auto max-w-[560px] px-8 pt-7 pb-24 max-sm:px-5">
              <h2 className="text-[24px] leading-tight font-semibold tracking-[-0.01em]">
                学习方法读书笔记
              </h2>
              <p className="text-ink-3 text-tau-meta mt-2 tabular-nums">10-28 编辑 · 1,460 字</p>
              {PARAGRAPHS.map(paragraph => {
                // 定位到这一段时换 key 重新挂载，让底色闪一下
                const flashing =
                  open &&
                  !!located &&
                  paragraph.pieces.some(
                    piece => typeof piece !== "string" && piece.ref === located.id
                  );
                return (
                  <div key={paragraph.id}>
                    {paragraph.heading && (
                      <h3 className="mt-6 mb-1 text-[16px] font-semibold">{paragraph.heading}</h3>
                    )}
                    <p
                      key={flashing ? `${paragraph.id}:${located.revision}` : paragraph.id}
                      className={cn(
                        "text-tau-body-lg -mx-2 mt-2 rounded-[8px] px-2 leading-[1.95]",
                        flashing && "animate-doc-flash"
                      )}
                    >
                      {paragraph.pieces.map((piece, index) =>
                        typeof piece === "string" ? (
                          <span key={index}>{piece}</span>
                        ) : (
                          renderChip(piece.ref)
                        )
                      )}
                    </p>
                  </div>
                );
              })}
            </article>
          </div>
        </div>

        {/* 右栏：视频预览 */}
        <div
          className="ease-tau-out shrink-0 overflow-hidden transition-[width,margin] duration-300 max-sm:absolute max-sm:inset-y-0 max-sm:right-0 max-sm:z-30 max-sm:!ml-0"
          style={{ width: open ? 296 : 0, marginLeft: open ? 12 : 0 }}
          aria-hidden={!open}
        >
          <div
            ref={dockRef}
            tabIndex={-1}
            onKeyDown={onDockKeyDown}
            className="bg-surface shadow-paper flex h-full w-[296px] flex-col overflow-hidden rounded-[12px] outline-none"
          >
            <div className="flex h-12 flex-none items-center gap-0.5 pr-2 pl-2">
              <div className="min-w-0 flex-1 px-1.5" title={info.title}>
                <div className="text-tau-sm text-ink-1 truncate font-medium">{info.title}</div>
                <div className="text-tau-tiny text-ink-3 truncate">{info.kind} · 来自当前文档</div>
              </div>
              <IconButton
                title="在视频页打开"
                aria-label="在视频页打开"
                className="size-7"
                onClick={() => openVideoPage(video, current)}
              >
                <ArrowUpRight size={15} strokeWidth={1.75} />
              </IconButton>
              <IconButton
                title="关闭右栏"
                aria-label="关闭右栏"
                className="size-7"
                onClick={() => {
                  setOpen(false);
                  setPlaying(false);
                }}
              >
                <X size={16} strokeWidth={1.75} />
              </IconButton>
            </div>
            <div className="scrollbar-hide min-h-0 flex-1 overflow-y-auto px-3 pb-4">
              {stage}
              {ready && (
                <p className="text-tau-tiny text-ink-3 mt-1.5 px-1">
                  按 <span className="font-tau-mono">空格</span> 播放 / 暂停
                </p>
              )}
              <section className="mt-4">
                <h3 className="text-tau-meta text-ink-3 mb-1.5 px-1 font-medium">
                  本文中的这段视频
                </h3>
                <ul className="flex flex-col gap-0.5">
                  {refs.map(item => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => jumpTo(item)}
                        aria-current={item.id === activeId || undefined}
                        className={cn(
                          "text-tau-sm ease-tau-out flex w-full cursor-pointer items-baseline gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors duration-[160ms]",
                          item.id === activeId
                            ? "bg-selected text-ink-1"
                            : "text-ink-2 hover:bg-hover hover:text-ink-1"
                        )}
                      >
                        <span className="text-accent-text shrink-0 font-medium tabular-nums">
                          {formatTime(item.time)}
                        </span>
                        <span className="line-clamp-2 min-w-0">{CONTEXT_OF.get(item.id)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            </div>
          </div>
        </div>
      </div>

      {toast && (
        <div
          key={toast}
          className="bg-surface shadow-float text-tau-sm animate-doc-in absolute bottom-4 left-1/2 z-40 flex max-w-[calc(100%-32px)] -translate-x-1/2 items-center gap-2.5 rounded-[10px] px-3.5 py-2"
        >
          <i className="bg-accent size-1.5 shrink-0 rounded-full" />
          <span className="min-w-0 truncate">{toast}</span>
        </div>
      )}
    </AppWindow>
  );
}
