import type { LocalMediaSource } from "./localMedia";
import { useVideoTranscriptionI18n } from "@/components/VideoNotePanel/video-transcription.i18n";
import {
  createVideoLlmConfirm,
  videoTranscriptionProgressText,
  videoTranscriptionT,
  type VideoTranscriptionProgress,
} from "@/components/VideoNotePanel/video-transcription.binding";
/**
 * 音视频笔记转录流程：取本地文件 → 提取音频 → （长音频分段）转录 → 可选 AI 断句优化 → 落库；
 * 另含字幕文件导入（替换确认、撤销）。取本地文件、写库与平台字幕由各媒体传入，
 * 落库后经 onTranscriptSaved 把新转录回写给宿主。
 */

import {
  localTranscriptionOptions,
  type LocalTranscriptionSelection,
} from "../../../shared/local-transcription";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMemoizedFn } from "ahooks";
import { isEqual } from "lodash";
import { toast } from "@tau/ui";
import { desktopI18n } from "@/app/i18n/runtime";
import {
  MAX_SUBTITLE_FILE_BYTES,
  SubtitleParseError,
  parseSubtitleBytes,
  type ParsedSubtitle,
} from "@/utils/subtitle-parser";
import { isCurrentDatabase, registerActiveSurface } from "@/services/notifications/aiNotify";
import { bindDatabaseCommands, getDatabaseConnection } from "@/services/command-context";
import { useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import useSettingStore from "@/stores/useSettingStore";
import { checkLLMOptimizationConfig, defaultTranscriptionSelection } from "@/utils/transcription";
import { useLLMConfig } from "@/hooks/useLLMConfig";
import type { TranscriptSegment } from "@/types";
import type { MediaNoteKind } from "./types";
import type { MediaTranscriptionSelection } from "@/components/VideoNotePanel/TranscriptionOptionsDialog";
import type { TranscriptSegmentUpdate } from "@/types/media-note";
import { cancelSpeakerTask, speakerTaskKey } from "./speakerTasks";
import { mediaNoteT } from "./binding";

import { transcribeMediaNote, optimizeMediaNoteTranscript } from "./transcription";
import {
  cancelMediaTranscription,
  mediaTranscriptionSnapshot,
  runMediaTranscription,
  subscribeMediaTranscription,
  subscribeMediaTranscriptSaved,
  transcriptionTaskKey,
  type TranscriptPatch,
} from "./transcriptionTasks";
export type { TranscriptPatch } from "./transcriptionTasks";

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
  getRecord: (id: number) => Promise<TranscriptRecord | null>;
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
  getRecord,
  getLocalPath,
  saveTranscript: saveCommand,
  onTranscriptSaved,
  onSubtitleImported,
  useCaptions = noCaptions,
  refineSegments,
  saveSegment,
}: UseMediaNoteTranscriptionOptions) {
  useVideoTranscriptionI18n();
  const optimization = useLLMConfig("transcriptionOptimization");
  const [optionsRequest, setOptionsRequest] = useState<{
    initialSelection: LocalTranscriptionSelection;
  } | null>(null);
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
  const lastSubtitleUndo = useRef<SubtitleUndo | null>(null);
  visibleRecord.current = recordId;
  const transcriptCommands = useMemo(
    () => bindDatabaseCommands({ getRecord, edit: saveSegment }, { databaseName, connectionId }),
    [getRecord, saveSegment, databaseName, connectionId]
  );
  const key = transcriptionTaskKey(media, databaseName, connectionId, recordId);
  const target = recordId === undefined ? null : { media, databaseName, connectionId, recordId };
  const subscribeTask = useCallback(
    (listener: () => void) => subscribeMediaTranscription(key, listener),
    [key]
  );
  const taskState = useSyncExternalStore(subscribeTask, () => mediaTranscriptionSnapshot(key));
  const {
    running: isTranscribing,
    progress,
    isOptimizing,
    streamingSegments,
    detectedLanguage,
  } = taskState;
  const isLoadingCaptions = useCaptions(isTranscribing);
  const applyTranscript = useMemoizedFn(onTranscriptSaved);
  const appliedSave = useRef({ key, revision: 0 });
  if (appliedSave.current.key !== key) appliedSave.current = { key, revision: 0 };

  useEffect(() => {
    if (recordId === undefined) return;
    let active = true;
    const apply = (patch: TranscriptPatch, revision: number) => {
      if (
        !active ||
        visibleRecord.current !== recordId ||
        appliedSave.current.key !== key ||
        !isCurrentDatabase(databaseName) ||
        getDatabaseConnection(databaseName)?.connectionId !== connectionId
      )
        return;
      appliedSave.current = { key, revision };
      applyTranscript(patch);
    };
    const unsubscribe = subscribeMediaTranscriptSaved(key, apply);
    const revision = mediaTranscriptionSnapshot(key).savedRevision;
    // 离页期间保存的结果从原库重读，不在任务表长期保留转录正文。
    if (revision > appliedSave.current.revision) {
      void transcriptCommands
        .getRecord(recordId)
        .then(saved => {
          if (
            saved &&
            mediaTranscriptionSnapshot(key).savedRevision === revision &&
            appliedSave.current.revision < revision
          )
            apply(transcriptSnapshot(saved), revision);
        })
        .catch(error => console.error("Failed to refresh transcript:", error));
    }
    return () => {
      active = false;
      unsubscribe();
    };
  }, [
    key,
    taskState.savedRevision,
    recordId,
    databaseName,
    connectionId,
    transcriptCommands,
    applyTranscript,
  ]);

  const cancelSpeakers = () =>
    cancelSpeakerTask(speakerTaskKey(media, databaseName, connectionId, recordId));

  useEffect(() => {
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

  const saveTranscript = async (
    patch: TranscriptPatch,
    canApply = () => true,
    language = detectedLanguage
  ) => {
    if (!target) throw new Error(videoTranscriptionT("notice.saveFailed"));
    const execution = runMediaTranscription(target, { kind: "saving" }, async task => {
      const commands = bindDatabaseCommands(
        { save: saveCommand },
        { databaseName, connectionId, signal: task.signal }
      );
      const saved = await commands.save(
        target.recordId,
        patch.transcript,
        patch.transcriptSegments,
        patch.transcriptWordSegments
      );
      if (!saved) throw new Error(videoTranscriptionT("notice.saveFailed"));
      if (
        canApply() &&
        visibleRecord.current === recordId &&
        isCurrentDatabase(databaseName) &&
        getDatabaseConnection(databaseName)?.connectionId === connectionId
      )
        task.saved(patch, language);
    });
    if (!execution) throw new Error(videoTranscriptionT("progress.saving"));
    await execution;
  };

  const taskOptions = () =>
    target && {
      target,
      getLocalPath,
      saveTranscript: saveCommand,
      optimization,
      refineSegments,
      onMissingModels: (selection: MediaTranscriptionSelection) => {
        if (isCurrentSubtitleTarget(subtitleTarget))
          setOptionsRequest({ initialSelection: selection });
      },
    };

  const transcribe = useMemoizedFn(
    async (selection: MediaTranscriptionSelection = defaultTranscriptionSelection()) => {
      if (
        !record ||
        mediaTranscriptionSnapshot(key).running ||
        isSavingSubtitle ||
        subtitleMutation.current?.target === subtitleTarget
      )
        return;
      const requirement = checkLLMOptimizationConfig();
      if (localTranscriptionOptions(selection).useLLMOptimization && !requirement.isConfigured) {
        setLlmConfirm(createVideoLlmConfirm(requirement));
        return;
      }
      const options = taskOptions();
      if (!options) return;
      lastSubtitleUndo.current = null;
      await transcribeMediaNote(options, selection);
    }
  );

  const cancelOptimization = useMemoizedFn(() => {
    cancelMediaTranscription(key);
    toast.info(videoTranscriptionT("notice.cancelled"));
  });

  const optimize = useMemoizedFn(() => {
    if (
      mediaTranscriptionSnapshot(key).running ||
      isSavingSubtitle ||
      subtitleMutation.current?.target === subtitleTarget
    )
      return;
    const words = record?.transcriptWordSegments;
    if (!words?.length) {
      toast.warning(videoTranscriptionT("notice.noWords"));
      return;
    }
    const requirement = checkLLMOptimizationConfig();
    if (!requirement.isConfigured) {
      setLlmConfirm(createVideoLlmConfirm(requirement));
      return;
    }
    const options = taskOptions();
    if (!options) return;
    lastSubtitleUndo.current = null;
    void optimizeMediaNoteTranscript(
      options,
      words,
      record?.transcriptSegments ?? [],
      detectedLanguage
    );
  });

  const abortOngoingWork = () => cancelMediaTranscription(key);

  const restoreSubtitleSnapshot = useMemoizedFn(async (entry: SubtitleUndo) => {
    if (
      mediaTranscriptionSnapshot(key).running ||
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
      await saveTranscript(entry.snapshot, canApply, entry.detectedLanguage);
      if (!canApply()) return;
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
      await saveTranscript(imported, canApply, null);
      if (!canApply()) return;
      lastSubtitleUndo.current = undoEntry;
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
      const busy = mediaTranscriptionSnapshot(key).running;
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
