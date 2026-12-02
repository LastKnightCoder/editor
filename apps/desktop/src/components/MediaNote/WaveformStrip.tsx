/**
 * 音频笔记的播放器：真实波形（取不到峰值时退成普通进度条），章节处留分隔线、只写当前一章的名字，
 * 波形下沿钉着笔记里的时间点，控件行是 ±15 秒、播放、跳过静音与倍速。
 * 播放状态全部来自传入的 <audio> 元素，本组件不持有播放源。
 */

import { useMediaNoteI18n } from "./i18n";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { FastForward, Pause, Play, RotateCcw, RotateCw } from "lucide-react";
import { IconButton, Tooltip, cn } from "@tau/ui";
import { ProgressBar, Waveform, formatTime } from "@tau/shared";
import type { TranscriptChapter } from "@/components/MediaTranscript/TranscriptPanel";
import type { NoteMarker } from "./noteMarkers";
import { PEAK_SECONDS, silentRanges } from "./silence";

const SKIP_SECONDS = 15;
const RATES = [1, 1.25, 1.5, 2, 0.75] as const;

export interface WaveformMarker extends NoteMarker {
  content: ReactNode;
}

interface WaveformStripProps {
  audio: HTMLAudioElement | null;
  /** 归一化峰值，每格 0.25 秒；null 表示取不到 */
  peaks: number[] | null;
  /** 章节（毫秒起点） */
  chapters: TranscriptChapter[];
  markers: WaveformMarker[];
  skipSilence: boolean;
  onSkipSilenceChange: (next: boolean) => void;
  rate: number;
  onRateChange: (next: number) => void;
}

function useAudioClock(audio: HTMLAudioElement | null) {
  const [state, setState] = useState({ time: 0, duration: 0, playing: false });
  useEffect(() => {
    if (!audio) return;
    const sync = () =>
      setState({
        time: audio.currentTime,
        duration: Number.isFinite(audio.duration) ? audio.duration : 0,
        playing: !audio.paused,
      });
    sync();
    const events = ["timeupdate", "durationchange", "loadedmetadata", "play", "pause", "seeked"];
    events.forEach(name => audio.addEventListener(name, sync));
    return () => events.forEach(name => audio.removeEventListener(name, sync));
  }, [audio]);
  return state;
}

