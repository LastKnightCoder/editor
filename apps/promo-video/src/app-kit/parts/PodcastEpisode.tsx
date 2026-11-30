/**
 * 播客插件的产物在 Notebook 阅读区里的样子：宿主标题栏（PluginOutputStage）+ 插件的单期详情（tau-plugin-podcast 的 DetailView embedded）。
 * 生成中是任务状态行（JobStatus：写脚本 — 合成语音 N / M 段 — 合并 + 进度条），生成好后是播放卡（播放键、波形、时长）和脚本。
 * 波形取插件 Waveform 的柱高公式，颜色按说话人；pulse 0→1 是这一拍的起伏（播放时跟着配乐跳）。
 */
import clsx from "clsx";
import { ArrowUpRight, Check, Download, LoaderCircle, MoreHorizontal, Pause, Play, RotateCcw, RotateCw, Sparkles } from "lucide-react";
import { Button } from "@tau/ui";
import { useCurrentFrame } from "remotion";
import { OUTPUT_ICON, StageHeader } from "./NotebookStage";
import { PODCAST } from "../../mock/notebook";

const TONE = { 1: { text: "text-tag-1", soft: "bg-tag-1-soft", solid: "bg-tag-1" }, 2: { text: "text-tag-2", soft: "bg-tag-2-soft", solid: "bg-tag-2" } } as const;
const toneOf = (tone: number) => TONE[tone === 2 ? 2 : 1];
const SPEAKERS = PODCAST.speakers.slice(0, 2);

const fmtTime = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function Avatar({ speaker }: { speaker: (typeof SPEAKERS)[number] }) {
  const t = toneOf(speaker.tone);
  return <span className={clsx("inline-grid size-[28px] shrink-0 place-items-center rounded-full text-[12.5px] font-semibold", t.soft, t.text)}>{speaker.name.slice(0, 1)}</span>;
}

