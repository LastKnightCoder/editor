import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VideoMetaInfo } from "@/types";
import { useVideoNoteSource } from "../useVideoNoteSource";

const idle = { videoUrl: null, mode: null, loading: false, error: null, streamProgress: null };
const idleStream = {
  streamUrl: null,
  mode: null,
  loading: false,
  error: null,
  retry: vi.fn(),
};
const { online, remote, remoteStream } = vi.hoisted(() => ({
  online: vi.fn(),
  remote: vi.fn(),
  remoteStream: vi.fn(),
}));
vi.mock("@/hooks/useOnlineVideo", () => ({ useOnlineVideo: online }));
vi.mock("@/hooks/useRemoteVideoStream", () => ({ useRemoteVideoStream: remoteStream }));
vi.mock("@tau/shared", () => ({ useRemoteVideoWithContext: remote }));
vi.mock("@/stores/useSettingStore", () => ({
  default: (select: (s: unknown) => unknown) =>
    select({ setting: { misc: { video: { autoCacheRemote: true } } } }),
}));
vi.mock("@/utils/video", () => ({
  shouldUseLocalVideoCache: () => true,
  isHlsVideoUrl: (url: string) => /\.m3u8(?:$|[?#])/i.test(url),
}));
vi.mock("@/components/OnlineVideoLoader", () => ({ default: () => null }));
vi.mock("@/components/RemoteVideoLoader", () => ({ default: () => null }));

type Source = ReturnType<typeof useVideoNoteSource>;

function renderSource(metaInfo: VideoMetaInfo | null) {
  let result: Source | undefined;
  function Harness() {
    result = useVideoNoteSource(metaInfo);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Harness />));
  return { result: result!, unmount: () => act(() => root.unmount()) };
}

describe("useVideoNoteSource", () => {
  let unmount: (() => void) | undefined;
  afterEach(() => {
    unmount?.();
    vi.clearAllMocks();
  });

  it("本地视频：直接用文件路径，走 LocalVideo", () => {
    online.mockReturnValue(idle);
    remote.mockReturnValue(idle);
    remoteStream.mockReturnValue(idleStream);
    const r = renderSource({ type: "local", filePath: "/a.mp4" } as VideoMetaInfo);
    unmount = r.unmount;
    expect(r.result).toMatchObject({ src: "/a.mp4", useLocalVideo: true, ready: true });
    // 不适用的来源 hook 收到 undefined
    expect(online).toHaveBeenCalledWith(undefined);
    expect(remote).toHaveBeenCalledWith(undefined, {});
    expect(remoteStream).toHaveBeenCalledWith(undefined);
  });

  it("视频插件内容：地址与加载态取自提供方插件取源", () => {
    online.mockReturnValue({ ...idle, videoUrl: "blob:bili", mode: "local" });
    remote.mockReturnValue(idle);
    remoteStream.mockReturnValue(idleStream);
    const meta = { type: "bilibili", bvid: "BV1", cid: "1" } as VideoMetaInfo;
    const r = renderSource(meta);
    unmount = r.unmount;
    expect(online).toHaveBeenCalledWith(meta);
    expect(r.result).toMatchObject({ src: "blob:bili", useLocalVideo: false, ready: true });
  });

  it("远程视频下载中：未就绪", () => {
    online.mockReturnValue(idle);
    remote.mockReturnValue({ ...idle, loading: true });
    remoteStream.mockReturnValue(idleStream);
    const r = renderSource({ type: "remote", url: "https://x/v.mp4" } as VideoMetaInfo);
    unmount = r.unmount;
    expect(remote).toHaveBeenCalledWith("https://x/v.mp4", {});
    expect(r.result).toMatchObject({ loading: true, ready: false });
  });

  it("远程 HLS 链接直接走本机流式代理，不进入本地缓存下载", () => {
    online.mockReturnValue(idle);
    remote.mockReturnValue(idle);
    remoteStream.mockReturnValue({
      ...idleStream,
      streamUrl: "http://127.0.0.1:24678/video-stream/tok/index.m3u8",
      mode: "hls",
    });
    const r = renderSource({ type: "remote", url: "https://x/live/index.m3u8" } as VideoMetaInfo);
    unmount = r.unmount;
    expect(remote).toHaveBeenCalledWith(undefined, {});
    expect(remoteStream).toHaveBeenCalledWith("https://x/live/index.m3u8");
    expect(r.result).toMatchObject({
      src: "http://127.0.0.1:24678/video-stream/tok/index.m3u8",
      useLocalVideo: false,
      streaming: true,
      ready: true,
    });
  });

  it("元信息未到：视为加载中", () => {
    online.mockReturnValue(idle);
    remote.mockReturnValue(idle);
    remoteStream.mockReturnValue(idleStream);
    const r = renderSource(null);
    unmount = r.unmount;
    expect(r.result).toMatchObject({ src: null, loading: true, ready: false });
  });
});
