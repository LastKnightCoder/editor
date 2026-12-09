import { afterEach, expect, it, vi } from "vitest";
import {
  configureVideoDiagnostics,
  observeVideoPlayback,
  flushVideoDiagnostics,
  type VideoDiagnosticMessage,
} from "../../../../media-diagnostics";

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

it("播放器换源后迟到的旧出帧回调不能写入新代次，卸载后停止采集", () => {
  vi.useFakeTimers();
  const messages: VideoDiagnosticMessage[] = [];
  const stopHost = configureVideoDiagnostics(message => messages.push(message));
  const video = document.createElement("video");
  document.body.append(video);
  Object.defineProperty(video, "paused", { configurable: true, value: false });
  const callbacks: VideoFrameRequestCallback[] = [];
  video.requestVideoFrameCallback = callback => {
    callbacks.push(callback);
    return callbacks.length;
  };
  video.cancelVideoFrameCallback = () => undefined;
  const first = observeVideoPlayback(video, "blob:first");
  first();
  const second = observeVideoPlayback(video, "blob:second");
  callbacks[0](0, { presentedFrames: 99 } as VideoFrameCallbackMetadata);
  flushVideoDiagnostics();
  const latest = messages.at(-1);
  expect(latest?.generation).toBe(2);
  expect(latest?.sample.presentedFrames).toBeUndefined();
  expect(latest?.playbackId).toBe(messages[0].playbackId);
  second();
  const count = messages.length;
  vi.advanceTimersByTime(10_000);
  expect(messages.length).toBe(count);
  stopHost();
});

it("出帧回调只更新本地事实，由周期或主动刷新发送采样", () => {
  vi.useFakeTimers();
  const messages: VideoDiagnosticMessage[] = [];
  const stopHost = configureVideoDiagnostics(message => messages.push(message));
  const video = document.createElement("video");
  Object.defineProperty(video, "paused", { configurable: true, value: false });
  let frame: VideoFrameRequestCallback | undefined;
  video.requestVideoFrameCallback = callback => {
    frame = callback;
    return 1;
  };
  video.cancelVideoFrameCallback = () => undefined;
  const stop = observeVideoPlayback(video, "blob:video");
  const beforeFrame = messages.length;
  frame?.(0, { presentedFrames: 12 } as VideoFrameCallbackMetadata);
  expect(messages.length).toBe(beforeFrame);
  flushVideoDiagnostics();
  expect(messages.at(-1)?.sample.presentedFrames).toBe(12);
  stop();
  stopHost();
});
