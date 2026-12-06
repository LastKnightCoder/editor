import { localMediaPath, releaseLocalMedia, type LocalMediaSource } from "./localMedia";
import type { TranscriptionProgress } from "../../../shared/media-progress";
import { useVideoTranscriptionI18n } from "@/components/VideoNotePanel/video-transcription.i18n";
import {
  createVideoLlmConfirm,
  videoTranscriptionProgressText,
  videoTranscriptionT,
  videoTranscriptionFailureText,
  type VideoTranscriptionProgress,
} from "@/components/VideoNotePanel/video-transcription.binding";
import { VideoTranscriptionFailure } from "@/components/VideoNotePanel/video-transcription-error";
/**
 * 音视频笔记转录流程：取本地文件 → 提取音频 → （长音频分段）转录 → 可选 AI 断句优化 → 落库；
 * 另含字幕文件导入（替换确认、撤销）。取本地文件、写库与平台字幕由各媒体传入，
 * 落库后经 onTranscriptSaved 把新转录回写给宿主。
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
import { useTranscriptionFailureStore } from "@/app/transcriptionFailureStore";
import type { TranscriptionProcessDiagnostics } from "../../../shared/transcription-diagnostics";
import {
  MAX_SUBTITLE_FILE_BYTES,
  SubtitleParseError,
  parseSubtitleBytes,
  type ParsedSubtitle,
} from "@/utils/subtitle-parser";
import { aiNotifyText } from "@/services/notifications/ai.i18n";
import { openMediaNoteTarget } from "@/services/notifications/aiTaskTargets";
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
import {
  transcribeAudio,
  extractAudioFromVideo,
  shouldSegmentAudio,
  transcribeAudioSegmented,
} from "@/commands/transcription";
import { checkLLMOptimizationConfig, defaultTranscriptionSelection } from "@/utils/transcription";
import { missingAsrAssets, openAsrAssets } from "@/services/prerequisites";
import { useLLMConfig } from "@/hooks/useLLMConfig";
import type { TranscriptSegment } from "@/types";
import type { MediaNoteKind } from "./types";
import type { MediaTranscriptionSelection } from "@/components/VideoNotePanel/TranscriptionOptionsDialog";
import { useTranscriptionOptimization } from "@/hooks/useTranscriptionOptimization";
import { preserveSpeakerAssignments } from "./speakers";
import type { TranscriptSegmentUpdate } from "@/types/media-note";
import { cancelSpeakerTask, speakerTaskKey } from "./speakerTasks";
import { mediaNoteT } from "./binding";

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
  recordId: number | undefined;
  databaseName: string;
  connectionId: string | undefined;
}

interface SubtitleUndo {
  target: SubtitleTarget;
  snapshot: TranscriptPatch;
  imported: TranscriptPatch;
  detectedLanguage: string | null;
}

/** 转录落在哪条记录上：视频笔记或音频笔记 */
export interface TranscriptRecord {
  id: number;
  transcript?: string;
  transcriptSegments?: TranscriptSegment[];
  transcriptWordSegments?: TranscriptSegment[];
}

const transcriptSnapshot = (note: TranscriptRecord): TranscriptPatch => ({
  transcript: note.transcript ?? "",
  transcriptSegments: note.transcriptSegments ?? [],
  transcriptWordSegments: note.transcriptWordSegments,
});

export interface UseMediaNoteTranscriptionOptions {
  media: MediaNoteKind;
  record: TranscriptRecord | null;
  /** 取可转录的本地文件路径（可能先下载）；取不到返回 null */
  getLocalPath: (
    signal: AbortSignal,
    report: (progress: VideoTranscriptionProgress) => void
  ) => Promise<LocalMediaSource | null>;
  /** 写库命令，按当前资料库连接绑定后调用 */
  saveTranscript: (
    id: number,
    transcript: string,
    segments: TranscriptSegment[],
    words?: TranscriptSegment[]
  ) => Promise<unknown>;
  onTranscriptSaved: (patch: TranscriptPatch) => void;
  saveSegment?: (payload: TranscriptSegmentUpdate) => Promise<TranscriptRecord | null>;
  onSubtitleImported?: () => void;
  /** 平台字幕读取（视频插件）：参数为是否正在手动转录，返回是否正在读取 */
  useCaptions?: (manualTranscription: boolean) => boolean;
  /**
   * 保存前对转录段再加工（音频笔记的说话人区分）：拿到提取出的音频与本次选择，
   * 返回加工后的段；失败时自行提示并返回原段，不影响转录落库
   */
  refineSegments?: (
    audioPath: string,
    segments: TranscriptSegment[],
    selection: MediaTranscriptionSelection,
    signal: AbortSignal
  ) => Promise<TranscriptSegment[]>;
}

