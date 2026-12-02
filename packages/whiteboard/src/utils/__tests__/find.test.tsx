/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import Board from "../../Board";
import { createContentMetrics } from "@tau/db-schema/content-metrics";
import { editorMetricRules } from "@tau/editor/content-metrics";
import type { WhiteboardRichTextService } from "../../extensions/text-service";
import { getBoardFindElement, getBoardFindViewChildren } from "../findViewState";
import { BOARD_TO_CONTAINER } from "../../constants";
import type { BoardElement } from "../../types";
import type { Descendant } from "slate";
import {
  createRichTextExtension,
  createGeometryExtension,
  createMindExtension,
  createColumnExtension,
  createFrameExtension,
  createExcerptExtension,
  createDocumentExtension,
  createArrowExtension,
  createServiceRegistry,
  IWhiteboardRichText,
  createEmbeddedRichTextService,
} from "../../extensions";
import { defineElement, defineWhiteboardExtension } from "../../extensions/api";
import {
  collectBoardSearchMatches,
  createBoardFindController,
  getBoardFindHighlight,
} from "../find";

const cleanups: (() => void)[] = [];
const metrics = createContentMetrics(editorMetricRules);

function createTestBoard(
  children: BoardElement[],
  extraExtensions: ReturnType<typeof defineWhiteboardExtension>[] = [],
  extractText?: (content: readonly unknown[]) => string,
  textService?: Partial<WhiteboardRichTextService>
) {
  const board = new Board(
    children,
    { minX: 0, minY: 0, width: 1000, height: 800, zoom: 1 },
    { selectArea: null, selectedElements: [] },
    []
  );
  const embedded = createEmbeddedRichTextService();
  const services = createServiceRegistry(register => {
    register(IWhiteboardRichText, {
      ...embedded,
      extractText:
        extractText ??
        (content => metrics.extractText(content, embedded.kit().assembly.elementKinds)),
      ...textService,
    });
  });
  board.installExtensions(
    [
      createRichTextExtension(),
      createGeometryExtension(),
      createMindExtension(),
      createColumnExtension(),
      createFrameExtension(),
      createExcerptExtension({}),
      createDocumentExtension({}),
      createArrowExtension(),
      ...extraExtensions,
    ],
    undefined,
    services
  );
  board.setActive(true);
  cleanups.push(() => board.destroy());
  return board;
}

function richText(id: string, content: unknown[], extra = {}): BoardElement {
  return {
    id,
    type: "richtext",
    x: 20,
    y: 20,
    width: 240,
    height: 80,
    maxWidth: 420,
    maxHeight: 1000,
    resized: false,
    content,
    ...extra,
  } as BoardElement;
}
const paragraph = (text: string) => ({
  type: "paragraph" as const,
  children: [{ type: "formatted" as const, text }],
});
function mountStage(board: Board, html = "") {
  const stage = document.createElement("div");
  stage.innerHTML = html;
  Object.defineProperties(stage, { clientWidth: { value: 1000 }, clientHeight: { value: 800 } });
  document.body.appendChild(stage);
  BOARD_TO_CONTAINER.set(board, stage);
  return stage;
}

