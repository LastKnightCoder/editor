import { create } from "zustand";
import { toast } from "@tau/ui";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import { mediaNoteT } from "@/components/MediaNote/binding";
import { getMediaNoteEntry, saveMediaNoteTranscriptIfEmpty } from "@/commands/media-note";
import {
  extractAudioFromVideo,
  shouldSegmentAudio,
  transcribeAudio,
  transcribeAudioSegmented,
  releaseExtractedAudio,
} from "@/commands/transcription";
import { readLibraryFileContext } from "@/commands/library-storage";
import { defaultTranscriptionSelection } from "@/utils/transcription";
import { mediaSourceFingerprint } from "@/utils/mediaNoteSource";
import {
  localTranscriptionOptions,
  type LocalTranscriptionSelection,
} from "../../../shared/local-transcription";
import {
  bindDatabaseCommands,
  getDatabaseConnection,
  subscribeDatabaseConnections,
} from "@/services/command-context";
import { missingAsrAssets, openAsrAssets } from "@/services/prerequisites";
import useSettingStore from "@/stores/useSettingStore";
import type { MediaNoteEntry } from "@/types/media-note";
import {
  mediaTranscriptionSnapshot,
  runMediaTranscription,
  transcriptionTaskKey,
} from "@/components/MediaNote/transcriptionTasks";
import { invalidateMediaNotes } from "@/components/MediaNote/libraryQueries";

export type TranscribeTaskStatus = "queued" | "running" | "failed";
export interface MediaTranscribeTask {
  key: string;
  taskId: string;
  entry: MediaNoteEntry;
  databaseName: string;
  connectionId: string;
  language: string;
  selection: LocalTranscriptionSelection;
  status: TranscribeTaskStatus;
  progress: number;
  error?: string;
}
interface QueueOptions {
  language: string;
  selection?: LocalTranscriptionSelection;
}
interface TranscribeQueueStore {
  tasks: Record<string, MediaTranscribeTask>;
  enqueue: (entries: MediaNoteEntry[], options: QueueOptions) => number;
  cancel: (key: string) => void;
  retry: (entry: MediaNoteEntry) => Promise<void>;
  clearFailed: () => void;
}

const controllers = new Map<string, AbortController>();
let pumping = false;
const sameDatabase = (a: string, b: string) => a.replace(/\.db$/, "") === b.replace(/\.db$/, "");
const connectionIsCurrent = (task: MediaTranscribeTask) =>
  getDatabaseConnection(task.databaseName)?.connectionId === task.connectionId;
const onActiveDatabase = (task: MediaTranscribeTask) =>
  sameDatabase(task.databaseName, useSettingStore.getState().setting.database.active);
const ownsTask = (task: MediaTranscribeTask) =>
  useMediaTranscribeQueue.getState().tasks[task.key]?.taskId === task.taskId;

function updateTask(task: MediaTranscribeTask, patch: Partial<MediaTranscribeTask> | null) {
  useMediaTranscribeQueue.setState(state => {
    if (state.tasks[task.key]?.taskId !== task.taskId) return state;
    const tasks = { ...state.tasks };
    if (patch) tasks[task.key] = { ...tasks[task.key], ...patch };
    else delete tasks[task.key];
    return { tasks };
  });
}

