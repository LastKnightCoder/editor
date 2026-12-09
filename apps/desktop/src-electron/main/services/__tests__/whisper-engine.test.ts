// @vitest-environment node
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ root: "", run: vi.fn(), systemLocale: "zh-CN" }));
vi.mock("electron", () => ({
  app: {
    getPath: () => state.root,
    getAppPath: () => state.root,
    getLocale: () => state.systemLocale,
  },
  shell: { openPath: vi.fn() },
}));
vi.mock("../../utils/PathUtil", () => ({ default: { getAppDir: () => state.root } }));
vi.mock("../asr-process", async importOriginal => ({
  ...(await importOriginal<typeof import("../asr-process")>()),
  runASRProcess: state.run,
}));
vi.mock("../../utils/FfmpegService", () => ({
  default: { ensureFluentFfmpegPath: async () => "ffmpeg-fixture" },
}));
import { TranscriptionService } from "../whisper-engine";
import { ASRProcessExitError } from "../asr-process";
import type { runASRProcess } from "../asr-process";
import { must } from "../../test-support";
import { libraryExecution, libraryRegistry } from "../library-storage/host";

function scopedEngine() {
  const engine = new TranscriptionService();
  return {
    transcribe: (...args: Parameters<TranscriptionService["transcribe"]>) => {
      const location = libraryRegistry.location("Whisper测试.db");
      return libraryExecution.run(location.name, location.locationId, () =>
        engine.transcribe(...args)
      );
    },
  };
}

const workingDirectories = new Set<string>();
beforeEach(async () => {
  state.systemLocale = "zh-CN";
  state.root = await mkdtemp(path.join(os.tmpdir(), "tau-whisper-中文 空格-"));
  await writeFile(path.join(state.root, "Whisper测试.db"), "isolated fixture");
  await libraryRegistry.registerLegacy(["Whisper测试.db"]);
  await mkdir(path.join(state.root, "build/bin/darwin"), { recursive: true });
  await writeFile(path.join(state.root, "build/bin/darwin/whisper-cli"), "fixture");
  await mkdir(path.join(state.root, "models/whisper-cpp-base"), { recursive: true });
  await writeFile(path.join(state.root, "models/whisper-cpp-base/ggml-base.bin"), "fixture");
  await mkdir(path.join(state.root, "bin"), { recursive: true });
  await writeFile(path.join(state.root, "bin/faster-whisper.exe"), "fixture");
  await mkdir(path.join(state.root, "models/faster-whisper-base"), { recursive: true });
  await writeFile(path.join(state.root, "models/faster-whisper-base/model.bin"), "fixture");
  state.run.mockReset();
  workingDirectories.clear();
  state.run.mockImplementation(async (binary: string, args: string[], signal: AbortSignal) => {
    signal.throwIfAborted();
    if (binary === "ffmpeg-fixture") {
      expect(args).toEqual(
        expect.arrayContaining(["-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le"])
      );
      const output = must(args.at(-1), "args.at(-1)");
      workingDirectories.add(path.dirname(output));
      await writeFile(output, "normalized");
    } else {
      const output =
        process.platform === "darwin"
          ? args[args.indexOf("-of") + 1]
          : must(args.at(-1), "args.at(-1)").replace(/\.wav$/, "");
      await writeFile(
        `${output}.srt`,
        "1\n00:00:00,000 --> 00:00:01,000\n1234\n\n2\n00:00:01,000 --> 00:00:02,000\n尾句\n"
      );
    }
    return { language: { language: "zh", probability: 0.98 } };
  });
});