afterEach(() => {
  cleanups
    .splice(0)
    .reverse()
    .forEach(cleanup => cleanup());
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("画布内查找（utils/find）", () => {
  let highlights: Map<string, { ranges: Range[] }>;

  beforeEach(() => {
    highlights = new Map();
    Object.defineProperty(window, "CSS", {
      configurable: true,
      value: { highlights, escape: (value: string) => value },
    });
    (window as unknown as { Highlight: unknown }).Highlight = class Highlight {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    };
  });

  it("按画布空间顺序排序、支持跨加粗词与宿主扩展规则公式字段、区分大小写", () => {
    const board = createTestBoard([
      {
        id: "bottom-card",
        type: "richtext",
        x: 20,
        y: 300,
        width: 240,
        height: 80,
        maxWidth: 420,
        maxHeight: 1000,
        resized: false,
        content: [
          {
            type: "paragraph",
            children: [{ text: "注意" }, { text: "力", bold: true }, { text: "残留与注意力恢复" }],
          },
          { type: "block-math", tex: "Softmax(QK^T)", children: [{ text: "" }] },
        ],
      } as BoardElement,
      {
        id: "top-right-shape",
        type: "geometry",
        geometryType: "rectangle",
        x: 400,
        y: 40,
        width: 140,
        height: 60,
        paths: [],
        text: {
          align: "center",
          content: [{ type: "paragraph", children: [{ text: "注意力时段" }] }],
        },
      } as BoardElement,
      {
        id: "top-left-excerpt",
        type: "excerpt",
        x: 40,
        y: 50,
        width: 200,
        height: 100,
        quote: "保护注意力",
        note: "softmax 笔记",
      } as BoardElement,
    ]);

    const matches = collectBoardSearchMatches(board, "注意力");
    expect(matches.map(m => `${m.elementId}#${m.occurrenceIndex}`)).toEqual([
      "top-left-excerpt#0",
      "top-right-shape#0",
      "bottom-card#0",
      "bottom-card#1",
    ]);

    expect(collectBoardSearchMatches(board, "softmax", { caseSensitive: false })).toHaveLength(2);
    expect(collectBoardSearchMatches(board, "Softmax(QK^T)").map(match => match.elementId)).toEqual(
      ["bottom-card"]
    );
    expect(collectBoardSearchMatches(board, ".*")).toHaveLength(0);
    expect(
      collectBoardSearchMatches(board, "Softmax", { caseSensitive: true }).map(m => m.elementId)
    ).toEqual(["bottom-card"]);
  });

  it("命中折叠分栏与折叠导图子节点时，reveal 自动展开并定位而不写入撤销栈", () => {
    const board = createTestBoard([
      {
        id: "col-1",
        type: "column",
        x: 600,
        y: 100,
        width: 260,
        height: 44,
        title: "行动列",
        collapsed: true,
        padding: 12,
        gap: 8,
        children: [
          {
            id: "col-child",
            type: "richtext",
            x: 612,
            y: 150,
            width: 236,
            height: 50,
            maxWidth: 236,
            maxHeight: 1000,
            resized: false,
            content: [{ type: "paragraph", children: [{ text: "周度复盘" }] }],
          },
        ],
      } as BoardElement,
      {
        id: "mind-root",
        type: "mind-node",
        x: 50,
        y: 200,
        width: 120,
        height: 40,
        actualHeight: 40,
        level: 1,
        direction: "right",
        isRightFold: true,
        isLeftFold: false,
        childrenHeight: 40,
        leftChildrenHeight: 0,
        rightChildrenHeight: 40,
        text: [{ type: "paragraph", children: [{ text: "主题" }] }],
        children: [
          {
            id: "mind-hidden",
            type: "mind-node",
            x: 220,
            y: 200,
            width: 120,
            height: 40,
            actualHeight: 40,
            level: 2,
            direction: "right",
            isRightFold: false,
            isLeftFold: false,
            childrenHeight: 0,
            leftChildrenHeight: 0,
            rightChildrenHeight: 0,
            text: [{ type: "paragraph", children: [{ text: "消息阻塞" }] }],
            children: [],
          },
        ],
      } as BoardElement,
    ]);

    const controller = createBoardFindController(board);
    const colRes = controller.search("复盘");
    expect(colRes.count).toBe(1);
    const releaseCol = colRes.reveal(0, false);
    expect(
      (board.children.find(el => el.id === "col-1") as { collapsed?: boolean }).collapsed
    ).toBe(false);
    expect(getBoardFindHighlight(board).currentId).toBe("col-child");
    releaseCol?.();

    const mindRes = controller.search("阻塞");
    expect(mindRes.count).toBe(1);
    const releaseMind = mindRes.reveal(0, false);
    expect(
      (board.children.find(el => el.id === "mind-root") as { isRightFold?: boolean }).isRightFold
    ).toBe(false);
    expect(getBoardFindHighlight(board).currentId).toBe("mind-hidden");
    expect(board.canUndo()).toBe(false);
    releaseMind?.();
  });

  it("第三方作者元素优先用 searchText，缺省兜底 presentation.getName；DOM 字级高亮与关闭落选生效", () => {
    const customTag = defineElement({
      type: "acme.tag",
      presentation: {
        label: "标签",
        getName: el => String((el.data as { title?: string })?.title ?? ""),
      },
      searchText: el => [
        String((el.data as { title?: string })?.title ?? ""),
        String((el.data as { badge?: string })?.badge ?? ""),
      ],
      render: () => null,
    });
    const fallbackNote = defineElement({
      type: "acme.badge",
      presentation: {
        label: "徽章",
        getName: el => String((el.data as { label?: string })?.label ?? ""),
      },
      render: () => null,
    });
    const ext = defineWhiteboardExtension({
      id: "acme.find-test",
      elements: [customTag, fallbackNote],
      create: () => ({}),
    });

    const board = createTestBoard(
      [
        {
          id: "tag-1",
          type: "acme.tag",
          x: 10,
          y: 10,
          width: 100,
          height: 36,
          data: { title: "待复核", badge: "P1-核心" },
        } as BoardElement,
        {
          id: "badge-1",
          type: "acme.badge",
          x: 200,
          y: 10,
          width: 100,
          height: 36,
          data: { label: "核心里程碑" },
        } as BoardElement,
      ],
      [ext]
    );

    const stage = document.createElement("div");
    stage.innerHTML = `
      <div data-whiteboard-element-id="tag-1"><span>待复核</span><span>P1-<strong>核</strong>心</span></div>
      <div data-whiteboard-element-id="badge-1"><span>核心里程碑</span></div>
    `;
    document.body.appendChild(stage);
    BOARD_TO_CONTAINER.set(board, stage);

    const flashSpy = vi.fn();
    board.on("element:flash", flashSpy);

    const controller = createBoardFindController(board);
    const res = controller.search("核心");
    expect(res.count).toBe(2);

    const release = res.reveal(0, false);
    expect(highlights.get("tau-global-find-current")?.ranges).toHaveLength(1);
    expect(highlights.get("tau-global-find")?.ranges).toHaveLength(1);
    expect(highlights.get("tau-global-find-current")?.ranges[0].toString()).toBe("核心");

    res.onClose?.(1);
    expect(board.selection.selectedElements.map(el => el.id)).toEqual(["badge-1"]);
    expect(getBoardFindHighlight(board).matchedIds.size).toBe(0);
    expect(highlights.size).toBe(0);

    release?.();
    stage.remove();
  });

  it("隐藏和公式源码命中不借用可见段落，DOM 也不制造跨段落命中", () => {
    const board = createTestBoard([
      richText("r", [
        {
          type: "list-item",
          isFold: true,
          children: [paragraph("主项")],
          allContent: [paragraph("主项"), paragraph("needle hidden")],
        },
        { type: "block-math", tex: "needle", children: [{ text: "" }] },
        paragraph("needle visible"),
        paragraph("a"),
        paragraph("b"),
        paragraph("ab"),
      ]),
    ]);
    mountStage(
      board,
      '<div data-whiteboard-element-id="r"><p>主项</p><p>needle visible</p><p>a</p><p>b</p><p>ab</p></div>'
    );
    const source = createBoardFindController(board);
    const results = source.search("needle");
    expect(results.count).toBe(3);
    let release = results.reveal(0, false);
    expect(highlights.has("tau-global-find-current")).toBe(false);
    release?.();
    release = results.reveal(1, false);
    expect(highlights.has("tau-global-find-current")).toBe(false);
    release?.();
    release = results.reveal(2, false);
    expect(highlights.get("tau-global-find-current")?.ranges[0].startContainer.textContent).toBe(
      "needle visible"
    );
    release?.();
    const adjacent = source.search("ab");
    expect(adjacent.count).toBe(1);
    release = adjacent.reveal(0, false);
    expect(
      highlights.get("tau-global-find-current")?.ranges[0].startContainer.parentElement?.textContent
    ).toBe("ab");
    release?.();
  });

  it("相同的独立字段保留各自命中，折叠掉的同名段落不造成错位", () => {
    const board = createTestBoard([
      {
        id: "e",
        type: "excerpt",
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        quote: "needle",
        note: "needle",
      } as BoardElement,
    ]);
    mountStage(
      board,
      '<div data-whiteboard-element-id="e"><p data-quote>needle</p><p data-note>needle</p></div>'
    );
    const results = createBoardFindController(board).search("needle");
    expect(results.count).toBe(2);
    const release = results.reveal(1, false);
    expect(
      highlights
        .get("tau-global-find-current")
        ?.ranges[0].startContainer.parentElement?.hasAttribute("data-note")
    ).toBe(true);
    release?.();
    const folded = createTestBoard([
      richText("r", [
        {
          type: "list-item",
          isFold: true,
          children: [paragraph("heading")],
          allContent: [paragraph("heading"), paragraph("needle")],
        },
        paragraph("needle"),
      ]),
    ]);
    mountStage(folded, '<div data-whiteboard-element-id="r"><p>heading</p><p>needle</p></div>');
    const hidden = createBoardFindController(folded).search("needle");
    const clear = hidden.reveal(0, false);
    expect(highlights.has("tau-global-find-current")).toBe(false);
    clear?.();
  });

  it("关联正文使用宿主最新快照，变更通知与查找生命周期一起释放", () => {
    const content = new Map<string, readonly Descendant[]>();
    let listener: (() => void) | undefined;
    const board = createTestBoard([richText("r", [], { contentId: 7 })], [], undefined, {
      getSearchContent: id => content.get(id),
      subscribeSearchText: next => {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    });
    const source = createBoardFindController(board);
    const changed = vi.fn();
    const stop = source.subscribe(changed);
    expect(source.search("needle").count).toBe(0);
    content.set("r", [paragraph("needle")]);
    listener?.();
    expect(source.search("needle").count).toBe(1);
    content.set("r", [paragraph("new body")]);
    listener?.();
    expect(source.search("needle").count).toBe(0);
    expect(source.search("new body").count).toBe(1);
    stop();
    expect(listener).toBeUndefined();
  });

  it.each(["mind", "logic", "org", "tree"])(
    "只读 %s 导图和分栏展开为本地视图，不改变原文档或历史",
    layout => {
      const node = (id: string, text: string, children: BoardElement[] = [], extra = {}) =>
        ({
          id,
          type: "mind-node",
          x: 50,
          y: 200,
          width: 120,
          height: 40,
          actualHeight: 40,
          level: 1,
          direction: "left",
          childrenHeight: 0,
          leftChildrenHeight: 0,
          rightChildrenHeight: 0,
          isLeftFold: true,
          isRightFold: true,
          text: [paragraph(text)],
          children,
          ...extra,
        }) as BoardElement;
      const child = node("child", "needle", [], { level: 3 });
      const root = node("root", "root", [node("parent", "parent", [child], { level: 2 })], {
        layout,
      });
      const column = {
        id: "column",
        type: "column",
        x: 0,
        y: 0,
        width: 300,
        height: 44,
        title: "column",
        collapsed: true,
        padding: 12,
        gap: 8,
        children: [richText("column-child", [paragraph("column needle")])],
      } as BoardElement;
      const frame = {
        id: "frame",
        type: "frame",
        x: 0,
        y: 0,
        width: 600,
        height: 600,
        title: "frame",
        children: [root],
      } as BoardElement;
      const board = createTestBoard([column, frame]);
      board.readonly = true;
      const snapshot = structuredClone(board.getSnapshot().children);
      const results = createBoardFindController(board).search("needle");
      const matches = collectBoardSearchMatches(board, "needle");
      const releaseColumn = results.reveal(
        matches.findIndex(match => match.elementId === "column-child"),
        false
      );
      releaseColumn?.();
      const childIndex = matches.findIndex(match => match.elementId === "child");
      const release = results.reveal(childIndex, false);
      const view = getBoardFindViewChildren(board);
      expect(view[0].collapsed).toBe(false);
      expect(getBoardFindElement(board, "root")?.isLeftFold).toBe(false);
      expect(getBoardFindElement(board, "parent")?.isLeftFold).toBe(false);
      expect(board.getSnapshot().children).toEqual(snapshot);
      expect(board.canUndo()).toBe(false);
      release?.();
      results.onClose?.(childIndex);
      expect(getBoardFindViewChildren(board)[0].collapsed).toBe(false);
      expect(board.getSnapshot().children).toEqual(snapshot);
    }
  );

  it("大元素定位保持可读缩放，异步挂载后再滚动框内命中且取消后不补画", async () => {
    vi.useFakeTimers();
    const board = createTestBoard([
      richText("r", [paragraph("needle")], { x: 10000, height: 5000 }),
    ]);
    const stage = mountStage(board);
    const source = createBoardFindController(board);
    const changed = vi.fn();
    const stop = source.subscribe(changed);
    const results = source.search("needle");
    const release = results.reveal(0, true);
    await vi.advanceTimersByTimeAsync(300);
    expect(board.viewPort.zoom).toBeGreaterThanOrEqual(0.6);
    expect(changed).not.toHaveBeenCalled();
    const scroll = vi.fn();
    stage.innerHTML =
      '<div data-whiteboard-element-id="r"><div data-scroll><p>needle</p></div></div>';
    const scroller = stage.querySelector("[data-scroll]");
    if (!scroller) throw new Error("内容框尚未挂载");
    Object.defineProperties(scroller, {
      clientHeight: { value: 50 },
      scrollHeight: { value: 1000 },
    });
    const targetParagraph = scroller.firstElementChild as HTMLElement;
    targetParagraph.scrollIntoView = scroll;
    await vi.advanceTimersByTimeAsync(32);
    expect(highlights.get("tau-global-find-current")?.ranges[0].toString()).toBe("needle");
    expect(scroll).toHaveBeenCalledTimes(1);
    release?.();
    targetParagraph.textContent = "needle again";
    await vi.advanceTimersByTimeAsync(32);
    expect(highlights.size).toBe(0);
    expect(scroll).toHaveBeenCalledTimes(1);
    stop();
  });

  it("超高元素的命中在居中后仍位于屏外时，将文字移入视口", async () => {
    vi.useFakeTimers();
    const board = createTestBoard([richText("r", [paragraph("needle")], { height: 5000 })]);
    const stage = mountStage(board, '<div data-whiteboard-element-id="r"><p>needle</p></div>');
    stage.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 800);
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, "createRange").mockImplementation(() => {
      const range = createRange();
      // 元素居中后的屏上测量：命中文字中心在画布 y=330，而元素中心在 y=2520。
      range.getBoundingClientRect = () => new DOMRect(400, -1800, 60, 20);
      return range;
    });
    const release = createBoardFindController(board).search("needle").reveal(0, true);
    await vi.advanceTimersByTimeAsync(300);
    expect(board.viewPort.zoom).toBe(1);
    expect(board.viewPort.minY + board.viewPort.height / 2).toBe(330);
    release?.();
  });
});
