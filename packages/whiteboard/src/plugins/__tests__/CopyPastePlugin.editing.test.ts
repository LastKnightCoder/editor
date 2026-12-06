import { Blob as NodeBlob } from "node:buffer";
import { afterEach, expect, it, vi } from "vitest";
import Board from "../../Board";
import { createStandardWhiteboardExtensions } from "../../extensions/builtins";
import { createRemovalFixture } from "../../collaboration/__tests__/removal-fixture";
import { ColumnUtil } from "../../utils/ColumnUtil";
import { FrameUtil } from "../../utils/FrameUtil";
import { buildClipboardPayload } from "../../utils/ClipboardUtil";
import { commitElementChanges, toggleElementsLock } from "../../utils/ElementEditUtil";
import { CopyPastePlugin } from "../CopyPastePlugin";
import { defineWhiteboardExtension, type WhiteboardExtension } from "../../extensions/api";
import type { BoardElement, ContextMenuContext } from "../../types";

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups
    .splice(0)
    .reverse()
    .forEach(dispose => dispose());
  vi.unstubAllGlobals();
});
const rect = (id: string, x = 0): BoardElement => ({
  id,
  type: "geometry",
  geometryType: "rectangle",
  x,
  y: 0,
  width: 100,
  height: 60,
});
const arrow = (id: string, from?: string, to?: string): BoardElement => ({
  id,
  type: "arrow",
  lineType: "curve",
  lineWidth: 2,
  source: { marker: "none", ...(from ? { bindId: from, connectId: "right" } : {}) },
  target: { marker: "arrow", ...(to ? { bindId: to, connectId: "left" } : {}) },
  points: [
    { x: 100, y: 30 },
    { x: 200, y: 30 },
  ],
  midPoint: { x: 150, y: 100 },
});
const select = (board: Board, nodes: BoardElement[]) =>
  board.apply(
    {
      type: "set_selection",
      properties: board.selection,
      newProperties: { selectedElements: nodes, selectArea: null },
    },
    false
  );
async function setup(document: boolean, extra: WhiteboardExtension[] = []) {
  if (document) {
    const fixture = await createRemovalFixture();
    cleanups.push(fixture.dispose);
    return fixture;
  }
  const board = new Board(
    [],
    { minX: 0, minY: 0, width: 1000, height: 700, zoom: 1 },
    { selectedElements: [], selectArea: null }
  );
  board.installExtensions([...createStandardWhiteboardExtensions(), ...extra]);
  cleanups.push(() => board.destroy());
  return {
    board,
    insert: (node: BoardElement) =>
      board.apply({ type: "insert_node", path: [board.children.length], node }),
  };
}

it.each([false, true])(
  "剪贴板 paste 保持两点契约并同步拐点位移，整次可撤销，文档=%s",
  async documentMode => {
    const f = await setup(documentMode);
    const source = {
      ...arrow("manual"),
      lineType: "orthogonal",
      points: [
        { x: 100, y: 30 },
        { x: 200, y: 30 },
      ],
      waypoints: [
        { x: 120, y: 30 },
        { x: 120, y: 110 },
        { x: 180, y: 110 },
        { x: 180, y: 30 },
      ],
    };
    f.insert(source);
    f.board.undos = [];
    if ("binding" in f) f.binding.history.clear();
    const payload = buildClipboardPayload(f.board, [f.board.children[0]]);
    if (!payload) throw new Error("剪贴板载荷未生成");
    const input = {
      target: null,
      clipboardData: {
        types: ["application/json"],
        items: [],
        files: [],
        getData: (type: string) => (type === "application/json" ? payload : ""),
      },
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    } as unknown as ClipboardEvent;
    new CopyPastePlugin().onPaste(input, f.board);
    await vi.waitFor(() =>
      expect(f.board.selection.selectedElements.some(node => node.id !== "manual")).toBe(true)
    );
    const copy = f.board.selection.selectedElements.find(node => node.id !== "manual");
    if (!copy) throw new Error("粘贴没有生成副本");
    const offset = documentMode ? 0 : 20;
    expect(copy.points).toEqual(
      source.points.map((p: { x: number; y: number }) => ({ x: p.x + offset, y: p.y + offset }))
    );
    expect(copy.waypoints).toEqual(
      source.waypoints.map(p => ({ x: p.x + offset, y: p.y + offset }))
    );
    f.board.undo();
    expect(f.board.children.map(node => node.id)).toEqual(["manual"]);
    expect(f.board.children[0].waypoints).toEqual(source.waypoints);
    expect(f.board.canUndo()).toBe(false);
  }
);

