import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createEditorKit } from "@tau/editor";
import { standardExtensions } from "@tau/editor/presets/standard";
import { getFindSource } from "@/components/GlobalFindBar/findOwner";
import type { VLResource } from "@/types/vibe-learning";
import {
  MarkdownReader,
  type CitationJumpRequest,
  type MarkdownReaderRef,
} from "../MarkdownReader";
import { importFromMarkdownWithPositions } from "@/utils/markdown";
import { resolveCitationBlockIndex } from "../citationPosition";

const read = vi.hoisted(() => vi.fn());
const cancel = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/commands/vibe-learning", () => ({
  readVLResourceDocument: read,
  cancelVLResourceDocument: cancel,
}));
vi.mock("@/services/editorKit", () => ({
  getMarkdownFileKit: () => createEditorKit({ extensions: [...standardExtensions] }),
}));
vi.mock("@tau/ui", async () => {
  const actual = await vi.importActual<typeof import("@tau/ui")>("@tau/ui");
  return {
    ...actual,
    FadeScroll: ({
      children,
      scrollRef,
    }: {
      children: React.ReactNode;
      scrollRef: React.Ref<HTMLDivElement>;
    }) => <div ref={scrollRef}>{children}</div>,
  };
});

let root: Root;
let host: HTMLDivElement;
const scroll = vi.fn();
const frames = new Map<number, FrameRequestCallback>();
let frameSeq = 0;
const resizeObservers = new Set<{
  callback: ResizeObserverCallback;
  targets: Set<Element>;
}>();
const resource = { id: 7, markdownPath: "source.md" } as VLResource;
const readerRef = createRef<MarkdownReaderRef>();
const documentResult = (source: string) => {
  const { content, positionMap } = importFromMarkdownWithPositions(source);
  return { success: true, source, content, mappings: positionMap.getMappings(), truncated: false };
};

const render = async (target?: CitationJumpRequest | null) =>
  act(async () => {
    root.render(
      <DndProvider backend={HTML5Backend}>
        <MarkdownReader
          ref={readerRef}
          resource={resource}
          projectId={1}
          mainDbName="a"
          jumpTarget={target}
        />
      </DndProvider>
    );
  });

const flushFrames = async (rounds = 3) => {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      for (const [id, callback] of [...frames]) {
        frames.delete(id);
        callback(0);
      }
    });
  }
};

beforeEach(() => {
  read.mockReset();
  cancel.mockClear();
  frames.clear();
  scroll.mockClear();
  resizeObservers.clear();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++frameSeq, callback);
    return frameSeq;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      targets = new Set<Element>();
      constructor(public callback: ResizeObserverCallback) {
        resizeObservers.add(this);
      }
      observe = (target: Element) => this.targets.add(target);
      unobserve = (target: Element) => this.targets.delete(target);
      disconnect = () => this.targets.clear();
    }
  );
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(scroll);
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(function (this: HTMLElement, options: ScrollToOptions) {
      this.scrollTop = options.top ?? this.scrollTop;
      this.dispatchEvent(new Event("scroll"));
    }),
  });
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

it("按原文偏移与行号精准定位段落，相同前缀与连续引用均不误跳", async () => {
  const prefix = "The protocol requires every follower to ";
  const first = prefix + "discard an invalid branch.\n\n";
  const second = prefix + "persist every committed entry.";
  read.mockResolvedValue(documentResult(first + second));

  await render({ resourceId: 7, seq: 1, startOffset: first.length });
  await flushFrames();
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(host.querySelector("[data-vl-cited]")?.textContent).toContain(
    "persist every committed entry"
  );

  // 切到首段按行号定位
  await render({ resourceId: 7, seq: 2, startLine: 1 });
  await flushFrames();
  expect(host.querySelector("[data-vl-cited]")?.textContent).toContain("discard an invalid branch");

  // 连续触发同一目标新 seq 仍重新滚动定位
  await render({ resourceId: 7, seq: 3, startLine: 1 });
  await flushFrames();
  expect(scroll).toHaveBeenCalledTimes(3);
});

