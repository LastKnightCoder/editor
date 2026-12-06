import { EventEmitter } from "node:events";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import log from "electron-log";

const spawnMock = vi.fn();
const rmMock = vi.fn();
const statMock = vi.fn();
const readFileMock = vi.fn();
const writeFileMock = vi.fn();
const readdirMock = vi.fn();

vi.mock("node:child_process", () => ({
  spawn: (...args: any[]) => spawnMock(...args),
  default: {
    spawn: (...args: any[]) => spawnMock(...args),
  },
}));

vi.mock("node:fs/promises", () => ({
  rm: (...args: any[]) => rmMock(...args),
  stat: (...args: any[]) => statMock(...args),
  access: vi.fn(),
  mkdir: vi.fn(),
  chmod: vi.fn(),
  mkdtemp: vi.fn(async () => "/tmp/tau-captions-test"),
  writeFile: (...args: unknown[]) => writeFileMock(...args),
  readFile: (...args: unknown[]) => readFileMock(...args),
  readdir: (...args: unknown[]) => readdirMock(...args),
}));

import FfmpegService from "../FfmpegService";
import YtDlpService from "../YtDlpService";

interface SpawnPlan {
  code: number;
  stdout?: string;
  stderr?: string;
}

function createMockChildProcess(plan: SpawnPlan) {
  const child = new EventEmitter() as any;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();

  queueMicrotask(() => {
    if (plan.stdout) {
      child.stdout.emit("data", Buffer.from(plan.stdout));
    }
    if (plan.stderr) {
      child.stderr.emit("data", Buffer.from(plan.stderr));
    }
    child.emit("close", plan.code);
  });

  return child;
}

