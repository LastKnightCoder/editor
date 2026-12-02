import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { captureSpeakerFrames } from "../captureSpeakerFrames";

let video: HTMLVideoElement;
beforeEach(() => {
  video = document.createElement("video");
  vi.spyOn(video, "pause").mockImplementation(() => undefined);
  vi.spyOn(video, "load").mockImplementation(() => undefined);
  Object.defineProperties(video, {
    videoWidth: { value: 1920 },
    videoHeight: { value: 1080 },
    duration: { value: 60 },
  });
  const create = document.createElement.bind(document);
  const dom: { createElement: (tag: string, options?: ElementCreationOptions) => HTMLElement } =
    document;
  vi.spyOn(dom, "createElement").mockImplementation(
    (tag: string, options?: ElementCreationOptions) => {
      if (tag === "video") return video;
      const element = create(tag, options);
      if (element instanceof HTMLCanvasElement) {
        vi.spyOn(element, "toDataURL").mockImplementation(() => {
          if (video.crossOrigin !== "anonymous")
            throw new DOMException("Tainted canvas", "SecurityError");
          return "data:image/jpeg;base64,frame";
        });
      }
      return element;
    }
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("CORS 源可截取起始帧，不等待不会发生的零秒 seek", async () => {
  const task = captureSpeakerFrames(
    "https://media.example/clip.mp4",
    [0],
    new AbortController().signal
  );
  video.dispatchEvent(new Event("loadeddata"));
  expect(await task).toEqual([{ time: 0, url: "data:image/jpeg;base64,frame" }]);
  expect(video.getAttribute("src")).toBeNull();
});

it.each(["loading", "seeking"])("弹窗在 %s 时关闭立即释放媒体并结束等待", async stage => {
  const controller = new AbortController();
  const task = captureSpeakerFrames("https://media.example/slow.mp4", [5000], controller.signal);
  const rejected = expect(task).rejects.toMatchObject({ name: "AbortError" });
  if (stage === "seeking") {
    video.dispatchEvent(new Event("loadeddata"));
    await Promise.resolve();
    expect(video.currentTime).toBe(5);
  }
  controller.abort();
  await rejected;
  expect(video.getAttribute("src")).toBeNull();
});

it("媒体无响应时超时释放，不保留隐藏播放器", async () => {
  vi.useFakeTimers();
  const task = captureSpeakerFrames(
    "https://media.example/stalled.mp4",
    [5000],
    new AbortController().signal
  );
  const rejected = expect(task).rejects.toThrow("timed out");
  await vi.runAllTimersAsync();
  await rejected;
  expect(video.getAttribute("src")).toBeNull();
});