async function pumpQueue() {
  if (pumping) return;
  pumping = true;
  try {
    while (true) {
      const task = Object.values(useMediaTranscribeQueue.getState().tasks).find(
        item => item.status === "queued" && onActiveDatabase(item) && connectionIsCurrent(item)
      );
      if (!task) break;
      const controller = new AbortController();
      controllers.set(task.key, controller);
      const scope = { databaseName: task.databaseName, connectionId: task.connectionId };
      let temporaryAudio: string | undefined;
      let signal = controller.signal;
      updateTask(task, { status: "running", progress: 5, error: undefined });
      try {
        const execution = runMediaTranscription(
          { ...scope, media: task.entry.kind, recordId: task.entry.id },
          { kind: "preparing" },
          async shared => {
            signal = shared.signal;
            const commands = bindDatabaseCommands(
              {
                readLibraryFileContext,
                getMediaNoteEntry,
                saveMediaNoteTranscriptIfEmpty,
                extractAudioFromVideo,
                shouldSegmentAudio,
                transcribeAudio,
                transcribeAudioSegmented,
              },
              scope
            );
            const entry = await commands.getMediaNoteEntry({
              kind: task.entry.kind,
              id: task.entry.id,
            });
            if (!entry || entry.transcriptStatus === "ready") {
              updateTask(task, null);
              return;
            }
            if (
              entry.updateTime !== task.entry.updateTime ||
              entry.contentHash !== task.entry.contentHash ||
              mediaSourceFingerprint(entry.kind, entry.metaInfo) !==
                mediaSourceFingerprint(task.entry.kind, task.entry.metaInfo)
            )
              throw new Error(mediaNoteT("library.transcribe.changed"));
            if ((await missingAsrAssets(task.selection)).length)
              throw new Error(mediaNoteT("library.transcribe.assetsMissing"));
            signal.throwIfAborted();
            let audioPath = entry.sourcePath;
            if (entry.sourceKind === "recording") {
              const context = await commands.readLibraryFileContext(scope);
              const resourcePath = (entry.metaInfo as { resourcePath?: string }).resourcePath;
              audioPath = resourcePath ? resolveLibraryResourcePath(resourcePath, context) : "";
            } else if (entry.sourceKind !== "local" || entry.sourceMissing) audioPath = "";
            if (!audioPath) throw new Error(mediaNoteT("library.transcribe.noLocalSource"));
            if (entry.kind === "video") {
              const extracted = await commands.extractAudioFromVideo(audioPath);
              // 提取 IPC 不能中断；即使取消，也要接收并回收它创建的文件。
              temporaryAudio = extracted.audioPath;
              if (!extracted.success || !temporaryAudio)
                throw new Error(extracted.error || mediaNoteT("library.transcribe.failed"));
              audioPath = temporaryAudio;
            }
            signal.throwIfAborted();
            const options = {
              ...localTranscriptionOptions(task.selection),
              language: task.language,
            };
            const segmentation =
              useSettingStore.getState().setting.misc?.transcription?.enableLongVideoSegmentation ??
              true;
            const check = segmentation ? await commands.shouldSegmentAudio(audioPath) : null;
            signal.throwIfAborted();
            const run = {
              signal: signal,
              onProgress: (data: { fraction?: number }) => {
                shared.update({ progress: { kind: "service", progress: data } });
                if (signal.aborted || typeof data.fraction !== "number" || !ownsTask(task)) return;
                const current = useMediaTranscribeQueue.getState().tasks[task.key];
                updateTask(task, {
                  progress: Math.max(
                    current.progress,
                    Math.min(99, Math.round(data.fraction * 100))
                  ),
                });
              },
            };
            const result = await (check?.success && check.shouldSegment
              ? commands.transcribeAudioSegmented(audioPath, options, run)
              : commands.transcribeAudio(audioPath, options, run));
            signal.throwIfAborted();
            if (!result.success || !result.data)
              throw new Error(
                result.errorCode === "needs-assets"
                  ? mediaNoteT("library.transcribe.assetsMissing")
                  : result.error || mediaNoteT("library.transcribe.failed")
              );
            if (!connectionIsCurrent(task) || !ownsTask(task)) return;
            const saved = await commands.saveMediaNoteTranscriptIfEmpty({
              kind: entry.kind,
              id: entry.id,
              expectedUpdateTime: task.entry.updateTime,
              expectedSource: mediaSourceFingerprint(task.entry.kind, task.entry.metaInfo),
              expectedContentHash: task.entry.contentHash,
              transcript: result.data.text,
              transcriptSegments: result.data.segments,
              transcriptWordSegments: task.selection.keepWords
                ? result.data.wordSegments
                : undefined,
            });
            if (!saved) throw new Error(mediaNoteT("library.transcribe.changed"));
            shared.saved(
              {
                transcript: result.data.text,
                transcriptSegments: result.data.segments,
                transcriptWordSegments: task.selection.keepWords
                  ? result.data.wordSegments
                  : undefined,
              },
              result.data.language || null
            );
            updateTask(task, null);
            invalidateMediaNotes(task.databaseName);
            if (!signal.aborted && onActiveDatabase(task) && connectionIsCurrent(task))
              toast.success(mediaNoteT("library.transcribe.completed", { title: entry.title }));
          },
          controller.signal
        );
        if (execution) await execution;
        else updateTask(task, null);
      } catch (error) {
        if (!connectionIsCurrent(task)) updateTask(task, null);
        else if (signal.aborted) updateTask(task, { status: "queued", progress: 0 });
        else
          updateTask(task, {
            status: "failed",
            progress: 0,
            error: error instanceof Error ? error.message : mediaNoteT("library.transcribe.failed"),
          });
      } finally {
        if (temporaryAudio) {
          await releaseExtractedAudio(temporaryAudio).catch(error =>
            console.warn("临时转写音频清理失败", error)
          );
        }
        if (controllers.get(task.key) === controller) controllers.delete(task.key);
      }
    }
  } finally {
    pumping = false;
  }
}