it("长文档启用虚拟视口时，尾部未挂载块的引用跳转与全局查找均可直达", async () => {
  const paragraphs = Array.from({ length: 145 }, (_, idx) =>
    idx === 138
      ? "Tail consensus invariant with unique-anchor-token for verification."
      : `Paragraph ${idx} discussing distributed replication details.`
  );
  const fullText = paragraphs.join("\n\n");
  // 目标段落是第 139 个段落，每个段落占 2 行（正文 + 空行），1-based 行号 = 138 * 2 + 1 = 277
  const targetLine = 138 * 2 + 1;

  read.mockResolvedValue(documentResult(fullText));

  await render({ resourceId: 7, seq: 1, startLine: targetLine });
  await flushFrames(5);

  expect(host.querySelector('[data-markdown-viewport="true"]')).not.toBeNull();
  const cited = host.querySelector("[data-vl-cited]");
  expect(cited?.textContent).toContain("unique-anchor-token");
  expect(scroll).toHaveBeenCalledTimes(1);

  // GlobalFindBar 的虚拟视口全文查找同样能搜到尾部块
  const findSource = getFindSource();
  expect(findSource).not.toBeNull();
  const results = findSource?.search("unique-anchor-token");
  expect(results?.count).toBe(1);

  // DOM 选区不会包含已回收的中间块，交给 AI 的文本必须来自完整模型。
  const first = [...host.querySelectorAll("[data-slate-string]")].find(el =>
    el.textContent?.startsWith("Paragraph 0 ")
  )?.firstChild;
  const last = [...host.querySelectorAll("[data-slate-string]")].find(el =>
    el.textContent?.includes("unique-anchor-token")
  )?.firstChild;
  if (!first || !last) throw new Error("缺少选区端点");
  window.getSelection()?.setBaseAndExtent(first, 0, last, last.textContent?.length ?? 0);
  expect(readerRef.current?.getSelectedText()).toBe(paragraphs.slice(0, 139).join("\n\n"));
  expect(readerRef.current?.getSelectionSnapshot()).toMatchObject({
    text: paragraphs.slice(0, 139).join("\n\n"),
    startLine: 1,
    endLine: targetLine,
  });
});

it("切换资料时取消旧读取，迟到响应不能覆盖新资料", async () => {
  let resolveFirst: ((value: ReturnType<typeof documentResult>) => void) | undefined;
  read.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        resolveFirst = resolve;
      })
  );
  await render();
  const firstRequest = read.mock.calls[0]?.[0];
  read.mockResolvedValueOnce(documentResult("New document unique-current"));
  await act(async () =>
    root.render(
      <DndProvider backend={HTML5Backend}>
        <MarkdownReader resource={{ ...resource, id: 8 }} projectId={1} mainDbName="a" />
      </DndProvider>
    )
  );
  expect(cancel).toHaveBeenCalledWith(firstRequest.requestId);
  await act(async () => resolveFirst?.(documentResult("Old document unique-stale")));
  expect(getFindSource()?.search("unique-current").count).toBe(1);
  expect(getFindSource()?.search("unique-stale").count).toBe(0);
});

it("越界引用坐标不会误指文末，代码与表格摘要仍可唯一定位", () => {
  const source =
    "First paragraph\r\n\r\n```js\r\nconst code = 1;\r\n```\r\n\r\n| A | B |\r\n| - | - |\r\n| row | value |\r\n\r\nLast paragraph";
  const { content, positionMap } = importFromMarkdownWithPositions(source);
  const resolve = (target: { startLine?: number; startOffset?: number; previewText?: string }) =>
    resolveCitationBlockIndex({
      source,
      content,
      positionMap,
      target: { resourceId: 7, ...target },
    });
  expect(resolve({ startLine: 999 })).toBeNull();
  expect(resolve({ startOffset: source.length + 1 })).toBeNull();
  expect(resolve({ startLine: 999, previewText: "First paragraph" })).toBe(0);
  expect(resolve({ previewText: "const code = 1;" })).toBe(1);
  expect(resolve({ previewText: "row value" })).toBe(2);
  expect(resolve({ startLine: 4 })).toBe(1);
  expect(resolve({ startLine: 9 })).toBe(2);
});

