import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { MediaNoteEntry } from "@/types/media-note";

const io = vi.hoisted(() => ({
  assets: vi.fn(),
  openAssets: vi.fn(),
  remove: vi.fn(),
  success: vi.fn(),
  listeners: new Set<(event: unknown, value: unknown) => void>(),
}));
vi.mock("@tau/ui", () => ({ toast: { success: io.success } }));
vi.mock("@/services/prerequisites", () => ({
  missingAsrAssets: io.assets,
  openAsrAssets: io.openAssets,
}));
vi.mock("@/commands/module-init", () => ({ ensureModule: async () => undefined }));
vi.mock("@/components/MediaNote/libraryQueries", () => ({ invalidateMediaNotes: () => undefined }));
vi.mock("@/stores/useSettingStore", async () => {
  const { create } = await import("zustand");
  return {
    default: create(() => ({
      setting: {
        database: { active: "A" },
        misc: { transcription: { enableLongVideoSegmentation: false } },
      },
    })),
  };
});
import settings from "@/stores/useSettingStore";
import {
  mediaTranscriptionSnapshot,
  runMediaTranscription,
  subscribeMediaTranscriptSaved,
  transcriptionTaskKey,
} from "@/components/MediaNote/transcriptionTasks";
import { rememberDatabaseConnection, updateDatabaseConnection } from "@/services/command-context";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
interface Request {
  taskId: string;
  databaseName: string;
  connectionId: string;
  gate: ReturnType<typeof deferred<unknown>>;
}
let queue: typeof import("../transcribeQueue").useMediaTranscribeQueue;
let runs: Request[];
let writes: Array<{ databaseName: string; connectionId: string; transcript: string; id: number }>;
let extraction: ReturnType<typeof deferred<unknown>> | undefined;
let saveConflict: boolean;
let saveGate: ReturnType<typeof deferred<void>> | undefined;
let entry: MediaNoteEntry;
let entryDeleted: boolean;

beforeAll(async () => {
  window.electron = {
    platform: "darwin",
    on: (_channel: string, listener: (event: unknown, value: unknown) => void) =>
      io.listeners.add(listener),
    off: (_channel: string, listener: (event: unknown, value: unknown) => void) =>
      io.listeners.delete(listener),
    invoke: async (channel: string, ...args: unknown[]) => {
      const scope = args.at(-1) as { toolDatabaseName?: string; toolDatabaseConnection?: string };
      if (channel === "media-note:get")
        return entryDeleted ? null : { ...entry, ...(args[0] as object) };
      if (channel === "transcription-extract-audio-from-video")
        return (
          extraction?.promise ?? { success: true, audioPath: "/tmp/media-queue-extracted.mp3" }
        );
      if (channel === "transcribe-audio") {
        const gate = deferred<unknown>();
        runs.push({
          taskId: String(args[2]),
          databaseName: scope.toolDatabaseName ?? "",
          connectionId: scope.toolDatabaseConnection ?? "",
          gate,
        });
        return gate.promise;
      }
      if (channel === "media-note:save-transcript-if-empty") {
        if (saveConflict) return null;
        const payload = args[0] as { id: number; transcript: string };
        writes.push({
          ...payload,
          databaseName: scope.toolDatabaseName ?? "",
          connectionId: scope.toolDatabaseConnection ?? "",
        });
        await saveGate?.promise;
        return { ...entry, transcriptStatus: "ready" };
      }
      if (channel === "transcription-cancel") return undefined;
      if (channel === "transcription-release-extracted-audio") {
        expect(scope?.toolDatabaseName).toBeUndefined();
        return io.remove(args[0]);
      }
      throw new Error(`Unexpected queue transport: ${channel}`);
    },
  } as unknown as ElectronAPI;
  queue = (await import("../transcribeQueue")).useMediaTranscribeQueue;
});
function activate(databaseName: string) {
  rememberDatabaseConnection({ databaseName, connectionId: `${databaseName}-1` });
  settings.setState(state => ({
    setting: { ...state.setting, database: { ...state.setting.database, active: databaseName } },
  }));
}
beforeEach(() => {
  runs = [];
  writes = [];
  extraction = undefined;
  saveConflict = false;
  saveGate = undefined;
  entryDeleted = false;
  io.assets.mockReset().mockResolvedValue([]);
  io.openAssets.mockReset();
  io.success.mockReset();
  io.remove.mockReset().mockResolvedValue(undefined);
  entry = {
    key: "audio:1",
    kind: "audio",
    id: 1,
    title: "original",
    author: "",
    venue: "",
    memo: "",
    tags: [],
    watchStatus: "unwatched",
    prevWatchStatus: "watching",
    durationMs: null,
    lastPositionMs: 0,
    lastOpenTime: null,
    createTime: 1,
    updateTime: 1,
    sourceKind: "local",
    sourceLabel: "",
    sourcePath: "/source.wav",
    sourceMissing: false,
    coverPath: "",
    contentHash: "",
    transcriptStatus: "none",
    noteCount: 0,
    speakers: [],
    linkedProjects: [],
    metaInfo: { type: "local", filePath: "/source.wav" },
  };
  queue.setState({ tasks: {} });
  activate("A");
});
afterEach(async () => {
  for (const task of Object.values(queue.getState().tasks)) queue.getState().cancel(task.key);
  extraction?.resolve({ success: true, audioPath: "/tmp/media-queue-extracted.mp3" });
  saveGate?.resolve();
  for (const run of runs)
    run.gate.resolve({ success: false, error: "cancelled", errorCode: "cancelled" });
  await vi.waitFor(() => expect(io.listeners.size).toBe(0));
});
const waitForRun = (count: number) => vi.waitFor(() => expect(runs).toHaveLength(count));
function finish(index: number, text = "saved") {
  runs[index].gate.resolve({
    success: true,
    data: { text, segments: [{ start: 1000, end: 2000, text }] },
  });
}

