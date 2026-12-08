import { toast } from "@tau/ui";
import { useSettingsStore } from "@/app/settingsStore";
import { useTranscriptionFailureStore } from "@/app/transcriptionFailureStore";
import { getModels } from "@/commands/model-downloader";
import {
  extractAudioFromVideo,
  releaseExtractedAudio,
  shouldSegmentAudio,
  transcribeAudio,
  transcribeAudioSegmented,
} from "@/commands/transcription";
import {
  videoTranscriptionFailureText,
  videoTranscriptionT,
  type VideoTranscriptionProgress,
} from "@/components/VideoNotePanel/video-transcription.binding";
import { VideoTranscriptionFailure } from "@/components/VideoNotePanel/video-transcription-error";
import type { MediaTranscriptionSelection } from "@/components/VideoNotePanel/TranscriptionOptionsDialog";
import { bindDatabaseCommands, getDatabaseConnection } from "@/services/command-context";
import { aiNotifyText } from "@/services/notifications/ai.i18n";
import {
  isCurrentDatabase,
  isSurfaceActive,
  notifyAiTask,
} from "@/services/notifications/aiNotify";
import { openMediaNoteTarget } from "@/services/notifications/aiTaskTargets";
import { missingAsrAssets, openAsrAssets } from "@/services/prerequisites";
import {
  optimizeTranscription,
  type TranscriptionOptimizationConfig,
} from "@/services/transcription-optimization";
import useSettingStore from "@/stores/useSettingStore";
import type { TranscriptSegment } from "@/types";
import { localTranscriptionOptions, requiredModels } from "../../../shared/local-transcription";
import type { TranscriptionProgress } from "../../../shared/media-progress";
import type { TranscriptionProcessDiagnostics } from "../../../shared/transcription-diagnostics";
import { localMediaPath, releaseLocalMedia, type LocalMediaSource } from "./localMedia";
import { preserveSpeakerAssignments } from "./speakers";
import { cancelSpeakerTask, speakerTaskKey } from "./speakerTasks";
import {
  runMediaTranscription,
  type MediaTranscriptionRun,
  type MediaTranscriptionTarget,
  type TranscriptPatch,
} from "./transcriptionTasks";

export interface MediaNoteTranscriptionOptions {
  target: MediaTranscriptionTarget;
  getLocalPath: (
    signal: AbortSignal,
    report: (progress: VideoTranscriptionProgress) => void
  ) => Promise<LocalMediaSource | null>;
  saveTranscript: (
    id: number,
    transcript: string,
    segments: TranscriptSegment[],
    words?: TranscriptSegment[]
  ) => Promise<unknown>;
  optimization: TranscriptionOptimizationConfig;
  onMissingModels: (selection: MediaTranscriptionSelection) => void;
  refineSegments?: (
    audioPath: string,
    segments: TranscriptSegment[],
    selection: MediaTranscriptionSelection,
    signal: AbortSignal
  ) => Promise<TranscriptSegment[]>;
}

function notifications(target: MediaTranscriptionTarget) {
  const { media, databaseName, connectionId, recordId } = target;
  const current = () =>
    isCurrentDatabase(databaseName) &&
    getDatabaseConnection(databaseName)?.connectionId === connectionId;
  const text = (
    key: "doneTitle" | "optimizedDoneTitle" | "partialDoneTitle" | "failedTitle" | "bodyUntitled"
  ) => aiNotifyText(`${media === "audio" ? "audioTranscription" : "transcription"}.${key}`);
  const base = {
    id: `${media}-transcription:${databaseName}:${recordId}`,
    source: aiNotifyText(media === "audio" ? "source.audioTranscription" : "source.transcription"),
    icon: "audioLines" as const,
    databaseName,
    isOnSurface: () =>
      !useSettingsStore.getState().open && isSurfaceActive(`${media}-note:${recordId}`),
  };
  return {
    done: (optimized = false, partial = false) => {
      if (!current()) return;
      const notified = notifyAiTask({
        ...base,
        title: text(partial ? "partialDoneTitle" : optimized ? "optimizedDoneTitle" : "doneTitle"),
        body: text("bodyUntitled"),
        tone: partial ? "neutral" : "ok",
        actions: [
          {
            label: aiNotifyText("action.view"),
            primary: true,
            reveal: true,
            onClick: () => openMediaNoteTarget(media, recordId, databaseName),
          },
        ],
      });
      if (!notified) {
        if (partial) toast.warning(videoTranscriptionT("notice.partialOptimization"));
        else
          toast.success(
            videoTranscriptionT(optimized ? "notice.optimizedComplete" : "notice.complete")
          );
      }
    },
    failed: (
      message: string,
      diagnostics?: TranscriptionProcessDiagnostics,
      download?: { label: string; onClick: () => Promise<void> }
    ) => {
      if (!current()) return;
      const notified = notifyAiTask({
        ...base,
        title: text("failedTitle"),
        body: message,
        tone: "danger",
        sticky: true,
        actions: [
          {
            label: videoTranscriptionT("action.details"),
            primary: true,
            reveal: true,
            onClick: () =>
              useTranscriptionFailureStore.getState().open({ databaseName, message, diagnostics }),
          },
          ...(download ? [download] : []),
        ],
      });
      if (!notified)
        toast.error(
          message,
          download && { action: { ...download, onClick: () => void download.onClick() } }
        );
    },
  };
}

