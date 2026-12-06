import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VideoSourceStatus } from "@/types/video-source";
import { useShellStore } from "@/app/shellStore";
import { openVideoDock } from "../videoDock";
import { rememberDatabaseConnection } from "@/services/command-context";
import { openVideoPage } from "@/editor-extensions/video-ref/openVideoPage";
import { VideoDock } from "../components/VideoDock";
import { videoNoteShareTranslator } from "../i18n";
import { listenMainWindowRequests } from "@/services/main-window-requests";
import { registerVideoPlayer } from "@/editor-extensions/video-ref/locator";
import { locateVideo } from "@/editor-extensions/video-ref/locator";

const wire = vi.hoisted(() => ({
  main: true,
  opened: vi.fn(),
  status: vi.fn(),
  focusedMain: vi.fn(),
  resolved: {
    status: undefined as VideoSourceStatus | undefined,
    problem: null as string | null,
    loading: false,
    error: undefined as string | undefined,
  },
  preview: {
    src: "cached.mp4" as string | null,
    ready: true,
    loading: false,
    error: null as string | null,
    useLocalVideo: false,
    cached: true,
    needsDownload: false,
    checking: false,
    loader: null,
    choose: vi.fn(),
    retry: vi.fn(),
  },
  posted: [] as unknown[],
}));
vi.mock("@/app/assistViews", () => ({
  getAssistView: (id: string) => ({ id, label: id, stackable: false }),
}));
vi.mock("@/services/page-navigation", () => ({
  getPageNavigation: () => ({ navigator: { current: () => ({ key: "home" }) } }),
  openPage: wire.opened,
}));
vi.mock("@/utils/window-role", () => ({ isMainWindow: () => wire.main }));
vi.mock("@/commands/video-source", () => ({
  getVideoSourceStatus: wire.status,
  relinkLocalVideoSource: vi.fn(),
}));
vi.mock("@/commands/window", () => ({ showAndFocusWindow: wire.focusedMain }));
vi.mock("@/stores/useSettingStore", () => ({
  default: Object.assign(
    (select: (state: unknown) => unknown) =>
      select({ setting: { database: { active: "library" } } }),
    { getState: () => ({ setting: { database: { active: "library" } } }) }
  ),
}));
vi.mock("@/editor-extensions/video-ref/queries", () => ({
  useVideoSourceStatus: () => wire.resolved,
  invalidateVideoSources: vi.fn(),
}));
vi.mock("../usePreviewSource", () => ({ usePreviewSource: () => wire.preview }));
vi.mock("@/hooks/useVideoProviders", () => ({ useVideoProviderName: () => "provider" }));
vi.mock("@/page/PageProvider", () => ({ useOverlayDismiss: () => undefined }));
vi.mock("@/components/LocalVideo", () => ({ default: () => null }));
vi.mock("@tau/shared", async () => {
  const { forwardRef } = await import("react");
  return {
    VideoPlayer: forwardRef<
      HTMLVideoElement,
      { src: string; onError?: React.ReactEventHandler<HTMLVideoElement> }
    >(({ src, onError }, ref) => (
      <div tabIndex={0}>
        <video ref={ref} src={src} onError={onError} />
      </div>
    )),
  };
});

const source = { sourceId: "library-id", kind: "video-note" as const, entityId: "video-a" };
let root: Root | undefined;
let host: HTMLDivElement;
const stop: (() => void)[] = [];
class Channel {
  static channels = new Set<Channel>();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) {
    Channel.channels.add(this);
  }
  postMessage(data: unknown) {
    wire.posted.push(data);
    for (const peer of Channel.channels)
      if (peer !== this && peer.name === this.name) peer.onmessage?.({ data });
  }
  close() {
    Channel.channels.delete(this);
  }
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  rememberDatabaseConnection({ databaseName: "library", connectionId: "original" });
  wire.main = true;
  wire.posted = [];
  wire.resolved = {
    status: {
      state: "available",
      videoNoteId: 7,
      title: "video",
      metaInfo: { type: "remote", url: "https://example.test/video" },
      localMissing: false,
      place: { kind: "project", projectId: 1, itemId: 2 },
      notes: [{ id: 9, contentId: 42 }],
    },
    problem: null,
    loading: false,
    error: undefined,
  };
  wire.status.mockResolvedValue([wire.resolved.status]);
  Object.assign(wire.preview, { src: "cached.mp4", ready: true, cached: true, error: null });
  useShellStore.setState({ assistStack: [], assistView: null, assistExpanded: false });
  vi.stubGlobal("BroadcastChannel", Channel);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  stop.splice(0).forEach(dispose => dispose());
  // 页面接收完挂起导航再释放，避免前一用例的待定位请求进入下一用例。
  registerVideoPlayer(source, { kind: "page", isVisible: () => false, seekTo: () => undefined })();
  useShellStore.getState().hideAssist();
  await vi.runOnlyPendingTimersAsync();
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Channel.channels.clear();
});
function Harness() {
  const stack = useShellStore(state => state.assistStack);
  const entry = stack.at(-1);
  if (entry?.view !== "video") return null;
  return (
    <VideoDock
      entry={entry}
      open
      onClose={() => useShellStore.getState().hideAssist()}
      update={patch => useShellStore.getState().updateAssistEntry(entry.key, patch)}
    />
  );
}
async function mount() {
  root = createRoot(host);
  await act(async () => root?.render(<Harness />));
}

