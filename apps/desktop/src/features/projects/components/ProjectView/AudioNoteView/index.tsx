/**
 * 项目条目 · 音频笔记：左栏「波形条 + 跟随转录」，右栏笔记常驻，版面与视频笔记一致。
 * 播放源由本页按来源解析（本地文件 / 远程地址，远程自动缓存到本机以便画波形与转录）；
 * 笔记里的时间戳、书签与摘录带上音频的稳定身份，点击就在本页跳到那一刻。
 */

import { useProjectAudioI18n } from "./i18n";
import { projectAudioT } from "./binding";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocalStorageState, useSize } from "ahooks";
import { AudioLines } from "lucide-react";
import { Loading, toast } from "@tau/ui";
import { ResizableAndHideableSidebar } from "@tau/ui";
import { StageHeader } from "@/components/StageHeader";
import {
  getAudioNoteById,
  getAudioPeaks,
  getAudioNoteReference,
  getProjectItemById,
  updateAudioNoteDuration,
} from "@/commands";
import type { AudioNote, TranscriptSegment } from "@/types";
import { isLocalAudioMeta, isRemoteAudioMeta } from "@/types";
import type { VideoSourceRef } from "@/types/video-source";
import type { VideoRefStamp } from "@/editor-extensions/video-ref/types";
import { registerVideoPlayer } from "@/editor-extensions/video-ref/locator";
import { isElementVisible } from "@/features/video-note-share/useVideoPageSource";
import type { MediaController } from "@/components/VideoNotePanel/VideoController";
import { resolveMediaSource } from "@/utils/mediaSource";
import { usePageParams } from "@/page/PageProvider";
import { useProjectTreeStore } from "@/features/projects/projectTreeStore";
import {
  TranscriptColumn,
  type AttachMedia,
  type MediaNoteTranscription,
} from "@/components/MediaNote/TranscriptColumn";
import { WaveformStrip, type WaveformMarker } from "@/components/MediaNote/WaveformStrip";
import { MarkerTip } from "@/components/MediaNote/MarkerTip";
import { quotedSegmentIndexes, type NoteMarker } from "@/components/MediaNote/noteMarkers";
import { useProjectContext } from "../ProjectContext";
import { AudioNotesStage, type AudioNotesStageHandle } from "./AudioNotesStage";

const LISTEN_MIN = 400;
const NOTES_MIN = 360;
const TWO_COLUMNS_MIN = LISTEN_MIN + NOTES_MIN + 60;
const readTreeWidth = () => {
  try {
    return Number(JSON.parse(localStorage.getItem("project-list-sidebar-width") ?? "300")) || 300;
  } catch {
    return 300;
  }
};

/** 转录将在后续接入；当前只展示已有的转录 */
const NO_TRANSCRIPTION: MediaNoteTranscription = {
  isTranscribing: false,
  progress: "",
  isOptimizing: false,
  streamingSegments: [],
  cancelOptimization: () => undefined,
};

interface PlaybackSource {
  url: string;
  localPath?: string;
}

