import type { TranscriptSegment } from "@/types";
import type { VideoTranscriptionProgress } from "@/components/VideoNotePanel/video-transcription.binding";
import type { StreamingTranscriptSegment } from "@/services/transcription-optimization";
import { getDatabaseConnection, subscribeDatabaseConnections } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import type { MediaNoteKind } from "./types";

export interface TranscriptPatch {
  transcript: string;
  transcriptSegments: TranscriptSegment[];
  transcriptWordSegments?: TranscriptSegment[];
}

export interface MediaTranscriptionTarget {
  media: MediaNoteKind;
  databaseName: string;
  connectionId: string | undefined;
  recordId: number;
}

interface TranscriptionSnapshot {
  running: boolean;
  progress: VideoTranscriptionProgress | null;
  isOptimizing: boolean;
  streamingSegments: StreamingTranscriptSegment[];
  detectedLanguage: string | null;
  savedRevision: number;
}

export interface MediaTranscriptionRun {
  signal: AbortSignal;
  update: (patch: Partial<TranscriptionSnapshot>) => void;
  saved: (patch: TranscriptPatch, language?: string | null) => void;
}

const idleSnapshot: TranscriptionSnapshot = {
  running: false,
  progress: null,
  isOptimizing: false,
  streamingSegments: [],
  detectedLanguage: null,
  savedRevision: 0,
};
const snapshots = new Map<
  string,
  { target: MediaTranscriptionTarget; snapshot: TranscriptionSnapshot }
>();
const tasks = new Map<string, { target: MediaTranscriptionTarget; controller: AbortController }>();
const listeners = new Map<string, Set<() => void>>();
type SavedListener = (patch: TranscriptPatch, revision: number) => void;
const savedListeners = new Map<string, Set<SavedListener>>();
const databaseKey = (name: string) => name.replace(/\.db$/, "");

export const transcriptionTaskKey = (
  media: MediaNoteKind,
  databaseName: string,
  connectionId: string | undefined,
  recordId: number | undefined
) => JSON.stringify([media, databaseKey(databaseName), connectionId, recordId]);

const targetKey = (target: MediaTranscriptionTarget) =>
  transcriptionTaskKey(target.media, target.databaseName, target.connectionId, target.recordId);
const emit = (key: string) => listeners.get(key)?.forEach(listener => listener());
export const mediaTranscriptionSnapshot = (key: string) =>
  snapshots.get(key)?.snapshot ?? idleSnapshot;

function subscribe<T>(registry: Map<string, Set<T>>, key: string, listener: T) {
  const entries = registry.get(key) ?? new Set<T>();
  entries.add(listener);
  registry.set(key, entries);
  return () => {
    entries.delete(listener);
    if (!entries.size) registry.delete(key);
  };
}

export const subscribeMediaTranscription = (key: string, listener: () => void) =>
  subscribe(listeners, key, listener);
export const subscribeMediaTranscriptSaved = (key: string, listener: SavedListener) =>
  subscribe(savedListeners, key, listener);

function publishMediaTranscriptSaved(
  target: MediaTranscriptionTarget,
  patch: TranscriptPatch,
  detectedLanguage: string | null = null
) {
  const key = targetKey(target);
  const snapshot = mediaTranscriptionSnapshot(key);
  const savedRevision = snapshot.savedRevision + 1;
  snapshots.set(key, { target, snapshot: { ...snapshot, savedRevision, detectedLanguage } });
  savedListeners.get(key)?.forEach(listener => listener(patch, savedRevision));
  emit(key);
}

export function cancelMediaTranscription(key: string) {
  const task = tasks.get(key);
  if (!task) return;
  task.controller.abort();
  tasks.delete(key);
  const snapshot = mediaTranscriptionSnapshot(key);
  snapshots.set(key, {
    target: task.target,
    snapshot: {
      ...idleSnapshot,
      detectedLanguage: snapshot.detectedLanguage,
      savedRevision: snapshot.savedRevision,
    },
  });
  emit(key);
}

/** 页面只订阅任务；同一条目的单条与批量入口共享执行权。 */
export function runMediaTranscription(
  target: MediaTranscriptionTarget,
  progress: VideoTranscriptionProgress,
  run: (task: MediaTranscriptionRun) => Promise<void>,
  signal?: AbortSignal
): Promise<void> | null {
  signal?.throwIfAborted();
  const key = targetKey(target);
  if (tasks.has(key)) return null;
  const task = { target, controller: new AbortController() };
  tasks.set(key, task);
  snapshots.set(key, {
    target,
    snapshot: {
      ...mediaTranscriptionSnapshot(key),
      running: true,
      progress,
      streamingSegments: [],
    },
  });
  emit(key);
  const ownsTask = () => tasks.get(key) === task && !task.controller.signal.aborted;
  const cancel = () => {
    if (tasks.get(key) === task) cancelMediaTranscription(key);
  };
  signal?.addEventListener("abort", cancel, { once: true });
  return Promise.resolve()
    .then(() => {
      if (task.controller.signal.aborted) return;
      return run({
        signal: task.controller.signal,
        update: patch => {
          if (!ownsTask()) return;
          snapshots.set(key, {
            target,
            snapshot: { ...mediaTranscriptionSnapshot(key), ...patch },
          });
          emit(key);
        },
        saved: (patch, language) => {
          if (ownsTask()) publishMediaTranscriptSaved(target, patch, language);
        },
      });
    })
    .finally(() => {
      signal?.removeEventListener("abort", cancel);
      if (tasks.get(key) !== task) return;
      tasks.delete(key);
      const snapshot = mediaTranscriptionSnapshot(key);
      snapshots.set(key, {
        target,
        snapshot: {
          ...idleSnapshot,
          detectedLanguage: snapshot.detectedLanguage,
          savedRevision: snapshot.savedRevision,
        },
      });
      emit(key);
    });
}

function discardStaleTasks() {
  const active = databaseKey(useSettingStore.getState().setting.database.active);
  for (const [key, { target }] of snapshots) {
    if (
      databaseKey(target.databaseName) !== active ||
      getDatabaseConnection(target.databaseName)?.connectionId !== target.connectionId
    ) {
      cancelMediaTranscription(key);
      snapshots.delete(key);
      emit(key);
    }
  }
}

const stopConnectionsListener = subscribeDatabaseConnections(discardStaleTasks);
const stopSettingsListener = useSettingStore.subscribe((state, previous) => {
  if (state.setting.database.active !== previous.setting.database.active) discardStaleTasks();
});
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    stopConnectionsListener();
    stopSettingsListener();
    for (const key of tasks.keys()) cancelMediaTranscription(key);
  });
