import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { ipcMain } from "electron";
import { libraryExecution } from "../../services/library-storage/host";
import { pluginAudioRelay } from "../../services/plugin-video";
import { fetchMediaStream } from "../../services/online-video-stream-request";
import YtDlpService from "../../utils/YtDlpService";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock("../../services/library-storage/host", () => ({
  libraryExecution: { paths: vi.fn(), optionalPaths: vi.fn() },
}));
vi.mock("../../services/library-storage/request", () => ({
  libraryRequestHandler: (handler: unknown) => handler,
}));
vi.mock("../../services/plugin-video", () => ({
  pluginAudioRelay: {
    call: vi.fn(),
    providers: () => ({ providers: [] }),
    subscribeProviders: () => () => undefined,
  },
}));
vi.mock("../../services/online-video-stream-request", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../services/online-video-stream-request")>();
  return { ...actual, fetchMediaStream: vi.fn(actual.fetchMediaStream) };
});
vi.mock("../../utils/YtDlpService", async importOriginal => {
  const actual = await importOriginal<typeof import("../../utils/YtDlpService")>();
  return {
    ...actual,
    default: {
      ...actual.default,
      downloadAudio: vi.fn(),
    },
  };
});

import { onlineAudioCacheId, ensureOnlineAudio, init } from "../online-audio-cache";

describe("onlineAudioCacheId", () => {
  // 插件每次 resolve 返回的引用键顺序可能不同，缓存不能因此重复下载
  it("同一提供方的同一引用不论键顺序都落到同一缓存", () => {
    expect(onlineAudioCacheId({ providerId: "xiaoyuzhou", ref: { eid: "a", season: 2 } })).toBe(
      onlineAudioCacheId({ providerId: "xiaoyuzhou", ref: { season: 2, eid: "a" } })
    );
  });

  it("不同提供方的相同引用是不同缓存", () => {
    expect(onlineAudioCacheId({ providerId: "a", ref: { id: "1" } })).not.toBe(
      onlineAudioCacheId({ providerId: "b", ref: { id: "1" } })
    );
  });
});