function taskCommands(options: MediaNoteTranscriptionOptions) {
  return bindDatabaseCommands(
    {
      getModels,
      getLocalPath: options.getLocalPath,
      save: options.saveTranscript,
      extractAudioFromVideo,
      shouldSegmentAudio,
      transcribeAudio,
      transcribeAudioSegmented,
    },
    options.target
  );
}

async function saveTranscript(
  options: MediaNoteTranscriptionOptions,
  task: MediaTranscriptionRun,
  patch: TranscriptPatch,
  language: string | null
) {
  task.signal.throwIfAborted();
  task.update({ progress: { kind: "saving" }, isOptimizing: false });
  const saved = await taskCommands(options).save(
    options.target.recordId,
    patch.transcript,
    patch.transcriptSegments,
    patch.transcriptWordSegments
  );
  task.signal.throwIfAborted();
  if (!saved) throw new Error(videoTranscriptionT("notice.saveFailed"));
  task.saved(patch, language);
}

async function optimizeAndSave(
  options: MediaNoteTranscriptionOptions,
  task: MediaTranscriptionRun,
  words: TranscriptSegment[],
  language: string | null,
  keepWords: boolean,
  refine?: (segments: TranscriptSegment[]) => Promise<TranscriptSegment[]>
) {
  task.update({ isOptimizing: true, progress: { kind: "optimizing" } });
  const result = await optimizeTranscription(
    options.optimization,
    words,
    language || "auto",
    task.signal,
    streamingSegments => task.update({ streamingSegments })
  );
  if (!result || task.signal.aborted) return;
  task.update({ isOptimizing: false });
  const segments = refine ? await refine(result.segments) : result.segments;
  await saveTranscript(
    options,
    task,
    {
      transcript: segments.map(segment => segment.text).join(" "),
      transcriptSegments: segments,
      transcriptWordSegments: keepWords ? words : undefined,
    },
    language
  );
  notifications(options.target).done(true, Boolean(result.error));
}

