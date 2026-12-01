// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import type { DiarizationStatus } from "../../services/speaker-diarization";
import { libraryExecution, libraryRegistry } from "../../services/library-storage/host";
import { modelStorage } from "../../services/model-storage";
import module from "../speaker-diarization";

type Handler = (
  event: { sender: EventEmitter & { id: number } },
  id?: string,
  path?: string
) => unknown;

const wire = vi.hoisted(() => ({
  root: "",
  windows: new Map<number, string>(),
  handlers: new Map<string, Handler>(),
  diarize: vi.fn(),
  execFile: vi.fn(),
  spawn: vi.fn(),
  download: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => path.join(wire.root, "profile") },
  BrowserWindow: { fromWebContents: (sender: { id: number }) => ({ id: sender.id }) },
  ipcMain: { handle: (channel: string, handler: never) => wire.handlers.set(channel, handler) },
}));
vi.mock("../database", () => ({ default: { windowToDatabase: wire.windows } }));
vi.mock("../../utils/PathUtil", () => ({
  default: { getAppDir: () => path.join(wire.root, "app") },
}));
vi.mock("../../utils/FfmpegService", () => ({
  default: { ensureBinary: async () => "/ffmpeg" },
}));
vi.mock("node:child_process", () => ({ execFile: wire.execFile, spawn: wire.spawn }));
vi.mock("../../utils/model-download", () => ({ streamToFile: wire.download }));
vi.mock("../../services/speaker-diarization", async importOriginal => ({
  ...(await importOriginal<typeof import("../../services/speaker-diarization")>()),
  diarize: wire.diarize,
}));

function handler(channel: string): Handler {
  const current = wire.handlers.get(channel);
  if (!current) throw new Error(`Missing handler ${channel}`);
  return current;
}
let signal: AbortSignal;
let a: LibraryLocation;
let b: LibraryLocation;
const senderFor = (id: number) => Object.assign(new EventEmitter(), { id });
const supported = ["win32-x64", "darwin-arm64", "darwin-x64"].includes(
  `${process.platform}-${process.arch}`
);
const executable =
  "bin/sherpa-onnx-offline-speaker-diarization" + (process.platform === "win32" ? ".exe" : "");
const run = <T>(location: LibraryLocation, operation: () => T) =>
  libraryExecution.run(location.name, location.locationId, operation);
async function seed(location: LibraryLocation) {
  const bundle = JSON.parse(
    await fs.readFile(
      new URL(
        `../../services/speaker-diarization/bundle-${process.platform}-${process.arch}.json`,
        import.meta.url
      ),
      "utf8"
    )
  ) as { sha256: string };
  const staged = await fs.mkdtemp(path.join(wire.root, "prepared-"));
  await fs.mkdir(path.join(staged, "bin"));
  await fs.mkdir(path.join(staged, "models"));
  await fs.writeFile(path.join(staged, executable), "offline runtime fixture");
  await fs.writeFile(path.join(staged, "models/segmentation.int8.onnx"), "segmentation weights");
  await fs.writeFile(path.join(staged, "models/embedding.onnx"), "embedding weights");
  const directory = await run(location, () =>
    modelStorage.installRuntime(`speaker-diarization-${bundle.sha256}`, staged)
  );
  return path.join(directory, executable);
}

beforeEach(async () => {
  wire.root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-speaker-diarization-"));
  const create = async (name: string) => {
    const directory = path.join(wire.root, name);
    await fs.mkdir(directory);
    await fs.writeFile(path.join(directory, name + ".db"), "isolated library fixture");
    await fs.writeFile(
      path.join(directory, "library.json"),
      JSON.stringify({ format: "tau-library", version: 1, name: name + ".db", id: randomUUID() })
    );
    return libraryRegistry.registerDirectory(directory);
  };
  a = await create("工作");
  b = await create("私人");
  wire.windows.set(1, a.name);
  wire.windows.set(2, b.name);
  wire.handlers.clear();
  module.init();
  wire.diarize.mockImplementation((_path, options) => {
    signal = options.signal;
    return new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true })
    );
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  expect(path.dirname(path.resolve(wire.root))).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(wire.root)).toMatch(/^tau-speaker-diarization-/);
  await fs.rm(wire.root, { recursive: true, force: true });
});

it.skipIf(!supported)("各窗口只检测和卸载自己资料库的说话人模型", async () => {
  // 状态查询曾漏接资料库上下文，模型尚未运行就抛出 LibraryStorageError。
  const status = (id: number) =>
    handler("speaker-diarization:status")({ sender: senderFor(id) }) as Promise<DiarizationStatus>;
  const first = await seed(a);
  expect((await status(1)).installed).toBe(true);
  expect((await status(2)).installed).toBe(false);
  const second = await seed(b);
  await handler("speaker-diarization:remove")({ sender: senderFor(1) });
  expect((await status(1)).installed).toBe(false);
  expect(await fs.stat(first).catch(() => null)).toBeNull();
  expect((await status(2)).installed).toBe(true);
  expect(await fs.readFile(second, "utf8")).toBe("offline runtime fixture");
});