it("音频缓存下载拒绝回环地址，不能绕过播放代理的目标校验", async () => {
  const root = await mkdtemp(join(tmpdir(), "tau-audio-download-"));
  vi.mocked(libraryExecution.paths).mockReturnValue({ location: { root } } as never);
  vi.mocked(pluginAudioRelay.call).mockResolvedValue({
    url: "http://127.0.0.1/private",
    headers: { "X-API-Key": "synthetic" },
  } as never);
  const unsafeFetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("private data"));
  try {
    await expect(
      ensureOnlineAudio({ providerId: "cloud", ref: { id: "private" } })
    ).rejects.toMatchObject({ code: "destination" });
    expect(unsafeFetch).not.toHaveBeenCalled();
  } finally {
    unsafeFetch.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

it("URL 为 .m4s 且响应头为 octet-stream 时按 playback.mimeType 落盘为 .m4a", async () => {
  const root = await mkdtemp(join(tmpdir(), "tau-audio-mime-"));
  vi.mocked(libraryExecution.paths).mockReturnValue({ location: { root } } as never);
  vi.mocked(pluginAudioRelay.call).mockResolvedValue({
    url: "https://cdn.example.com/audio.m4s",
    headers: { Referer: "https://www.bilibili.com/" },
    mimeType: "audio/mp4",
  } as never);
  vi.mocked(fetchMediaStream).mockResolvedValueOnce({
    status: 200,
    ok: true,
    headers: new Headers({ "content-type": "application/octet-stream", "content-length": "4" }),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        controller.close();
      },
    }),
    url: "https://cdn.example.com/audio.m4s",
  });
  try {
    const result = await ensureOnlineAudio({
      providerId: "bilibili",
      ref: { bvid: "BV1", cid: "100" },
    });
    expect(result.localPath.endsWith(".m4a")).toBe(true);
    expect(result.fileSize).toBe(4);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("extract 播放源经 YtDlpService 下载纯音频轨并写入缓存索引", async () => {
  const root = await mkdtemp(join(tmpdir(), "tau-audio-extract-"));
  vi.mocked(libraryExecution.paths).mockReturnValue({ location: { root } } as never);
  vi.mocked(pluginAudioRelay.call).mockResolvedValue({
    kind: "extract",
    url: "https://www.youtube.com/watch?v=abc",
    audioFormat: "140",
    proxy: "http://127.0.0.1:7890",
  } as never);
  vi.mocked(YtDlpService.downloadAudio).mockImplementationOnce(async options => {
    const outputPath = join(options.outputDir, `${options.basename}.m4a`);
    await writeFile(outputPath, Buffer.from("audio-bytes"));
    options.onProgress?.({
      stage: "downloading",
      percent: 100,
      downloadedBytes: 11,
      totalBytes: 11,
      code: "video.track.completed",
    });
    return { outputPath, fileSize: 11 };
  });
  const onProgress = vi.fn();
  try {
    const result = await ensureOnlineAudio(
      {
        providerId: "youtube",
        ref: { url: "https://www.youtube.com/watch?v=abc", audioStream: "140" },
        title: "Talk",
      },
      { onProgress }
    );
    expect(YtDlpService.downloadAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://www.youtube.com/watch?v=abc",
        audioFormatId: "140",
        proxy: "http://127.0.0.1:7890",
      })
    );
    expect(result.localPath.endsWith(".m4a")).toBe(true);
    expect(await readFile(result.localPath, "utf8")).toBe("audio-bytes");
    expect(onProgress).toHaveBeenCalledWith(11, 11);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("唯一等待者取消后立即重开会创建新下载，旧任务退出不能删除替代任务", async () => {
  const root = await mkdtemp(join(tmpdir(), "tau-audio-reopen-"));
  vi.mocked(libraryExecution.paths).mockReturnValue({ location: { root } } as never);
  vi.mocked(pluginAudioRelay.call).mockResolvedValue({
    kind: "extract",
    url: "https://www.youtube.com/watch?v=abc",
  } as never);
  const jobs: { signal: AbortSignal; finish(): Promise<void>; fail(): void }[] = [];
  vi.mocked(YtDlpService.downloadAudio)
    .mockReset()
    .mockImplementation(
      options =>
        new Promise((resolve, reject) => {
          if (!options.signal) throw new Error("Missing download signal");
          jobs.push({
            signal: options.signal,
            finish: async () => {
              const outputPath = join(options.outputDir, `${options.basename}.opus`);
              await writeFile(outputPath, "audio");
              resolve({ outputPath, fileSize: 5 });
            },
            fail: () => reject(new DOMException("cancelled", "AbortError")),
          });
        })
    );
  const target = { providerId: "youtube", ref: { url: "https://www.youtube.com/watch?v=abc" } };
  const cancelled = new AbortController();
  try {
    const first = ensureOnlineAudio(target, { signal: cancelled.signal });
    await vi.waitFor(() => expect(jobs).toHaveLength(1));
    const firstRejected = expect(first).rejects.toMatchObject({ name: "AbortError" });
    cancelled.abort();
    await firstRejected;
    expect(jobs[0].signal.aborted).toBe(true);
    const second = ensureOnlineAudio(target);
    await vi.waitFor(() => expect(jobs).toHaveLength(2));
    jobs[0].fail();
    await jobs[1].finish();
    const result = await second;
    expect(await readFile(result.localPath, "utf8")).toBe("audio");
    const cached = await ensureOnlineAudio(target);
    expect(cached.cached).toBe(true);
    expect(cached.localPath).toBe(result.localPath);
    expect(jobs).toHaveLength(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("一个等待者取消时保留其他等待者的下载", async () => {
  const root = await mkdtemp(join(tmpdir(), "tau-audio-shared-"));
  vi.mocked(libraryExecution.paths).mockReturnValue({ location: { root } } as never);
  vi.mocked(pluginAudioRelay.call).mockResolvedValue({
    kind: "extract",
    url: "https://www.youtube.com/watch?v=shared",
  } as never);
  let finish: (() => Promise<void>) | undefined;
  let downloading: AbortSignal | undefined;
  vi.mocked(YtDlpService.downloadAudio)
    .mockReset()
    .mockImplementation(
      options =>
        new Promise(resolve => {
          downloading = options.signal;
          finish = async () => {
            const outputPath = join(options.outputDir, `${options.basename}.m4a`);
            await writeFile(outputPath, "shared");
            resolve({ outputPath, fileSize: 6 });
          };
        })
    );
  const target = { providerId: "youtube", ref: { url: "https://www.youtube.com/watch?v=shared" } };
  const a = new AbortController();
  const b = new AbortController();
  try {
    const first = ensureOnlineAudio(target, { signal: a.signal });
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    const subscribed = vi.spyOn(b.signal, "addEventListener");
    const second = ensureOnlineAudio(target, { signal: b.signal });
    await vi.waitFor(() =>
      expect(subscribed).toHaveBeenCalledWith("abort", expect.any(Function), { once: true })
    );
    const firstRejected = expect(first).rejects.toMatchObject({ name: "AbortError" });
    a.abort();
    await firstRejected;
    expect(downloading?.aborted).toBe(false);
    await finish?.();
    const result = await second;
    expect(await readFile(result.localPath, "utf8")).toBe("shared");
    expect(YtDlpService.downloadAudio).toHaveBeenCalledTimes(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("无资料库的 extract 请求返回可操作的宿主错误，不启动下载", async () => {
  vi.mocked(libraryExecution.optionalPaths).mockReturnValue(undefined);
  vi.mocked(pluginAudioRelay.call).mockResolvedValue({
    kind: "extract",
    url: "https://www.youtube.com/watch?v=abc",
  } as never);
  vi.mocked(YtDlpService.downloadAudio).mockClear();
  init();
  const handler = vi
    .mocked(ipcMain.handle)
    .mock.calls.find(([channel]) => channel === "online-audio-cache:open-stream")?.[1];
  if (!handler) throw new Error("Missing stream handler");
  const owner = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false });
  const response = await handler({ sender: owner } as never, "unbound-request", {
    providerId: "youtube",
    ref: {},
  });
  expect(response).toMatchObject({ ok: false, failure: { code: "audioLibraryRequired" } });
  expect(YtDlpService.downloadAudio).not.toHaveBeenCalled();
});