export function WaveformStrip({
  audio,
  peaks,
  chapters,
  markers,
  skipSilence,
  onSkipSilenceChange,
  rate,
  onRateChange,
}: WaveformStripProps) {
  const { t } = useMediaNoteI18n();
  const { time, duration, playing } = useAudioClock(audio);
  const value = duration ? Math.min(1, time / duration) : 0;
  const seek = (seconds: number) => {
    if (!audio || !duration) return;
    audio.currentTime = Math.max(0, Math.min(duration, seconds));
  };

  const silences = useMemo(() => (peaks ? silentRanges(peaks) : []), [peaks]);
  useEffect(() => {
    if (!audio || !skipSilence || !silences.length || audio.paused) return;
    const range = silences.find(([start, end]) => time >= start && time < end - PEAK_SECONDS);
    if (range) audio.currentTime = range[1];
  }, [audio, skipSilence, silences, time]);

  useEffect(() => {
    if (audio) audio.playbackRate = rate;
  }, [audio, rate]);

  const current = chapters.filter(chapter => chapter.start / 1000 <= time).at(-1);
  const breaks = duration
    ? chapters
        .map(chapter => chapter.start / 1000 / duration)
        .filter(position => position > 0 && position < 1)
    : [];
  const percent = (seconds: number) => `${duration ? (seconds / duration) * 100 : 0}%`;

  return (
    <div className="bg-surface shadow-card rounded-tau-md px-3.5 pt-2.5 pb-1">
      <div className="text-tau-sm text-ink-3 relative h-[18px]">
        {current && (
          <span className="text-ink-1 absolute left-0 truncate font-medium">{current.title}</span>
        )}
      </div>
      <div className="relative">
        {peaks?.length ? (
          <Waveform
            peaks={peaks}
            value={value}
            onCommit={next => seek(next * duration)}
            renderTooltip={next => formatTime(next * duration)}
            className="h-14"
          />
        ) : (
          <div className="flex h-14 items-center">
            <ProgressBar
              value={value}
              breaks={breaks}
              onCommit={next => seek(next * duration)}
              renderTooltip={next => formatTime(next * duration)}
              className="w-full"
            />
          </div>
        )}
        {!!peaks?.length &&
          breaks.map(position => (
            <span
              key={position}
              aria-hidden
              className="bg-surface pointer-events-none absolute -inset-y-0.5 w-0.5 -translate-x-1/2"
              style={{ left: `${position * 100}%` }}
            />
          ))}
      </div>
      <div className="relative h-4">
        {markers.map(marker => (
          <Tooltip key={marker.id} content={marker.content} placement="top">
            <button
              type="button"
              aria-label={formatTime(marker.time)}
              onClick={() => seek(marker.time)}
              className="group absolute top-0.5 grid h-3 w-3.5 -translate-x-1/2 cursor-pointer place-items-center"
              style={{ left: percent(marker.time) }}
            >
              <MarkerGlyph kind={marker.kind} />
            </button>
          </Tooltip>
        ))}
      </div>
      <div className="flex h-10 items-center gap-0.5">
        <IconButton aria-label={t("player.back")} onClick={() => seek(time - SKIP_SECONDS)}>
          <RotateCcw className="size-4" strokeWidth={1.75} />
        </IconButton>
        <button
          type="button"
          aria-label={playing ? t("player.pause") : t("player.play")}
          onClick={() => (audio?.paused ? void audio.play() : audio?.pause())}
          className="bg-accent text-ink-inv mx-1 grid size-8 shrink-0 cursor-pointer place-items-center rounded-full"
        >
          {playing ? (
            <Pause className="size-4" strokeWidth={2} />
          ) : (
            <Play className="size-4" strokeWidth={2} />
          )}
        </button>
        <IconButton aria-label={t("player.forward")} onClick={() => seek(time + SKIP_SECONDS)}>
          <RotateCw className="size-4" strokeWidth={1.75} />
        </IconButton>
        <span className="text-tau-sm text-ink-2 ml-2 font-mono whitespace-nowrap tabular-nums">
          {formatTime(time)} <span className="text-ink-3">/ {formatTime(duration)}</span>
        </span>
        <span className="flex-1" />
        {!!silences.length && (
          <Tooltip content={t("player.skipSilenceHint")} placement="top">
            <button
              type="button"
              aria-pressed={skipSilence}
              onClick={() => onSkipSilenceChange(!skipSilence)}
              className={cn(
                "text-tau-sm rounded-tau-sm flex h-[26px] cursor-pointer items-center gap-1 px-2 whitespace-nowrap transition-colors",
                skipSilence
                  ? "bg-accent-soft text-accent-text"
                  : "text-ink-2 hover:bg-hover hover:text-ink-1"
              )}
            >
              <FastForward className="size-3.5" strokeWidth={1.75} />
              {t("player.skipSilence")}
            </button>
          </Tooltip>
        )}
        <button
          type="button"
          title={t("player.rate")}
          aria-label={t("player.rate")}
          onClick={() => onRateChange(RATES[(RATES.indexOf(rate as never) + 1) % RATES.length])}
          className="text-tau-sm text-ink-2 hover:bg-hover rounded-tau-sm h-[26px] cursor-pointer px-1.5 font-mono tabular-nums"
        >
          {rate}×
        </button>
      </div>
    </div>
  );
}

/** 刻度形状：时间戳空心圆、摘录实心圆、书签三角 */
function MarkerGlyph({ kind }: { kind: NoteMarker["kind"] }) {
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
          : "bg-surface group-hover:bg-accent-soft",
        kind === "screenshot" && "rounded-[2px]"
      )}
    />
  );
}