it("切换视频只替换栈顶参数，返回目标和原链接快照都保留", async () => {
  useShellStore.getState().showAssist("chat");
  await openVideoDock(source, 12, {
    origin: { title: "original", url: "https://example.test/original" },
  });
  const key = useShellStore.getState().assistStack.at(-1)?.key;
  await openVideoDock({ ...source, entityId: "video-b" }, 24, {});
  const stack = useShellStore.getState().assistStack;
  expect(stack.map(entry => entry.view)).toEqual(["chat", "video"]);
  expect(stack.at(-1)?.key).toBe(key);
  expect(stack.at(-1)?.params).toMatchObject({ time: 24, source: { entityId: "video-b" } });
});

it.each(["close", "hide", "back"] as const)("%s 退场后还焦到打开预览的引用", async exit => {
  const target = document.createElement("button");
  host.append(target);
  const rect = new DOMRect(0, 0, 20, 20);
  vi.spyOn(target, "getClientRects").mockReturnValue(Object.assign([rect], { item: () => rect }));
  useShellStore.getState().showAssist("chat");
  await openVideoDock(source, 12, { element: target });
  if (exit === "close") useShellStore.getState().closeAssist();
  else if (exit === "hide") useShellStore.getState().hideAssist();
  else useShellStore.getState().backAssist(useShellStore.getState().assistStack[0].key);
  await vi.runOnlyPendingTimersAsync();
  expect(document.activeElement).toBe(target);
});

it("辅助窗口把来源和正文位置转发到主窗口，主窗口选中对应笔记后执行导航", async () => {
  wire.main = false;
  await openVideoPage(source, 37, 42);
  expect(wire.opened).not.toHaveBeenCalled();
  expect(wire.posted).toEqual([
    { databaseName: "library", video: { source, time: 37, contentId: 42 } },
  ]);
  wire.main = true;
  stop.push(listenMainWindowRequests());
  const sender = new Channel("tau-open-page");
  sender.postMessage(wire.posted[0]);
  sender.close();
  await vi.waitFor(() =>
    expect(wire.opened).toHaveBeenCalledWith("project-detail", {
      id: 1,
      itemId: 2,
      videoNoteItemId: 9,
    })
  );
});

it("白板来源导航携带子页、视频元素和笔记条目，过期库的请求不导航", async () => {
  const current = wire.resolved.status;
  if (current?.state !== "available") throw new Error("缺少来源");
  wire.status.mockResolvedValue([
    { ...current, place: { kind: "whiteboard", boardId: 3, pageId: 4, elementId: "video-node" } },
  ]);
  await openVideoPage(source, 12, 42);
  expect(wire.opened).toHaveBeenCalledWith("whiteboard-detail", {
    id: 3,
    page: 4,
    videoElementId: "video-node",
    videoNoteItemId: 9,
  });
  wire.opened.mockClear();
  stop.push(listenMainWindowRequests());
  const sender = new Channel("tau-open-page");
  sender.postMessage({ databaseName: "other-library", video: { source, time: 12 } });
  sender.close();
  await Promise.resolve();
  expect(wire.opened).not.toHaveBeenCalled();
});

it("已缓存视频离线仍可播放，键盘打开聚焦可操作的播放器容器", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await openVideoDock(source, 12, { keyboard: true });
  await mount();
  const video = host.querySelector("video");
  expect(video).not.toBeNull();
  expect(document.activeElement).toBe(video?.closest('[tabindex="0"]'));
});