export const useMediaTranscribeQueue = create<TranscribeQueueStore>((set, get) => ({
  tasks: {},
  enqueue: (entries, options) => {
    const databaseName = useSettingStore.getState().setting.database.active;
    const connectionId = getDatabaseConnection(databaseName)?.connectionId;
    if (!databaseName || !connectionId) return 0;
    const tasks = { ...get().tasks };
    let added = 0;
    for (const entry of entries) {
      if (
        entry.transcriptStatus === "ready" ||
        mediaTranscriptionSnapshot(
          transcriptionTaskKey(entry.kind, databaseName, connectionId, entry.id)
        ).running
      )
        continue;
      const key = JSON.stringify([databaseName.replace(/\.db$/, ""), connectionId, entry.key]);
      if (tasks[key] && tasks[key].status !== "failed") continue;
      tasks[key] = {
        key,
        taskId: crypto.randomUUID(),
        entry,
        databaseName,
        connectionId,
        language: options.language || "auto",
        selection: { ...(options.selection ?? defaultTranscriptionSelection()), optimize: false },
        status: "queued",
        progress: 0,
      };
      added++;
    }
    if (added) {
      set({ tasks });
      void pumpQueue();
    }
    return added;
  },
  cancel: key => {
    controllers.get(key)?.abort();
    set(state => {
      const tasks = { ...state.tasks };
      delete tasks[key];
      return { tasks };
    });
  },
  retry: async entry => {
    const databaseName = useSettingStore.getState().setting.database.active;
    const connectionId = getDatabaseConnection(databaseName)?.connectionId;
    if (!databaseName || !connectionId) return;
    const previous = Object.values(get().tasks).find(
      task =>
        task.entry.key === entry.key &&
        task.connectionId === connectionId &&
        sameDatabase(task.databaseName, databaseName)
    );
    if (previous && previous.status !== "failed") return;
    const current = () =>
      sameDatabase(databaseName, useSettingStore.getState().setting.database.active) &&
      getDatabaseConnection(databaseName)?.connectionId === connectionId &&
      (!previous || ownsTask(previous));
    let latest: MediaNoteEntry | null;
    try {
      const commands = bindDatabaseCommands({ getMediaNoteEntry }, { databaseName, connectionId });
      latest = await commands.getMediaNoteEntry({ kind: entry.kind, id: entry.id });
    } catch (error) {
      if (previous && current())
        updateTask(previous, {
          error: error instanceof Error ? error.message : mediaNoteT("library.transcribe.failed"),
        });
      return;
    }
    if (!current()) return;
    if (!latest || latest.transcriptStatus === "ready") {
      if (previous) updateTask(previous, null);
      return;
    }
    const selection = previous?.selection ?? defaultTranscriptionSelection();
    const missing = await missingAsrAssets(selection);
    if (!current()) return;
    if (missing.length) {
      openAsrAssets(missing, {
        resume: () => {
          if (current()) void get().retry(entry);
        },
      });
      return;
    }
    get().enqueue([latest], { language: previous?.language ?? "auto", selection });
  },
  clearFailed: () =>
    set(state => ({
      tasks: Object.fromEntries(
        Object.entries(state.tasks).filter(([, task]) => task.status !== "failed")
      ),
    })),
}));

function resumeQueue() {
  for (const task of Object.values(useMediaTranscribeQueue.getState().tasks)) {
    if (!connectionIsCurrent(task)) {
      controllers.get(task.key)?.abort();
      updateTask(task, null);
    } else if (!onActiveDatabase(task)) controllers.get(task.key)?.abort();
  }
  void pumpQueue();
}
const stopSettingsListener = useSettingStore.subscribe((state, previous) => {
  if (state.setting.database.active !== previous.setting.database.active) resumeQueue();
});
const stopConnectionsListener = subscribeDatabaseConnections(resumeQueue);
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    stopSettingsListener();
    stopConnectionsListener();
    for (const controller of controllers.values()) controller.abort();
  });
