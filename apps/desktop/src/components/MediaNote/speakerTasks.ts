import type { MediaNoteKind } from "./types";

interface SpeakerTask {
  controller: AbortController;
  progress: string;
}

const tasks = new Map<string, SpeakerTask>();
const listeners = new Map<string, Set<() => void>>();
const savedListeners = new Map<string, Set<() => void>>();

export const speakerTaskKey = (
  media: MediaNoteKind,
  databaseName: string,
  connectionId: string | undefined,
  recordId: number | undefined
) => JSON.stringify([media, databaseName.replace(/\.db$/, ""), connectionId, recordId]);

function subscribe(registry: Map<string, Set<() => void>>, key: string, listener: () => void) {
  const entries = registry.get(key) ?? new Set();
  entries.add(listener);
  registry.set(key, entries);
  return () => {
    entries.delete(listener);
    if (!entries.size) registry.delete(key);
  };
}

export const subscribeSpeakerTask = (key: string, listener: () => void) =>
  subscribe(listeners, key, listener);
export const subscribeSpeakerSaved = (key: string, listener: () => void) =>
  subscribe(savedListeners, key, listener);
export const speakerTaskProgress = (key: string) => tasks.get(key)?.progress ?? null;
export const publishSpeakerSaved = (key: string) =>
  savedListeners.get(key)?.forEach(listener => listener());

export function cancelSpeakerTask(key: string) {
  const task = tasks.get(key);
  if (!task) return;
  task.controller.abort();
  tasks.delete(key);
  listeners.get(key)?.forEach(listener => listener());
}

/** 任务随条目而非页面存活；重开抽屉共享进度，同一连接不重复运行。 */
export async function runSpeakerTask(
  key: string,
  progress: string,
  run: (signal: AbortSignal, report: (progress: string) => void) => Promise<void>
) {
  if (tasks.has(key)) return;
  const task = { controller: new AbortController(), progress };
  tasks.set(key, task);
  listeners.get(key)?.forEach(listener => listener());
  try {
    await run(task.controller.signal, value => {
      if (task.controller.signal.aborted || tasks.get(key) !== task) return;
      task.progress = value;
      listeners.get(key)?.forEach(listener => listener());
    });
  } finally {
    if (tasks.get(key) === task) {
      tasks.delete(key);
      listeners.get(key)?.forEach(listener => listener());
    }
  }
}