it("媒体加载失败显示恢复入口，重试重建播放器，删除态仍能访问原链接", async () => {
  await openVideoDock(source, 12, {});
  await mount();
  const previous = host.querySelector("video");
  if (!previous) throw new Error("未挂载播放器");
  await act(async () => previous.dispatchEvent(new Event("error")));
  expect(host.querySelector("video")).toBeNull();
  const retry = [...host.querySelectorAll("button")].find(
    button => button.textContent === videoNoteShareTranslator.t("state.retry")
  );
  if (!retry) throw new Error("缺少重试动作");
  await act(async () => retry.click());
  expect(host.querySelector("video")).not.toBeNull();
  expect(host.querySelector("video")).not.toBe(previous);
  wire.resolved = {
    ...wire.resolved,
    status: { state: "deleted" },
    problem: "deleted",
    loading: false,
  };
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  await act(async () =>
    openVideoDock(source, 12, {
      origin: { title: "original", url: "https://example.test/original" },
    })
  );
  const original = [...host.querySelectorAll("button")].find(
    button => button.textContent === videoNoteShareTranslator.t("state.deleted.origin")
  );
  if (!original) throw new Error("缺少原链接动作");
  await act(async () => original.click());
  expect(opened).toHaveBeenCalledWith(
    "https://example.test/original",
    "_blank",
    "noopener,noreferrer"
  );
});

it("来源状态查询失败给出重试，恢复后显示播放器而不是留空", async () => {
  const available = wire.resolved.status;
  wire.resolved = {
    status: undefined,
    problem: null,
    loading: false,
    error: "database unavailable",
  };
  await openVideoDock(source, 12, {});
  await mount();
  expect(host.querySelector("video")).toBeNull();
  const retry = [...host.querySelectorAll("button")].find(
    button => button.textContent === videoNoteShareTranslator.t("state.retry")
  );
  if (!retry) throw new Error("缺少重试动作");
  await act(async () => {
    wire.resolved = { status: available, problem: null, loading: false, error: undefined };
    retry.click();
  });
  expect(host.querySelector("video")).not.toBeNull();
});

it("重复打开同一篇视频笔记仍会重新选择它，未指定时间时不重置播放位置", async () => {
  const selected: number[] = [],
    seeks: number[] = [];
  stop.push(
    registerVideoPlayer(source, {
      kind: "page",
      isVisible: () => true,
      selectNote: id => {
        selected.push(id);
      },
      seekTo: time => {
        seeks.push(time);
      },
    })
  );
  await openVideoPage(source, undefined, undefined, 9);
  await openVideoPage(source, undefined, undefined, 9);
  expect(selected).toEqual([9, 9]);
  expect(seeks).toEqual([]);
});

it("播放器已离开目标时刻后，再点相同时间戳仍把真实媒体元素定位回去", async () => {
  await openVideoDock(source, 12, {});
  await mount();
  const video = host.querySelector("video");
  if (!video) throw new Error("缺少媒体元素");
  Object.defineProperty(video, "readyState", { value: 1 });
  await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
  expect(video.currentTime).toBe(12);
  for (const away of [40, 80]) {
    video.currentTime = away;
    await act(async () => locateVideo(source, 12));
    expect(video.currentTime).toBe(12);
  }
});

it("无项目挂载的音频仍打开笔记页并在播放器登记后定位", async () => {
  const audio = { sourceId: "library-id", kind: "audio-note" as const, entityId: "board-audio" };
  wire.status.mockResolvedValue([
    {
      state: "available",
      media: "audio",
      videoNoteId: 15,
      title: "访谈",
      metaInfo: { type: "local", filePath: "/interview.mp3" },
      localMissing: false,
      place: null,
      notes: [{ id: 23, contentId: 42 }],
    },
  ]);
  await openVideoPage(audio, 12, 42);
  expect(wire.opened).toHaveBeenCalledWith("audio-note-detail", {
    id: 15,
    title: "访谈",
    audioNoteItemId: 23,
  });
  const seekTo = vi.fn();
  const selectNote = vi.fn();
  stop.push(
    registerVideoPlayer(audio, { kind: "page", seekTo, selectNote, isVisible: () => true })
  );
  expect(seekTo.mock.calls[0][0]).toBe(12);
  expect(selectNote).toHaveBeenCalledWith(23);
});

it("同名资料库连接替换后丢弃尚未返回的来源查询，不导航旧本地编号", async () => {
  let release!: (status: VideoSourceStatus[]) => void;
  wire.status.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        release = resolve;
      })
  );
  const pending = openVideoPage(source, 37);
  rememberDatabaseConnection({ databaseName: "library", connectionId: "replacement" });
  const status = wire.resolved.status;
  if (!status || status.state !== "available") throw new Error("来源状态夹具缺失");
  release([{ ...status, place: null }]);
  await pending;
  expect(wire.opened).not.toHaveBeenCalled();
});