const noCaptions = () => false;

export function useMediaNoteTranscription({
  media,
  record,
  getLocalPath,
  saveTranscript: saveCommand,
  onTranscriptSaved,
  onSubtitleImported,
  useCaptions = noCaptions,
  refineSegments,
  saveSegment,
}: UseMediaNoteTranscriptionOptions) {
  useVideoTranscriptionI18n();
  const {
    provider,
    model,
    thinkingLevel: transcriptionThinkingLevel,
  } = useLLMConfig("transcriptionOptimization");
  const { isOptimizing, streamingSegments, startOptimization, stopOptimization } =
    useTranscriptionOptimization(provider, model, transcriptionThinkingLevel);

  const [isTranscribing, setIsTranscribing] = useState(false);
  const isLoadingCaptions = useCaptions(isTranscribing);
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

  const recordId = record?.id;
  const databaseName = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(databaseName);
  const subtitleTarget = useMemo(
    () => ({ recordId: recordId, databaseName, connectionId }),
    [recordId, databaseName, connectionId]
  );
  const visibleSubtitleTarget = useRef(subtitleTarget);
  visibleSubtitleTarget.current = subtitleTarget;
  const subtitleSurfaceActive = useRef(true);
  const subtitleReadRevision = useRef(0);
  const subtitleMutation = useRef<{ target: SubtitleTarget } | null>(null);
  const [subtitleSaveTarget, setSubtitleSaveTarget] = useState<SubtitleTarget | null>(null);
  const isSavingSubtitle = subtitleSaveTarget === subtitleTarget;
  const visibleRecord = useRef(recordId);
  const transcriptionTask = useRef<AbortController | null>(null);
  const optimizationTask = useRef<AbortController | null>(null);
  const lastSubtitleUndo = useRef<SubtitleUndo | null>(null);
  visibleRecord.current = recordId;
  const transcriptCommands = bindDatabaseCommands(
    { save: saveCommand, getLocalPath, edit: saveSegment },
    { databaseName, connectionId }
  );
  const cancelSpeakers = () =>
    cancelSpeakerTask(speakerTaskKey(media, databaseName, connectionId, recordId));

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
    if (!recordId) return;
    return registerActiveSurface(`${media}-note:${recordId}`);
  }, [media, recordId]);

  const isOnRecordSurface = () =>
    Boolean(recordId) &&
    !useSettingsStore.getState().open &&
    isSurfaceActive(`${media}-note:${recordId}`);

  const notificationId = `${media}-transcription:${databaseName}:${recordId ?? "current"}`;
  const transcriptionText = (
    key: "doneTitle" | "optimizedDoneTitle" | "partialDoneTitle" | "failedTitle" | "bodyUntitled"
  ) => aiNotifyText(`${media === "audio" ? "audioTranscription" : "transcription"}.${key}`);
  const notificationSource = aiNotifyText(
    media === "audio" ? "source.audioTranscription" : "source.transcription"
  );
  const viewAction =
    recordId === undefined
      ? undefined
      : {
          label: aiNotifyText("action.view"),
          primary: true,
          reveal: true,
          onClick: () => openMediaNoteTarget(media, recordId, databaseName),
        };

  const finish = () => {
    setIsTranscribing(false);
    setProgress(null);
  };

  const failureAction = (message: string, diagnostics?: TranscriptionProcessDiagnostics) => ({
    label: videoTranscriptionT("action.details"),
    primary: true,
    reveal: true,
    onClick: () =>
      useTranscriptionFailureStore.getState().open({ databaseName, message, diagnostics }),
  });

  const saveTranscript = async (patch: TranscriptPatch, canApply = () => true) => {
    if (recordId == null) throw new Error(videoTranscriptionT("notice.saveFailed"));
    const saved = await transcriptCommands.save(
      recordId,
      patch.transcript,
      patch.transcriptSegments,
      // 同时保存词级时间戳，以便后续重新 AI 优化
      patch.transcriptWordSegments
    );
    if (!saved) throw new Error(videoTranscriptionT("notice.saveFailed"));
    if (
      canApply() &&
      visibleRecord.current === recordId &&
      isCurrentDatabase(databaseName) &&
      getDatabaseConnection(databaseName)?.connectionId === connectionId
    )
      onTranscriptSaved(patch);
  };

  const optimizeAndSave = async (
    wordSegments: TranscriptSegment[],
    language: string,
    keepWords = true,
    refine?: (segments: TranscriptSegment[], signal: AbortSignal) => Promise<TranscriptSegment[]>
  ) => {
    const controller = new AbortController();
    optimizationTask.current?.abort();
    optimizationTask.current = controller;
    try {
      const result = await startOptimization(wordSegments, language);
      if (!result || controller.signal.aborted) {
        return;
      }
      const segments = refine ? await refine(result.segments, controller.signal) : result.segments;
      if (controller.signal.aborted) return;
      setProgress({ kind: "saving" });
      await saveTranscript(
        {
          transcript: segments.map(segment => segment.text).join(" "),
          transcriptSegments: segments,
          transcriptWordSegments: keepWords ? wordSegments : undefined,
        },
        () => !controller.signal.aborted
      );
      if (controller.signal.aborted) {
        return;
      }
      const notified = notifyAiTask({
        id: notificationId,
        title: transcriptionText(result.error ? "partialDoneTitle" : "optimizedDoneTitle"),
        body: transcriptionText("bodyUntitled"),
        source: notificationSource,
        icon: "audioLines",
        tone: result.error ? "neutral" : "ok",
        databaseName,
        isOnSurface: isOnRecordSurface,
        actions: viewAction ? [viewAction] : undefined,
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
        id: notificationId,
        title: transcriptionText("failedTitle"),
        body: message,
        source: notificationSource,
        icon: "audioLines",
        tone: "danger",
        sticky: true,
        databaseName,
        isOnSurface: isOnRecordSurface,
        actions: [failureAction(message)],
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
    async (selection: MediaTranscriptionSelection = defaultTranscriptionSelection()) => {
      if (
        !record ||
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

      cancelSpeakers();
      const controller = new AbortController();
      lastSubtitleUndo.current = null;
      transcriptionTask.current?.abort();
      transcriptionTask.current = controller;
      setIsTranscribing(true);
      setProgress({ kind: "preparing" });
      let assetsMissing = false;
      let diagnostics: TranscriptionProcessDiagnostics | undefined;
      let localSource: LocalMediaSource | null = null;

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
        localSource = await transcriptCommands.getLocalPath(controller.signal, value => {
          if (!controller.signal.aborted) setProgress(value);
        });
        if (controller.signal.aborted) return;
        if (!localSource) {
          toast.warning(videoTranscriptionT("notice.notCached"));
          if (transcriptionTask.current === controller) transcriptionTask.current = null;
          finish();
          return;
        }

        setProgress({ kind: "extracting" });
        const extractResult =
          typeof localSource !== "string" && localSource.mediaKind === "audio"
            ? { success: true, audioPath: localSource.localPath }
            : await extractAudioFromVideo(localMediaPath(localSource));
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
          diagnostics = result.diagnostics;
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
          const retainedSource = localSource;
          localSource = null;
          void optimizeAndSave(
            wordSegments,
            detected || "auto",
            selection.keepWords,
            refineSegments &&
              ((segments, signal) => refineSegments(audioPath, segments, selection, signal))
          ).finally(() => releaseLocalMedia(retainedSource));
          return;
        }

        const segments = refineSegments
          ? await refineSegments(audioPath, result.data.segments, selection, controller.signal)
          : result.data.segments;
        if (controller.signal.aborted) return;
        setProgress({ kind: "saving" });
        await saveTranscript(
          {
            transcript: result.data.text,
            transcriptSegments: segments,
            transcriptWordSegments: selection.keepWords ? wordSegments : undefined,
          },
          () => !controller.signal.aborted
        );
        if (controller.signal.aborted) return;
        if (transcriptionTask.current === controller) transcriptionTask.current = null;
        finish();
        const notified = notifyAiTask({
          id: notificationId,
          title: transcriptionText("doneTitle"),
          body: transcriptionText("bodyUntitled"),
          source: notificationSource,
          icon: "audioLines",
          tone: "ok",
          databaseName,
          isOnSurface: isOnRecordSurface,
          actions: viewAction ? [viewAction] : undefined,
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
          id: notificationId,
          title: transcriptionText("failedTitle"),
          body: message,
          source: notificationSource,
          icon: "audioLines",
          tone: "danger",
          sticky: true,
          databaseName,
          isOnSurface: isOnRecordSurface,
          actions: [failureAction(message, diagnostics), ...(download ? [download] : [])],
        });
        if (!notified && isCurrentDatabase(databaseName))
          toast.error(
            message,
            download && { action: { ...download, onClick: () => void download.onClick() } }
          );
        if (transcriptionTask.current === controller) transcriptionTask.current = null;
        finish();
      } finally {
        await releaseLocalMedia(localSource);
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
    const wordSegments = record?.transcriptWordSegments;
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
    cancelSpeakers();
    setProgress({ kind: "optimizing" });
    // 已保存的旧转录可能没有检测语言，由模型根据原始文本判断。
    const previous = record?.transcriptSegments ?? [];
    void optimizeAndSave(wordSegments, detectedLanguage || "auto", true, async segments =>
      preserveSpeakerAssignments(segments, previous)
    );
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
      !record ||
      !isEqual(transcriptSnapshot(record), entry.imported)
    )
      return;

    const operation = { target: entry.target };
    const canApply = () =>
      isCurrentSubtitleTarget(entry.target) && subtitleMutation.current === operation;
    subtitleMutation.current = operation;
    lastSubtitleUndo.current = null;
    setSubtitleSaveTarget(entry.target);
    cancelSpeakers();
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
      !record ||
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
      snapshot: transcriptSnapshot(record),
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
    cancelSpeakers();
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
      if (!record || !isCurrentSubtitleTarget(target) || requestId !== subtitleReadRevision.current)
        return;
      const existingCount = record.transcriptSegments?.length ?? 0;
      const hasTranscript = existingCount > 0 || Boolean(record.transcript?.trim());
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
    if (!record || !isCurrentSubtitleTarget(subtitleTarget)) return;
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

  const editSegment = useMemoizedFn(async (segment: TranscriptSegment, text: string) => {
    const edit = transcriptCommands.edit;
    const segments = record?.transcriptSegments;
    const segmentIndex = segments?.indexOf(segment) ?? -1;
    if (!edit || !record || !segments || isTranscribing || isSavingSubtitle) return false;
    if (segmentIndex < 0) {
      toast.info(mediaNoteT("transcript.changed"));
      return false;
    }
    cancelSpeakers();
    try {
      const saved = await edit({ id: record.id, expectedSegments: segments, segmentIndex, text });
      if (!saved) {
        toast.info(mediaNoteT("transcript.changed"));
        return false;
      }
      if (isCurrentSubtitleTarget(subtitleTarget)) onTranscriptSaved(transcriptSnapshot(saved));
      return true;
    } catch (error) {
      console.error("Failed to edit transcript segment:", error);
      toast.error(videoTranscriptionT("notice.saveFailed"));
      return false;
    }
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
    canOptimize: !!record?.transcriptWordSegments?.length,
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
    editSegment: saveSegment ? editSegment : undefined,
  };
}