describe("YtDlpService", () => {
  let spawnPlans: SpawnPlan[] = [];

  beforeEach(() => {
    spawnPlans = [];
    spawnMock.mockImplementation(() => {
      const plan = spawnPlans.shift();
      if (!plan) {
        throw new Error("Missing spawn plan");
      }
      return createMockChildProcess(plan);
    });

    vi.spyOn(YtDlpService, "ensureBinary").mockResolvedValue("/tmp/yt-dlp");
    vi.spyOn(FfmpegService, "ensureBinary").mockResolvedValue("/tmp/ffmpeg");
    rmMock.mockResolvedValue(undefined);
    statMock.mockResolvedValue({ size: 2048 } as any);
    readdirMock.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    spawnMock.mockReset();
    rmMock.mockReset();
    statMock.mockReset();
  });

  it("probe 应注入 js runtime 与 spawn env，并归一格式列表", async () => {
    const url = "https://www.youtube.com/watch?v=DFyc0rFBptE";
    const proxy = "http://127.0.0.1:7890";

    spawnPlans.push({
      code: 0,
      stdout: JSON.stringify({
        title: "test",
        formats: [
          {
            format_id: "137",
            vcodec: "avc1.640028",
            acodec: "none",
            ext: "mp4",
            height: 1080,
            fps: 30,
          },
          {
            format_id: "140",
            vcodec: "none",
            acodec: "mp4a.40.2",
            ext: "m4a",
            abr: 128,
          },
        ],
      }),
    });

    const info = await YtDlpService.probe(url, proxy);
    expect(info.title).toBe("test");
    expect(info.formats).toMatchObject([
      { id: "137", videoOnly: true, audioOnly: false, height: 1080 },
      { id: "140", videoOnly: false, audioOnly: true, bitrate: 128 },
    ]);

    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [bin, args, options] = spawnMock.mock.calls[0];
    expect(bin).toBe("/tmp/yt-dlp");
    expect(args).toEqual([
      "--ignore-config",
      "--no-playlist",
      "-J",
      "--no-js-runtimes",
      "--js-runtimes",
      `node:${process.execPath}`,
      "--proxy",
      proxy,
      "--",
      url,
    ]);
    expect(options.env.ELECTRON_RUN_AS_NODE).toBe("1");
  });

  it.each([
    {
      format: "json3",
      source: JSON.stringify({
        events: [{ tStartMs: 10, dDurationMs: 900, segs: [{ utf8: "hello" }] }],
      }),
    },
    { format: "vtt", source: "WEBVTT\n\n00:00.010 --> 00:00.910\nhello" },
    { format: "srt", source: "1\n00:00:00,010 --> 00:00:00,910\nhello" },
  ])(
    "只下载选定的 $format 字幕，复用探测信息与代理，完成后清理临时目录",
    async ({ format, source }) => {
      spawnPlans.push(
        {
          code: 0,
          stdout: JSON.stringify({
            language: "en",
            subtitles: { en: [{ ext: format, url: "https://cdn.test/sub" }] },
          }),
        },
        { code: 0 }
      );
      readdirMock.mockResolvedValue(["info.json", "captions.en.ass", `captions.en.${format}`]);
      readFileMock.mockResolvedValue(source);
      const result = await YtDlpService.getCaptions(
        "https://video.test/v",
        "http://proxy.test:7890",
        new AbortController().signal
      );
      expect(result).toEqual({
        language: "en",
        segments: [{ text: "hello", start: 10, end: 910 }],
      });
      const args = spawnMock.mock.calls[1][1];
      expect(args).toEqual(
        expect.arrayContaining([
          "--skip-download",
          "--write-subs",
          "--sub-format",
          format,
          "--sub-langs",
          "^en$",
          "--load-info-json",
          "--proxy",
          "http://proxy.test:7890",
        ])
      );
      expect(args).not.toContain("--write-auto-subs");
      expect(writeFileMock).toHaveBeenCalledWith(expect.any(String), expect.any(String), {
        mode: 0o600,
      });
      expect(rmMock).toHaveBeenCalledWith("/tmp/tau-captions-test", {
        recursive: true,
        force: true,
      });
    }
  );

  it("无字幕时不启动下载，取消时不开始探测", async () => {
    spawnPlans.push({ code: 0, stdout: "{}" });
    await expect(
      YtDlpService.getCaptions("https://video.test/v", undefined, new AbortController().signal)
    ).resolves.toBeNull();
    expect(spawnMock).toHaveBeenCalledTimes(1);
    await expect(
      YtDlpService.getCaptions("https://video.test/v", undefined, AbortSignal.abort())
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it("downloadVideo 在格式不可用时应自动回退到 best 格式", async () => {
    spawnPlans.push(
      {
        code: 1,
        stderr: "ERROR: [youtube] DFyc0rFBptE: Requested format is not available",
      },
      {
        code: 0,
      }
    );

    const result = await YtDlpService.downloadVideo({
      url: "https://www.youtube.com/watch?v=DFyc0rFBptE",
      videoFormatId: "96",
      audioFormatId: "140",
      outputDir: "/tmp",
      basename: "yt-cache",
      targetExt: "mp4",
    });

    expect(result.outputPath).toBe(path.join("/tmp", "yt-cache.mp4"));
    expect(result.fileSize).toBe(2048);
    expect(spawnMock).toHaveBeenCalledTimes(2);

    const firstArgs = spawnMock.mock.calls[0][1] as string[];
    const secondArgs = spawnMock.mock.calls[1][1] as string[];

    expect(firstArgs).toContain("--no-js-runtimes");
    expect(firstArgs).toContain(`node:${process.execPath}`);
    expect(firstArgs).toContain("96+140");

    expect(secondArgs).toContain("--no-js-runtimes");
    expect(secondArgs).toContain(`node:${process.execPath}`);
    expect(secondArgs).toContain("bestvideo+bestaudio/best");

    const firstSpawnOptions = spawnMock.mock.calls[0][2];
    const secondSpawnOptions = spawnMock.mock.calls[1][2];
    expect(firstSpawnOptions.env.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(secondSpawnOptions.env.ELECTRON_RUN_AS_NODE).toBe("1");
  });

  it("downloadVideo 非格式错误时不应触发回退", async () => {
    spawnPlans.push({
      code: 1,
      stderr: "ERROR: network timeout",
    });

    await expect(
      YtDlpService.downloadVideo({
        url: "https://www.youtube.com/watch?v=DFyc0rFBptE",
        videoFormatId: "96",
        audioFormatId: "140",
        outputDir: "/tmp",
        basename: "yt-cache",
        targetExt: "mp4",
      })
    ).rejects.toThrow("network timeout");

    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it("音频格式失效时提取合流中的音频，采用后处理产物且不记录来源或代理凭据", async () => {
    vi.stubEnv("NO_PROXY", "*");
    const info = vi.spyOn(log, "info").mockImplementation(() => undefined);
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const proxy = "http://synthetic-user:synthetic-password@127.0.0.1:7890";
    spawnPlans.push(
      { code: 1, stderr: `Requested format is not available: ${proxy}` },
      {
        code: 0,
        stdout: '__TAU_AUDIO_PATH__{"path":"/tmp/audio-cache.download.webm","codec":"opus"}\n',
      },
      { code: 0 }
    );
    const result = await YtDlpService.downloadAudio({
      url: "https://www.youtube.com/watch?v=example&token=synthetic-token",
      audioFormatId: "140",
      outputDir: "/tmp",
      basename: "audio-cache",
      proxy,
    });
    expect(result.outputPath).toBe("/tmp/audio-cache.opus");
    const args = spawnMock.mock.calls
      .filter(call => call[0] === "/tmp/yt-dlp")
      .map(call => call[1] as string[]);
    for (const command of args) {
      expect(command[command.indexOf("--proxy") + 1]).not.toBe(proxy);
      expect(command.at(-2)).toBe("--");
    }
    const environment = spawnMock.mock.calls[0][2].env;
    expect(environment.NO_PROXY).toBe("");
    expect(environment.no_proxy).toBe("");
    expect(environment.https_proxy).toBe(args[0][args[0].indexOf("--proxy") + 1]);
    expect(args[0][args[0].indexOf("-f") + 1]).toContain("format_id=140");
    expect(args[1][args[1].indexOf("-f") + 1]).toContain("bestaudio");
    expect(args[1][args[1].indexOf("-f") + 1]).toContain("/best[");
    const audio = spawnMock.mock.calls.find(call => call[0] === "/tmp/ffmpeg")?.[1];
    expect(audio).toEqual(
      expect.arrayContaining([
        "-protocol_whitelist",
        "file,pipe",
        "-map",
        "0:a:0",
        "-vn",
        "-c:a",
        "copy",
      ])
    );
    expect(JSON.stringify([info.mock.calls, warn.mock.calls])).not.toMatch(
      /synthetic-password|synthetic-token/
    );
  });

  it.each([
    { url: "https://127.0.0.1/private" },
    { url: "file:///private/audio" },
    { audioFormatId: "140+137" },
    { proxy: "file:///tmp/proxy" },
    { basename: "../outside" },
  ])("无效音频提取输入不会启动子进程：%j", async invalid => {
    await expect(
      YtDlpService.downloadAudio({
        url: "https://www.youtube.com/watch?v=example",
        outputDir: "/tmp",
        basename: "audio-cache",
        ...invalid,
      })
    ).rejects.toThrow();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(FfmpegService.ensureBinary).not.toHaveBeenCalled();
  });

  it("拒绝下载器返回的越界或非本次下载的产物", async () => {
    for (const output of ["/outside/audio-cache.m4a", "/tmp/audio-cache.mp4"]) {
      spawnPlans.push({
        code: 0,
        stdout: `__TAU_AUDIO_PATH__${JSON.stringify({ path: output, codec: "aac" })}\n`,
      });
      await expect(
        YtDlpService.downloadAudio({
          url: "https://www.youtube.com/watch?v=example",
          outputDir: "/tmp",
          basename: "audio-cache",
        })
      ).rejects.toMatchObject({ code: "format" });
    }
  });

  it("失败诊断保留错误类别，错误 cause 和日志不保留 URL 中的凭据或签名", async () => {
    const logged = vi.spyOn(log, "error").mockImplementation(() => undefined);
    spawnPlans.push({
      code: 1,
      stderr:
        "Requested format is not available: https://user:synthetic-password@cdn.test/audio?token=synthetic-token",
    });
    const failure = await YtDlpService.downloadAudio({
      url: "https://www.youtube.com/watch?v=example",
      outputDir: "/tmp",
      basename: "audio-cache",
    }).catch(error => error);
    expect(failure).toMatchObject({
      code: "format",
      cause: { message: expect.stringContaining("Requested format is not available") },
    });
    expect(String(failure.cause)).not.toMatch(/synthetic-password|synthetic-token/);
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/synthetic-password|synthetic-token/);
  });
});

describe("createYtDlpDownloadFailure", () => {
  it("CLI诊断沿用原分类规则，保留原cause供主进程诊断", async () => {
    const { createYtDlpDownloadFailure } = await import("../YtDlpService");
    for (const [raw, code] of [
      ["No supported JavaScript runtime could be found", "runtime"],
      ["ERROR: Requested format is not available", "format"],
      ["The user aborted a request", "timeout"],
      ["ERROR: something else", "download"],
    ]) {
      const cause = new Error(raw);
      const failure = createYtDlpDownloadFailure(raw, cause);
      expect(failure.code).toBe(code);
      expect(failure.cause).toBe(cause);
    }
  });
});
