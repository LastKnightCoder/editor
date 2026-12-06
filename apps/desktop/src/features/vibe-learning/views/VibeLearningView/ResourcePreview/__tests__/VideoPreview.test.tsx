import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RemoteVideoDepsProvider } from "@tau/shared/src/hooks/useRemoteVideo";
import useSettingStore from "@/stores/useSettingStore";
import type { VLResource } from "@/types/vibe-learning";
import VideoPreview from "../VideoPreview";

const wire = vi.hoisted(() => ({
  status: vi.fn(),
  download: vi.fn(),
  open: vi.fn(),
  close: vi.fn(async () => undefined),
}));
vi.mock("@/commands/online-video-cache", () => ({
  openRemoteVideoStream: wire.open,
  closeOnlineVideoStream: wire.close,
}));
vi.mock("@/hooks/useOnlineVideo", () => ({
  useOnlineVideo: () => ({
    videoUrl: null,
    mode: null,
    loading: false,
    error: null,
    streamProgress: null,
    retry: vi.fn(),
  }),
}));
vi.mock("@tau/shared", async () => {
  const remote = await import("@tau/shared/src/hooks/useRemoteVideo");
  return {
    useRemoteVideoWithContext: remote.useRemoteVideoWithContext,
    VideoPlayer: ({ src }: { src: string }) => <video src={src} />,
  };
});
vi.mock("@/components/LocalVideo", () => ({
  default: ({ src }: { src: string }) => <video src={src} />,
}));
vi.mock("@/components/OnlineVideoLoader", () => ({ default: () => null }));
vi.mock("@/components/RemoteVideoLoader", () => ({ default: () => null }));
vi.mock("@/components/MediaTranscript/TranscriptPanel", () => ({ default: () => null }));
vi.mock("@/components/MediaTranscript/useTranscriptSync", () => ({
  useTranscriptSync: () => ({ setMediaRef: vi.fn(), segmentRefsMap: new Map() }),
}));
vi.mock("../useMediaCitation", () => ({ useMediaCitation: () => ({ setMediaRef: vi.fn() }) }));

const deps = {
  getCacheStatus: wire.status,
  cacheVideo: wire.download,
  showError: vi.fn(),
  isRemoteUrl: (url: string) => /^https?:/.test(url),
};
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  wire.status.mockResolvedValue(null);
  useSettingStore.setState(state => ({
    setting: {
      ...state.setting,
      misc: {
        ...state.setting.misc,
        video: { ...state.setting.misc.video, autoCacheRemote: false },
      },
    },
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = (url: string) =>
  act(async () =>
    root.render(
      <RemoteVideoDepsProvider deps={deps}>
        <VideoPreview
          resource={
            {
              id: 1,
              projectId: 1,
              sortIndex: 0,
              createTime: 0,
              updateTime: 0,
              name: "Video",
              originalPath: url,
              markdownPath: null,
              resourceType: "video",
              fileSize: null,
              duration: null,
              sourceType: null,
              sourceMetaInfo: null,
              transcriptSegments: [],
            } satisfies VLResource
          }
        />
      </RemoteVideoDepsProvider>
    )
  );

it("Notebook 关闭自动缓存后等代理就绪再播放普通远程视频", async () => {
  let ready!: (value: object) => void;
  wire.open.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        ready = resolve;
      })
  );
  await render("https://cdn.test/video.mp4");
  expect(host.querySelector("video")).toBeNull();
  expect(wire.download).not.toHaveBeenCalled();
  await act(async () =>
    ready({
      mode: "stream",
      url: "http://127.0.0.1:24678/video-stream/ready/media",
      sessionId: "ready",
    })
  );
  expect(host.querySelector("video")?.getAttribute("src")).toBe(
    "http://127.0.0.1:24678/video-stream/ready/media"
  );
});

it("Notebook 优先播放已有缓存，HLS 则始终经过代理", async () => {
  wire.status.mockResolvedValueOnce({ cached: true, localPath: "cached.mp4", fileSize: 42 });
  await render("https://cdn.test/video.mp4");
  expect(host.querySelector("video")?.getAttribute("src")).toBe("cached.mp4");
  expect(wire.open).not.toHaveBeenCalled();
  wire.open.mockResolvedValueOnce({
    mode: "hls",
    url: "http://127.0.0.1:24678/video-stream/hls/master.m3u8",
    sessionId: "hls",
  });
  await render("https://cdn.test/playlist.m3u8");
  expect(host.querySelector("video")?.getAttribute("src")).toBe(
    "http://127.0.0.1:24678/video-stream/hls/master.m3u8"
  );
  expect(wire.status.mock.calls.map(([url]) => url)).toEqual(["https://cdn.test/video.mp4"]);
  expect(wire.download).not.toHaveBeenCalled();
});
