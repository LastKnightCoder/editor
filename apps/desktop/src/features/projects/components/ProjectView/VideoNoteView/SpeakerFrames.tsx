/**
 * 改说话人名字时的截帧：取这位说话人最长的几段发言，各截中间一帧，帮助看脸认人。
 * 用独立的隐藏 video 元素截取，不打断正在播放的画面；跨域等截不出时整块不显示。
 */

import { useEffect, useState } from "react";
import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import type { TranscriptSegment } from "@/types";
import { captureSpeakerFrames } from "./captureSpeakerFrames";

const FRAME_COUNT = 3;

/** 这位说话人最长的几段的中点（毫秒），按时间先后 */
function speakerFrameTimes(segments: TranscriptSegment[], speakerId: string) {
  return segments
    .filter(segment => segment.speakerId === speakerId)
    .sort((a, b) => b.end - b.start - (a.end - a.start))
    .slice(0, FRAME_COUNT)
    .map(segment => Math.round((segment.start + segment.end) / 2))
    .sort((a, b) => a - b);
}

const formatTime = (ms: number) => {
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const seconds = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
};

interface SpeakerFramesProps {
  src: string | undefined;
  segments: TranscriptSegment[];
  speakerId: string;
}

export function SpeakerFrames({ src, segments, speakerId }: SpeakerFramesProps) {
  const { t } = useMediaNoteI18n();
  const [frames, setFrames] = useState<Array<{ time: number; url: string }>>([]);
  const key = speakerFrameTimes(segments, speakerId).join(",");
  useEffect(() => {
    setFrames([]);
    const times = key ? key.split(",").map(Number) : [];
    if (!src || !times.length) return;
    const controller = new AbortController();
    captureSpeakerFrames(src, times, controller.signal)
      .then(result => !controller.signal.aborted && setFrames(result))
      .catch(() => undefined);
    return () => controller.abort();
  }, [src, key]);

  if (!frames.length) return null;
  return (
    <div>
      <p className="text-tau-sm text-ink-3 mb-1.5">{t("speakers.frames")}</p>
      <div className="flex gap-2">
        {frames.map(frame => (
          <figure key={frame.time} className="m-0 min-w-0 flex-1">
            <img
              src={frame.url}
              alt=""
              className="rounded-tau-sm block aspect-video w-full object-cover"
            />
            <figcaption className="text-tau-sm text-ink-3 mt-1 font-mono tabular-nums">
              {formatTime(frame.time)}
            </figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}
