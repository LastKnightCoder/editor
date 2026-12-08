/**
 * 项目条目 · 音频笔记：左栏「波形条 + 跟随转录」，右栏笔记常驻，版面与视频笔记一致。
 * 播放源由本页按来源解析（本地文件 / 远程地址，远程自动缓存到本机以便画波形与转录）；
 * 笔记里的时间戳、书签与摘录带上音频的稳定身份，点击就在本页跳到那一刻。
 */

import { useProjectAudioI18n } from "./i18n";
import { projectAudioT } from "./binding";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { on, off } from "@/electron";
import { useLocalStorageState, useSize } from "ahooks";
import {
  AudioLines,
  ListTree,
  MessageCircle,
  Mic,
  MoreHorizontal,
  RefreshCw,
  Users,
  Upload,
  Zap,
} from "lucide-react";
import { Button, ConfirmDialog, IconButton, Loading, Menu, Tooltip, cn, toast } from "@tau/ui";
import { ResizableAndHideableSidebar } from "@tau/ui";
import { StageHeader } from "@/components/StageHeader";
import {
  getAudioNoteById,
  getAudioPeaks,
  getAudioNoteReference,
  getProjectItemById,
  updateAudioNoteDuration,
  updateAudioNoteInsights,
  updateAudioNoteSpeakerAssignments,
  editAudioNoteTranscriptSegment,
  updateAudioNoteTranscript,
} from "@/commands";
import { useMediaNoteSpeakers } from "@/components/MediaNote/useMediaNoteSpeakers";
import useSettingStore from "@/stores/useSettingStore";
import { useShellStore } from "@/app/shellStore";
import {
  openChatWithQuote,
  useActivePageChatContext,
  openChatSessionInDock,
  type ActivePageChatContext,
} from "@/services/active-page-chat-context";
import { openLLMSettingsSection } from "@/utils/transcription";
import { SUBTITLE_FILE_ACCEPT } from "@/utils/subtitle-parser";
import { useMediaNoteTranscription } from "@/components/MediaNote/useMediaNoteTranscription";
import { useVideoNoteChapters } from "@/components/VideoNotePanel/useVideoNoteChapters";
import { TranscriptionOptionsDialog } from "@/components/VideoNotePanel/TranscriptionOptionsDialog";
import { SubtitleImportConfirmDialog } from "@/components/VideoNotePanel/SubtitleImportConfirmDialog";
import { renderMenuEntries, type MenuEntryList } from "../shared/menuEntries";
import type { AudioNote, TranscriptSegment } from "@/types";
import { isLocalAudioMeta, isRecordingAudioMeta, isRemoteAudioMeta } from "@/types";
import type { VideoSourceRef } from "@/types/video-source";
import type { VideoRefStamp } from "@/editor-extensions/video-ref/types";
import { registerVideoPlayer } from "@/editor-extensions/video-ref/locator";
import { isElementVisible } from "@/features/video-note-share/useVideoPageSource";
import type { MediaController } from "@/components/VideoNotePanel/VideoController";
import { resolveMediaSource } from "@/utils/mediaSource";
import { resolveLocalMediaPath, toLocalMediaPreviewUrl } from "@/utils/localMediaPath";
import {
  closeOnlineAudioStream,
  ensureOnlineAudio,
  getOnlineAudioCacheStatus,
  openOnlineAudioStream,
} from "@/commands/online-audio-cache";
import { useAudioProviderName, useAudioProviders } from "@/hooks/useAudioProviders";
import { isOnlineAudioMeta, onlineAudioRef } from "@/types/online-audio";
import { usePage, usePageParams } from "@/page/PageProvider";
import { useProjectTreeStore } from "@/features/projects/projectTreeStore";
import { TranscriptColumn, type AttachMedia } from "@/components/MediaNote/TranscriptColumn";
import { WaveformStrip, type WaveformMarker } from "@/components/MediaNote/WaveformStrip";
import { MarkerTip } from "@/components/MediaNote/MarkerTip";
import { quotedSegmentIndexes, type NoteMarker } from "@/components/MediaNote/noteMarkers";
import { useProjectContext } from "../ProjectContext";
import { useMediaNoteEntry } from "@/components/MediaNote/libraryQueries";
import { useMediaPlaybackTracking } from "@/components/MediaNote/useMediaPlaybackTracking";
import { AudioNotesStage, type AudioNotesStageHandle } from "./AudioNotesStage";
import { useAudioNoteCaptions } from "./useAudioNoteCaptions";
import type { TranscriptExcerpt } from "@/components/MediaNote/transcriptSelection";
import { RecordingStrip } from "./RecordingStrip";
import {
  discardRecording,
  listPendingRecordings,
  recordedMs,
  recordingKey,
  recoverRecording,
  useRecordingSession,
  type PendingRecording,
} from "@/components/MediaNote/recordingSession";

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