it("取消后立即重入，旧任务的迟到异常不能移除或推进新任务", async () => {
  queue.getState().enqueue([entry], { language: "auto" });
  await waitForRun(1);
  const old = Object.values(queue.getState().tasks)[0];
  queue.getState().cancel(old.key);
  expect(queue.getState().enqueue([entry], { language: "auto" })).toBe(1);
  runs[0].gate.resolve({ success: true, data: { text: "old", segments: [] } });
  await waitForRun(2);
  const current = Object.values(queue.getState().tasks)[0];
  expect(current.taskId).not.toBe(old.taskId);
  for (const listener of io.listeners) listener({}, { taskId: runs[0].taskId, fraction: 0.9 });
  expect(Object.values(queue.getState().tasks)[0].progress).toBe(5);
  finish(1, "new");
  await vi.waitFor(() => expect(queue.getState().tasks).toEqual({}));
  expect(writes.map(write => write.transcript)).toEqual(["new"]);
});

it("不同库同号任务独立排队，切回原库后自动恢复等待任务", async () => {
  queue.getState().enqueue([entry, { ...entry, id: 2, key: "audio:2" }], { language: "auto" });
  await waitForRun(1);
  activate("B");
  expect(queue.getState().enqueue([entry], { language: "auto" })).toBe(1);
  finish(0, "cancelled A");
  await waitForRun(2);
  expect(runs[1].databaseName).toBe("B");
  finish(1, "B");
  await vi.waitFor(() => expect(writes.map(write => write.transcript)).toEqual(["B"]));
  activate("A");
  await waitForRun(3);
  finish(2, "A one");
  await waitForRun(4);
  finish(3, "A two");
  await vi.waitFor(() => expect(queue.getState().tasks).toEqual({}));
  expect(writes.map(write => [write.databaseName, write.id])).toEqual([
    ["B", 1],
    ["A", 1],
    ["A", 2],
  ]);
});

it("提取期间同库连接换代，旧结果不写入新连接且临时音频仍释放", async () => {
  entry = {
    ...entry,
    key: "video:1",
    kind: "video",
    sourcePath: "/source.mp4",
    metaInfo: { type: "local", filePath: "/source.mp4" },
  };
  extraction = deferred();
  queue.getState().enqueue([entry], { language: "auto" });
  await vi.waitFor(() => expect(Object.values(queue.getState().tasks)[0]?.status).toBe("running"));
  // 等待前置条件通过，保证覆盖的是提取在途而非尚未开始的任务。
  await vi.waitFor(() => expect(io.assets).toHaveBeenCalled());
  updateDatabaseConnection({ databaseName: "A", connectionId: "A-2" });
  extraction.resolve({ success: true, audioPath: "/tmp/old-generation.mp3" });
  await vi.waitFor(() => expect(io.remove).toHaveBeenCalledWith("/tmp/old-generation.mp3"));
  expect(runs).toEqual([]);
  expect(writes).toEqual([]);
  expect(queue.getState().tasks).toEqual({});
  extraction = undefined;
  queue.getState().enqueue([entry], { language: "auto" });
  await waitForRun(1);
  finish(0);
  await vi.waitFor(() => expect(writes[0]?.connectionId).toBe("A-2"));
});

it("保存冲突保留失败任务，不把未保存的转写报告为成功", async () => {
  saveConflict = true;
  queue.getState().enqueue([entry], { language: "auto" });
  await waitForRun(1);
  finish(0);
  await vi.waitFor(() => expect(Object.values(queue.getState().tasks)[0]?.status).toBe("failed"));
  expect(writes).toEqual([]);
  expect(io.success).not.toHaveBeenCalled();
});