function Waveform({ progress, pulse, bars = 110 }: { progress: number; pulse: number; bars?: number }) {
  // 两人轮流说，每句约占 1/24 的时长
  const shape = Array.from({ length: bars }, (_, i) => ({
    height: Math.min(100, 22 + Math.abs(Math.sin(i * 1.7) * 48 + Math.sin(i * 0.37) * 26)),
    tone: SPEAKERS[Math.floor((i / bars) * PODCAST.lines) % 2].tone,
  }));
  const head = progress * bars;
  return (
    <div className="relative h-[34px] min-w-0 flex-1">
      <svg viewBox={`0 0 ${bars * 4 - 2} 100`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
        {shape.map((bar, i) => {
          // 播放头附近的柱子随拍起伏
          const near = Math.max(0, 1 - Math.abs(i - head) / 10);
          const h = Math.min(100, bar.height * (1 + near * pulse * 0.45));
          return <rect key={i} x={i * 4} y={(100 - h) / 2} width={2} height={h} rx={1} fill="currentColor" className={clsx(toneOf(bar.tone).text, i < head ? "opacity-100" : "opacity-30")} />;
        })}
      </svg>
    </div>
  );
}

/** 生成进度：phase 0 写脚本、1 合成语音、2 合并；synth 是已合成的段数 */
export type PodcastJob = { phase: 0 | 1 | 2; synth: number; ratio: number };

function JobRow({ job }: { job: PodcastJob }) {
  const frame = useCurrentFrame();
  const items = ["写脚本", job.phase === 1 ? `合成语音 ${job.synth} / ${PODCAST.lines} 段` : "合成语音", "合并"];
  return (
    <div className="rounded-tau-md border-line-1 mt-3 flex items-center gap-3 border px-3.5 py-3">
      <span className="bg-accent-soft text-accent-text grid size-8 shrink-0 place-items-center rounded-[9px]">
        <LoaderCircle className="size-4" strokeWidth={1.75} style={{ transform: `rotate(${frame * 8}deg)` }} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-ink-1 text-tau-body font-medium">正在生成播客</div>
        <div className="text-ink-3 flex items-center gap-1.5 text-[12px]">
          {items.map((label, i) => (
            <span key={i} className="inline-flex items-center gap-1.5">
              {i > 0 && <span className="text-line-1">—</span>}
              <span className={clsx("inline-flex items-center gap-1", i < job.phase && "text-ok", i === job.phase && "text-ink-1 font-medium")}>
                {i < job.phase && <Check size={13} strokeWidth={2} />}
                {label}
              </span>
            </span>
          ))}
        </div>
        <div className="bg-track mt-1.5 h-[3px] overflow-hidden rounded-full">
          <i className="bg-accent block h-full rounded-full" style={{ width: `${Math.round(job.ratio * 100)}%` }} />
        </div>
      </div>
      <Button size="sm" variant="ghost">
        取消
      </Button>
    </div>
  );
}

/**
 * job 有值时是生成中；没有时是生成好的一期。time 是播放到的秒数，playing 时播放键显示暂停；reveal 0→1 是播放卡与脚本浮上来。
 */
export function PodcastEpisode({
  job,
  time = 0,
  playing,
  pulse = 0,
  reveal = 1,
  playPressed,
  chatOpen,
}: {
  job?: PodcastJob;
  time?: number;
  playing?: boolean;
  pulse?: number;
  reveal?: number;
  playPressed?: boolean;
  chatOpen?: boolean;
}) {
  const current = playing ? PODCAST.script.findLastIndex(line => line.start <= time) : -1;
  const show = (k: number) => {
    const t = Math.max(0, Math.min(1, reveal * 3 - k));
    return { opacity: t, transform: `translateY(${(1 - t) * 8}px)` };
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <StageHeader
        icon={OUTPUT_ICON.podcast}
        title={job ? "播客脚本" : PODCAST.title}
        meta="播客"
        chatOpen={chatOpen}
        actions={
          <Button variant="ghost" size="sm" icon={Sparkles}>
            生成过程
          </Button>
        }
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className="mx-auto max-w-[760px] px-8 pb-10">
          <div className="flex items-center gap-1.5 pt-5">
            <Button size="sm" variant="ghost" icon={ArrowUpRight}>
              在播客库打开
            </Button>
            <span className="flex-1" />
            {!job && (
              <span className="text-ink-2 grid size-[28px] place-items-center">
                <Download size={15} strokeWidth={1.75} />
              </span>
            )}
            <span className="text-ink-2 grid size-[28px] place-items-center">
              <MoreHorizontal size={15} strokeWidth={1.75} />
            </span>
          </div>
          <h1 className="text-ink-1 mt-2 mb-1.5 text-[22px] leading-[1.35] font-semibold">{job ? "播客脚本" : PODCAST.title}</h1>
          <div className="text-ink-3 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[12.5px]">
            {!job && <span className="tabular-nums">{fmtTime(PODCAST.duration)}</span>}
            {!job && <span>{PODCAST.lines} 句</span>}
            <span>{PODCAST.date}生成</span>
            {!job && (
              <span className="text-ink-2 inline-flex items-center gap-3 text-[12px]">
                {SPEAKERS.map(s => (
                  <span key={s.name} className="inline-flex items-center gap-1.5">
                    <i className={clsx("size-2 rounded-full", toneOf(s.tone).solid)} />
                    {s.name}
                  </span>
                ))}
              </span>
            )}
          </div>
          {job ? (
            <JobRow job={job} />
          ) : (
            <>
              <div className="bg-surface shadow-lift rounded-tau-md mt-3.5 px-4 pt-3.5 pb-3" style={show(0)}>
                <div className="flex items-center gap-3.5">
                  <span
                    data-hit="podcast-play"
                    className="bg-accent text-ink-inverse grid size-[46px] shrink-0 place-items-center rounded-full"
                    style={{ transform: playPressed ? "scale(0.94)" : undefined }}
                  >
                    {playing ? <Pause size={20} strokeWidth={2} /> : <Play size={20} strokeWidth={2} />}
                  </span>
                  <span className="text-ink-3 min-w-[34px] text-[11.5px] tabular-nums">{fmtTime(time)}</span>
                  <Waveform progress={time / PODCAST.duration} pulse={playing ? pulse : 0} />
                  <span className="text-ink-3 min-w-[34px] text-[11.5px] tabular-nums">{fmtTime(PODCAST.duration)}</span>
                </div>
                <div className="text-ink-2 mt-2 flex items-center gap-1">
                  <span className="grid size-[28px] place-items-center">
                    <RotateCcw size={15} strokeWidth={1.75} />
                  </span>
                  <span className="grid size-[28px] place-items-center">
                    <RotateCw size={15} strokeWidth={1.75} />
                  </span>
                  <span className="text-tau-sm ml-1 px-1.5">1×</span>
                </div>
              </div>
              <h3 className="text-ink-1 mt-[22px] mb-2 flex items-center gap-2 text-[13px] font-semibold" style={show(1)}>
                脚本
                <span className="text-ink-3 text-[12px] font-normal">跟随播放高亮</span>
              </h3>
              <div style={show(2)}>
                {PODCAST.script.map((line, index) => {
                  const speaker = SPEAKERS[line.speaker];
                  return (
                    <div key={index} className={clsx("rounded-tau-sm -mx-2.5 grid grid-cols-[30px_minmax(0,1fr)] gap-2.5 px-2.5 py-2", index === current && "bg-accent-soft")}>
                      <Avatar speaker={speaker} />
                      <div className="min-w-0">
                        <div className={clsx("flex items-baseline gap-2 text-[12px] font-semibold", toneOf(speaker.tone).text)}>
                          {speaker.name}
                          <span className="text-ink-3 font-mono text-[11.5px] font-normal tabular-nums">{fmtTime(line.start)}</span>
                        </div>
                        <div className={clsx("text-tau-body leading-[1.7]", current >= 0 && index < current ? "text-ink-2" : "text-ink-1")}>{line.text}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
