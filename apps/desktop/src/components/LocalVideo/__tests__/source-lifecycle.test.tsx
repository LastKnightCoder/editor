import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VideoPlayerProps } from "@tau/shared";
import type { MediaSource } from "@/utils/mediaSource";
import LocalVideo from "../index";

const wire = vi.hoisted(() => ({
  resolve: vi.fn(),
  local: vi.fn(),
  open: vi.fn(),
  close: vi.fn(async () => undefined),
}));
vi.mock("@/utils/mediaSource", () => ({ resolveMediaSource: wire.resolve }));
vi.mock("@/utils/localMediaPath", () => ({
  resolveLocalMediaPath: wire.local,
  isDirectMediaUrl: (url: string) => url.startsWith("http://127.0.0.1"),
  toLocalMediaPreviewUrl: vi.fn(),
}));
vi.mock("@/commands/online-video-cache", () => ({
  openRemoteVideoStream: wire.open,
  closeOnlineVideoStream: wire.close,
}));
vi.mock("@/commands", () => ({ getHomeDir: async () => "D:/home" }));
vi.mock("@/utils", () => ({ remoteResourceToLocal: vi.fn() }));
vi.mock("@tau/shared", async () => {
  const { forwardRef } = await import("react");
  return {
    VideoPlayer: forwardRef<HTMLVideoElement, VideoPlayerProps>(({ src, onError }, ref) => (
      <video ref={ref} src={src} onError={onError} />
    )),
  };
});
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("本地文件重新关联后，旧解析结果不会覆盖新地址", async () => {
  let resolveOld: (value: MediaSource) => void = () => {
    throw new Error("未开始解析");
  };
  wire.resolve
    .mockReturnValueOnce(
      new Promise<MediaSource>(resolve => {
        resolveOld = resolve;
      })
    )
    .mockResolvedValueOnce({ url: "new.mp4", method: "direct" });
  await act(async () => root.render(<LocalVideo src="old-path" />));
  await act(async () => root.render(<LocalVideo src="new-path" />));
  await act(async () => resolveOld({ url: "old.mp4", method: "direct" }));
  expect(host.querySelector("video")?.getAttribute("src")).toBe("new.mp4");
});

it("解析与备用取源失败均向宿主报告真实原因，能够由宿主展示恢复动作", async () => {
  const failures: unknown[] = [];
  const original = new Error("file permission denied");
  wire.resolve.mockRejectedValueOnce(original);
  await act(async () =>
    root.render(
      <LocalVideo
        src="broken"
        onLoadError={error => {
          failures.push(error);
        }}
      />
    )
  );
  expect(host.querySelector("video")).toBeNull();
  expect(failures).toEqual([original]);
  wire.resolve.mockResolvedValueOnce({ url: "app-video", method: "app-protocol" });
  const fallback = new Error("fallback unavailable");
  wire.local.mockRejectedValueOnce(fallback);
  await act(async () =>
    root.render(
      <LocalVideo
        src="recoverable"
        onLoadError={error => {
          failures.push(error);
        }}
      />
    )
  );
  const video = host.querySelector("video");
  if (!video) throw new Error("缺少播放器");
  await act(async () => video.dispatchEvent(new Event("error")));
  expect(failures).toEqual([original, fallback]);
});

it("流式代理就绪前不把原始远程地址交给播放器，迟到的旧会话会关闭", async () => {
  const pending = new Map<string, (value: object) => void>();
  wire.resolve.mockImplementation(async (url: string) => ({ url, method: "remote" }));
  wire.open.mockImplementation((url: string) => new Promise(resolve => pending.set(url, resolve)));
  const first = "https://cdn.test/first.mp4";
  const second = "https://cdn.test/second.mp4";
  await act(async () => root.render(<LocalVideo src={first} autoCacheRemote={false} />));
  expect(host.querySelector("video")).toBeNull();
  await act(async () => root.render(<LocalVideo src={second} autoCacheRemote={false} />));
  await act(async () =>
    pending.get(first)?.({ mode: "stream", url: "http://127.0.0.1/old", sessionId: "old" })
  );
  expect(host.querySelector("video")).toBeNull();
  expect(wire.close).toHaveBeenCalledWith("old");
  await act(async () =>
    pending.get(second)?.({ mode: "stream", url: "http://127.0.0.1/new", sessionId: "new" })
  );
  expect(host.querySelector("video")?.getAttribute("src")).toBe("http://127.0.0.1/new");
});
