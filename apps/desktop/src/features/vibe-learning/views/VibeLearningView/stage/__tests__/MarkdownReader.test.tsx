import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ReactMarkdown from "react-markdown";
import type { PluggableList } from "unified";
import type { VLResource } from "@/types/vibe-learning";
import { MarkdownReader, type CitationJumpRequest } from "../MarkdownReader";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/commands/vibe-learning", () => ({ readVLResourceRange: read }));
vi.mock("@/hooks/useTheme", () => ({ default: () => ({ isDark: false }) }));
vi.mock("@/components/ChatUI", () => ({ useChatMarkdownComponents: () => ({}) }));
vi.mock("@/components/ChatSidebar/MarkdownContext", () => ({
  MarkdownProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/ChatSidebar/MarkdownRenderer", () => ({
  default: ({
    content,
    extraRemarkPlugins,
  }: {
    content: string;
    extraRemarkPlugins: PluggableList;
  }) => <ReactMarkdown remarkPlugins={extraRemarkPlugins}>{content}</ReactMarkdown>,
}));
vi.mock("@tau/ui", () => ({
  FadeScroll: ({
    children,
    scrollRef,
  }: {
    children: React.ReactNode;
    scrollRef: React.Ref<HTMLDivElement>;
  }) => <div ref={scrollRef}>{children}</div>,
}));
let root: Root;
let host: HTMLDivElement;
const scroll = vi.fn();
const frames = new Map<number, FrameRequestCallback>();
let frameSeq = 0;
const resource = { id: 7, markdownPath: "source.md" } as VLResource;
const render = async (target: CitationJumpRequest) =>
  act(async () => {
    root.render(
      <MarkdownReader resource={resource} projectId={1} mainDbName="a" jumpTarget={target} />
    );
  });
const flushFrames = async () =>
  act(async () => {
    for (const [id, callback] of [...frames]) {
      frames.delete(id);
      callback(0);
    }
  });
beforeEach(() => {
  read.mockReset();
  frames.clear();
  scroll.mockClear();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++frameSeq, callback);
    return frameSeq;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    }
  );
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(scroll);
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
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

// 引用补载曾在 chunks 提交时取消自己，随后又因 seq 已处理而永久跳过定位。
it("目标跨分块时等待 DOM 提交后定位，连续引用不会复用旧定位", async () => {
  const first = "First source paragraph.\n\n";
  const second = "The protocol requires every follower to persist committed entries.\n\n";
  let finish: ((value: unknown) => void) | undefined;
  read.mockResolvedValueOnce({
    success: true,
    content: first,
    totalChars: first.length + second.length,
  });
  read.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const target = { resourceId: 7, seq: 1, startOffset: first.length };
  await render(target);
  expect(read.mock.calls.map(call => call[0].startOffset)).toEqual([0, first.length]);
  await act(async () => {
    finish?.({ success: true, content: second, totalChars: first.length + second.length });
  });
  await flushFrames();
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(host.querySelector("[data-vl-cited]")?.textContent).toContain("persist committed entries");
  await render({ ...target, seq: 2, startOffset: 0 });
  await flushFrames();
  expect(host.querySelector("[data-vl-cited]")?.textContent).toContain("First source paragraph");
  await render({ ...target, seq: 3, startOffset: 0 });
  await flushFrames();
  expect(scroll).toHaveBeenCalledTimes(3);
});
it("相同段落前缀按原文偏移定位到后面的段落", async () => {
  const prefix = "The protocol requires every follower to ";
  const first = prefix + "discard an invalid branch.\n\n";
  const second = prefix + "persist every committed entry.";
  read.mockResolvedValue({
    success: true,
    content: first + second,
    totalChars: first.length + second.length,
  });
  await render({ resourceId: 7, seq: 1, startOffset: first.length });
  await flushFrames();
  expect(host.querySelector("[data-vl-cited]")?.textContent).toBe(second);
});