// 回归：文档导入只收纳副本，没有把自适应画框的扩展合入同一事务。
it.each([false, true])("副本收纳扩展画框，撤销重做同时还原副本和边界，文档=%s", async document => {
  const f = await setup(document);
  f.insert({ ...FrameUtil.createFrame(300, 100, 200, 200), id: "frame" });
  f.insert({ ...rect("source", 100), y: 140, width: 80, height: 50 });
  const original = f.board.children;
  f.board.undos = [];
  await new CopyPastePlugin().duplicate(
    f.board,
    [original[1]],
    [340, 0],
    [{ containerId: "frame", index: 0, elementIds: ["source"] }]
  );
  expect(f.board.children[0]).toMatchObject({ width: 240, children: [{ x: 440, width: 80 }] });
  f.board.undo();
  expect(f.board.children[0]).toMatchObject({ width: 200, children: [] });
  expect(f.board.children[1]).toMatchObject({ id: "source", x: 100 });
  f.board.redo();
  expect(f.board.children[0]).toMatchObject({ width: 240, children: [{ x: 440, width: 80 }] });
});

it.each([false, true])("复制内部连线并重绑端点，外部连线留在原处，文档=%s", async document => {
  const f = await setup(document);
  [
    rect("a"),
    rect("b", 200),
    rect("c", 400),
    arrow("inside", "a", "b"),
    arrow("outside", "b", "c"),
  ].forEach(f.insert);
  const originals = f.board.children;
  select(f.board, originals.slice(0, 2));
  await new CopyPastePlugin().duplicate(f.board, originals.slice(0, 2));
  const copies = f.board.selection.selectedElements;
  const shapes = copies.filter(node => node.type === "geometry").sort((a, b) => a.x - b.x);
  const edges = copies.filter(node => node.type === "arrow");
  expect(shapes.map(node => node.x)).toEqual([16, 216]);
  expect(edges.map(node => [node.source.bindId, node.target.bindId])).toEqual([
    [shapes[0].id, shapes[1].id],
  ]);
  expect(edges[0].midPoint).toEqual({ x: 166, y: 116 });
  expect(f.board.children.filter(node => ["inside", "outside"].includes(node.id))).toEqual(
    originals.filter(node => ["inside", "outside"].includes(node.id))
  );
});

it("选区顺序不同于存储顺序时连续副本仍沿同一位移排列，整次可撤销", async () => {
  const f = await createRemovalFixture();
  cleanups.push(f.dispose);
  f.insert(rect("a"));
  f.insert(rect("b", 200));
  const [a, b] = f.board.children;
  const plugin = new CopyPastePlugin();
  select(f.board, [b, a]);
  await plugin.duplicate(f.board, [b, a]);
  const first = f.board.selection.selectedElements;
  await plugin.duplicate(f.board, [...first].reverse());
  expect(f.board.selection.selectedElements.map(node => node.x).sort((a, b) => a - b)).toEqual([
    32, 232,
  ]);
  f.binding.undo();
  expect(f.board.children.map(node => node.id).sort()).toEqual(
    [a, b, ...first].map(node => node.id).sort()
  );
});

it.each([false, true])("自由连线移动副本后继承真实间距，文档=%s", async document => {
  const f = await setup(document);
  f.insert(arrow("free"));
  select(f.board, f.board.children);
  const plugin = new CopyPastePlugin();
  await plugin.duplicate(f.board, [...f.board.children]);
  const first = f.board.selection.selectedElements[0];
  const moved = f.board.moveElement(first, 84, 34);
  if (!moved) throw new Error("自由连线应可移动");
  commitElementChanges(f.board, [moved]);
  await plugin.duplicate(f.board, [...f.board.selection.selectedElements]);
  const copy = f.board.selection.selectedElements[0];
  expect(copy.points).toEqual([
    { x: 300, y: 130 },
    { x: 400, y: 130 },
  ]);
  expect(copy.midPoint).toEqual({ x: 350, y: 200 });
});

it.each([false, true])("复制分栏时清除子元素锁定且原树不变，文档=%s", async document => {
  const f = await setup(document);
  f.insert({
    ...ColumnUtil.createColumn(0, 0),
    children: [
      {
        id: "child",
        type: "richtext",
        x: 0,
        y: 0,
        width: 100,
        height: 60,
        content: [],
        locked: true,
      },
    ],
  });
  const original = f.board.children[0];
  await new CopyPastePlugin().duplicate(f.board, [original]);
  const copy = f.board.selection.selectedElements[0];
  expect(copy.id).not.toBe(original.id);
  expect(copy.children?.[0].locked).toBeUndefined();
  expect(f.board.children.find(node => node.id === original.id)?.children?.[0].locked).toBe(true);
});

it("创建元素副本不额外创建演示序列", async () => {
  const f = await createRemovalFixture();
  cleanups.push(f.dispose);
  f.insert(rect("a"));
  const sequences = [
    {
      id: "slides",
      name: "演示",
      createTime: 1,
      updateTime: 1,
      frames: [{ id: "frame", elements: ["a"] }],
    },
  ];
  f.binding.setPresentations([], sequences);
  await new CopyPastePlugin().duplicate(f.board, [...f.board.children]);
  expect(f.model.read().presentations).toEqual(sequences);
});