interface PlaybackSource {
  url: string;
  localPath?: string;
}

const playbackTarget = (note: AudioNote | null) =>
  !note
    ? ""
    : isLocalAudioMeta(note.metaInfo)
      ? note.metaInfo.filePath
      : isRemoteAudioMeta(note.metaInfo)
        ? note.metaInfo.url
        : isRecordingAudioMeta(note.metaInfo)
          ? note.metaInfo.resourcePath
          : "";

/** 新建的录音笔记在录完之前没有音频文件 */
const awaitingRecording = (note: AudioNote | null) =>
  !!note && isRecordingAudioMeta(note.metaInfo) && !note.metaInfo.resourcePath;

const pluginTarget = (note: AudioNote | null) =>
  note && isOnlineAudioMeta(note.metaInfo)
    ? {
        providerId: note.metaInfo.type,
        ref: onlineAudioRef(note.metaInfo),
        title: note.metaInfo.title,
      }
    : null;

/** 转录要本地文件：远程地址与插件音频先缓存到本机（已缓存直接用） */
async function localFileOf(
  note: AudioNote | null,
  signal: AbortSignal,
  onDownload: (percent?: number) => void
): Promise<string | null> {
  const plugin = pluginTarget(note);
  if (plugin) {
    onDownload();
    const cached = await ensureOnlineAudio(plugin, {
      signal,
      onProgress: (done, total) => onDownload(total ? (done / total) * 100 : undefined),
    });
    return cached.localPath;
  }
  const target = playbackTarget(note);
  if (!target) return null;
  if (!/^https?:\/\//i.test(target)) return resolveLocalMediaPath(target);
  const resolved = await resolveMediaSource(target, { kind: "audio", autoCacheRemote: true });
  if (resolved?.localPath) {
    if (resolved.method === "blob") URL.revokeObjectURL(resolved.url);
    return resolved.localPath;
  }
  if (!resolved?.pendingLocalPath) return null;
  onDownload();
  return (await resolved.pendingLocalPath) ?? null;
}

type PlaybackProblem = "file-missing" | "plugin-missing" | "unavailable";

/**
 * 播放源：本地 / 远程走通用媒体解析（远程后台缓存）；插件音频已缓存就播本地文件，
 * 否则先用插件给的临时直链在线播放，同时后台缓存，缓存好后提供本地路径（不打断播放）。
 */
function usePlaybackSource(note: AudioNote | null) {
  const [source, setSource] = useState<PlaybackSource | null>(null);
  const [problem, setProblem] = useState<PlaybackProblem | null>(null);
  const hasNote = !!note;
  const waiting = awaitingRecording(note);
  const target = playbackTarget(note);
  const plugin = pluginTarget(note);
  const pluginKey = plugin ? JSON.stringify([plugin.providerId, plugin.ref]) : "";
  const { ready, providers } = useAudioProviders();
  const pluginAvailable = !!plugin && providers.some(item => item.id === plugin.providerId);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    let streamSessionId: string | undefined;
    const ownedUrls = new Set<string>();
    const ownUrl = (url: string) => {
      if (url.startsWith("blob:")) {
        if (cancelled) URL.revokeObjectURL(url);
        else ownedUrls.add(url);
      }
    };
    setSource(null);
    setProblem(null);
    const fail = (reason: PlaybackProblem) => !cancelled && setProblem(reason);
    const withLocal = (localPath: string) =>
      setSource(current => (current ? { ...current, localPath } : current));
    if (pluginKey) {
      const [providerId, ref] = JSON.parse(pluginKey) as [string, Record<string, never>];
      const target = { providerId, ref };
      void (async () => {
        const cached = await getOnlineAudioCacheStatus(target).catch(() => null);
        if (cancelled) return;
        if (cached) {
          const { url } = await toLocalMediaPreviewUrl(cached.localPath);
          ownUrl(url);
          if (!cancelled) setSource({ url, localPath: cached.localPath });
          return;
        }
        if (!pluginAvailable) return ready ? fail("plugin-missing") : undefined;
        const opened = await openOnlineAudioStream(target, controller.signal);
        if (cancelled) {
          if (opened.sessionId)
            void closeOnlineAudioStream(opened.sessionId).catch(() => undefined);
          return;
        }
        streamSessionId = opened.sessionId;
        if (opened.localPath) {
          const { url } = await toLocalMediaPreviewUrl(opened.localPath);
          ownUrl(url);
          if (!cancelled) setSource({ url, localPath: opened.localPath });
          return;
        }
        setSource({ url: opened.url });
        try {
          const local = await ensureOnlineAudio(target, { signal: controller.signal });
          if (!cancelled) withLocal(local.localPath);
        } catch (error) {
          if (!controller.signal.aborted)
            console.warn("Failed to cache audio for offline use:", error);
        }
      })().catch(() => fail("unavailable"));
    } else if (!target) {
      if (hasNote && !waiting) fail("unavailable");
    } else {
      void resolveMediaSource(target, { kind: "audio", autoCacheRemote: true })
        .then(resolved => {
          if (resolved) ownUrl(resolved.url);
          if (cancelled) return;
          if (!resolved?.url || resolved.failed) return fail("file-missing");
          setSource({ url: resolved.url, localPath: resolved.localPath });
          void resolved.pendingLocalPath?.then(localPath => {
            if (!cancelled && localPath) withLocal(localPath);
          });
        })
        .catch(() => fail("file-missing"));
    }
    return () => {
      cancelled = true;
      controller.abort();
      if (streamSessionId) void closeOnlineAudioStream(streamSessionId).catch(() => undefined);
      ownedUrls.forEach(url => URL.revokeObjectURL(url));
    };
  }, [target, pluginKey, pluginAvailable, ready, hasNote, waiting]);
  return { source, problem };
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