// 目录自身也含标题文本，回归断言必须定位正文块，而不是整个宿主的 textContent。
it("大文档两种目录入口挂载目标并保留，邻块高度变化后校正且新导航释放旧目标", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const blocks = [
      "# Overview",
      ...Array.from(
        { length: 140 },
        (_, idx) => `Body ${idx}. ${"Replicated log details. ".repeat(100)}`
      ),
      "## Tail Chapter",
      "Closing notes.",
    ];
    read.mockResolvedValue(documentResult(blocks.join("\n\n")));
    await render();
    await flushFrames(5);
    const wrappers = host.querySelectorAll<HTMLElement>("[data-markdown-viewport-block]");
    const target = wrappers[wrappers.length - 2];
    const scroller = host.firstElementChild;
    const editable = host.querySelector<HTMLElement>("[data-slate-editor]");
    const tick = host.querySelectorAll<HTMLButtonElement>("nav button[aria-hidden]")[1];
    if (!(scroller instanceof HTMLElement) || !editable || !target || !tick)
      throw new Error("阅读器未就绪");
    let targetTop = 10000;
    vi.spyOn(scroller, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 10, 760, 500)
    );
    vi.spyOn(target, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 10 + targetTop - scroller.scrollTop, 680, 64)
    );
    vi.spyOn(wrappers[0], "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 10 - scroller.scrollTop, 680, 64)
    );
    expect(target.querySelector("h2")).toBeNull();
    await act(async () => tick.click());
    await flushFrames(2);
    expect(target.querySelector("h2")?.textContent).toBe("Tail Chapter");
    expect(scroller.scrollTop).toBe(10000);
    await act(async () => vi.advanceTimersByTime(401));
    expect(target.querySelector("h2")?.textContent).toBe("Tail Chapter");

    targetTop = 10480;
    await act(async () => {
      for (const observer of resizeObservers)
        if (observer.targets.has(editable)) observer.callback([], {} as ResizeObserver);
    });
    await flushFrames(2);
    expect(scroller.scrollTop).toBe(10480);

    await act(async () => readerRef.current?.scrollToHeading(0));
    await flushFrames(2);
    expect(scroller.scrollTop).toBe(0);
    expect(target.querySelector("h2")).toBeNull();
    await act(async () => readerRef.current?.scrollToHeading(1));
    await flushFrames(2);
    expect(target.querySelector("h2")?.textContent).toBe("Tail Chapter");
    await act(async () => scroller.dispatchEvent(new Event("wheel")));
    expect(target.querySelector("h2")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("换成无标题资料会清空目录并取消尚未执行的旧目录导航", async () => {
  const headers = vi.fn();
  const renderResource = async (id: number) =>
    act(async () =>
      root.render(
        <DndProvider backend={HTML5Backend}>
          <MarkdownReader
            ref={readerRef}
            resource={{ ...resource, id }}
            projectId={1}
            mainDbName="a"
            onHeadersChange={headers}
          />
        </DndProvider>
      )
    );
  read.mockResolvedValueOnce(documentResult("# Old heading"));
  await renderResource(7);
  await flushFrames();
  expect(headers.mock.lastCall?.[0].map((header: { title: string }) => header.title)).toEqual([
    "Old heading",
  ]);
  await act(async () => readerRef.current?.scrollToHeading(0));
  read.mockResolvedValueOnce(documentResult("A document without headings."));
  await renderResource(8);
  scroll.mockClear();
  await flushFrames();
  expect(headers.mock.lastCall?.[0]).toEqual([]);
  expect(scroll).not.toHaveBeenCalled();
});

it.each([
  ["[intro](https://example.com)\nsecond-line-anchor", "second-line-anchor", 2],
  ["- first\n  continued-list-anchor\n- next", "continued-list-anchor", 2],
  ["> first\n> continued-quote-anchor", "continued-quote-anchor", 2],
  ["| first | second |\n| --- | --- |\n| table-anchor | value |", "table-anchor", 3],
] as const)("规范化复杂块后选区仍映射到源行：%s", async (source, anchor, line) => {
  read.mockResolvedValue(documentResult(source));
  await render();
  await flushFrames();
  const text = [...host.querySelectorAll("[data-slate-string]")].find(el =>
    el.textContent?.includes(anchor)
  )?.firstChild;
  if (!text) throw new Error("缺少选区端点");
  const start = text.textContent?.indexOf(anchor) ?? 0;
  window.getSelection()?.setBaseAndExtent(text, start, text, start + anchor.length);
  expect(readerRef.current?.getSelectionSnapshot()).toMatchObject({
    text: anchor,
    startLine: line,
    endLine: line,
  });
});

it("链接前补齐空文本后，重复摘要的摘录仍能通过行号回跳原段", async () => {
  read.mockResolvedValue(
    documentResult(
      "[first](https://example.com)\ncommon anchor phrase\n\n[second](https://example.com)\ncommon anchor phrase"
    )
  );
  await render();
  await flushFrames();
  const text = [...host.querySelectorAll("[data-slate-string]")].find(el =>
    el.textContent?.includes("common anchor phrase")
  )?.firstChild;
  if (!text) throw new Error("缺少选区端点");
  const start = text.textContent?.indexOf("common anchor phrase") ?? 0;
  window.getSelection()?.setBaseAndExtent(text, start, text, start + "common anchor phrase".length);
  const snapshot = readerRef.current?.getSelectionSnapshot();
  expect(snapshot).toMatchObject({ startLine: 2, endLine: 2, text: "common anchor phrase" });
  await render({
    resourceId: 7,
    seq: 1,
    startLine: snapshot?.startLine,
    previewText: snapshot?.text,
  });
  await flushFrames();
  expect(host.querySelector("[data-vl-cited]")?.textContent).toContain("first");
});
