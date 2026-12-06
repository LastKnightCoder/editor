import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  RemoteVideoDepsProvider,
  type UseRemoteVideoDeps,
} from "@tau/shared/src/hooks/useRemoteVideo";
import type { VideoMetaInfo } from "@/types";
import { usePreviewSource } from "../usePreviewSource";

const wire = vi.hoisted(() => ({
  online: vi.fn(),
  close: vi.fn(async () => undefined),
  remoteStream: vi.fn(),
  providers: { ready: true, providers: [] as { id: string; name: string }[] },
}));
vi.mock("@tau/shared", async () => {
  const remote = await import("@tau/shared/src/hooks/useRemoteVideo");
  return { useRemoteVideoWithContext: remote.useRemoteVideoWithContext };
});
vi.mock("@/commands/online-video-cache", () => ({
  openOnlineVideoPlayback: wire.online,
  closeOnlineVideoStream: wire.close,
  openRemoteVideoStream: wire.remoteStream,
}));
vi.mock("@/commands", () => ({ convertFileSrc: async (value: string) => value }));
vi.mock("@/hooks/useVideoProviders", () => ({ useVideoProviders: () => wire.providers }));
vi.mock("@/components/OnlineVideoLoader", () => ({ default: () => null }));
vi.mock("@/components/RemoteVideoLoader", () => ({ default: () => null }));
vi.mock("@/stores/useSettingStore", () => ({
  default: (select: (state: unknown) => unknown) =>
    select({ setting: { misc: { video: { autoCacheRemote: true } } } }),
}));