describe("Windows CUDA 兼容模式重试", () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  const unsupported = "RuntimeError: cuBLAS failed with status CUBLAS_STATUS_NOT_SUPPORTED";
  beforeEach(async () => {
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    const directory = path.join(state.root, "bin/Faster-Whisper-XXL");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "faster-whisper-xxl.exe"), "fixture");
    await writeFile(path.join(state.root, "source.wav"), "audio");
  });
  afterEach(() => {
    if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
  });

  it.each(["missing", "invalid", "complete"] as const)(
    "失败诊断区分 %s 字幕，且完成标记独立记录",
    async mode => {
      const original = must(state.run.getMockImplementation(), "process fixture");
      let observed: unknown;
      state.run.mockImplementation(async (...args: Parameters<typeof runASRProcess>) => {
        if (args[0] === "ffmpeg-fixture") return original(...args);
        const input = must(args[1].at(-1), "input");
        if (mode === "complete") await original(...args);
        if (mode === "invalid")
          await writeFile(input.replace(/\.wav$/, ".srt"), "1\n00:00:00,000 -->\n");
        args[3].onOutputLine?.(`Subtitles are written to '${path.dirname(input)}' directory.`);
        observed = await args[3].recognition?.(0xc0000409);
        throw failedAttempt(args, "", 0xc0000409);
      });
      await expect(
        scopedEngine().transcribe(path.join(state.root, "source.wav"))
      ).rejects.toMatchObject({ exitCode: 0xc0000409 });
      expect(observed).toMatchObject({
        subtitlesWritten: true,
        operationFinished: false,
        output: { status: mode },
        recovery: "missing-completion",
      });
      expect(JSON.stringify(observed)).not.toContain(state.root);
      for (const directory of workingDirectories)
        await expect(readdir(directory)).rejects.toMatchObject({ code: "ENOENT" });
    }
  );

  function failedAttempt(
    [binary, , , options]: Parameters<typeof runASRProcess>,
    summary = unsupported,
    exitCode = 1
  ) {
    return new ASRProcessExitError(exitCode, null, {
      ...options.context,
      id: `attempt-${options.context.attempt}`,
      timestamp: new Date().toISOString(),
      program: path.basename(binary),
      platform: "win32",
      arch: "x64",
      exitCode,
      signal: null,
      elapsedMs: 0,
      summary: [summary],
    });
  }
  const recognizeCalls = () =>
    state.run.mock.calls.filter(([binary]) => binary !== "ffmpeg-fixture");

  it("默认 CUDA 模式失败后使用同一设备与模型重试，交付新字幕并清理临时文件", async () => {
    // XXL 的默认量化路径在部分显卡上触发 cuBLAS NOT_SUPPORTED。
    const original = must(state.run.getMockImplementation(), "process fixture");
    state.run.mockImplementation(async (...args: Parameters<typeof runASRProcess>) => {
      const result = await original(...args);
      if (args[0] !== "ffmpeg-fixture" && args[3].context.attempt === 1) {
        await writeFile(must(args[1].at(-1), "input").replace(/\.wav$/, ".srt"), "残缺的旧字幕");
        throw failedAttempt(args);
      }
      return result;
    });
    const result = await scopedEngine().transcribe(path.join(state.root, "source.wav"));
    expect(result.text).toBe("1234 尾句");
    const calls = recognizeCalls();
    expect(calls).toHaveLength(2);
    for (const [, args] of calls) {
      expect(args[args.indexOf("-d") + 1]).toBe("cuda");
      expect(args[args.indexOf("-m") + 1]).toBe("base");
    }
    expect(calls[1][1]).toContain("float16");
    for (const directory of workingDirectories)
      await expect(readdir(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("兼容模式仍失败时立即结束，不无限重试或切换 CPU", async () => {
    const original = must(state.run.getMockImplementation(), "process fixture");
    state.run.mockImplementation(async (...args: Parameters<typeof runASRProcess>) => {
      if (args[0] === "ffmpeg-fixture") return original(...args);
      throw failedAttempt(args);
    });
    await expect(
      scopedEngine().transcribe(path.join(state.root, "source.wav"))
    ).rejects.toMatchObject({
      code: "internal",
      diagnostics: { attempt: 2, computeType: "float16", retryOf: "attempt-1" },
    });
    expect(recognizeCalls().map(([, args]) => args[args.indexOf("-d") + 1])).toEqual([
      "cuda",
      "cuda",
    ]);
  });

  it("重试没有生成字幕时不能交付首次失败留下的文件", async () => {
    const original = must(state.run.getMockImplementation(), "process fixture");
    state.run.mockImplementation(async (...args: Parameters<typeof runASRProcess>) => {
      if (args[0] === "ffmpeg-fixture") return original(...args);
      if (args[3].context.attempt === 1) {
        await original(...args);
        throw failedAttempt(args);
      }
      return { language: null };
    });
    await expect(
      scopedEngine().transcribe(path.join(state.root, "source.wav"))
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(recognizeCalls()).toHaveLength(2);
  });

  it.each(["failure", "retry-progress"])("在 %s 时取消后不再启动重试", async point => {
    const original = must(state.run.getMockImplementation(), "process fixture");
    const controller = new AbortController();
    state.run.mockImplementation(async (...args: Parameters<typeof runASRProcess>) => {
      if (args[0] === "ffmpeg-fixture") return original(...args);
      if (point === "failure") controller.abort();
      throw failedAttempt(args);
    });
    await expect(
      scopedEngine().transcribe(
        path.join(state.root, "source.wav"),
        {},
        progress => {
          if (point === "retry-progress" && progress.code === "transcription.retry")
            controller.abort();
        },
        controller.signal
      )
    ).rejects.toMatchObject({ code: "cancelled" });
    expect(recognizeCalls()).toHaveLength(1);
    for (const directory of workingDirectories)
      await expect(readdir(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([
    { device: "cpu" as const, computeType: undefined, summary: unsupported },
    { device: "cuda" as const, computeType: "float16" as const, summary: unsupported },
    { device: "cuda" as const, computeType: "float32" as const, summary: unsupported },
    { device: "cuda" as const, computeType: "int8" as const, summary: unsupported },
    {
      device: "cuda" as const,
      computeType: undefined,
      summary: "RuntimeError: CUDA out of memory",
    },
  ])(
    "设备 $device 显式精度 $computeType 的其他失败不自动重试",
    async ({ summary, ...settings }) => {
      const original = must(state.run.getMockImplementation(), "process fixture");
      state.run.mockImplementation(async (...args: Parameters<typeof runASRProcess>) => {
        if (args[0] === "ffmpeg-fixture") return original(...args);
        throw failedAttempt(args, summary);
      });
      await expect(
        scopedEngine().transcribe(path.join(state.root, "source.wav"), settings)
      ).rejects.toMatchObject({ code: "internal" });
      const calls = recognizeCalls();
      expect(calls).toHaveLength(1);
      const args = calls[0][1];
      expect(args[args.indexOf("-d") + 1]).toBe(settings.device);
      if (settings.computeType)
        expect(args[args.indexOf("--compute_type") + 1]).toBe(settings.computeType);
    }
  );

  it("重试不能继承首次失败的完成标记来恢复退出故障", async () => {
    const original = must(state.run.getMockImplementation(), "process fixture");
    state.run.mockImplementation(async (...args: Parameters<typeof runASRProcess>) => {
      if (args[0] === "ffmpeg-fixture") return original(...args);
      await original(...args);
      if (args[3].context.attempt === 1) {
        const directory = path.dirname(must(args[1].at(-1), "input"));
        args[3].onOutputLine?.(`Subtitles are written to '${directory}' directory.`);
        args[3].onOutputLine?.("Operation finished in:  0:00:04.464");
        throw failedAttempt(args);
      }
      throw failedAttempt(args, "", 0xc0000409);
    });
    await expect(
      scopedEngine().transcribe(path.join(state.root, "source.wav"))
    ).rejects.toMatchObject({ code: "internal", exitCode: 0xc0000409 });
    expect(recognizeCalls()).toHaveLength(2);
  });
});
afterEach(async () => {
  await rm(state.root, { recursive: true, force: true });
});

describe.skipIf(!["darwin", "win32"].includes(process.platform))("Whisper 文件边界", () => {
  it.each([
    ["zh-CN", "zh-TW"],
    ["zh-TW", "zh-CN"],
    ["system", "zh-TW"],
    ["system", "zh-CN"],
  ])("识别启动后切换界面语言仍沿用 %s 的任务快照", async (language, systemLocale) => {
    state.systemLocale = systemLocale;
    await writeFile(path.join(state.root, "setting.json"), JSON.stringify({ language }));
    const source = path.join(state.root, "source.wav");
    await writeFile(source, "audio");
    const original = must(state.run.getMockImplementation(), "state.run.getMockImplementation()");
    state.run.mockImplementation(async (...args: Parameters<typeof original>) => {
      const result = await original(...args);
      if (args[0] !== "ffmpeg-fixture") {
        const output =
          process.platform === "darwin"
            ? `${args[1][args[1].indexOf("-of") + 1]}.srt`
            : must(args[1].at(-1), "input").replace(/\.wav$/, ".srt");
        await writeFile(output, "1\n00:00:00,000 --> 00:00:01,000\n这个視頻的创业經驗\n");
        await writeFile(
          path.join(state.root, "setting.json"),
          JSON.stringify({ language: "en-US" })
        );
      }
      return result;
    });
    const result = await scopedEngine().transcribe(source);
    const expected =
      language === "zh-CN" || (language === "system" && systemLocale === "zh-CN")
        ? "这个视频的创业经验"
        : "這個視頻的創業經驗";
    expect(result.text).toBe(expected);
    expect(result.segments).toEqual([{ text: expected, start: 0, end: 1000 }]);
  });
  it.skipIf(process.platform !== "win32").each([
    ["完成后退出故障", 0xc0000409, "complete", false, true],
    ["其他退出故障", 7, "complete", false, false],
    ["缺少完成标记", 0xc0000409, "written", false, false],
    ["错误输出目录", 0xc0000409, "wrong-directory", false, false],
    ["其他程序", 0xc0000409, "wrong-program", false, false],
    ["缺少字幕", 0xc0000409, "missing", false, false],
    ["残缺字幕", 0xc0000409, "truncated", false, false],
    ["空字幕", 0xc0000409, "empty", false, false],
    ["完成后取消", 0xc0000409, "complete", true, false],
  ])("%s 的恢复边界", async (_name, code, mode, cancel, succeeds) => {
    const directory = path.join(state.root, "bin/Faster-Whisper-XXL");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "faster-whisper-xxl.exe"), "fixture");
    if (mode === "wrong-program") await rm(directory, { recursive: true });
    const source = path.join(state.root, "中文 输入.wav");
    await writeFile(source, "original");
    const original = must(state.run.getMockImplementation(), "state.run.getMockImplementation()");
    const controller = new AbortController();
    state.run.mockImplementation(async (...args: Parameters<typeof original>) => {
      const result = await original(...args);
      if (args[0] === "ffmpeg-fixture") return result;
      const output = args[1].at(-1).replace(/\.wav$/, ".srt");
      if (mode === "truncated") await writeFile(output, "1\n00:00:00,000 --> 00:00:01,000\n");
      if (mode === "empty") await writeFile(output, "");
      if (mode === "missing") await rm(output);
      args[3].onOutputLine?.(
        `Subtitles are written to '${mode === "wrong-directory" ? state.root : path.dirname(output)}' directory.`
      );
      if (mode !== "written") args[3].onOutputLine?.("Operation finished in:  0:00:04.464");
      if (cancel) controller.abort();
      throw new ASRProcessExitError(Number(code), result.language, {
        ...args[3].context,
        id: "fixture",
        timestamp: new Date().toISOString(),
        program: path.basename(args[0]),
        platform: process.platform,
        arch: process.arch,
        exitCode: Number(code),
        signal: null,
        elapsedMs: 0,
        summary: [],
      });
    });
    const pending = scopedEngine().transcribe(source, {}, undefined, controller.signal);
    if (succeeds)
      await expect(pending).resolves.toMatchObject({ text: "1234 尾句", language: "zh" });
    else
      await expect(pending).rejects.toMatchObject({
        code: cancel ? "cancelled" : mode === "missing" ? "ENOENT" : "internal",
      });
    for (const directory of workingDirectories)
      await expect(readdir(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it.skipIf(process.platform !== "win32")("GPU 程序存在时仍尊重显式 CPU 选择", async () => {
    const directory = path.join(state.root, "bin/Faster-Whisper-XXL");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "faster-whisper-xxl.exe"), "fixture");
    const source = path.join(state.root, "中文 输入.wav");
    await writeFile(source, "original");
    await scopedEngine().transcribe(source, { device: "cpu" });
    const call = state.run.mock.calls.find(([binary]) => binary.endsWith("faster-whisper-xxl.exe"));
    expect(call).toBeDefined();
    expect(must(call, "call")[1][must(call, "call")[1].indexOf("-d") + 1]).toBe("cpu");
  });
  it("同一来源的并发任务使用独立目录，保留数字字幕与尾句", async () => {
    const source = path.join(state.root, "source.mp3");
    await writeFile(source, "original");
    await writeFile(path.join(state.root, "source.srt"), "旧结果不能使用");
    const engine = scopedEngine();
    const results = await Promise.all([engine.transcribe(source), engine.transcribe(source)]);
    expect(results.map(result => result.text)).toEqual(["1234 尾句", "1234 尾句"]);
    expect(workingDirectories.size).toBe(2);
    for (const dir of workingDirectories)
      await expect(readdir(dir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path.join(state.root, "source.srt"), "utf8")).toBe("旧结果不能使用");
  });
  it("识别进程失败即拒绝，不接受任务目录内已写出的字幕，并清理目录", async () => {
    const source = path.join(state.root, "source.wav");
    await writeFile(source, "original");
    const original = must(state.run.getMockImplementation(), "state.run.getMockImplementation()");
    state.run.mockImplementation(async (...args: Parameters<typeof original>) => {
      const result = await original(...args);
      if (args[0] !== "ffmpeg-fixture") throw new Error("转录进程失败");
      return result;
    });
    await expect(scopedEngine().transcribe(source)).rejects.toThrow("转录进程失败");
    for (const dir of workingDirectories)
      await expect(readdir(dir)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("已取消任务不启动处理程序，缺模型不触发自动下载", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      scopedEngine().transcribe("missing", {}, undefined, controller.signal)
    ).rejects.toMatchObject({ code: "cancelled" });
    await rm(path.join(state.root, "models"), { recursive: true });
    const source = path.join(state.root, "source.wav");
    await writeFile(source, "original");
    await expect(scopedEngine().transcribe(source)).rejects.toMatchObject({
      code: "needs-assets",
    });
    expect(state.run).not.toHaveBeenCalled();
  });
});