function usePlaybackSource(note: AudioNote | null) {
  const autoCache = true;
  const [source, setSource] = useState<PlaybackSource | null>(null);
  const [failed, setFailed] = useState(false);
  const hasNote = !!note;
  const target = !note
    ? ""
    : isLocalAudioMeta(note.metaInfo)
      ? note.metaInfo.filePath
      : isRemoteAudioMeta(note.metaInfo)
        ? note.metaInfo.url
        : "";
  useEffect(() => {
    let cancelled = false;
    setSource(null);
    setFailed(false);
    if (!target) {
      if (hasNote) setFailed(true);
      return;
    }
    void resolveMediaSource(target, { kind: "audio", autoCacheRemote: autoCache })
      .then(resolved => {
        if (cancelled) return;
        if (!resolved?.url || resolved.failed) {
          setFailed(true);
          return;
        }
        setSource({ url: resolved.url, localPath: resolved.localPath });
        void resolved.pendingLocalPath?.then(localPath => {
          if (!cancelled && localPath)
            setSource(current => (current ? { ...current, localPath } : current));
        });
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [target, hasNote, autoCache]);
  return { source, failed };
}

/** 播放元素：交给转录栏跟随播放，同时交给本页（波形条、笔记时间点） */
function AudioElement({
  src,
  attach,
  onElement,
}: {
  src: string;
  attach: AttachMedia;
  onElement: (element: HTMLAudioElement | null) => void;
}) {
  const ref = useCallback(
    (element: HTMLAudioElement | null) => {
      attach(element);
      onElement(element);
    },
    [attach, onElement]
  );
  return <audio ref={ref} src={src} preload="metadata" hidden />;
}

interface AudioNoteViewProps {
  audioNoteId: number;
}

const AudioNoteView = ({ audioNoteId }: AudioNoteViewProps) => {
  const { t } = useProjectAudioI18n();
  const params = usePageParams<{ audioNoteItemId?: number }>();
  const { itemId: activeProjectItemId, containerWidth } = useProjectContext();
  const rootRef = useRef<HTMLDivElement>(null);
  const rootWidth = useSize(rootRef)?.width ?? 0;

  const [note, setNote] = useState<AudioNote | null>(null);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState("");
  const [listenWidth, setListenWidth] = useLocalStorageState<number | undefined>(
    "audio-note-listen-width"
  );
  const [skipSilence, setSkipSilence] = useLocalStorageState("audio-note-skip-silence", {
    defaultValue: false,
  });
  const [rate, setRate] = useLocalStorageState("audio-note-rate", { defaultValue: 1 });

  const setTreeAutoCollapse = useProjectTreeStore(s => s.setAutoCollapse);
  useEffect(() => {
    if (!containerWidth) return;
    setTreeAutoCollapse(containerWidth - readTreeWidth() < TWO_COLUMNS_MIN);
  }, [containerWidth, setTreeAutoCollapse]);
  useEffect(() => () => setTreeAutoCollapse(false), [setTreeAutoCollapse]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getAudioNoteById(audioNoteId)
      .then(loaded => !cancelled && setNote(loaded))
      .catch(error => {
        console.error("Failed to load audio note:", error);
        if (!cancelled) toast.error(projectAudioT("error.load"));
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [audioNoteId]);

  useEffect(() => {
    if (!activeProjectItemId) return setTitle("");
    getProjectItemById(activeProjectItemId)
      .then(item => setTitle(item?.title || ""))
      .catch(() => setTitle(""));
  }, [activeProjectItemId]);

  const { source: playback, failed } = usePlaybackSource(note);
  const localPath = playback?.localPath;
  const [peaks, setPeaks] = useState<number[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    setPeaks(null);
    if (!localPath) return;
    void getAudioPeaks(localPath).then(result => {
      if (cancelled || !result) return;
      setPeaks(result.peaks);
      if (!note?.durationMs && result.durationMs > 0)
        void updateAudioNoteDuration(audioNoteId, result.durationMs).catch(() => undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [localPath, audioNoteId, note?.durationMs]);

  // 播放元素：转录跟随、波形条与笔记里的时间点都读写它
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  audioRef.current = audio;
  const stripRef = useRef<HTMLDivElement | null>(null);
  const controller = useMemo<MediaController>(
    () => ({
      captureVideoFrame: async () => null,
      getCurrentTime: () => audioRef.current?.currentTime ?? 0,
      seekTo: time => {
        if (audioRef.current) audioRef.current.currentTime = time;
      },
      play: () => void audioRef.current?.play(),
      pause: () => audioRef.current?.pause(),
    }),
    []
  );

  const segments = note?.transcriptSegments;
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;
  const currentSegment = useCallback((): TranscriptSegment | null => {
    const ms = (audioRef.current?.currentTime ?? 0) * 1000;
    return segmentsRef.current?.filter(segment => segment.start <= ms).at(-1) ?? null;
  }, []);

  // 来源身份：写进时间点；本页播放器登记给定位服务，笔记里点时间戳就地跳转
  const [reference, setReference] = useState<VideoSourceRef | undefined>();
  useEffect(() => {
    let cancelled = false;
    setReference(undefined);
    getAudioNoteReference(audioNoteId)
      .then(ref => !cancelled && setReference(ref))
      .catch(error => console.error("Failed to resolve audio source:", error));
    return () => {
      cancelled = true;
    };
  }, [audioNoteId]);
  const displayTitle = title || t("audio.untitled");
  const latest = useRef({ reference, displayTitle });
  latest.current = { reference, displayTitle };
  const stamp = useCallback((): VideoRefStamp => {
    const { reference, displayTitle } = latest.current;
    return reference ? { source: reference, origin: { title: displayTitle } } : {};
  }, []);
  useEffect(() => {
    if (!reference) return;
    return registerVideoPlayer(reference, {
      kind: "page",
      seekTo: time => controller.seekTo(time),
      isVisible: () => isElementVisible(stripRef.current),
    });
  }, [reference, controller]);

  const [noteMarkers, setNoteMarkers] = useState<NoteMarker[]>([]);
  const waveformMarkers = useMemo<WaveformMarker[]>(
    () => noteMarkers.map(marker => ({ ...marker, content: <MarkerTip marker={marker} /> })),
    [noteMarkers]
  );
  const quotedIndexes = useMemo(
    () => quotedSegmentIndexes(noteMarkers, segments),
    [noteMarkers, segments]
  );
  const chapters = useMemo(
    () =>
      note?.insights?.chapters.map(chapter => ({ start: chapter.start, title: chapter.title })) ??
      [],
    [note?.insights]
  );

  const notesRef = useRef<AudioNotesStageHandle>(null);
  const handleQuote = useCallback((text: string, segment: TranscriptSegment) => {
    notesRef.current?.insertQuote(text, segment.start / 1000);
  }, []);

  const listenMax = Math.max(LISTEN_MIN, rootWidth - NOTES_MIN);
  const listenActual = Math.min(
    listenMax,
    Math.max(LISTEN_MIN, listenWidth ?? Math.round(rootWidth * 0.52))
  );

  if (loading) return <Loading minHeight={0} />;
  if (!note) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-8 text-center">
        <AudioLines className="text-ink-3 size-6" strokeWidth={1.5} />
        <p className="text-tau-body text-ink-1 font-medium">{t("audio.missing")}</p>
        <p className="text-tau-meta text-ink-3">{t("audio.missingHint")}</p>
      </div>
    );
  }

  const sourceLabel =
    note.metaInfo.type === "local"
      ? t("source.local")
      : note.metaInfo.type === "remote"
        ? t("source.remote")
        : note.metaInfo.type === "recording"
          ? t("source.recording")
          : ((note.metaInfo as { title?: string }).title ?? note.metaInfo.type);
  const meta = [sourceLabel, segments?.length ? null : t("status.notTranscribed")]
    .filter(Boolean)
    .join(" · ");

  return (
    <div ref={rootRef} className="flex h-full min-h-0 w-full flex-col">
      <StageHeader
        icon={<AudioLines className="size-4" strokeWidth={1.75} />}
        title={<span title={displayTitle}>{displayTitle}</span>}
        meta={meta}
      />
      <div className="relative flex min-h-0 flex-1">
        <ResizableAndHideableSidebar
          width={listenActual}
          onWidthChange={width => setListenWidth(width)}
          open
          sidebarPosition="left"
          minWidth={LISTEN_MIN}
          maxWidth={listenMax}
          showDivider
          className="h-full"
        >
          <TranscriptColumn
            media="audio"
            segments={segments}
            transcript={note.transcript}
            transcription={NO_TRANSCRIPTION}
            chapters={chapters}
            chaptersGenerating={false}
            quotedIndexes={quotedIndexes}
            onQuote={handleQuote}
            renderPlayer={attach => (
              <div ref={stripRef} className="shrink-0 pr-3 pb-2 pl-4">
                {failed ? (
                  <div className="bg-surface shadow-card rounded-tau-md text-tau-meta text-ink-3 flex h-[132px] items-center justify-center px-6 text-center">
                    {note.metaInfo.type === "local"
                      ? t("source.fileMissing")
                      : t("source.unavailable")}
                  </div>
                ) : (
                  <WaveformStrip
                    audio={audio}
                    peaks={peaks}
                    chapters={chapters}
                    markers={waveformMarkers}
                    skipSilence={!!skipSilence}
                    onSkipSilenceChange={setSkipSilence}
                    rate={rate ?? 1}
                    onRateChange={setRate}
                  />
                )}
                {playback && (
                  <AudioElement src={playback.url} attach={attach} onElement={setAudio} />
                )}
              </div>
            )}
          />
        </ResizableAndHideableSidebar>
        <div className="min-w-0 flex-1">
          <AudioNotesStage
            ref={notesRef}
            audioNoteId={audioNoteId}
            controller={controller}
            currentSegment={currentSegment}
            stamp={stamp}
            audioTitle={displayTitle}
            noteItemId={params.audioNoteItemId}
            onMarkersChange={setNoteMarkers}
          />
        </div>
      </div>
    </div>
  );
};

export default AudioNoteView;