export function transcribeMediaNote(
  options: MediaNoteTranscriptionOptions,
  selection: MediaTranscriptionSelection
) {
  return runMediaTranscription(options.target, { kind: "preparing" }, async task => {
    const { target, refineSegments } = options;
    cancelSpeakerTask(
      speakerTaskKey(target.media, target.databaseName, target.connectionId, target.recordId)
    );
    const commands = taskCommands(options);
    let localSource: LocalMediaSource | null = null;
    let extractedAudio: string | undefined;
    let assetsMissing = false;
    let diagnostics: TranscriptionProcessDiagnostics | undefined;
    try {
      const catalog = await commands.getModels();
      task.signal.throwIfAborted();
      if (!catalog.success || !catalog.data)
        throw catalog.error ? new Error(catalog.error) : new VideoTranscriptionFailure("models");
      if (
        requiredModels(selection, catalog.data).some(
          id => !catalog.data?.some(model => model.name === id && model.downloaded)
        )
      ) {
        options.onMissingModels(selection);
        return;
      }
      localSource = await commands.getLocalPath(task.signal, progress => task.update({ progress }));
      task.signal.throwIfAborted();
      if (!localSource) {
        toast.warning(videoTranscriptionT("notice.notCached"));
        return;
      }
      task.update({ progress: { kind: "extracting" } });
      const alreadyAudio = typeof localSource !== "string" && localSource.mediaKind === "audio";
      const extract = alreadyAudio
        ? { success: true, audioPath: localMediaPath(localSource) }
        : await commands.extractAudioFromVideo(localMediaPath(localSource));
      if (!alreadyAudio) extractedAudio = extract.audioPath;
      task.signal.throwIfAborted();
      if (!extract.success || !extract.audioPath)
        throw extract.error ? new Error(extract.error) : new VideoTranscriptionFailure("extract");
      const audioPath = extract.audioPath;
      let segmented = false;
      if (
        useSettingStore.getState().setting.misc?.transcription?.enableLongVideoSegmentation ??
        true
      ) {
        task.update({ progress: { kind: "checking" } });
        const check = await commands.shouldSegmentAudio(audioPath);
        task.signal.throwIfAborted();
        if (check.success && check.shouldSegment) {
          segmented = true;
          task.update({
            progress: { kind: "segmented", minutes: Math.round((check.duration || 0) / 60) },
          });
        }
      }
      if (!segmented) task.update({ progress: { kind: "transcribing" } });
      const run = {
        signal: task.signal,
        onProgress: (progress: TranscriptionProgress) =>
          task.update({ progress: { kind: "service", progress } }),
      };
      const transcriptionOptions = localTranscriptionOptions(selection);
      const result = await (segmented
        ? commands.transcribeAudioSegmented(audioPath, transcriptionOptions, run)
        : commands.transcribeAudio(audioPath, transcriptionOptions, run));
      task.signal.throwIfAborted();
      if (!result.success || !result.data) {
        assetsMissing = result.errorCode === "needs-assets";
        diagnostics = result.diagnostics;
        throw result.error ? new Error(result.error) : new VideoTranscriptionFailure("transcribe");
      }
      const language = result.data.language || null;
      task.update({ detectedLanguage: language });
      const words = result.data.wordSegments;
      if (transcriptionOptions.useLLMOptimization && result.data.text.trim() && !words?.length)
        throw new VideoTranscriptionFailure("words");
      const refine =
        refineSegments &&
        ((segments: TranscriptSegment[]) =>
          refineSegments(audioPath, segments, selection, task.signal));
      if (transcriptionOptions.useLLMOptimization && words?.length) {
        await optimizeAndSave(options, task, words, language, selection.keepWords, refine);
      } else {
        const segments = refine ? await refine(result.data.segments) : result.data.segments;
        await saveTranscript(
          options,
          task,
          {
            transcript: result.data.text,
            transcriptSegments: segments,
            transcriptWordSegments: selection.keepWords ? words : undefined,
          },
          language
        );
        notifications(target).done();
      }
    } catch (error) {
      if (task.signal.aborted) return;
      console.error("Transcription error:", error);
      const download = assetsMissing
        ? {
            label: videoTranscriptionT("action.download"),
            onClick: async () =>
              openAsrAssets(await missingAsrAssets(selection), {
                reason: videoTranscriptionT("arrival.reason"),
                readyText: videoTranscriptionT("arrival.ready"),
                resumeLabel: videoTranscriptionT("arrival.resume"),
                resume: () => {
                  if (
                    getDatabaseConnection(target.databaseName)?.connectionId ===
                      target.connectionId &&
                    isCurrentDatabase(target.databaseName)
                  )
                    void transcribeMediaNote(options, selection);
                },
              }),
          }
        : undefined;
      notifications(target).failed(
        assetsMissing
          ? videoTranscriptionT("error.assetsMissing")
          : videoTranscriptionT("error.transcribe", {
              error: videoTranscriptionFailureText(error),
            }),
        diagnostics,
        download
      );
    } finally {
      await releaseLocalMedia(localSource);
      if (extractedAudio)
        await releaseExtractedAudio(extractedAudio).catch(error =>
          console.warn("临时转写音频清理失败", error)
        );
    }
  });
}

export function optimizeMediaNoteTranscript(
  options: MediaNoteTranscriptionOptions,
  words: TranscriptSegment[],
  previous: TranscriptSegment[],
  language: string | null
) {
  return runMediaTranscription(options.target, { kind: "optimizing" }, async task => {
    const { target } = options;
    cancelSpeakerTask(
      speakerTaskKey(target.media, target.databaseName, target.connectionId, target.recordId)
    );
    try {
      await optimizeAndSave(options, task, words, language, true, async segments =>
        preserveSpeakerAssignments(segments, previous)
      );
    } catch (error) {
      if (task.signal.aborted) return;
      console.error("Failed to save optimized transcript:", error);
      notifications(target).failed(videoTranscriptionT("notice.saveFailed"));
    }
  });
}