it("右键动作使用命中目标，并拒绝选区改变后触发的旧菜单", async () => {
  const { board, insert } = await setup(false);
  insert(rect("a"));
  insert(rect("b", 200));
  const [a, b] = board.children;
  select(board, [a]);
  const context: ContextMenuContext = {
    board,
    clientX: 0,
    clientY: 0,
    viewPortPoint: { x: 0, y: 0 },
    selectedElements: [a],
    targetElements: [b],
    hitElements: [b],
    isHitSelected: false,
  };
  const findLock = () => {
    const item = board.getContextMenu(context).find(item => item.key === "toggle-lock");
    if (!item) throw new Error("锁定动作不存在");
    return item;
  };
  const action = findLock();
  expect(action.disabled).toBe(false);
  await action.onSelect(context);
  expect(board.children.map(node => node.locked)).toEqual([undefined, true]);
  const stale = findLock();
  select(board, [board.children[1]]);
  await stale.onSelect(context);
  expect(board.children[1].locked).toBe(true);
});

it("等待系统剪贴板期间锁定目标，不再删除该元素", async () => {
  const { board, insert } = await setup(false);
  insert(rect("a"));
  select(board, board.children);
  let resolveWrite!: () => void;
  const pending = new Promise<void>(resolve => {
    resolveWrite = resolve;
  });
  vi.stubGlobal("navigator", { clipboard: { writeText: () => pending } });
  const cut = new CopyPastePlugin().cutElements(board, board.children);
  toggleElementsLock(board, board.children);
  resolveWrite();
  await cut;
  expect(board.children.map(node => [node.id, node.locked])).toEqual([["a", true]]);
});

it("右键剪切未选中的目标，不清除原选区", async () => {
  const { board, insert } = await setup(false);
  insert(rect("a"));
  insert(rect("b", 200));
  select(board, [board.children[0]]);
  vi.stubGlobal("navigator", { clipboard: { writeText: async () => {} } });
  await new CopyPastePlugin().cutElements(board, [board.children[1]]);
  expect(board.children.map(node => node.id)).toEqual(["a"]);
  expect(board.selection.selectedElements.map(node => node.id)).toEqual(["a"]);
});

// 只替代系统剪贴板传输；解析、命令仲裁及插入仍运行真实实现。
function installClipboard(items: { type: string; value: string }[]) {
  class Transfer {
    values = new Map<string, string>();
    items = Object.assign([] as { type: string; kind: string; getAsFile(): File }[], {
      add: (file: File) => {
        const item = { type: file.type, kind: "file", getAsFile: () => file };
        this.items.push(item);
        return item;
      },
    });
    setData(type: string, value: string) {
      this.values.set(type, value);
    }
    getData(type: string) {
      return this.values.get(type) ?? "";
    }
  }
  class Clipboard extends Event {
    clipboardData: Transfer;
    constructor(type: string, init: ClipboardEventInit & { clipboardData: Transfer }) {
      super(type, init);
      this.clipboardData = init.clipboardData;
    }
  }
  vi.stubGlobal("DataTransfer", Transfer);
  vi.stubGlobal("ClipboardEvent", Clipboard);
  vi.stubGlobal("navigator", {
    clipboard: {
      read: async () => [
        {
          types: items.map(item => item.type),
          getType: async (type: string) =>
            new NodeBlob([items.find(item => item.type === type)?.value ?? ""], { type }),
        },
      ],
    },
  });
}

it("菜单粘贴优先保留白板 MIME 结构，而不是导图的纯文本副本", async () => {
  const { board } = await setup(false);
  const mind = {
    id: "mind",
    type: "mind-node",
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    level: 1,
    direction: "right",
    children: [],
    text: [{ type: "paragraph", children: [{ type: "formatted", text: "主题" }] }],
  };
  installClipboard([
    {
      type: "application/json",
      value: JSON.stringify({ source: "editor-white-board", elements: [mind] }),
    },
    { type: "text/plain", value: "- 主题" },
  ]);
  await new CopyPastePlugin().pasteFromSystemClipboard(board);
  expect(board.children.map(node => node.type)).toEqual(["mind-node"]);
  expect(board.children[0].text).toEqual(mind.text);
});

it("菜单里的图片粘贴进入媒体 ingest，而不是文本粘贴", async () => {
  const media = defineWhiteboardExtension({
    id: "test.media",
    create: () => ({
      ingest: [
        {
          id: "test.media.paste",
          source: "paste",
          accepts: event =>
            "clipboardData" in event &&
            Array.from(event.clipboardData?.items ?? []).some(item => item.type === "image/png"),
          run: api =>
            api.submit([
              {
                type: "insert_node",
                path: [api.children.length],
                node: {
                  id: "image",
                  type: "image",
                  src: "blob:clipboard",
                  x: 0,
                  y: 0,
                  width: 100,
                  height: 80,
                },
              },
            ]),
        },
      ],
    }),
  });
  const { board } = await setup(false, [media]);
  installClipboard([
    { type: "image/png", value: "image-bytes" },
    { type: "text/plain", value: "image" },
  ]);
  await new CopyPastePlugin().pasteFromSystemClipboard(board);
  expect(board.children.map(node => node.type)).toEqual(["image"]);
});