/** 左栏（听）：页面里是可拖宽的左栏，嵌在窄抽屉里改成上半部 */
function ListenPane({
  embedded,
  width,
  onWidthChange,
  minWidth,
  maxWidth,
  children,
}: {
  embedded: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  minWidth: number;
  maxWidth: number;
  children: React.ReactNode;
}) {
  if (embedded)
    return (
      <div className="flex h-[48%] min-h-[240px] shrink-0 flex-col shadow-[inset_0_-1px_0_var(--tau-line-2)]">
        {children}
      </div>
    );
  return (
    <ResizableAndHideableSidebar
      width={width}
      onWidthChange={onWidthChange}
      open
      sidebarPosition="left"
      minWidth={minWidth}
      maxWidth={maxWidth}
      showDivider
      className="h-full"
    >
      {children}
    </ResizableAndHideableSidebar>
  );
}

interface AudioNoteViewProps {
  audioNoteId: number;
  /** 嵌在白板抽屉等窄容器里：上下排布，不接管项目文档树与 ⌘J */
  embedded?: boolean;
  chatContextActive?: boolean;
  /** 嵌入时的标题（不在项目里，取不到项目条目名） */
  embeddedTitle?: string;
  /** 嵌入时要打开的那篇笔记 */
  initialNoteItemId?: number;
  pageKey?: string;
  /** 顶栏右侧附加轻入口（如独立详情页的状态/标签/信息胶囊） */
  headerExtra?: ReactNode;
}