function deferred<T>() {
  let resolve: (value: T) => void = () => {
    throw new Error("Promise 尚未建立");
  };
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

let root: Root;
let host: HTMLDivElement;
let latest: ReturnType<typeof usePreviewSource>;
const cache = vi.fn<UseRemoteVideoDeps["cacheVideo"]>();
const status = vi.fn<UseRemoteVideoDeps["getCacheStatus"]>();
const deps: UseRemoteVideoDeps = {
  cacheVideo: cache,
  getCacheStatus: status,
  showError: () => undefined,
  isRemoteUrl: () => true,
};
const remote = (id: string): VideoMetaInfo => ({
  type: "remote",
  url: `https://example.test/${id}`,
});
function View({ meta, enabled }: { meta: VideoMetaInfo; enabled: boolean }) {
  latest = usePreviewSource(meta, enabled);
  return null;
}
const render = (meta: VideoMetaInfo, enabled = true) =>
  act(async () => {
    root.render(
      <RemoteVideoDepsProvider deps={deps}>
        <View meta={meta} enabled={enabled} />
      </RemoteVideoDepsProvider>
    );
  });
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  status.mockResolvedValue(null);
  cache.mockResolvedValue({ localUrl: "local.mp4", fileSize: 42, cached: false });
  wire.remoteStream.mockImplementation(async (url: string) => ({
    mode: /\.m3u8(?:$|[?#])/i.test(url) ? "hls" : "stream",
    url: `http://127.0.0.1:24678/video-stream/mock/${encodeURIComponent(url)}`,
    sessionId: `session:${url}`,
  }));
  wire.providers = { ready: true, providers: [] };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it("切换已缓存来源不会把下载授权带到未缓存的视频", async () => {
  status.mockImplementation(async url =>
    url.endsWith("/a") ? { cached: true, localPath: "a.mp4" } : null
  );
  await render(remote("a"));
  expect(latest.src).toBe("a.mp4");
  await render(remote("b"));
  expect(latest.needsDownload).toBe(true);
  expect(latest.src).toBeNull();
  expect(cache).not.toHaveBeenCalled();
  await act(async () => latest.choose("download"));
  expect(latest.ready).toBe(true);
  expect(latest.src).toBe("local.mp4");
  expect(cache.mock.calls.map(([input]) => input.url)).toEqual(["https://example.test/b"]);
});

it("切换或关闭后迟到的缓存检查不会开始下载或覆盖当前来源", async () => {
  const old = deferred<Awaited<ReturnType<UseRemoteVideoDeps["getCacheStatus"]>>>();
  status.mockImplementation(url => (url.endsWith("/a") ? old.promise : Promise.resolve(null)));
  await render(remote("a"));
  await act(async () => latest.choose("download"));
  await render(remote("b"));
  await act(async () => old.resolve(null));
  expect(latest.needsDownload).toBe(true);
  expect(cache).not.toHaveBeenCalled();
  await render(remote("b"), false);
  expect(latest.ready).toBe(false);
});

it("旧下载完成后不污染新来源，在线播放也不启动缓存任务", async () => {
  const download = deferred<Awaited<ReturnType<UseRemoteVideoDeps["cacheVideo"]>>>();
  cache.mockReturnValueOnce(download.promise);
  await render(remote("a"));
  await act(async () => latest.choose("download"));
  await render(remote("b"));
  await act(async () => latest.choose("stream"));
  await act(async () => download.resolve({ localUrl: "old.mp4", fileSize: 1, cached: false }));
  expect(latest.src).toBe(
    `http://127.0.0.1:24678/video-stream/mock/${encodeURIComponent("https://example.test/b")}`
  );
  expect(latest.useLocalVideo).toBe(false);
  expect(latest.streaming).toBe(true);
  expect(wire.remoteStream).toHaveBeenCalledWith("https://example.test/b");
  expect(cache.mock.calls.map(([input]) => input.url)).toEqual(["https://example.test/a"]);
});

it("下载失败后重试命中缓存会清除旧错误并恢复播放", async () => {
  cache.mockRejectedValueOnce(new Error("connection lost"));
  await render(remote("a"));
  await act(async () => latest.choose("download"));
  expect(latest.error).toBe("connection lost");
  status.mockResolvedValue({ cached: true, localPath: "recovered.mp4" });
  await act(async () => latest.retry?.());
  expect(latest.error).toBeNull();
  expect(latest.src).toBe("recovered.mp4");
  expect(latest.cached).toBe(true);
});

it("本地来源不做网络取源，插件启用后自动取源且失败可以重试", async () => {
  await render({ type: "local", filePath: "D:/video.mp4" });
  expect(latest.src).toBe("D:/video.mp4");
  expect(status).not.toHaveBeenCalled();
  const meta = { type: "bilibili", bvid: "video-id" };
  await render(meta);
  expect(latest.ready).toBe(false);
  expect(wire.online).not.toHaveBeenCalled();
  wire.providers = { ready: true, providers: [{ id: "bilibili", name: "Bilibili" }] };
  wire.online.mockRejectedValueOnce(new Error("provider unavailable"));
  await render(meta);
  expect(latest.error).toContain("provider unavailable");
  wire.online.mockResolvedValue({
    mode: "local",
    localPath: "plugin.mp4",
    fileSize: 10,
    cached: false,
  });
  await act(async () => latest.retry?.());
  expect(latest.src).toBe("plugin.mp4");
  expect(latest.error).toBeNull();
});

it.skipIf(process.env.TAU_VIDEO_NOTE_STRESS !== "1")(
  "连续切换一千个来源并逆序接收旧结果，不下载未经选择的视频",
  async () => {
    const waiting = new Map<
      string,
      ReturnType<typeof deferred<Awaited<ReturnType<UseRemoteVideoDeps["getCacheStatus"]>>>>
    >();
    status.mockImplementation(url => {
      const value = deferred<Awaited<ReturnType<UseRemoteVideoDeps["getCacheStatus"]>>>();
      waiting.set(url, value);
      return value.promise;
    });
    for (let index = 0; index < 1000; index++) await render(remote(String(index)));
    await act(async () => {
      for (const value of [...waiting.values()].reverse()) value.resolve(null);
    });
    expect(cache).not.toHaveBeenCalled();
    expect(latest.needsDownload).toBe(true);
    await act(async () => latest.choose("stream"));
    expect(latest.src).toBe(
      `http://127.0.0.1:24678/video-stream/mock/${encodeURIComponent("https://example.test/999")}`
    );
    console.info("[video preview stress] sources=1000, unauthorizedDownloads=0");
  },
  60_000
);
