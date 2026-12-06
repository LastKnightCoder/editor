// @vitest-environment node
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import fs from "fs-extra";

const io = vi.hoisted(() => ({
  directory: "",
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  extract: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => io.directory, on: () => undefined },
  ipcMain: {
    handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
      io.handlers.set(name, handler),
  },
}));
vi.mock("../database", () => ({ default: { onDatabaseChange: () => undefined } }));
vi.mock("../../services/library-storage/request", () => ({
  libraryRequestHandler: (handler: unknown) => handler,
}));
vi.mock("../../services/model-storage", () => ({ modelStorage: {} }));
vi.mock("../../services/transcription-settings", () => ({
  readTranscriptionLocale: async () => "zh-CN",
}));
vi.mock("../../services/local-transcription", () => ({ LocalTranscriptionService: class {} }));
vi.mock("../../services/whisper-engine", () => ({
  TranscriptionService: class {},
  AVAILABLE_MODELS: [],
}));
vi.mock("../../services/asr-whisper", () => ({
  createLocalFileASR: vi.fn(),
  localASRAudioFile: vi.fn(),
}));
vi.mock("../../utils/TranscriptionQueueManager", () => ({ TranscriptionQueueManager: class {} }));
vi.mock("../../utils/MediaUtil", () => ({ default: { extractAudioFromVideo: io.extract } }));
import transcription from "../transcription";

function sender(id: number) {
  let destroyed = false;
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    id,
    send: () => undefined,
    isDestroyed: () => destroyed,
    destroy() {
      destroyed = true;
      emitter.emit("destroyed");
    },
  });
}
let owner: ReturnType<typeof sender>;
let source: string;
const invoke = (
  name: string,
  window: ReturnType<typeof sender>,
  path: string,
  ...args: unknown[]
) => {
  const handler = io.handlers.get(name);
  if (!handler) throw new Error(`Missing transport ${name}`);
  return handler({ sender: window }, path, ...args);
};
beforeAll(async () => transcription.init());
beforeEach(() => {
  io.directory = mkdtempSync(join(tmpdir(), "tau-transcription-files-"));
  source = join(io.directory, "source.mp4");
  writeFileSync(source, "original");
  owner = sender(1);
  io.extract.mockReset().mockImplementation(async (_source: string, output: string) => {
    writeFileSync(output, "audio");
  });
});
afterEach(async () => {
  owner.destroy();
  await vi.waitFor(() => expect(readdirSync(io.directory)).toEqual(["source.mp4"]));
  rmSync(io.directory, { recursive: true, force: true });
  vi.restoreAllMocks();
});

it("临时音轨可以在切库后释放，但其他窗口不能释放它或删除源文件", async () => {
  const result = (await invoke("transcription-extract-audio-from-video", owner, source)) as {
    success: boolean;
    audioPath: string;
  };
  expect(result.success).toBe(true);
  expect(existsSync(result.audioPath)).toBe(true);
  await invoke("transcription-release-extracted-audio", sender(2), result.audioPath);
  expect(existsSync(result.audioPath)).toBe(true);
  await invoke("transcription-release-extracted-audio", owner, source);
  expect(existsSync(source)).toBe(true);
  await invoke("transcription-release-extracted-audio", owner, result.audioPath, {
    toolDatabaseName: "obsolete",
    toolDatabaseConnection: "expired",
  });
  expect(existsSync(result.audioPath)).toBe(false);
});

it("提取失败删除部分产物并保留原视频", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  io.extract.mockImplementation(async (_source: string, output: string) => {
    writeFileSync(output, "partial");
    throw new Error("decode failed");
  });
  expect(await invoke("transcription-extract-audio-from-video", owner, source)).toMatchObject({
    success: false,
  });
  expect(readdirSync(io.directory)).toEqual(["source.mp4"]);
});

it.each(
  ["destroyed", "render-process-gone", "navigation"].flatMap(reason =>
    ["success", "failure"].map(outcome => ({ reason, outcome }))
  )
)("窗口在提取过程中 $reason，迟到的 $outcome 不会留下临时音轨", async ({ reason, outcome }) => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const removal = vi.spyOn(fs, "remove");
  let complete!: () => void;
  const gate = new Promise<void>(resolve => {
    complete = resolve;
  });
  io.extract.mockImplementation(async (_source: string, output: string) => {
    await gate;
    writeFileSync(output, "audio");
    if (outcome === "failure") throw new Error("late decode failure");
  });
  const pending = invoke("transcription-extract-audio-from-video", owner, source);
  await vi.waitFor(() => expect(io.extract).toHaveBeenCalled());
  if (reason === "destroyed") owner.destroy();
  else if (reason === "navigation") owner.emit("did-start-navigation", {}, "next", false, true);
  else owner.emit("render-process-gone");
  await vi.waitFor(() => expect(removal).toHaveBeenCalled());
  await removal.mock.results[0].value;
  complete();
  expect(await pending).toMatchObject({ success: false });
  await vi.waitFor(() => expect(readdirSync(io.directory)).toEqual(["source.mp4"]));
});