it("缺少离线资源时先失败，重试可进入补齐流程并恢复任务", async () => {
  io.assets.mockResolvedValue(["offline-model"]);
  queue.getState().enqueue([entry], { language: "auto" });
  await vi.waitFor(() => expect(Object.values(queue.getState().tasks)[0]?.status).toBe("failed"));
  expect(runs).toEqual([]);
  await queue.getState().retry(entry);
  const [missing, arrival] = io.openAssets.mock.calls[0];
  expect(missing).toEqual(["offline-model"]);
  io.assets.mockResolvedValue([]);
  arrival.resume();
  await waitForRun(1);
  finish(0);
  await vi.waitFor(() => expect(queue.getState().tasks).toEqual({}));
  expect(writes.map(write => write.id)).toEqual([entry.id]);
});

it.each(["ready-current", "ready-stale", "deleted"])(
  "重试时条目已变为 %s，应清除旧失败且不要求补齐模型",
  async state => {
    queue.getState().enqueue([entry], { language: "auto" });
    await waitForRun(1);
    runs[0].gate.resolve({ success: false, error: "decode failed" });
    await vi.waitFor(() => expect(Object.values(queue.getState().tasks)[0]?.status).toBe("failed"));
    const staleEntry = entry;
    if (state === "deleted") entryDeleted = true;
    else entry = { ...entry, transcriptStatus: "ready" };
    io.assets.mockResolvedValue(["offline-model"]);
    await queue.getState().retry(state === "ready-current" ? entry : staleEntry);
    expect(queue.getState().tasks).toEqual({});
    expect(runs).toHaveLength(1);
    expect(writes).toEqual([]);
    expect(io.openAssets).not.toHaveBeenCalled();
  }
);

it.each(["reconnect", "cancel"])("资源补齐前发生 %s，回执不能复活旧任务", async action => {
  io.assets.mockResolvedValue(["offline-model"]);
  queue.getState().enqueue([entry], { language: "auto" });
  await vi.waitFor(() => expect(Object.values(queue.getState().tasks)[0]?.status).toBe("failed"));
  await queue.getState().retry(entry);
  const arrival = io.openAssets.mock.calls[0][1];
  if (action === "reconnect")
    updateDatabaseConnection({ databaseName: "A", connectionId: "replacement" });
  else queue.getState().cancel(Object.values(queue.getState().tasks)[0].key);
  io.assets.mockResolvedValue([]);
  arrival.resume();
  expect(queue.getState().tasks).toEqual({});
  expect(runs).toEqual([]);
});

it("提交已经开始时取消并重入，迟到成功不发旧通知，也不重复识别已有转写", async () => {
  saveGate = deferred<void>();
  queue.getState().enqueue([entry], { language: "auto" });
  await waitForRun(1);
  finish(0);
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  queue.getState().cancel(Object.values(queue.getState().tasks)[0].key);
  queue.getState().enqueue([entry], { language: "auto" });
  entry = { ...entry, transcriptStatus: "ready" };
  saveGate.resolve();
  await vi.waitFor(() => expect(queue.getState().tasks).toEqual({}));
  expect(runs).toHaveLength(1);
  expect(io.success).not.toHaveBeenCalled();
});

it("单条转录已在运行时批量入口跳过同一笔记并继续处理其他条目", async () => {
  const completion = deferred<void>();
  const running = runMediaTranscription(
    { media: "audio", databaseName: "A", connectionId: "A-1", recordId: entry.id },
    { kind: "transcribing" },
    async () => completion.promise
  );
  try {
    expect(
      queue.getState().enqueue([entry, { ...entry, id: 2, key: "audio:2" }], { language: "auto" })
    ).toBe(1);
    await waitForRun(1);
    finish(0, "second note");
    await vi.waitFor(() => expect(queue.getState().tasks).toEqual({}));
    expect(writes.map(write => [write.id, write.transcript])).toEqual([[2, "second note"]]);
  } finally {
    completion.resolve();
    await running;
  }
});

it("批量转录向笔记详情共享忙态、进度与保存结果", async () => {
  const key = transcriptionTaskKey("audio", "A", "A-1", entry.id);
  const saved: string[] = [];
  const unsubscribe = subscribeMediaTranscriptSaved(key, patch => saved.push(patch.transcript));
  try {
    queue.getState().enqueue([entry], { language: "auto" });
    await waitForRun(1);
    expect(mediaTranscriptionSnapshot(key).running).toBe(true);
    for (const listener of io.listeners) listener({}, { taskId: runs[0].taskId, fraction: 0.45 });
    expect(mediaTranscriptionSnapshot(key).progress).toMatchObject({
      kind: "service",
      progress: { fraction: 0.45 },
    });
    finish(0, "shared result");
    await vi.waitFor(() => expect(queue.getState().tasks).toEqual({}));
    expect(saved).toEqual(["shared result"]);
    expect(mediaTranscriptionSnapshot(key).running).toBe(false);
  } finally {
    unsubscribe();
  }
});
