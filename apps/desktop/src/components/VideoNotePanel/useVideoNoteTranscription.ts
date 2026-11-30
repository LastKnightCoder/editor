import type { TranscriptionProgress } from "../../../shared/media-progress";
import { useVideoTranscriptionI18n } from "./video-transcription.i18n";
import {
  createVideoLlmConfirm,
  videoTranscriptionProgressText,
  videoTranscriptionT,
  videoTranscriptionFailureText,
  type VideoTranscriptionProgress,
} from "./video-transcription.binding";
import { VideoTranscriptionFailure } from "./video-transcription-error";
/**
 * 视频笔记转录流程：取本地视频 → 提取音频 → （长视频分段）转录 → 可选 AI 断句优化 → 落库。
 * 项目条目视频页与白板视频抽屉共用；落库后经 onTranscriptSaved 把新转录回写给宿主。
 */

import {
  localTranscriptionOptions,
  type LocalTranscriptionSelection,
} from "../../../shared/local-transcription";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { isEqual } from "lodash";
import { toast } from "@tau/ui";
import { desktopI18n } from "@/app/i18n/runtime";
import { useSettingsStore } from "@/app/settingsStore";
import {
  MAX_SUBTITLE_FILE_BYTES,
  SubtitleParseError,
  parseSubtitleBytes,
  type ParsedSubtitle,
} from "@/utils/subtitle-parser";
import { aiNotifyText } from "@/services/notifications/ai.i18n";
import {
  isCurrentDatabase,
  isSurfaceActive,
  notifyAiTask,
  registerActiveSurface,
} from "@/services/notifications/aiNotify";
import { bindDatabaseCommands, getDatabaseConnection } from "@/services/command-context";
import { useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import useSettingStore from "@/stores/useSettingStore";
import { getModels } from "@/commands/model-downloader";
import { requiredModels } from "../../../shared/local-transcription";
import { updateVideoNoteTranscript } from "@/commands";
import {
  transcribeAudio,
  extractAudioFromVideo,
  shouldSegmentAudio,
  transcribeAudioSegmented,
} from "@/commands/transcription";
import { checkLLMOptimizationConfig, defaultTranscriptionSelection } from "@/utils/transcription";
import { missingAsrAssets, openAsrAssets } from "@/services/prerequisites";
import { useLLMConfig } from "@/hooks/useLLMConfig";
import { useTranscriptionOptimization } from "@/hooks/useTranscriptionOptimization";
import { ensureOnlineVideo } from "@/commands/online-video-cache";
import {
  downloadRemoteVideoWithProgress,
  getRemoteVideoCacheStatus,
} from "@/commands/remote-video-cache";
import {
  isLocalVideoMeta,
  isRemoteVideoMeta,
  type VideoNote,
  type TranscriptSegment,
} from "@/types";
import { onlineVideoRef } from "@/types/online-video";
import { useVideoNoteCaptions } from "./useVideoNoteCaptions";

export interface TranscriptPatch {
  transcript: string;
  transcriptSegments: TranscriptSegment[];
  transcriptWordSegments?: TranscriptSegment[];
}

export interface LLMConfirmRequest {
  title: string;
  description: string;
}

export interface PendingSubtitleImport {
  mode: "interrupt" | "replace";
  fileName: string;
  parsed: ParsedSubtitle;
  existingCount: number;
  target: SubtitleTarget;
  requestId: number;
}

interface SubtitleTarget {
  videoNoteId: number | undefined;
  databaseName: string;
  connectionId: string | undefined;
}

interface SubtitleUndo {
  target: SubtitleTarget;
  snapshot: TranscriptPatch;
  imported: TranscriptPatch;
  detectedLanguage: string | null;
}

const transcriptSnapshot = (note: VideoNote): TranscriptPatch => ({
  transcript: note.transcript ?? "",
  transcriptSegments: note.transcriptSegments ?? [],
  transcriptWordSegments: note.transcriptWordSegments,
});

interface UseVideoNoteTranscriptionOptions {
  videoNote: VideoNote | null;
  onTranscriptSaved: (patch: TranscriptPatch) => void;
  onSubtitleImported?: () => void;
}

const isRemoteHttpUrl = (value: string) =>
  /^https?:\/\//i.test(value) && !/^https?:\/\/localhost/i.test(value);

export function useVideoNoteTranscription({
  videoNote,
  onTranscriptSaved,
  onSubtitleImported,
}: UseVideoNoteTranscriptionOptions) {
  useVideoTranscriptionI18n();
  const {
    provider,
    model,
    thinkingLevel: transcriptionThinkingLevel,
  } = useLLMConfig("transcriptionOptimization");
  const { isOptimizing, streamingSegments, startOptimization, stopOptimization } =
    useTranscriptionOptimization(provider, model, transcriptionThinkingLevel);

  const [isTranscribing, setIsTranscribing] = useState(false);
  const isLoadingCaptions = useVideoNoteCaptions(videoNote, isTranscribing, onTranscriptSaved);
  const [progress, setProgress] = useState<VideoTranscriptionProgress | null>(null);
  const [optionsRequest, setOptionsRequest] = useState<{
    initialSelection: LocalTranscriptionSelection;
  } | null>(null);
  const [detectedLanguage, setDetectedLanguage] = useState<string | null>(null);
  /** LLM 配置缺失时请宿主弹确认框（打开设置） */
  const [llmConfirm, setLlmConfirm] = useState<LLMConfirmRequest | null>(null);
  const [pendingSubtitleImport, setPendingSubtitleImport] = useState<PendingSubtitleImport | null>(
    null
  );

  const videoNoteId = videoNote?.id;
  const databaseName = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(databaseName);
  const subtitleTarget = useMemo(
    () => ({ videoNoteId, databaseName, connectionId }),
    [videoNoteId, databaseName, connectionId]
  );
  const visibleSubtitleTarget = useRef(subtitleTarget);
  visibleSubtitleTarget.current = subtitleTarget;
  const subtitleSurfaceActive = useRef(true);
  const subtitleReadRevision = useRef(0);
  const subtitleMutation = useRef<{ target: SubtitleTarget } | null>(null);
  const [subtitleSaveTarget, setSubtitleSaveTarget] = useState<SubtitleTarget | null>(null);
  const isSavingSubtitle = subtitleSaveTarget === subtitleTarget;
  const visibleVideo = useRef(videoNoteId);
  const transcriptionTask = useRef<AbortController | null>(null);
  const optimizationTask = useRef<AbortController | null>(null);
  const lastSubtitleUndo = useRef<SubtitleUndo | null>(null);
  visibleVideo.current = videoNoteId;
  const transcriptCommands = bindDatabaseCommands(
    { updateVideoNoteTranscript },
    { databaseName, connectionId }
  );

  useEffect(() => {
    setDetectedLanguage(null);
    setPendingSubtitleImport(null);
    lastSubtitleUndo.current = null;
  }, [subtitleTarget]);

  const leaveSubtitleSurface = useMemoizedFn(() => {
    subtitleSurfaceActive.current = false;
    subtitleReadRevision.current++;
    lastSubtitleUndo.current = null;
  });
  useEffect(() => {
    subtitleSurfaceActive.current = true;
    return leaveSubtitleSurface;
  }, [leaveSubtitleSurface]);

  const isCurrentSubtitleTarget = (target: SubtitleTarget) =>
    subtitleSurfaceActive.current &&
    visibleSubtitleTarget.current === target &&
    isCurrentDatabase(target.databaseName) &&
    getDatabaseConnection(target.databaseName)?.connectionId === target.connectionId;

  useEffect(() => {
    if (!videoNoteId) return;
    return registerActiveSurface(`video-note:${videoNoteId}`);
  }, [videoNoteId]);

  const isOnVideoSurface = () =>
    Boolean(videoNoteId) &&
    !useSettingsStore.getState().open &&
    isSurfaceActive(`video-note:${videoNoteId}`);

  const finish = () => {
    setIsTranscribing(false);
    setProgress(null);
  };

  const getVideoLocalPath = async (signal: AbortSignal): Promise<string | null> => {
    if (!videoNote) return null;
    const { metaInfo } = videoNote;

    const getRemoteVideoLocalPath = async (remoteUrl: string) => {
      const status = await getRemoteVideoCacheStatus(remoteUrl);
      signal.throwIfAborted();
      if (status?.localPath) return status.localPath;

      setProgress({ kind: "downloading" });
      const result = await downloadRemoteVideoWithProgress({ url: remoteUrl }, p => {
        if (signal.aborted) return;
        setProgress({
          kind: "service",
          progress: p,
          download: true,
          downloadPercent: typeof p.progress === "number" ? p.progress : undefined,
        });
      });
      return result.localPath || null;
    };

    if (isLocalVideoMeta(metaInfo))
      return isRemoteHttpUrl(metaInfo.filePath)
        ? getRemoteVideoLocalPath(metaInfo.filePath)
        : metaInfo.filePath;
    if (isRemoteVideoMeta(metaInfo)) return getRemoteVideoLocalPath(metaInfo.url);
    const result = await ensureOnlineVideo(
      { providerId: metaInfo.type, ref: onlineVideoRef(metaInfo), title: metaInfo.title },
      {
        onProgress: p => {
          if (signal.aborted) return;
          setProgress({
            kind: "service",
            progress: p,
            download: true,
            downloadPercent: typeof p.percent === "number" ? p.percent : undefined,
          });
        },
      }
    );
    return result.localPath;
  };

  const saveTranscript = async (patch: TranscriptPatch, canApply = () => true) => {
    if (videoNoteId == null) throw new Error(videoTranscriptionT("notice.saveFailed"));
    const saved = await transcriptCommands.updateVideoNoteTranscript(
      videoNoteId,
      patch.transcript,
      patch.transcriptSegments,
      // 同时保存词级时间戳，以便后续重新 AI 优化
      patch.transcriptWordSegments
    );
    if (!saved) throw new Error(videoTranscriptionT("notice.saveFailed"));
    if (
      canApply() &&
      visibleVideo.current === videoNoteId &&
      isCurrentDatabase(databaseName) &&
      getDatabaseConnection(databaseName)?.connectionId === connectionId
    )
      onTranscriptSaved(patch);
  };

  const optimizeAndSave = async (
    wordSegments: TranscriptSegment[],
    language: string,
    keepWords = true
  ) => {
    const controller = new AbortController();
    optimizationTask.current?.abort();
    optimizationTask.current = controller;
    try {
      const result = await startOptimization(wordSegments, language);
      if (!result || controller.signal.aborted) {
        return;
      }
      setProgress({ kind: "saving" });
      await saveTranscript(
        {
          transcript: result.segments.map(segment => segment.text).join(" "),
          transcriptSegments: result.segments,
          transcriptWordSegments: keepWords ? wordSegments : undefined,
        },
        () => !controller.signal.aborted
      );
      if (controller.signal.aborted) {
        return;
      }
      const notified = notifyAiTask({
        id: `video-transcription:${databaseName}:${videoNoteId}`,
        title: aiNotifyText(
          result.error ? "transcription.partialDoneTitle" : "transcription.optimizedDoneTitle"
        ),
        body: aiNotifyText("transcription.bodyUntitled"),
        source: aiNotifyText("source.transcription"),
        icon: "audioLines",
        tone: result.error ? "neutral" : "ok",
        databaseName,
        isOnSurface: isOnVideoSurface,
      });
      if (!notified && isCurrentDatabase(databaseName)) {
        if (result.error) toast.warning(videoTranscriptionT("notice.partialOptimization"));
        else toast.success(videoTranscriptionT("notice.optimizedComplete"));
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error("Failed to save optimized transcript:", error);
      const message = videoTranscriptionT("notice.saveFailed");
      const notified = notifyAiTask({
        id: `video-transcription:${databaseName}:${videoNoteId}`,
        title: aiNotifyText("transcription.failedTitle"),
        body: message,
        source: aiNotifyText("source.transcription"),
        icon: "audioLines",
        tone: "danger",
        sticky: true,
        databaseName,
        isOnSurface: isOnVideoSurface,
      });
      if (!notified && isCurrentDatabase(databaseName)) toast.error(message);
    } finally {
      if (optimizationTask.current === controller) {
        optimizationTask.current = null;
        finish();
      }
    }
  };

  const transcribe = useMemoizedFn(
    async (selection: LocalTranscriptionSelection = defaultTranscriptionSelection()) => {
      if (
        !videoNote ||
        isTranscribing ||
        isSavingSubtitle ||
        subtitleMutation.current?.target === subtitleTarget
      )
        return;
      const options = localTranscriptionOptions(selection);
      const llmRequirement = checkLLMOptimizationConfig();
      if (options.useLLMOptimization && !llmRequirement.isConfigured) {
        setLlmConfirm(createVideoLlmConfirm(llmRequirement));
        return;
      }

      const controller = new AbortController();
      lastSubtitleUndo.current = null;
      transcriptionTask.current?.abort();
      transcriptionTask.current = controller;
      setIsTranscribing(true);
      setProgress({ kind: "preparing" });
      let assetsMissing = false;

      try {
        const catalog = await getModels();
        if (controller.signal.aborted) return;
        if (!catalog.success || !catalog.data)
          throw catalog.error ? new Error(catalog.error) : new VideoTranscriptionFailure("models");
        const models = catalog.data;
        if (
          requiredModels(selection, models).some(
            id => !models.some(m => m.name === id && m.downloaded)
          )
        ) {
          setOptionsRequest({ initialSelection: selection });
          if (transcriptionTask.current === controller) transcriptionTask.current = null;
          finish();
          return;
        }
        const videoPath = await getVideoLocalPath(controller.signal);
        if (controller.signal.aborted) return;
        if (!videoPath) {
          toast.warning(videoTranscriptionT("notice.notCached"));
          if (transcriptionTask.current === controller) transcriptionTask.current = null;
          finish();
          return;
        }

        setProgress({ kind: "extracting" });
        const extractResult = await extractAudioFromVideo(videoPath);
        if (controller.signal.aborted) return;
        if (!extractResult.success || !extractResult.audioPath) {
          throw extractResult.error
            ? new Error(extractResult.error)
            : new VideoTranscriptionFailure("extract");
        }
        const audioPath = extractResult.audioPath;

        // 长视频分段转录
        const enableLongVideoSegmentation =
          useSettingStore.getState().setting.misc?.transcription?.enableLongVideoSegmentation ??
          true;
        let segmented = false;
        if (enableLongVideoSegmentation) {
          setProgress({ kind: "checking" });
          const segmentCheck = await shouldSegmentAudio(audioPath);
          if (controller.signal.aborted) return;
          if (segmentCheck.success && segmentCheck.shouldSegment) {
            const durationMinutes = Math.round((segmentCheck.duration || 0) / 60);
            setProgress({ kind: "segmented", minutes: durationMinutes });
            segmented = true;
          }
        }
        if (!segmented) setProgress({ kind: "transcribing" });

        const run = {
          signal: controller.signal,
          onProgress: (data: TranscriptionProgress) => {
            if (!controller.signal.aborted) setProgress({ kind: "service", progress: data });
          },
        };
        const result = await (segmented
          ? transcribeAudioSegmented(audioPath, options, run)
          : transcribeAudio(audioPath, options, run));
        if (controller.signal.aborted) return;

        if (!result.success || !result.data) {
          if (result.errorCode === "needs-assets") assetsMissing = true;
          throw result.error
            ? new Error(result.error)
            : new VideoTranscriptionFailure("transcribe");
        }

        const detected = result.data.language || null;
        setDetectedLanguage(detected);
        const wordSegments = result.data.wordSegments;

        if (options.useLLMOptimization && result.data.text.trim() && !wordSegments?.length)
          throw new VideoTranscriptionFailure("words");
        if (options.useLLMOptimization && wordSegments?.length) {
          if (transcriptionTask.current === controller) transcriptionTask.current = null;
          setProgress({ kind: "optimizing" });
          void optimizeAndSave(wordSegments, detected || "auto", selection.keepWords);
          return;
        }

        setProgress({ kind: "saving" });
        await saveTranscript(
          {
            transcript: result.data.text,
            transcriptSegments: result.data.segments,
            transcriptWordSegments: selection.keepWords ? wordSegments : undefined,
          },
          () => !controller.signal.aborted
        );
        if (controller.signal.aborted) return;
        if (transcriptionTask.current === controller) transcriptionTask.current = null;
        finish();
        const notified = notifyAiTask({
          id: `video-transcription:${videoNoteId ?? "current"}`,
          title: aiNotifyText("transcription.doneTitle"),
          body: aiNotifyText("transcription.bodyUntitled"),
          source: aiNotifyText("source.transcription"),
          icon: "audioLines",
          tone: "ok",
          databaseName,
          isOnSurface: isOnVideoSurface,
        });
        if (!notified && isCurrentDatabase(databaseName))
          toast.success(videoTranscriptionT("notice.complete"));
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error("Transcription error:", error);
        const message = assetsMissing
          ? videoTranscriptionT("error.assetsMissing")
          : videoTranscriptionT("error.transcribe", {
              error: videoTranscriptionFailureText(error),
            });
        const download = assetsMissing
          ? {
              label: videoTranscriptionT("action.download"),
              onClick: async () =>
                openAsrAssets(await missingAsrAssets(selection), {
                  reason: videoTranscriptionT("arrival.reason"),
                  readyText: videoTranscriptionT("arrival.ready"),
                  resumeLabel: videoTranscriptionT("arrival.resume"),
                  resume: () => void transcribe(selection),
                }),
            }
          : undefined;
        const notified = notifyAiTask({
          id: `video-transcription:${videoNoteId ?? "current"}`,
          title: aiNotifyText("transcription.failedTitle"),
          body: message,
          source: aiNotifyText("source.transcription"),
          icon: "audioLines",
          tone: "danger",
          sticky: true,
          databaseName,
          isOnSurface: isOnVideoSurface,
          actions: download && [download],
        });
        if (!notified && isCurrentDatabase(databaseName))
          toast.error(
            message,
            download && { action: { ...download, onClick: () => void download.onClick() } }
          );
        if (transcriptionTask.current === controller) transcriptionTask.current = null;
        finish();
      }
    }
  );

  const cancelOptimization = useMemoizedFn(() => {
    optimizationTask.current?.abort();
    optimizationTask.current = null;
    stopOptimization();
    finish();
    toast.info(videoTranscriptionT("notice.cancelled"));
  });

  /** 对已有转录单独重跑 AI 断句（需要词级时间戳） */
  const optimize = useMemoizedFn(() => {
    if (isTranscribing || isSavingSubtitle || subtitleMutation.current?.target === subtitleTarget)
      return;
    const wordSegments = videoNote?.transcriptWordSegments;
    if (!wordSegments?.length) {
      toast.warning(videoTranscriptionT("notice.noWords"));
      return;
    }
    const llmRequirement = checkLLMOptimizationConfig();
    if (!llmRequirement.isConfigured) {
      setLlmConfirm(createVideoLlmConfirm(llmRequirement));
      return;
    }
    lastSubtitleUndo.current = null;
    setIsTranscribing(true);
    setProgress({ kind: "optimizing" });
    // 已保存的旧转录可能没有检测语言，由模型根据原始文本判断。
    void optimizeAndSave(wordSegments, detectedLanguage || "auto");
  });

  const abortOngoingWork = () => {
    transcriptionTask.current?.abort();
    transcriptionTask.current = null;
    optimizationTask.current?.abort();
    optimizationTask.current = null;
    stopOptimization();
    finish();
  };

  const restoreSubtitleSnapshot = useMemoizedFn(async (entry: SubtitleUndo) => {
    if (
      lastSubtitleUndo.current !== entry ||
      !isCurrentSubtitleTarget(entry.target) ||
      subtitleMutation.current?.target === entry.target ||
      !videoNote ||
      !isEqual(transcriptSnapshot(videoNote), entry.imported)
    )
      return;

    const operation = { target: entry.target };
    const canApply = () =>
      isCurrentSubtitleTarget(entry.target) && subtitleMutation.current === operation;
    subtitleMutation.current = operation;
    lastSubtitleUndo.current = null;
    setSubtitleSaveTarget(entry.target);
    try {
      await saveTranscript(entry.snapshot, canApply);
      if (!canApply()) return;
      setDetectedLanguage(entry.detectedLanguage);
      toast.info(videoTranscriptionT("subtitle.undone"));
    } catch (error) {
      console.error("Failed to undo subtitle import:", error);
      if (canApply()) {
        lastSubtitleUndo.current = entry;
        toast.error(videoTranscriptionT("notice.saveFailed"));
      }
    } finally {
      if (subtitleMutation.current === operation) subtitleMutation.current = null;
      setSubtitleSaveTarget(current => (current === entry.target ? null : current));
    }
  });

  const commitSubtitleImport = useMemoizedFn(async (request: PendingSubtitleImport) => {
    const { target, fileName, parsed } = request;
    if (
      !videoNote ||
      !isCurrentSubtitleTarget(target) ||
      request.requestId !== subtitleReadRevision.current ||
      subtitleMutation.current?.target === target
    )
      return;

    const imported: TranscriptPatch = {
      transcript: parsed.text,
      transcriptSegments: parsed.segments,
      transcriptWordSegments: undefined,
    };
    const undoEntry: SubtitleUndo = {
      target,
      snapshot: transcriptSnapshot(videoNote),
      imported,
      detectedLanguage,
    };
    const operation = { target };
    const canApply = () =>
      isCurrentSubtitleTarget(target) && subtitleMutation.current === operation;
    subtitleMutation.current = operation;
    lastSubtitleUndo.current = null;
    setSubtitleSaveTarget(target);
    abortOngoingWork();
    try {
      await saveTranscript(imported, canApply);
      if (!canApply()) return;
      lastSubtitleUndo.current = undoEntry;
      setDetectedLanguage(null);
      setPendingSubtitleImport(current => (current === request ? null : current));
      onSubtitleImported?.();
      const count = parsed.segments.length;
      const number = count.toLocaleString(desktopI18n.getSnapshot(), { useGrouping: false });
      toast.success(videoTranscriptionT("subtitle.imported", { name: fileName, count, number }), {
        action: {
          label: videoTranscriptionT("subtitle.undo"),
          onClick: () => void restoreSubtitleSnapshot(undoEntry),
        },
      });
    } catch (error) {
      console.error("Failed to save imported subtitle:", error);
      if (canApply()) toast.error(videoTranscriptionT("notice.saveFailed"));
    } finally {
      if (subtitleMutation.current === operation) subtitleMutation.current = null;
      setSubtitleSaveTarget(current => (current === target ? null : current));
    }
  });

  const stageSubtitleImport = useMemoizedFn(
    async (target: SubtitleTarget, requestId: number, fileName: string, parsed: ParsedSubtitle) => {
      if (
        !videoNote ||
        !isCurrentSubtitleTarget(target) ||
        requestId !== subtitleReadRevision.current
      )
        return;
      const existingCount = videoNote.transcriptSegments?.length ?? 0;
      const hasTranscript = existingCount > 0 || Boolean(videoNote.transcript?.trim());
      const busy = isTranscribing || !!transcriptionTask.current || !!optimizationTask.current;
      const request: PendingSubtitleImport = {
        target,
        requestId,
        fileName,
        parsed,
        existingCount,
        mode: busy ? "interrupt" : "replace",
      };
      if (busy || hasTranscript) setPendingSubtitleImport(request);
      else await commitSubtitleImport(request);
    }
  );

  const importSubtitleFile = useMemoizedFn(async (file: File) => {
    if (!videoNote || !isCurrentSubtitleTarget(subtitleTarget)) return;
    if (subtitleMutation.current?.target === subtitleTarget) {
      toast.info(videoTranscriptionT("progress.saving"));
      return;
    }
    if (file.size > MAX_SUBTITLE_FILE_BYTES) {
      toast.error(videoTranscriptionT("subtitle.error.tooLarge"));
      return;
    }
    const requestId = ++subtitleReadRevision.current;
    const target = subtitleTarget;
    setPendingSubtitleImport(null);
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      console.error("Failed to read subtitle file:", error);
      if (isCurrentSubtitleTarget(target) && requestId === subtitleReadRevision.current)
        toast.error(videoTranscriptionT("subtitle.error.read"));
      return;
    }
    if (!isCurrentSubtitleTarget(target) || requestId !== subtitleReadRevision.current) return;
    let parsed: ParsedSubtitle;
    try {
      parsed = parseSubtitleBytes(bytes, file.name);
    } catch (error) {
      const code = error instanceof SubtitleParseError ? error.code : "invalid";
      toast.error(videoTranscriptionT(`subtitle.error.${code}`));
      return;
    }
    await stageSubtitleImport(target, requestId, file.name, parsed);
  });

  const importSubtitleFiles = useMemoizedFn(async (files: ArrayLike<File>) => {
    if (files.length > 1) {
      toast.error(videoTranscriptionT("subtitle.error.multiple"));
      return;
    }
    if (files[0]) await importSubtitleFile(files[0]);
  });

  const confirmSubtitleImport = useMemoizedFn(async () => {
    if (pendingSubtitleImport) await commitSubtitleImport(pendingSubtitleImport);
  });

  const cancelSubtitleImport = useMemoizedFn(() => {
    if (subtitleMutation.current?.target === subtitleTarget) return;
    subtitleReadRevision.current++;
    setPendingSubtitleImport(null);
  });

  const undoSubtitleImport = useMemoizedFn(async () => {
    if (!lastSubtitleUndo.current) return;
    await restoreSubtitleSnapshot(lastSubtitleUndo.current);
  });

  return {
    isTranscribing: isTranscribing || isLoadingCaptions || isSavingSubtitle,
    progress: isSavingSubtitle
      ? videoTranscriptionT("progress.saving")
      : isLoadingCaptions
        ? videoTranscriptionT("progress.captions")
        : videoTranscriptionProgressText(progress),
    isOptimizing,
    streamingSegments,
    canOptimize: !!videoNote?.transcriptWordSegments?.length,
    detectedLanguage,
    transcribe,
    optimize,
    cancelOptimization,
    optionsRequest,
    openOptions: () => setOptionsRequest({ initialSelection: defaultTranscriptionSelection() }),
    closeOptions: () => setOptionsRequest(null),
    llmConfirm,
    dismissLlmConfirm: () => setLlmConfirm(null),
    pendingSubtitleImport,
    isSavingSubtitle,
    importSubtitleFile,
    importSubtitleFiles,
    confirmSubtitleImport,
    cancelSubtitleImport,
    undoSubtitleImport,
  };
}