it.skipIf(!supported)("识别使用同一运行包内的程序和模型，结束前保留模型目录占用", async () => {
  const program = await seed(a);
  const original = await vi.importActual<typeof import("../../services/speaker-diarization")>(
    "../../services/speaker-diarization"
  );
  wire.diarize.mockImplementation(original.diarize);
  wire.execFile.mockImplementation(
    (_file: string, args: string[], _options: unknown, callback: (error: Error | null) => void) => {
      const target = args.at(-1);
      if (!target) throw new Error("Missing converted audio path");
      void fs.writeFile(target, "converted audio").then(() => callback(null), callback);
    }
  );
  const entered = Promise.withResolvers<{ program: string; args: string[] }>();
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  });
  wire.spawn.mockImplementation((program: string, args: string[]) => {
    entered.resolve({ program, args });
    return child;
  });
  const task = handler("speaker-diarization:run")(
    { sender: senderFor(1) },
    "request",
    "/source.wav"
  );
  const launched = await entered.promise;
  let result: unknown;
  try {
    expect(launched.program).toBe(program);
    const weights = await Promise.all(
      launched.args
        .filter(
          arg =>
            arg.startsWith("--segmentation.pyannote-model=") || arg.startsWith("--embedding.model=")
        )
        .map(arg => fs.readFile(arg.slice(arg.indexOf("=") + 1), "utf8"))
    );
    expect(weights).toEqual(["segmentation weights", "embedding weights"]);
    await expect(
      handler("speaker-diarization:remove")({ sender: senderFor(1) })
    ).rejects.toMatchObject({ code: "busy" });
  } finally {
    child.stdout.emit(
      "data",
      Buffer.from("0.250 -- 1.500 speaker_00\n2.000 -- 3.750 speaker_01\n")
    );
    child.emit("close", 0);
    result = await task;
  }
  expect(result).toEqual([
    { startMs: 250, endMs: 1500, speaker: "speaker_00" },
    { startMs: 2000, endMs: 3750, speaker: "speaker_01" },
  ]);
  await handler("speaker-diarization:remove")({ sender: senderFor(1) });
  expect(await fs.stat(program).catch(() => null)).toBeNull();
});

it.skipIf(!supported)("不同资料库并发下载各自的运行包，下载失败后释放目录占用", async () => {
  const paused = Promise.withResolvers<void>();
  const destinations = new Set<string>();
  wire.download.mockImplementation(async (_url: string, archive: string) => {
    const owner = [a, b].find(location => archive.startsWith(location.root + path.sep));
    if (!owner) throw new Error("Download path is outside the requesting libraries");
    destinations.add(owner.root);
    await paused.promise;
    throw new Error("offline download");
  });
  const tasks = [1, 2].map(id =>
    expect(handler("speaker-diarization:install")({ sender: senderFor(id) })).rejects.toThrow(
      "offline download"
    )
  );
  try {
    await vi.waitFor(() => expect(destinations).toEqual(new Set([a.root, b.root])));
    expect(() => modelStorage.assertIdle()).toThrow();
  } finally {
    paused.resolve();
    await Promise.all(tasks);
  }
  expect(() => modelStorage.assertIdle()).not.toThrow();
});

it("窗口切库后在途分离任务仍读取发起库", async () => {
  const paused = Promise.withResolvers<void>();
  await fs.writeFile(path.join(a.root, "source.txt"), "来自工作库");
  await fs.writeFile(path.join(b.root, "source.txt"), "来自私人库");
  wire.diarize.mockImplementation(async () => {
    await paused.promise;
    return fs.readFile(path.join(libraryExecution.paths().location.root, "source.txt"), "utf8");
  });
  const task = handler("speaker-diarization:run")(
    { sender: senderFor(1) },
    "request",
    "/source.wav"
  );
  wire.windows.set(1, b.name);
  paused.resolve();
  expect(await task).toBe("来自工作库");
});

it("取消只中止发起窗口自己的分离任务", async () => {
  const sender = Object.assign(new EventEmitter(), { id: 1 });
  const task = handler("speaker-diarization:run")({ sender }, "request", "/source.wav");
  const rejected = expect(task).rejects.toMatchObject({ name: "AbortError" });
  handler("speaker-diarization:cancel")(
    { sender: Object.assign(new EventEmitter(), { id: 2 }) },
    "request"
  );
  expect(signal.aborted).toBe(false);
  handler("speaker-diarization:cancel")({ sender }, "request");
  await rejected;
  expect(signal.aborted).toBe(true);
});

it.each(["destroyed", "render-process-gone", "did-navigate"])(
  "窗口发生 %s 后释放仍在执行的分离任务",
  async event => {
    const sender = Object.assign(new EventEmitter(), { id: 1 });
    const task = handler("speaker-diarization:run")({ sender }, "request", "/source.wav");
    const rejected = expect(task).rejects.toMatchObject({ name: "AbortError" });
    sender.emit(event);
    await rejected;
    expect(signal.aborted).toBe(true);
    expect(sender.eventNames()).toEqual([]);
  }
);
