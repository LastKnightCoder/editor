/**
 * 录音中的播放器位置：实时电平（来自麦克风流，每 0.25 秒一根柱）、已录时长、暂停 / 继续与结束。
 * 电平只画已录部分，不画未来的假波形。
 */

import { useProjectAudioI18n } from "./i18n";
import { useEffect, useState } from "react";
import { Pause, Play, Square } from "lucide-react";
import { IconButton, cn } from "@tau/ui";
import { formatTime } from "@tau/shared";
import {
  recordedMs,
  recordingStream,
  useRecordingSession,
} from "@/components/MediaNote/recordingSession";

const SAMPLE_MS = 250;
const MAX_BARS = 160;

function useLevels(paused: boolean) {
  const [levels, setLevels] = useState<number[]>([]);
  useEffect(() => {
    const stream = recordingStream();
    if (!stream || paused) return;
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(data);
      const rms = Math.sqrt(data.reduce((sum, value) => sum + value * value, 0) / data.length);
      setLevels(prev => [...prev, Math.min(1, rms * 4)].slice(-MAX_BARS));
    }, SAMPLE_MS);
    return () => {
      window.clearInterval(timer);
      void context.close();
    };
  }, [paused]);
  return levels;
}

export function RecordingStrip() {
  const { t } = useProjectAudioI18n();
  const active = useRecordingSession(state => state.active);
  const pause = useRecordingSession(state => state.pause);
  const resume = useRecordingSession(state => state.resume);
  const stop = useRecordingSession(state => state.stop);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), SAMPLE_MS);
    return () => window.clearInterval(timer);
  }, []);
  const paused = !!active?.paused;
  const levels = useLevels(paused);
  if (!active) return null;

  return (
    <div className="bg-surface shadow-card rounded-tau-md px-3.5 pt-2.5 pb-1">
      <div className="flex h-14 items-center gap-[1.5px] overflow-hidden" aria-hidden>
        {levels.map((level, index) => (
          <i
            key={index}
            className="bg-danger/80 w-[2.5px] shrink-0 rounded-full"
            style={{ height: `${Math.max(6, level * 100)}%` }}
          />
        ))}
      </div>
      <div className="flex h-10 items-center gap-1.5">
        <span
          className={cn(
            "text-tau-sm flex items-center gap-1.5 font-medium",
            paused ? "text-ink-3" : "text-danger"
          )}
        >
          <span
            className={cn("size-2 rounded-full", paused ? "bg-ink-3" : "bg-danger")}
            aria-hidden
          />
          {paused ? t("record.paused") : t("record.live")}
        </span>
        <span className="text-tau-sm text-ink-1 ml-1 font-mono tabular-nums">
          {formatTime(recordedMs(active, now) / 1000)}
        </span>
        <span className="flex-1" />
        <IconButton
          disabled={active.finishing}
          aria-label={paused ? t("record.resume") : t("record.pause")}
          onClick={paused ? resume : pause}
        >
          {paused ? (
            <Play className="size-4" strokeWidth={1.75} />
          ) : (
            <Pause className="size-4" strokeWidth={1.75} />
          )}
        </IconButton>
        <button
          type="button"
          disabled={active.finishing}
          onClick={() => void stop()}
          className="text-tau-sm text-ink-1 hover:bg-hover rounded-tau-sm flex h-7 cursor-pointer items-center gap-1.5 px-3 font-medium shadow-[inset_0_0_0_1px_var(--tau-line-1)]"
        >
          <Square className="text-danger fill-danger size-3" strokeWidth={1.75} />
          {t("record.stop")}
        </button>
      </div>
    </div>
  );
}
