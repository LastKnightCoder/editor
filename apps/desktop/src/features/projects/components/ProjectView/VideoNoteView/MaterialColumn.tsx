/**
 * 视频笔记 · 左栏：播放器（章节分段 + 笔记刻度 + 挂载字幕）放在通用转录栏顶部。
 * 视频就绪前 16:9 框承载下载 / 错误态，就绪后原位换成播放器卡片。
 */

import { useProjectVideoI18n } from "./i18n";
import { useCallback, useMemo } from "react";
import { VideoPlayer, type VideoChapter, type VideoMarker } from "@tau/shared";
import LocalVideo from "@/components/LocalVideo";
import type { TranscriptChapter } from "@/components/MediaTranscript/TranscriptPanel";
import { TranscriptColumn, type AttachMedia } from "@/components/MediaNote/TranscriptColumn";
import type { useVideoNoteSource } from "@/components/VideoNotePanel/useVideoNoteSource";
import type { useVideoNoteTranscription } from "@/components/VideoNotePanel/useVideoNoteTranscription";
import type { TranscriptSegment, VideoNote } from "@/types";

interface MaterialColumnProps {
  videoNote: VideoNote;
  source: ReturnType<typeof useVideoNoteSource>;
  transcription: ReturnType<typeof useVideoNoteTranscription>;
  subtitleTrackUrl: string;
  subtitleLanguage: string;
  /** 章节（毫秒起点）：进度条分段、转录分组 */
  chapters: TranscriptChapter[];
  chaptersGenerating: boolean;
  markers: VideoMarker[];
  quotedIndexes: ReadonlySet<number>;
  /** 视频元素挂载 / 卸载（笔记的时间戳、截帧扩展经它控制播放） */
  onVideoElement: (element: HTMLVideoElement | null) => void;
  onQuote: (text: string, segment: TranscriptSegment) => void;
  onAsk: (text: string, segment: TranscriptSegment) => void;
  onPickSubtitle?: () => void;
}

export function MaterialColumn({
  videoNote,
  source,
  transcription,
  subtitleTrackUrl,
  subtitleLanguage,
  chapters,
  chaptersGenerating,
  markers,
  quotedIndexes,
  onVideoElement,
  onQuote,
  onAsk,
  onPickSubtitle,
}: MaterialColumnProps) {
  return (
    <TranscriptColumn
      media="video"
      segments={videoNote.transcriptSegments}
      transcript={videoNote.transcript}
      transcription={transcription}
      chapters={chapters}
      chaptersGenerating={chaptersGenerating}
      quotedIndexes={quotedIndexes}
      onQuote={onQuote}
      onAsk={onAsk}
      onPickSubtitle={onPickSubtitle}
      renderPlayer={attach => (
        <VideoSlot
          attach={attach}
          source={source}
          subtitleTrackUrl={subtitleTrackUrl}
          subtitleLanguage={subtitleLanguage}
          chapters={chapters}
          markers={markers}
          onVideoElement={onVideoElement}
        />
      )}
    />
  );
}

function VideoSlot({
  attach,
  source,
  subtitleTrackUrl,
  subtitleLanguage,
  chapters,
  markers,
  onVideoElement,
}: Pick<
  MaterialColumnProps,
  "source" | "subtitleTrackUrl" | "subtitleLanguage" | "chapters" | "markers" | "onVideoElement"
> & { attach: AttachMedia }) {
  const { t } = useProjectVideoI18n();
  const setVideoRef = useCallback(
    (element: HTMLVideoElement | null) => {
      attach(element);
      onVideoElement(element);
    },
    [attach, onVideoElement]
  );

  // 播放器用秒，转录 / 章节用毫秒
  const playerChapters = useMemo<VideoChapter[]>(
    () => chapters.map(c => ({ start: c.start / 1000, title: c.title })),
    [chapters]
  );

  const track = subtitleTrackUrl ? (
    <track
      key={subtitleTrackUrl}
      kind="subtitles"
      src={subtitleTrackUrl}
      srcLang={subtitleLanguage}
      label={t("transcript.subtitle")}
      default
    />
  ) : null;

  return (
    <div className="shrink-0 pr-3 pb-2 pl-4">
      {source.ready && source.src != null ? (
        source.useLocalVideo ? (
          <LocalVideo
            ref={setVideoRef}
            src={source.src}
            crossOrigin="anonymous"
            className="w-full"
            chapters={playerChapters}
            markers={markers}
          >
            {track}
          </LocalVideo>
        ) : (
          <VideoPlayer
            ref={setVideoRef}
            src={source.src}
            crossOrigin="anonymous"
            className="w-full"
            chapters={playerChapters}
            markers={markers}
          >
            {track}
          </VideoPlayer>
        )
      ) : (
        <div className="rounded-tau-md shadow-card relative aspect-video w-full">
          {source.loader}
        </div>
      )}
    </div>
  );
}
