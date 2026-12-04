import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findCitedSegmentIndex, useMediaCitation } from "../useMediaCitation";
import type { CitationJumpRequest } from "../../stage/MarkdownReader";
import type { VLResource } from "@/types/vibe-learning";
const read = vi.hoisted(() => vi.fn());
vi.mock("@/commands/vibe-learning", () => ({
  readVLResourceLines: read,
  readVLResourceRange: read,
}));
const segments = [
  { start: 1000, end: 4000, text: "Earlier transcript passage." },
  { start: 5000, end: 10000, text: "A valid transcript passage about consensus." },
];
const resource = { id: 7, transcriptSegments: segments } as VLResource;
let root: Root;
let host: HTMLDivElement;
let ready = 0;
const setSyncRef = vi.fn();
function Harness({ target, mounted }: { target: CitationJumpRequest; mounted: boolean }) {
  const refs = useRef(new Map<number, HTMLDivElement>());
  const { setMediaRef } = useMediaCitation({
    resource,
    jumpTarget: target,
    setMediaRef: setSyncRef,
    segmentRefsMap: refs,
  });
  return mounted ? <video ref={setMediaRef} /> : null;
}
beforeEach(() => {
  read.mockReset();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  ready = 0;
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockImplementation(() => ready);
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(100);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// 首次跨资料跳转时播放器尚未挂载；加载 metadata 后必须补做原 seek。
it("播放器延迟挂载和 metadata 就绪后仍执行引用，更新引用撤销旧 seek", async () => {
  let target: CitationJumpRequest = { resourceId: 7, seq: 1, timeMs: 6000 };
  await act(async () => root.render(<Harness target={target} mounted={false} />));
  await act(async () => root.render(<Harness target={target} mounted />));
  const video = host.querySelector("video");
  if (!video) throw new Error("播放器未挂载");
  expect(video.currentTime).toBe(0);
  ready = 1;
  await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
  expect(video.currentTime).toBe(6);
  target = { ...target, seq: 2, timeMs: 8000 };
  await act(async () => root.render(<Harness target={target} mounted />));
  await act(async () => video.dispatchEvent(new Event("loadedmetadata")));
  expect(video.currentTime).toBe(8);
});
it("工具返回的带时间戳 Markdown 与纯转录文本映射到同一片段", () => {
  expect(
    findCitedSegmentIndex(segments, {
      resourceId: 7,
      previewText: "**[00:05]** A valid transcript passage about consensus.",
    })
  ).toBe(1);
  expect(
    findCitedSegmentIndex(segments, {
      resourceId: 7,
      previewText: "A valid transcript passage about consensus.",
    })
  ).toBe(1);
  expect(
    findCitedSegmentIndex(segments, { resourceId: 7, previewText: "unrelated passage" })
  ).toBeNull();
});

it("偏移引用选择目标前最近的时间戳而非读取窗口首个时间戳", async () => {
  const content =
    "**[00:01]** Earlier transcript passage.\n\n**[00:05]** target consensus passage.";
  const startOffset = content.indexOf("target");
  read.mockResolvedValue({ success: true, content, startOffset: 0 });
  ready = 1;
  const target = { resourceId: 7, seq: 1, databaseName: "a", projectId: 7, startOffset };
  await act(async () => root.render(<Harness target={target} mounted />));
  expect(host.querySelector("video")?.currentTime).toBe(5);
});

it("长转录段内的偏移向前补读至所属时间戳且取消过期定位", async () => {
  const content = "**[00:05]** " + "long transcript ".repeat(400);
  read.mockImplementation(
    ({ startOffset, endOffset }: { startOffset: number; endOffset: number }) =>
      Promise.resolve({
        success: true,
        content: content.slice(startOffset, endOffset),
        startOffset,
      })
  );
  ready = 1;
  const target = {
    resourceId: 7,
    seq: 1,
    databaseName: "a",
    projectId: 7,
    startOffset: content.length - 10,
  };
  await act(async () => root.render(<Harness target={target} mounted />));
  expect(host.querySelector("video")?.currentTime).toBe(5);

  const delayed = Promise.withResolvers<{
    success: boolean;
    content: string;
    startOffset: number;
  }>();
  read.mockImplementationOnce(() => delayed.promise);
  await act(async () => root.render(<Harness target={{ ...target, seq: 2 }} mounted />));
  await act(async () =>
    root.render(<Harness target={{ resourceId: 7, seq: 3, timeMs: 8000 }} mounted />)
  );
  await act(async () =>
    delayed.resolve({ success: true, content: "[00:01] stale", startOffset: 0 })
  );
  expect(host.querySelector("video")?.currentTime).toBe(8);
});

it("一次引用成功后 durationchange 不会撤销用户播放位置，同一引用再次点击仍定位", async () => {
  ready = 1;
  const target = { resourceId: 7, seq: 1, timeMs: 6000 };
  await act(async () => root.render(<Harness target={target} mounted />));
  const video = host.querySelector("video");
  if (!video) throw new Error("播放器未挂载");
  expect(video.currentTime).toBe(6);
  video.currentTime = 8;
  await act(async () => video.dispatchEvent(new Event("durationchange")));
  expect(video.currentTime).toBe(8);
  await act(async () => root.render(<Harness target={{ ...target, seq: 2 }} mounted />));
  expect(video.currentTime).toBe(6);
});