const AudioNoteView = ({
  audioNoteId,
  embedded = false,
  chatContextActive = true,
  embeddedTitle,
  initialNoteItemId,
  pageKey = "project-detail",
  headerExtra,
}: AudioNoteViewProps) => {
  const { t } = useProjectAudioI18n();
  const params = usePageParams<{
    id: number;
    itemId?: number;
    chatId?: string;
    resumeMs?: number;
    resumeRequest?: number;
    audioNoteItemId?: number;
  }>();
  const { navigator } = usePage();
  const { itemId: activeProjectItemId, containerWidth } = useProjectContext();
  const rootRef = useRef<HTMLDivElement>(null);
  const rootWidth = useSize(rootRef)?.width ?? 0;

  const [note, setNote] = useState<AudioNote | null>(null);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState("");
  const { data: libraryEntry } = useMediaNoteEntry(
    embedded ? null : { kind: "audio", id: audioNoteId }
  );
  const [listenWidth, setListenWidth] = useLocalStorageState<number | undefined>(
    "audio-note-listen-width"
  );
  const [skipSilence, setSkipSilence] = useLocalStorageState("audio-note-skip-silence", {
    defaultValue: false,
  });
  const [rate, setRate] = useLocalStorageState("audio-note-rate", { defaultValue: 1 });

  const setTreeAutoCollapse = useProjectTreeStore(s => s.setAutoCollapse);
  useEffect(() => {
    if (!containerWidth || embedded || pageKey !== "project-detail") return;
    setTreeAutoCollapse(containerWidth - readTreeWidth() < TWO_COLUMNS_MIN);
  }, [containerWidth, setTreeAutoCollapse, embedded, pageKey]);
  useEffect(() => {
    if (embedded || pageKey !== "project-detail") return;
    return () => setTreeAutoCollapse(false);
  }, [embedded, pageKey, setTreeAutoCollapse]);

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
    let cancelled = false;
    if (embedded || pageKey !== "project-detail") {
      setTitle(embeddedTitle ?? "");
      return;
    }
    if (!activeProjectItemId) return setTitle(embeddedTitle ?? "");
    getProjectItemById(activeProjectItemId)
      .then(item => {
        if (!cancelled) setTitle(item?.title || "");
      })
      .catch(() => {
        if (!cancelled) setTitle("");
      });
    return () => {
      cancelled = true;
    };
  }, [activeProjectItemId, embedded, embeddedTitle, pageKey, audioNoteId]);

  const sourceDatabase = useSettingStore(state => state.setting.database.active);
  useEffect(() => {
    const changed = (
      _event: unknown,
      payload: { databaseName: string; audioNoteId: number; metaInfo: AudioNote["metaInfo"] }
    ) => {
      if (
        payload.databaseName.replace(/\.db$/, "") === sourceDatabase.replace(/\.db$/, "") &&
        payload.audioNoteId === audioNoteId
      )
        setNote(current => (current ? { ...current, metaInfo: payload.metaInfo } : current));
    };
    on("audio-source:updated", changed);
    return () => off("audio-source:updated", changed);
  }, [sourceDatabase, audioNoteId]);

  const { source: playback, problem } = usePlaybackSource(note);
  const providerName = useAudioProviderName(
    note && isOnlineAudioMeta(note.metaInfo) ? note.metaInfo.type : undefined
  );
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
  useMediaPlaybackTracking({
    kind: "audio",
    id: audioNoteId,
    mediaElement: audio,
    enabled: !embedded && libraryEntry !== null,
    resumeMs: params.resumeMs,
    resumeRequest: params.resumeRequest,
  });
  const stripRef = useRef<HTMLDivElement | null>(null);
  const controller = useMemo<MediaController>(
    () => ({
      captureVideoFrame: async () => null,
      // 录音中的时间戳取已录时长，录完后与音频时间轴一致
      getCurrentTime: () => {
        const active = useRecordingSession.getState().active;
        return active?.audioNoteId === audioNoteId &&
          active.database === useSettingStore.getState().setting.database.active
          ? recordedMs(active) / 1000
          : (audioRef.current?.currentTime ?? 0);
      },
      seekTo: time => {
        if (audioRef.current) audioRef.current.currentTime = time;
      },
      play: () => void audioRef.current?.play(),
      pause: () => audioRef.current?.pause(),
    }),
    [audioNoteId]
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
  const displayTitle = (!embedded && libraryEntry?.title) || title || t("audio.untitled");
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
      // 从别的文档跳过来时音频可能还在加载：元数据就绪后再定位
      seekTo: time => {
        const seekWhenReady = (tries = 0) => {
          const element = audioRef.current;
          if (element && element.readyState >= 1) return controller.seekTo(time);
          if (element)
            return element.addEventListener("loadedmetadata", () => controller.seekTo(time), {
              once: true,
            });
          // 播放源还在解析（远程缓存、插件取流），元素出现后再定位
          if (tries < 120) window.setTimeout(() => seekWhenReady(tries + 1), 500);
        };
        seekWhenReady();
      },
      selectNote: noteId => notesRef.current?.selectNote(noteId),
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

  // 转录：取本地文件（远程先缓存）→ 本地引擎 → 可选 AI 断句 → 落库；也可导入字幕
  const subtitleInputRef = useRef<HTMLInputElement>(null);
  const openSubtitlePicker = useCallback(() => subtitleInputRef.current?.click(), []);
  const getLocalPath = useCallback(
    (signal: AbortSignal, report: (progress: { kind: "downloading"; percent?: number }) => void) =>
      localFileOf(note, signal, percent => report({ kind: "downloading", percent })),
    [note]
  );
  const saveTranscript = useCallback(
    (
      id: number,
      transcript: string,
      transcriptSegments: TranscriptSegment[],
      transcriptWordSegments?: TranscriptSegment[]
    ) => updateAudioNoteTranscript({ id, transcript, transcriptSegments, transcriptWordSegments }),
    []
  );
  // 说话人区分：转录后自动区分或 ⋯ 里手动区分，名字与修正见 useMediaNoteSpeakers
  const speakerState = useMediaNoteSpeakers({
    media: "audio",
    record: note,
    onRecord: setNote,
    getRecord: getAudioNoteById,
    getLocalPath: (signal, onProgress) => localFileOf(note, signal, onProgress),
    saveSegments: (current, segments, speakers) =>
      updateAudioNoteSpeakerAssignments({
        id: current.id,
        expectedSegments: current.transcriptSegments ?? [],
        expectedSpeakers: current.speakers ?? {},
        speakerIds: segments.map(segment => segment.speakerId ?? null),
        speakers,
      }),
  });
  const { diarizing, quoteText, refineSegments } = speakerState;
  const handleTranscriptSaved = useCallback(
    (patch: {
      transcript: string;
      transcriptSegments: TranscriptSegment[];
      transcriptWordSegments?: TranscriptSegment[];
    }) => setNote(prev => (prev ? { ...prev, ...patch } : prev)),
    []
  );
  const transcription = useMediaNoteTranscription({
    media: "audio",
    record: note,
    getRecord: getAudioNoteById,
    getLocalPath,
    saveTranscript,
    saveSegment: editAudioNoteTranscriptSegment,
    onTranscriptSaved: handleTranscriptSaved,
    useCaptions: manual => useAudioNoteCaptions(note, manual, handleTranscriptSaved),
    refineSegments,
  });

  const chapterState = useVideoNoteChapters({
    videoNote: note,
    busy: transcription.isTranscribing,
    onSaved: insights => setNote(prev => (prev ? { ...prev, insights } : prev)),
    saveInsights: updateAudioNoteInsights,
  });
  const chapters = chapterState.chapters;

  const notesRef = useRef<AudioNotesStageHandle>(null);
  const handleQuote = useCallback(
    (excerpts: TranscriptExcerpt[]) => {
      notesRef.current?.insertQuotes(
        excerpts.map(({ text, segment }) => ({
          text: quoteText(segment, text),
          timeSec: segment.start / 1000,
        }))
      );
    },
    [quoteText]
  );

  const mainDbName = useSettingStore(state => state.setting.database.active);
  const chatOpen = useShellStore(s => s.assistView === "chat");
  const toggleChat = useCallback(() => {
    useShellStore.getState().toggleAssist();
  }, []);

  const transcriptText = useMemo(
    () => note?.transcript?.trim() || segments?.map(item => item.text).join(" ") || "",
    [note?.transcript, segments]
  );

  useEffect(() => {
    if (
      embedded ||
      !params.chatId ||
      (pageKey === "project-detail" && params.itemId !== activeProjectItemId)
    )
      return;
    openChatSessionInDock(params.chatId, mainDbName);
    navigator.push(pageKey, { ...params, chatId: undefined });
  }, [embedded, params, pageKey, activeProjectItemId, mainDbName, navigator]);
  const contextPageKey = embedded ? (navigator.current()?.key ?? "whiteboard-detail") : pageKey;
  const pageChatContext = useMemo<ActivePageChatContext>(
    () => ({
      pageKey: contextPageKey,
      databaseName: mainDbName,
      entityKey: `audio-note:${audioNoteId}`,
      lineageNode: { kind: "audio-note", id: audioNoteId },
      kind: "audio",
      entityId: audioNoteId,
      title: title || embeddedTitle || projectAudioT("audio.untitled"),
      badgeLabel: title || embeddedTitle || projectAudioT("audio.untitled"),
      buildTurnContext: () =>
        `<active_media media="audio" noteId="${audioNoteId}" title="${title || embeddedTitle || ""}" transcriptLength="${transcriptText.length}" />\n用户当前正在查看这段音频笔记（media="audio", noteId=${audioNoteId}）。需要搜索或读取转录原文时请调用 search_media_transcript / read_media_transcript_range 并传入 media="audio", noteId=${audioNoteId}，回答尽量给出对应时间段。`,
    }),
    [contextPageKey, mainDbName, audioNoteId, title, embeddedTitle, transcriptText.length]
  );
  useActivePageChatContext(pageChatContext, chatContextActive, embedded ? 1 : 0);

  // 问 AI：在壳层唯一 ChatDock 中展开对话并带上原句
  const handleAsk = useCallback(
    (text: string, segment: TranscriptSegment) => {
      openChatWithQuote(
        {
          kind: "media",
          media: "audio",
          text,
          timeSec: segment.start / 1000,
        },
        pageChatContext
      );
    },
    [pageChatContext]
  );

  // 录音：新建的录音笔记打开即开录；意外中断的录音给出恢复；录完自动转录
  const waitingRecording = awaitingRecording(note);
  const recordingHere = useRecordingSession(
    state => state.active?.audioNoteId === audioNoteId && state.active.database === mainDbName
  );
  const startRecording = useRecordingSession(state => state.start);
  const [pendingRecording, setPendingRecording] = useState<PendingRecording | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const transcribeAfterLoad = useRef(false);
  useEffect(() => {
    if (!waitingRecording || recordingHere) return;
    const { active, autoStart } = useRecordingSession.getState();
    if (!active && autoStart.has(recordingKey(mainDbName, audioNoteId))) {
      void startRecording(audioNoteId, mainDbName);
      return;
    }
    let cancelled = false;
    void listPendingRecordings()
      .then(list => {
        if (cancelled) return;
        setPendingRecording(
          list.find(item => item.audioNoteId === audioNoteId && item.database === mainDbName) ??
            null
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [waitingRecording, recordingHere, audioNoteId, mainDbName, startRecording]);
  const wasRecording = useRef(recordingHere);
  useEffect(() => {
    if (wasRecording.current && !recordingHere) {
      transcribeAfterLoad.current = true;
      void getAudioNoteById(audioNoteId).then(setNote);
    }
    wasRecording.current = recordingHere;
  }, [recordingHere, audioNoteId]);
  useEffect(() => {
    if (!transcribeAfterLoad.current || !note || awaitingRecording(note)) return;
    transcribeAfterLoad.current = false;
    toast.info(projectAudioT("record.autoTranscribe"));
    void transcription.transcribe();
  }, [note, transcription]);
  const recover = async () => {
    if (!pendingRecording) return;
    try {
      const recovered = await recoverRecording(pendingRecording.sessionId);
      setPendingRecording(null);
      transcribeAfterLoad.current = true;
      setNote(recovered);
    } catch (error) {
      console.error("Failed to recover recording:", error);
      toast.error(projectAudioT("record.finishFailed"));
    }
  };

  const columnsWidth = rootWidth;
  const listenMax = Math.max(LISTEN_MIN, columnsWidth - NOTES_MIN);
  const listenActual = Math.min(
    listenMax,
    Math.max(LISTEN_MIN, listenWidth ?? Math.round(columnsWidth * 0.52))
  );

  if (loading) return <Loading minHeight={0} />;
  if (!note || (!embedded && libraryEntry === null)) {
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
          : (providerName ?? note.metaInfo.type);
  const hasSegments = !!segments?.length;
  const meta = [
    sourceLabel,
    diarizing ??
      (transcription.isTranscribing
        ? t("status.transcribing")
        : hasSegments
          ? t("status.transcribed")
          : t("status.notTranscribed")),
  ].join(" · ");

  const moreMenuItems: MenuEntryList = [
    { key: "options", label: t("menu.options"), disabled: transcription.isTranscribing },
    {
      key: "retranscribe",
      label: hasSegments ? t("menu.retranscribe") : t("menu.transcribe"),
      icon: <RefreshCw className="size-4" strokeWidth={1.75} />,
      disabled: transcription.isTranscribing,
    },
    {
      key: "import-subtitle",
      label: hasSegments ? t("menu.importSubtitleReplace") : t("menu.importSubtitle"),
      icon: <Upload className="size-4" strokeWidth={1.75} />,
      disabled: transcription.isSavingSubtitle,
    },
  ];
  if (transcription.canOptimize)
    moreMenuItems.push({
      key: "optimize",
      label: t("menu.optimize"),
      icon: <Zap className="size-4" strokeWidth={1.75} />,
      disabled: transcription.isTranscribing,
    });
  if (hasSegments)
    moreMenuItems.push({
      key: "speakers",
      label: speakerState.menuLabel,
      icon: <Users className="size-4" strokeWidth={1.75} />,
      disabled: !!diarizing || transcription.isTranscribing,
    });
  if (chapterState.canRegenerate)
    moreMenuItems.push({
      key: "chapters",
      label: chapterState.generating ? t("menu.chaptersGenerating") : t("menu.chapters"),
      icon: <ListTree className="size-4" strokeWidth={1.75} />,
      disabled: chapterState.generating || transcription.isTranscribing,
    });
  const handleMoreMenu = (key: string) => {
    if (key === "options") transcription.openOptions();
    else if (key === "retranscribe") void transcription.transcribe();
    else if (key === "import-subtitle") openSubtitlePicker();
    else if (key === "optimize") transcription.optimize();
    else if (key === "chapters") chapterState.regenerate();
    else if (key === "speakers") void speakerState.identify();
  };

  return (
    <div ref={rootRef} className="flex h-full min-h-0 w-full flex-col">
      {/* 白板抽屉的关闭按钮浮在右上角，嵌入时给它让出位置 */}
      <div className={cn("shrink-0", embedded && "pr-9")}>
        <StageHeader
          icon={<AudioLines className="size-4" strokeWidth={1.75} />}
          title={<span title={displayTitle}>{displayTitle}</span>}
          meta={meta}
          actions={
            <>
              {headerExtra}
              <Tooltip
                content={chatOpen ? t("chat.collapseShortcut") : t("chat.expandShortcut")}
                placement="bottom"
              >
                <IconButton
                  aria-label={chatOpen ? t("chat.collapse") : t("chat.expand")}
                  aria-pressed={!!chatOpen}
                  onClick={toggleChat}
                  className={cn(
                    chatOpen && "bg-selected text-accent-text enabled:hover:bg-selected"
                  )}
                >
                  <MessageCircle className="size-4" strokeWidth={1.75} />
                </IconButton>
              </Tooltip>
              <Menu
                align="end"
                trigger={
                  <button
                    type="button"
                    title={t("menu.more")}
                    aria-label={t("menu.more")}
                    className="text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm grid size-[30px] cursor-pointer place-items-center transition-colors"
                  >
                    <MoreHorizontal className="size-4" strokeWidth={1.75} />
                  </button>
                }
              >
                {renderMenuEntries(moreMenuItems, handleMoreMenu)}
              </Menu>
            </>
          }
        />
      </div>
      <div className={cn("relative flex min-h-0 flex-1", embedded && "flex-col")}>
        <ListenPane
          embedded={embedded}
          width={listenActual}
          onWidthChange={width => setListenWidth(width)}
          minWidth={LISTEN_MIN}
          maxWidth={listenMax}
        >
          {waitingRecording ? (
            <div ref={stripRef} className="flex h-full min-h-0 flex-col pb-4">
              <div className="shrink-0 pr-3 pb-2 pl-4">
                {recordingHere ? (
                  <RecordingStrip />
                ) : pendingRecording ? (
                  <div className="bg-surface shadow-card rounded-tau-md flex flex-col items-center gap-2 px-6 py-5 text-center">
                    <p className="text-tau-body text-ink-1 font-medium">
                      {t("record.recoverTitle")}
                    </p>
                    <p className="text-tau-meta text-ink-3">{t("record.recoverHint")}</p>
                    <div className="flex gap-2">
                      <Button size="sm" variant="primary" onClick={() => void recover()}>
                        {t("record.recover")}
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => setDiscardOpen(true)}>
                        {t("record.discard")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="bg-surface shadow-card rounded-tau-md flex flex-col items-center gap-3 px-6 py-5 text-center">
                    <p className="text-tau-meta text-ink-3">{t("record.empty")}</p>
                    <Button
                      size="sm"
                      variant="primary"
                      icon={Mic}
                      onClick={() => void startRecording(audioNoteId, mainDbName)}
                    >
                      {t("record.start")}
                    </Button>
                  </div>
                )}
              </div>
              {recordingHere && (
                <div className="text-tau-meta text-ink-2 flex flex-1 flex-col items-center justify-center gap-2 px-10 text-center">
                  <Mic className="text-ink-3 size-5" strokeWidth={1.5} />
                  <p>{t("record.hint")}</p>
                  <p className="text-tau-sm text-ink-3">{t("record.hintSub")}</p>
                </div>
              )}
            </div>
          ) : (
            <TranscriptColumn
              media="audio"
              segments={segments}
              transcript={note.transcript}
              transcription={transcription}
              chapters={chapters}
              chaptersGenerating={chapterState.generating}
              quotedIndexes={quotedIndexes}
              onQuote={handleQuote}
              onAsk={handleAsk}
              onPickSubtitle={openSubtitlePicker}
              {...speakerState.columnProps}
              renderPlayer={attach => (
                <div ref={stripRef} className="shrink-0 pr-3 pb-2 pl-4">
                  {problem ? (
                    <div className="bg-surface shadow-card rounded-tau-md text-tau-meta text-ink-3 flex h-[132px] items-center justify-center px-6 text-center">
                      {problem === "file-missing"
                        ? t("source.fileMissing")
                        : problem === "plugin-missing"
                          ? t("source.pluginMissing", { provider: providerName ?? "" })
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
          )}
        </ListenPane>
        <div className="min-h-0 min-w-0 flex-1">
          <AudioNotesStage
            ref={notesRef}
            audioNoteId={audioNoteId}
            controller={controller}
            currentSegment={currentSegment}
            quoteText={quoteText}
            stamp={stamp}
            audioTitle={displayTitle}
            noteItemId={params.audioNoteItemId ?? initialNoteItemId}
            onMarkersChange={setNoteMarkers}
          />
        </div>
      </div>

      <input
        ref={subtitleInputRef}
        type="file"
        accept={SUBTITLE_FILE_ACCEPT}
        hidden
        onChange={event => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          void transcription.importSubtitleFiles(files);
        }}
      />
      <SubtitleImportConfirmDialog
        request={transcription.pendingSubtitleImport}
        saving={transcription.isSavingSubtitle}
        onConfirm={() => void transcription.confirmSubtitleImport()}
        onCancel={transcription.cancelSubtitleImport}
      />
      {transcription.optionsRequest && (
        <TranscriptionOptionsDialog
          {...transcription.optionsRequest}
          initialSelection={{
            ...transcription.optionsRequest.initialSelection,
            diarize: !!useSettingStore.getState().setting.transcription.diarizeSpeakers,
          }}
          speakers
          onClose={transcription.closeOptions}
          onStart={transcription.transcribe}
        />
      )}
      {speakerState.dialogs}
      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        danger
        title={t("record.discard")}
        description={t("record.discardConfirm")}
        confirmText={t("record.discard")}
        onConfirm={() => {
          setDiscardOpen(false);
          if (!pendingRecording) return;
          void discardRecording(pendingRecording.sessionId).then(() => setPendingRecording(null));
        }}
      />
      <ConfirmDialog
        open={transcription.llmConfirm != null}
        onOpenChange={open => !open && transcription.dismissLlmConfirm()}
        title={transcription.llmConfirm?.title ?? ""}
        description={transcription.llmConfirm?.description ?? ""}
        confirmText={t("settings.open")}
        onConfirm={() => {
          transcription.dismissLlmConfirm();
          openLLMSettingsSection();
        }}
      />
    </div>
  );
};

export default AudioNoteView;
