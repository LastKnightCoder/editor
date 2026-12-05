import { act, useSyncExternalStore } from "react";
import { Blob as NodeBlob } from "node:buffer";
import { createRoot } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { useContextMenu } from "../hooks/useContextMenu";
import { useDropArrow } from "../hooks/useDropArrow";
import { RICHTEXT_TOOL_ID } from "../constants/tools";
import { BOARD_TO_CONTAINER } from "../constants/map";
import { createEditor, Transforms } from "slate";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import type { NodeTreeEditor } from "@tau/editor-collab";
import { assertVisualExport } from "../utils/visualExport";
import { getDefaultHandwriteStyle } from "../utils/HandwriteUtil";
import { ColumnUtil } from "../utils/ColumnUtil";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  WhiteboardModel,
  WHITEBOARD_LIMITS,
  collectWhiteboardRelations,
  exportWhiteboardTransfer,
  prepareWhiteboardTransfer,
} from "@tau/collaboration";
import { prepareWhiteboardContract } from "@tau/db-schema/content-contracts";
import Board from "../Board";
import { BoardContext } from "../context";
import { CreationPreview } from "../components/CreationPreview";
import ArrowConnectPoint from "../components/ArrowConnectPoint";
import { ViewPortTransforms } from "../transforms";
import { createWhiteboardBinding } from "../collaboration/binding";
import { prepareBuiltinWhiteboardTypes } from "../collaboration/builtins";
import {
  createInteractionExtension,
  createClipboardExtension,
  createArrowExtension,
  createGeometryExtension,
  createRichTextExtension,
  createMindExtension,
  createFrameExtension,
  createColumnExtension,
  createImageExtension,
  createAudioExtension,
  createVideoExtension,
  createHandwriteExtension,
  createDocumentExtension,
  createWhiteboardReferenceExtension,
  createWebviewExtension,
  createExcerptExtension,
} from "../extensions/builtins";
import type { BoardElement } from "../types/element";
import { restoreHotkeyPlatform, stubHotkeyPlatform } from "./hotkey-platform-stub";
import MindUtil from "../utils/MindUtil";
import { MindPlugin } from "../plugins/MindPlugin";
import { createMindRelation } from "../utils/mindRelation";
import BoardUtil from "../utils/BoardUtil";
import { useMindNodeKeyboardNavigation } from "../components/MindNode/hooks/useMindNodeKeyboardNavigation";
import type { MindNodeElement } from "../types/mind";
import { markdownLineToText, textToMarkdownLine } from "../utils/mind-markdown";
import { deleteBoardElements } from "../utils/SelectionActionUtil";
const cleanup: (() => void)[] = [];
beforeEach(() => vi.stubGlobal("Blob", NodeBlob));
afterEach(() => {
  restoreHotkeyPlatform();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  cleanup
    .splice(0)
    .reverse()
    .forEach(fn => fn());
});
const text = [{ type: "paragraph", children: [{ type: "formatted", text: "内容" }] }];
const rect = { x: 10, y: 20, width: 100, height: 60, rotation: 0 };
const base = (type: string, value = {}): BoardElement => ({
  id: crypto.randomUUID(),
  type,
  ...rect,
  ...value,
});
const entity = { sourceId: "source", kind: "article" as const, entityId: "article" };
async function setup(
  state?: Uint8Array,
  options: Partial<Parameters<typeof createWhiteboardBinding>[1]> = {}
) {
  const doc = new Y.Doc({ gc: false });
  if (state) Y.applyUpdate(doc, state);
  const model = new WhiteboardModel(doc),
    builtins = await prepareBuiltinWhiteboardTypes();
  if (!model.pages.size)
    model.submit(
      [
        { type: "create_page", title: "第一页" },
        { type: "create_page", title: "第二页" },
      ],
      null
    );
  const board = new Board(
    [],
    { minX: 0, minY: 0, width: 800, height: 600, zoom: 1 },
    { selectedElements: [], selectArea: null }
  );
  board.installExtensions([
    createInteractionExtension(),
    createClipboardExtension(),
    createArrowExtension(),
    createGeometryExtension(),
    createRichTextExtension(),
    createMindExtension(),
    createFrameExtension(),
    createColumnExtension(),
    createImageExtension(),
    createAudioExtension(),
    createVideoExtension(),
    createHandwriteExtension(),
    createDocumentExtension({ Body: () => null }),
    createWhiteboardReferenceExtension({ Body: () => null }),
    createWebviewExtension({ Body: () => null }),
    createExcerptExtension({ Body: () => null }),
  ]);
  const paragraph = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const binding = createWhiteboardBinding(model, {
    editorVersions: {
      current: type => (type === "paragraph" ? paragraph : undefined),
      resolve: node =>
        node.tauContract === paragraph.id
          ? {
              access: "edit",
              element: { type: "paragraph", kind: "block", dataVersion: 1, render: () => null },
            }
          : undefined,
    },
    pageId: model.read().pages[0].id,
    documentId: "doc",
    types: builtins.types,
    ...options,
    preparedContracts: [...builtins.prepared, paragraph, ...(options.preparedContracts ?? [])],
  });
  board.attachDocument(binding);
  cleanup.push(() => {
    board.destroy();
    model.dispose();
    doc.destroy();
  });
  return {
    doc,
    model,
    board,
    binding,
    builtins,
    insert: (node: BoardElement) =>
      board.apply({ type: "insert_node", path: [board.children.length], node }),
  };
}
it("区域摘录的图片资源与来源在协同往返、撤销重做和导出中保留", async () => {
  const local = await setup();
  const source = {
    kind: "pdf",
    entity: { sourceId: "source", kind: "pdf", entityId: "pdf-stable" },
    annotationObjectId: "area",
    page: 3,
    rect: { x: 10, y: 20, width: 80, height: 50 },
  };
  const imageUrl = "tau-collab-asset:00000000-0000-4000-8000-000000000001";
  local.insert(base("excerpt", { source, imageUrl, quote: "区域截图" }));
  const remote = await setup(Y.encodeStateAsUpdate(local.doc));
  expect(remote.board.children).toMatchObject([{ type: "excerpt", imageUrl, source }]);
  const transferred = exportWhiteboardTransfer(local.model, "source-doc");
  expect(transferred.resources).toContain(imageUrl);
  expect(
    transferred.pages.flatMap(page => page.elements).map(element => element.data)
  ).toMatchObject([{ imageUrl, source }]);
  local.binding.undo();
  expect(local.board.children).toEqual([]);
  local.binding.redo();
  expect(local.board.children).toMatchObject([{ imageUrl, source }]);
});

it("旧摘录在新画布中保留原契约和编辑能力", async () => {
  const f = await setup();
  const contractId = f.builtins.types.excerpt.previousContractIds?.[0];
  if (!contractId) throw new Error("旧摘录契约缺失");
  f.model.submit(
    [
      {
        type: "create",
        id: "old-excerpt",
        contractId,
        parent: { kind: "page", id: f.binding.pageId },
        geometry: rect,
        data: { quote: "旧摘录" },
      },
    ],
    null,
    f.builtins.prepared.filter(entry => entry.id === contractId)
  );
  const node = f.board.children.find(element => element.id === "old-excerpt");
  if (!node) throw new Error("旧摘录未投影");
  expect(node.quote).toBe("旧摘录");
  f.board.apply({
    type: "set_node",
    path: [0],
    properties: { quote: "旧摘录" },
    newProperties: { quote: "继续编辑" },
  });
  expect(f.model.read().pages[0].children).toMatchObject([
    { contractId, data: { quote: "继续编辑" } },
  ]);
});
it.each(["mind", "logic", "org", "tree"])(
  "%s 协作导图升级保留节点和正文身份，撤销重做与远端一致",
  async layout => {
    const f = await setup();
    const node = (id: string, children: MindNodeElement[] = []): MindNodeElement => ({
      id,
      type: "mind-node",
      ...rect,
      level: 1,
      direction: "right",
      text: markdownLineToText("内容"),
      actualHeight: rect.height,
      childrenHeight: 0,
      leftChildrenHeight: 0,
      rightChildrenHeight: 0,
      children,
    });
    f.insert(MindUtil.layout({ ...node("root", [node("branch", [node("leaf")])]), layout }));
    const before = f.model.read();
    const record = f.model.elements.get("leaf");
    const peer = await setup(Y.encodeStateAsUpdate(f.doc));
    const leaf = MindUtil.findNodeInTree(f.board.children[0] as MindNodeElement, "leaf");
    if (!leaf) throw new Error("缺少待升级节点");
    f.board.apply(
      {
        type: "set_selection",
        properties: f.board.selection,
        newProperties: { selectArea: null, selectedElements: [leaf] },
      },
      false
    );
    let handleKeyDown: ((event: KeyboardEvent) => void) | undefined;
    function KeyboardHarness({ element }: { element: MindNodeElement }) {
      handleKeyDown = useMindNodeKeyboardNavigation(
        f.board,
        element,
        true,
        false,
        vi.fn(),
        null
      ).handleKeyDown;
      return null;
    }
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      await act(async () => root.render(<KeyboardHarness element={leaf} />));
      f.binding.splitHistory();
      const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, cancelable: true });
      Object.defineProperty(event, "which", { value: 9 });
      if (!handleKeyDown) throw new Error("键盘处理器未挂载");
      handleKeyDown(event);
      const after = f.model.read();
      expect(after.pages[0].children[0].children.map(child => child.id)).toEqual([
        "branch",
        "leaf",
      ]);
      expect(f.model.elements.get("leaf")).toBe(record);
      const originalLeaf = before.pages[0].children[0].children[0].children[0];
      expect(after.pages[0].children[0].children[1].fieldBindings).toEqual(
        originalLeaf.fieldBindings
      );
      expect(after.pages[0].children[0].children[1].body).toEqual(originalLeaf.body);
      f.binding.undo();
      expect(f.model.read()).toEqual(before);
      f.binding.redo();
      expect(f.model.read()).toEqual(after);
      await peer.model.receive(Y.encodeStateAsUpdate(f.doc));
      expect(peer.model.read()).toEqual(after);
    } finally {
      await act(async () => root.unmount());
    }
  }
);

it.each([false, true])("列表粘贴按剩余层级接收或整次拒绝（画框内：%s）", async inFrame => {
  const f = await setup();
  const outline = Array.from(
    { length: inFrame ? 62 : 63 },
    (_, depth) => `${" ".repeat(depth)}- 层${depth}`
  ).join("\n");
  const { markdownToOutline } = await import("../utils/mind-markdown");
  const branches = MindUtil.nodesFromOutline(markdownToOutline(outline).outline);
  // 用链首本身作根，给第一次粘贴留下最后一层额度。
  const initial = MindUtil.layout(branches[0]);
  f.insert(inFrame ? base("frame", { title: "画框", children: [initial] }) : initial);
  const currentRoot = (): MindNodeElement => {
    const top = f.board.children[0];
    const value = inFrame ? top.children?.[0] : top;
    if (!value || value.type !== "mind-node") throw new Error("缺少导图根节点");
    return value as MindNodeElement;
  };
  const leaves = (node: MindNodeElement): MindNodeElement =>
    node.children.length ? leaves(node.children[0]) : node;
  const pasteInto = f.board.capabilityService.getClipboardCapability("mind-node").pasteInto;
  if (!pasteInto) throw new Error("导图缺少粘贴能力");
  const target = leaves(currentRoot());
  expect(pasteInto(f.board, target, { payloads: [], text: "最后一层" })).toBe(true);
  const last = leaves(currentRoot());
  expect(last.level).toBe(inFrame ? 63 : 64);
  const snapshot = f.model.read();
  const historyLength = f.binding.history.undoStack.length;
  expect(pasteInto(f.board, last, { payloads: [], text: "不能继续嵌套" })).toBe(true);
  expect(f.model.read()).toEqual(snapshot);
  expect(f.binding.history.undoStack.length).toBe(historyLength);
  const deep = Array.from({ length: 2000 }, (_, depth) => `${" ".repeat(depth)}- 内容`).join("\n");
  expect(pasteInto(f.board, currentRoot(), { payloads: [], text: deep })).toBe(true);
  expect(f.model.read()).toEqual(snapshot);
});

it("文档白板连续点击空白处可分段书写，点已有图形仍可选中", async () => {
  const { board, binding, model, insert } = await setup();
  const shape = base("geometry", { geometryType: "rect", paths: [] });
  insert(shape);
  const host = document.createElement("div");
  BOARD_TO_CONTAINER.set(board, host);
  cleanup.push(() => {
    BOARD_TO_CONTAINER.delete(board);
  });
  board.setActiveTool(RICHTEXT_TOOL_ID);
  const press = (x: number, y: number) => {
    const event = new MouseEvent("pointerdown", {
      button: 0,
      clientX: x,
      clientY: y,
    }) as PointerEvent;
    board.onPointerDown(event);
  };
  const release = (x: number, y: number) => {
    const up = new MouseEvent("pointerup", { button: 0, clientX: x, clientY: y }) as PointerEvent;
    board.onPointerUp(up);
    board.onGlobalPointerUp(up);
  };
  const writeAt = async (x: number, y: number, value: string) => {
    const index = board.children.length;
    press(x, y);
    await vi.waitFor(() => expect(board.children[index]).toMatchObject({ type: "richtext", x, y }));
    const element = board.children[index];
    expect(board.extensions!.unknownElementReason(element)).toBeUndefined();
    const id = element.id;
    const body = binding.textDocument(id)?.binding;
    if (!body) throw new Error("新文本缺少可编辑的板内正文");
    release(x, y);
    const editor = body.install(createEditor()) as NodeTreeEditor;
    editor.connectNodeTree();
    try {
      Transforms.insertText(editor, value, { at: { path: [0, 0], offset: 0 } });
    } finally {
      editor.disposeNodeTree();
    }
    return id;
  };
  const first = await writeAt(160, 100, "第一段");
  const second = await writeAt(400, 300, "第二段");
  press(60, 50);
  release(60, 50);
  expect(model.richText(first).read()[0].children?.[0].text).toBe("第一段");
  expect(model.richText(second).read()[0].children?.[0].text).toBe("第二段");
  expect(board.children).toHaveLength(3);
  expect(board.selection.selectedElements.map(node => node.id)).toEqual([shape.id]);
  expect(board.activeTool).toBe(RICHTEXT_TOOL_ID);
});

it("分栏添加文字后可编辑板内正文，并能整步撤销与重做", async () => {
  const { board, binding, model, insert } = await setup();
  const column = ColumnUtil.createColumn(20, 30);
  insert(column);
  binding.splitHistory();
  // DOM 排版不属于本用例；真实提交必须经过文档契约校验，防止旧 contentId 字段让按钮失效。
  vi.spyOn(board.capabilityService, "measureElementHeight").mockResolvedValue(56);
  const id = await ColumnUtil.appendRichText(board, column);
  expect(board.children[0].children?.map(child => child.id)).toEqual([id]);
  expect(board.children[0].children?.[0].autoFocus).toBe(true);
  binding.undo();
  expect(board.children[0].children).toEqual([]);
  binding.redo();
  expect(board.children[0].children?.map(child => child.id)).toEqual([id]);
  const body = id && binding.textDocument(id)?.binding;
  if (!body) throw new Error("分栏新文字缺少可编辑的板内正文");
  const editor = body.install(createEditor()) as NodeTreeEditor;
  editor.connectNodeTree();
  try {
    Transforms.insertText(editor, "列中笔记", { at: { path: [0, 0], offset: 0 } });
    expect(model.richText(id).read()[0].children?.[0].text).toBe("列中笔记");
  } finally {
    editor.disposeNodeTree();
  }
});

it("连续编辑富文本时画布与独立模型一致，观察者的并发修改不会被旧快照覆盖", async () => {
  const { board, binding, model, insert } = await setup(undefined, {
    coalesceLocalGesture: () => true,
  });
  const note = base("richtext", { content: text, maxWidth: 300, maxHeight: 1000, resized: false });
  insert(note);
  const document = binding.textDocument(note.id)?.binding;
  if (!document) throw new Error("缺少正文绑定");
  const editor = document.install(createEditor()) as NodeTreeEditor;
  editor.connectNodeTree();
  try {
    const write = (value: string) =>
      Transforms.insertText(editor, value, { at: { path: [0, 0], offset: 0 } });
    write("甲");
    expect(board.children[0].content[0].children[0].text).toBe("甲内容");
    model.doc.once("update", () => model.title.insert(0, "外部编辑"));
    write("乙");
    expect(binding.readSnapshot().title).toContain("外部编辑");
    expect(binding.readSnapshot()).toEqual(model.read());
    await Promise.resolve();
    expect(binding.readSnapshot()).toEqual(model.read());
    expect(board.children[0].content[0].children[0].text).toBe("乙甲内容");
  } finally {
    editor.disposeNodeTree();
  }
});

const nodes = [
  base("richtext", { content: text, maxWidth: 300, maxHeight: 1000, resized: false }),
  base("geometry", { geometryType: "rect", paths: [], text: { align: "center", content: text } }),
  base("arrow", {
    source: { marker: "none" },
    target: { marker: "arrow" },
    points: [
      { x: 1, y: 1 },
      { x: 100, y: 100 },
    ],
    lineType: "straight",
    lineWidth: 2,
    description: text,
  }),
  base("mind-node", { text, direction: "right", children: [], actualHeight: 80, level: 1 }),
  base("column", { title: "列", children: [], padding: 8, gap: 8, minWidth: 200, maxWidth: 600 }),
  base("frame", {
    title: "框架",
    children: [],
    padding: 10,
    autoResize: false,
    minWidth: 100,
    minHeight: 100,
    backgroundColor: "transparent",
    borderColor: "currentColor",
    borderWidth: 1,
    borderRadius: 4,
  }),
  base("handwrite", {
    points: [
      { x: 0, y: 0, pressure: 0.5 },
      { x: 1, y: 1, pressure: 0.5 },
    ],
    outline: [[0, 0]],
    style: { size: 2 },
  }),
  base("image", {
    src: "https://example.com/image.png",
    description: "说明",
    showDescription: true,
  }),
  base("video", {
    src: "https://example.com/video.mp4",
    metaInfo: { type: "remote", url: "https://example.com/video.mp4" },
  }),
  base("audio", { src: "https://example.com/audio.mp3", title: "音频", ttsText: "文本" }),
  base("webview", { url: "https://example.com/" }),
  base("document", { entity, title: "外部文章" }),
  base("whiteboard", {
    entity: { ...entity, kind: "whiteboard" },
    name: "外部白板",
    resized: false,
    maxWidth: 300,
    maxHeight: 80,
  }),
];

it.each(["剪贴板粘贴", "复制页面", "文件导入"])(
  "%s 的嵌套图形与富文本经本地增量完整交付，撤销重做仍收敛",
  async operation => {
    const source = await setup();
    source.insert({ ...nodes[5], children: [nodes[0], nodes[1]] });
    const target = operation === "复制页面" ? source : await setup();
    const peer = await setup(Y.encodeStateAsUpdate(target.doc));
    const pending: Uint8Array[] = [];
    target.doc.on("update", (update, _origin, _doc, transaction) => {
      if (transaction.local) pending.push(update);
    });
    const pack = source.binding.exportTransfer();
    if (operation === "剪贴板粘贴") {
      const event = new Event("paste", { cancelable: true }) as ClipboardEvent;
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) => (type === "application/json" ? JSON.stringify(pack) : ""),
        },
      });
      target.board.onPaste(event);
      await vi.waitFor(() => expect(target.board.children).toHaveLength(1));
    } else if (operation === "复制页面") {
      await target.binding.duplicatePage(target.binding.pageId);
    } else {
      await target.binding.importTransfer(JSON.parse(JSON.stringify(pack)), true);
    }
    const synchronize = async () => {
      expect(pending.length).toBeGreaterThan(0);
      expect((await peer.model.receive(Y.mergeUpdates(pending.splice(0)))).status).toBe("applied");
      expect(peer.model.read()).toEqual(target.model.read());
    };
    await synchronize();
    const copiedPage =
      target.model
        .read()
        .pages.find(page => page.children.length && page.id !== source.binding.pageId) ??
      target.model.read().pages[0];
    const frame = copiedPage.children[0];
    expect(frame.children.map(node => node.type)).toEqual(["richtext", "geometry"]);
    expect(frame.children[0].body).toMatchObject([
      { type: "paragraph", children: [{ text: "内容", type: "formatted" }] },
    ]);
    target.board.undo();
    await synchronize();
    target.board.redo();
    await synchronize();
  }
);

it("保存失败冻结编辑后仍可导出完整可编辑包，在新白板恢复所有可见内容", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  let writable = true;
  const source = await setup(undefined, { canWrite: () => writable });
  source.insert({ ...nodes[5], children: [nodes[0], nodes[1]] });
  writable = false;
  const blob = await source.binding.exportFile();
  const restored = await setup();
  await restored.binding.importFile(blob, true);
  const frame = restored.model.read().pages.flatMap(page => page.children)[0];
  expect(frame.children.map(node => node.type)).toEqual(["richtext", "geometry"]);
  expect(frame.children[0].body).toMatchObject([
    { type: "paragraph", children: [{ text: "内容", type: "formatted" }] },
  ]);
  restored.binding.switchPage(restored.model.read().pages.find(page => page.children.length)!.id);
  restored.board.undo();
  restored.board.redo();
  await restored.model.validate();
});

it.each(nodes)("内置 $type 创建预览不依赖尚未提交的文档节点", async node => {
  const f = await setup();
  f.board.setCreationPreview(node);
  expect(f.binding.supportsElement(node.id)).toBe(false);
  expect(f.board.extensions!.unknownElementReason(node)).toBeUndefined();
  expect(f.model.read().pages[0].children).toHaveLength(0);
  expect(f.binding.history.undoStack).toHaveLength(0);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
  );
  cleanup.push(() => vi.unstubAllGlobals());
  // 实际挂载预览，覆盖标题字段在 layout effect 中过早绑定未提交节点的回归。
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup.push(() => {
    act(() => root.unmount());
    host.remove();
  });
  await act(async () => {
    root.render(
      <DndProvider backend={HTML5Backend}>
        <BoardContext.Provider value={f.board}>
          <svg>
            <CreationPreview board={f.board} zoom={1} />
          </svg>
        </BoardContext.Provider>
      </DndProvider>
    );
  });
  expect(host.querySelector("[data-unknown-element]")).toBeNull();
  expect(f.model.read().pages[0].children).toHaveLength(0);
  expect(f.binding.history.undoStack).toHaveLength(0);
  // 只有当前预览对象可以跳过文档查询，同 ID 的其它对象仍接受检查。
  expect(f.board.extensions!.unknownElementReason({ ...node })).toBeDefined();
  if (["frame", "column", "image"].includes(node.type)) {
    const field = node.type === "image" ? "description" : "title";
    // React 批处理可跳过中间卸载；同 ID 重开必须绑定新会话。
    await act(async () => {
      f.board.setCreationPreview(null);
      f.board.setCreationPreview({ ...node, [field]: "重开的预览" });
    });
    expect(host.querySelector<HTMLInputElement>("input")?.value).toBe("重开的预览");
  }
  await act(async () => f.board.setCreationPreview(null));
  expect(f.board.extensions!.unknownElementReason(node)).toBeDefined();
  await act(async () => {
    f.insert(node);
    root.render(
      <DndProvider backend={HTML5Backend}>
        <BoardContext.Provider value={f.board}>
          <svg>{f.board.renderElement(f.board.children[0])}</svg>
        </BoardContext.Provider>
      </DndProvider>
    );
  });
  expect(f.board.extensions!.unknownElementReason(f.board.children[0])).toBeUndefined();
  expect(host.querySelector("[data-unknown-element]")).toBeNull();
  const field =
    node.type === "image"
      ? "description"
      : node.type === "frame" || node.type === "column"
        ? "title"
        : null;
  if (field) {
    const handle = f.binding.textField(node.id, field);
    try {
      await act(async () => {
        const snapshot = handle.getSnapshot();
        handle.edit({
          offset: 0,
          remove: snapshot.value.length,
          text: "更新后的文字",
          revision: snapshot.revision,
        });
      });
      expect(host.querySelector<HTMLInputElement>("input")?.value).toBe("更新后的文字");
      expect(f.board.children[0][field]).toBe("更新后的文字");
    } finally {
      handle.dispose();
    }
  }
});

it.each(["pointerup", "pointercancel", "blur", "unmount", "handoff", "snap"] as const)(
  "连接点拖出的箭头在提交前可预览，结束时正确收尾：%s",
  async ending => {
    // 事故：临时箭头插入画布后未登记文档契约，拖动中被当成未知元素隐藏。
    const f = await setup();
    f.insert(base("geometry", { id: "source" }));
    const target = { ...base("geometry", { id: "target" }), ...rect, x: 400 };
    f.insert(target);
    f.binding.splitHistory();
    const source = f.board.children[0];
    const start = f.board.getArrowBindPoint(source, "right");
    if (!start) throw new Error("缺少起点连接点");
    const before = f.model.read();
    const originalIds = f.board.children.map(node => node.id);
    const historySize = f.binding.history.undoStack.length;
    vi.useFakeTimers();
    vi.stubGlobal("PointerEvent", MouseEvent);
    cleanup.push(() => vi.unstubAllGlobals());
    const host = document.createElement("div");
    document.body.append(host);
    BOARD_TO_CONTAINER.set(f.board, host);
    const root = createRoot(host);
    let mounted = true;
    cleanup.push(() => {
      if (mounted) act(() => root.unmount());
      host.remove();
    });
    let releasePreview: (() => void) | undefined;
    function DropTarget() {
      useDropArrow(target);
      return null;
    }
    await act(async () => {
      root.render(
        <BoardContext.Provider value={f.board}>
          <svg>
            <DropTarget />
            <ArrowConnectPoint
              element={source}
              connectId="right"
              x={start.x}
              y={start.y}
              r={4}
              fill="black"
              onReleaseInSpace={
                ending === "handoff"
                  ? ({ release }) => {
                      releasePreview = release;
                      return true;
                    }
                  : undefined
              }
            />
            <CreationPreview board={f.board} zoom={1} />
          </svg>
        </BoardContext.Provider>
      );
    });
    const fire = async (target: EventTarget, type: string, x: number, y: number) => {
      await act(async () => {
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: x,
            clientY: y,
          })
        );
      });
    };
    const circle = host.querySelector("circle");
    if (!circle) throw new Error("缺少连接点");
    await fire(circle, "pointerdown", start.x, start.y);
    await fire(host, "pointermove", 220, 160);
    const preview = f.board.creationPreview?.element;
    if (!preview) throw new Error("拖动中没有箭头预览");
    expect(preview).toMatchObject({
      type: "arrow",
      source: { bindId: source.id, connectId: "right" },
      points: [start, { x: 220, y: 160 }],
    });
    expect(host.querySelector('[data-layer="creation-preview"] path')).not.toBeNull();
    expect(host.querySelector("[data-unknown-element]")).toBeNull();
    expect(f.board.children.map(node => node.id)).toEqual(originalIds);
    expect(f.model.read()).toEqual(before);
    expect(f.binding.history.undoStack.length).toBe(historySize);
    // 节流尾帧尚未执行时松手，必须提交松手位置。
    const end = ending === "snap" ? { x: 400, y: 50 } : { x: 300, y: 200 };
    await fire(host, "pointermove", end.x, end.y);
    if (ending === "unmount") {
      await act(async () => root.unmount());
      mounted = false;
    } else {
      await fire(
        ending === "blur" ? window : document,
        ending === "handoff" || ending === "snap" ? "pointerup" : ending,
        end.x,
        end.y
      );
    }
    if (ending === "handoff") {
      await act(async () => root.unmount());
      mounted = false;
      expect(f.board.creationPreview?.element.id).toBe(preview.id);
      expect(f.model.read()).toEqual(before);
      const release = releasePreview;
      if (!release) throw new Error("文档插入未接收到预览释放句柄");
      await act(async () => release());
    }
    expect(f.board.creationPreview).toBeNull();
    if (ending === "pointerup" || ending === "snap") {
      const arrow = f.board.children.find(node => node.id === preview.id);
      if (!arrow) throw new Error("松手后没有提交箭头");
      expect(arrow).toMatchObject({ points: [start, end] });
      if (ending === "snap") {
        expect(arrow).toMatchObject({ target: { bindId: target.id, connectId: "left" } });
      }
      expect(f.binding.supportsElement(preview.id)).toBe(true);
      expect(f.binding.history.undoStack.length).toBe(historySize + 1);
      await act(async () => f.board.undo());
      expect(f.model.read()).toEqual(before);
      await act(async () => f.board.redo());
      expect(f.board.children.find(node => node.id === preview.id)).toMatchObject(arrow);
    } else {
      expect(f.model.read()).toEqual(before);
      expect(f.binding.history.undoStack.length).toBe(historySize);
    }
  }
);

it.each(nodes)("内置 $type 使用精确契约与统一创建撤销", async node => {
  const f = await setup();
  f.insert(node);
  expect(f.model.read().pages[0].children[0].type).toBe(node.type);
  expect(f.board.extensions!.unknownElementReason(f.board.children[0])).toBeUndefined();
  expect(f.binding.history.undoStack).toHaveLength(1);
  f.board.undo();
  expect(f.board.children).toHaveLength(0);
  f.board.redo();
  expect(f.board.children[0].id).toBe(node.id);
  await f.model.validate();
});
it("引用正文的文字解析本机身份，移动与重开后仍复用原正文，不绑定空的板内编辑器", async () => {
  let resolve!: (id: number | null) => void;
  const reference = { sourceId: "source", kind: "content" as const, entityId: "body" };
  const f = await setup(undefined, {
    resolveEntity: vi.fn(
      () =>
        new Promise<number | null>(done => {
          resolve = done;
        })
    ),
  });
  const node = base("richtext", { entity: reference, content: [] });
  f.insert(node);
  expect(f.binding.textDocument(node.id)).toBeUndefined();
  expect(f.board.children[0].contentId).toBeUndefined();
  expect(f.board.children[0].content).toBeUndefined();
  resolve(7);
  await Promise.resolve();
  expect(f.board.children[0].contentId).toBe(7);
  expect(f.board.extensions!.unknownElementReason(f.board.children[0])).toBeUndefined();
  f.board.apply({
    type: "set_node",
    path: [0],
    properties: { x: rect.x },
    newProperties: { x: 300 },
  });
  const reopened = await setup(Y.encodeStateAsUpdate(f.doc), { resolveEntity: async () => 7 });
  await Promise.resolve();
  expect(reopened.board.children[0]).toMatchObject({
    id: node.id,
    entity: reference,
    contentId: 7,
    x: 300,
  });
  expect(reopened.binding.textDocument(node.id)).toBeUndefined();
  expect(reopened.board.children[0].content).toBeUndefined();
  expect(reopened.model.read().pages[0].children[0].body).toEqual([]);
  await reopened.model.validate();
});
it("多富文本根跨页保留身份，图形文字属性与正文不互相覆盖", async () => {
  const f = await setup();
  const node = nodes[1];
  f.insert(node);
  const root = f.model.elements.get(node.id)!.get("fieldBindings");
  f.board.apply({
    type: "set_node",
    path: [0],
    properties: { text: f.board.children[0].text },
    newProperties: { text: { ...f.board.children[0].text, align: "right" } },
  });
  expect(f.model.read().pages[0].children[0].data.text).toEqual({ align: "right" });
  const second = f.model.read().pages[1].id;
  f.binding.moveToPage([node.id], second);
  f.binding.switchPage(second);
  expect(f.model.elements.get(node.id)!.get("fieldBindings")).toEqual(root);
  expect(f.board.children[0].text.content[0].children[0].text).toBe("内容");
  f.board.undo();
  expect(f.model.read().pages[0].children[0].id).toBe(node.id);
});
it("DOM 尺寸与布局只改变本机投影，不回写或记历史", async () => {
  const f = await setup();
  const child = base("richtext", { content: text, maxWidth: 300, maxHeight: 1000, resized: false });
  const column = base("column", {
    title: "列",
    children: [child],
    padding: 8,
    gap: 8,
    minWidth: 200,
    maxWidth: 600,
  });
  f.insert(column);
  const bytes = Y.encodeStateAsUpdate(f.doc),
    count = f.binding.history.undoStack.length;
  f.binding.measureElement(child.id, { width: 70, height: 180 });
  f.binding.refreshLayout();
  expect(Y.encodeStateAsUpdate(f.doc)).toEqual(bytes);
  expect(f.binding.history.undoStack).toHaveLength(count);
  expect(f.board.children[0].children?.[0].height).toBe(180);
});
it.each([false, true])(
  "拖入分栏松手后移除落点占位，重排与撤销不恢复占位（实时手势：%s）",
  async realtime => {
    const { board, binding, insert } = await setup();
    const { DraggingState } = await import("../interactions/states/DraggingState");
    const column = ColumnUtil.createColumn(100, 100);
    insert(column);
    const child = base("richtext", {
      x: 650,
      y: 200,
      content: text,
      maxWidth: 300,
      maxHeight: 1000,
    });
    insert(child);
    const host = document.createElement("div");
    host.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      toJSON: () => ({}),
    });
    BOARD_TO_CONTAINER.set(board, host);
    cleanup.push(() => BOARD_TO_CONTAINER.delete(board));
    const current = () => board.children.find(node => node.id === column.id) as typeof column;
    const event = (x: number, y: number, down = false) =>
      new MouseEvent("pointermove", {
        clientX: x,
        clientY: y,
        button: 0,
        // 拖动中按 Ctrl 关闭吸附；按下时不带修饰键（按着 Alt 按下会拖出副本）
        ctrlKey: !down,
      }) as PointerEvent;
    board.extensions!.api.select([child.id]);
    binding.beginGesture({ realtime });
    const state = DraggingState.tryStart(board, event(660, 210, true));
    if (!state) throw new Error("拖动未开始");
    state.onPointerMove(event(200, 180), board);
    expect(ColumnUtil.getVisualLayout(current()).placeholderY).not.toBeNull();
    state.onPointerUp(event(200, 180), board);
    binding.endGesture(true);
    expect(current().children.map(node => node.id)).toEqual([child.id]);
    // 事故：入栏重排清空投影反馈后，手势提交又重放了尚未清理的占位。
    expect(ColumnUtil.getVisualLayout(current()).placeholderY).toBeNull();
    binding.refreshLayout();
    expect(ColumnUtil.getVisualLayout(current()).placeholderY).toBeNull();
    binding.undo();
    expect(current().children).toHaveLength(0);
    expect(ColumnUtil.getVisualLayout(current()).placeholderY).toBeNull();
    binding.redo();
    expect(current().children.map(node => node.id)).toEqual([child.id]);
    expect(ColumnUtil.getVisualLayout(current()).placeholderY).toBeNull();
  }
);
it("图片替换和外部引用删除撤销，关系账不把跨页移动算作新引用", async () => {
  const f = await setup();
  f.insert(nodes[11]);
  const before = collectWhiteboardRelations(f.model);
  f.binding.moveToPage([nodes[11].id], f.model.read().pages[1].id);
  expect(collectWhiteboardRelations(f.model)).toEqual(before);
  f.binding.switchPage(f.model.read().pages[1].id);
  f.board.apply({ type: "remove_node", path: [0], node: f.board.children[0] });
  expect(collectWhiteboardRelations(f.model)).toEqual([]);
  expect(collectWhiteboardRelations(f.model, true)).toEqual(before);
  f.board.undo();
  expect(collectWhiteboardRelations(f.model)).toEqual(before);
});
it("未知插件无损包保留契约与载荷，复制重新分配全部元素及文字身份", async () => {
  const f = await setup();
  const contract = await prepareWhiteboardContract("missing", {
    type: "missing.source",
    dataVersion: 9,
    collaboration: { textFields: ["source"] },
  });
  const [id] = f.model.submit(
    [
      {
        type: "create",
        contractId: contract.id,
        parent: { kind: "page", id: f.binding.pageId },
        geometry: rect,
        data: { source: "源码", unknown: { preserved: true } },
      },
    ],
    null,
    [contract]
  ).createdIds;
  const pack = f.binding.exportTransfer([id]);
  expect(JSON.stringify(pack)).not.toContain("fieldBindings");
  const target = await setup();
  await target.binding.importTransfer(pack);
  const original = f.model.read().pages[0].children[0],
    copied = target.model.read().pages[0].children[0];
  expect(copied.id).not.toBe(id);
  expect(copied.contractId).toBe(contract.id);
  expect(copied.data).toEqual(original.data);
  expect(copied.fieldBindings.data.source).not.toBe(original.fieldBindings.data.source);
});
it("跨文档资产没有导入权限时整批零写入，不能沿用源 ACL", async () => {
  const f = await setup();
  f.insert(base("image", { src: "tau-collab-asset:00000000-0000-4000-8000-000000000001" }));
  const pack = exportWhiteboardTransfer(f.model, "source-doc"),
    target = await setup();
  const before = Y.encodeStateAsUpdate(target.doc);
  await expect(
    prepareWhiteboardTransfer(target.model, pack, {
      targetDocumentId: "target",
      pageId: target.binding.pageId,
    })
  ).rejects.toThrow("权限");
  expect(Y.encodeStateAsUpdate(target.doc)).toEqual(before);
});
it("异步引用期间目标删除或失活不提交，不操作外部正文历史", async () => {
  let resolve!: (value: typeof entity) => void;
  const f = await setup(undefined, {
    referenceEntity: () =>
      new Promise(done => {
        resolve = done;
      }),
  });
  const mind = nodes[3];
  f.insert(mind);
  const pending = f.binding.linkEntity(mind.id, "article", 1);
  f.board.apply({ type: "remove_node", path: [0], node: f.board.children[0] });
  resolve(entity);
  expect(await pending).toBe(false);
  expect(f.model.elements.get(mind.id)!.get("entity")).toBeUndefined();
});
it("演示与画风接入画布历史，远端投影不回写", async () => {
  const f = await setup();
  f.insert(nodes[0]);
  f.board.presentationManager.addSequence("演示", [{ id: "frame1", elements: [nodes[0].id] }]);
  f.board.apply({
    type: "set_sketch",
    properties: f.board.sketch,
    newProperties: { mode: "sketch" },
  });
  const peer = await setup(Y.encodeStateAsUpdate(f.doc));
  expect(peer.board.presentationManager.sequences).toEqual(f.board.presentationManager.sequences);
  expect(peer.board.sketch.mode).toBe("sketch");
  expect(peer.binding.history.undoStack).toHaveLength(0);
  f.board.undo();
  expect(f.board.sketch.mode).toBe("normal");
  f.board.undo();
  expect(f.board.presentationManager.sequences).toEqual([]);
});

it("长笔迹按稳定分段提交，崩溃副本保留前缀且撤销为一次手势", async () => {
  const f = await setup(undefined, { coalesceLocalGesture: () => true }),
    id = crypto.randomUUID(),
    style = getDefaultHandwriteStyle();
  f.binding.beginGesture();
  f.binding.appendStroke(
    id,
    [
      { x: 0, y: 0, pressure: 0.5 },
      { x: 20, y: 30, pressure: 0.5 },
    ],
    style
  );
  const prefix = f.model.read().pages[0].children[0].children[0];
  const restored = await setup(Y.encodeStateAsUpdate(f.doc));
  expect(restored.model.read().pages[0].children[0].children[0]).toEqual(prefix);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
  f.binding.appendStroke(
    id,
    [
      { x: 40, y: 50, pressure: 0.5 },
      { x: 60, y: 70, pressure: 0.5 },
    ],
    style
  );
  f.binding.endGesture(true);
  vi.restoreAllMocks();
  expect(f.model.read().pages[0].children[0].children[0]).toEqual(prefix);
  expect(f.board.children[0].points).toHaveLength(4);
  expect(f.binding.history.undoStack).toHaveLength(1);
  f.board.undo();
  expect(f.board.children).toEqual([]);
  expect(f.model.read().pages[0].recovery).toEqual([]);
  f.board.redo();
  expect(f.board.children[0].points).toHaveLength(4);
  const node = f.board.children[0];
  f.board.apply({
    type: "set_node",
    path: [0],
    properties: { x: node.x },
    newProperties: { x: node.x + 100 },
  });
  expect(f.board.children[0].x).toBe(node.x + 100);
  f.board.undo();
  expect(f.board.children[0].x).toBe(node.x);
});
it("混合页面连续写入分段后快照与文档一致，观察者插入的图形也可见", async () => {
  const { binding, model, board, insert } = await setup(undefined, {
    coalesceLocalGesture: () => true,
  });
  insert(base("geometry", { geometryType: "rect", paths: [] }));
  const pen = getDefaultHandwriteStyle(),
    id = crypto.randomUUID();
  binding.appendStroke(
    id,
    [
      { x: 0, y: 0, pressure: 0.5 },
      { x: 20, y: 30, pressure: 0.7 },
    ],
    pen
  );
  binding.appendStroke(id, [{ x: 30, y: 20, pressure: 0.3 }], pen);
  expect(binding.readSnapshot()).toEqual(model.read());
  const page = binding.pageId,
    extra = crypto.randomUUID();
  const observer = () => {
    model.doc.off("update", observer);
    model.submit(
      [
        {
          type: "create",
          id: extra,
          contractId: binding.options.types.geometry.contractId,
          parent: { kind: "page", id: page },
          geometry: rect,
          data: { geometryType: "rect", paths: [] },
        },
      ],
      null
    );
  };
  model.doc.on("update", observer);
  binding.appendStroke(id, [{ x: 40, y: 10, pressure: 0.5 }], pen);
  expect(board.children.map(node => node.id)).toContain(extra);
  expect(binding.readSnapshot()).toEqual(model.read());
  const before = Y.encodeStateAsUpdate(model.doc);
  expect(() =>
    binding.appendStroke(
      crypto.randomUUID(),
      [
        { x: 0, y: 0, pressure: 0.5 },
        { x: 10, y: 20, pressure: 0.5 },
      ],
      { ...pen, themeColorId: "x".repeat(66000) }
    )
  ).toThrow();
  expect(Y.encodeStateAsUpdate(model.doc)).toEqual(before);
});

it.runIf(process.env.WHITEBOARD_INK_MIXED === "1")(
  "混合编辑逐段与另一画布的完整投影一致，离线双写与重复交付后收敛",
  async () => {
    const local = await setup(undefined, { coalesceLocalGesture: () => true });
    const shape = { ...nodes[1], id: "mixed-shape" };
    local.insert(shape);
    const peer = await setup(Y.encodeStateAsUpdate(local.doc), {
      coalesceLocalGesture: () => true,
    });
    const basePage = local.binding.pageId,
      otherPage = local.model.read().pages[1].id;
    const localProjection = vi.spyOn(local.binding, "publishStroke");
    let checks = 0;
    const compare = async (stage: string) => {
      expect(local.binding.readSnapshot(), stage).toEqual(local.model.read());
      const delta = Y.encodeStateAsUpdate(local.doc, Y.encodeStateVector(peer.doc));
      // 对照画布从事务通知重新投影；它不调用发起端的局部发布入口。
      Y.applyUpdate(peer.doc, delta);
      expect(peer.binding.readSnapshot(), stage).toEqual(local.binding.readSnapshot());
      expect(peer.board.children, stage).toEqual(local.board.children);
      checks++;
    };
    const style = { ...getDefaultHandwriteStyle(), simulatePressure: false };
    const samples = (seed: number, offset: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        x: seed * 3 + offset + i,
        y: seed + 30 * Math.sin((offset + i) / 7),
        pressure: 0.2 + ((offset + i) % 7) / 10,
      }));
    for (let i = 0; i < 16; i++) {
      const id = "mixed-pen-" + i;
      local.binding.beginGesture();
      for (const [segment, n] of [64, 64, 9].entries()) {
        local.binding.appendStroke(id, samples(i, segment * 64, n), style);
        await compare(`笔 ${i} 分段 ${segment}`);
      }
      if (i % 4 === 0) {
        local.binding.cancelStroke(id);
        expect(local.board.children.some(node => node.id === id)).toBe(false);
      }
      local.binding.endGesture(i % 4 !== 0);
      await compare(`笔 ${i} 收尾`);
      if (i % 4 === 1) {
        local.board.undo();
        expect(local.board.children.some(node => node.id === id)).toBe(false);
        await compare("撤销整笔");
        local.board.redo();
        expect(local.board.children.find(node => node.id === id)?.points).toHaveLength(137);
        await compare("重做整笔");
      }
    }
    const bound = "mixed-pen-15";
    local.insert({
      ...nodes[2],
      id: "mixed-arrow",
      source: { marker: "none", bindId: bound, connectId: "right" },
      target: { marker: "arrow", bindId: shape.id, connectId: "left" },
    });
    await compare("连线绑定");
    const endpoint = structuredClone(
      local.board.children.find(node => node.id === "mixed-arrow")?.points[0]
    );
    local.binding.appendStroke(bound, samples(99, 0, 64), style);
    await compare("更新已绑定的笔迹及箭头端点");
    expect(local.board.children.find(node => node.id === "mixed-arrow")?.points[0]).not.toEqual(
      endpoint
    );

    local.binding.switchPage(otherPage);
    peer.binding.switchPage(otherPage);
    local.binding.appendStroke("other-page-pen", samples(10, 0, 64), style);
    await compare("第二页写入");
    expect(local.board.children.map(n => n.id)).toEqual(["other-page-pen"]);
    local.binding.switchPage(basePage);
    peer.binding.switchPage(basePage);
    await compare("切回首页");

    const vector = Y.encodeStateVector(local.doc);
    local.binding.appendStroke("offline-local", samples(30, 0, 64), style);
    peer.binding.appendStroke("offline-peer", samples(40, 0, 64), style);
    const left = Y.encodeStateAsUpdate(local.doc, vector),
      right = Y.encodeStateAsUpdate(peer.doc, vector);
    for (let delivery = 0; delivery < 2; delivery++) {
      expect((await local.model.receive(right)).status).toBe("applied");
      expect((await peer.model.receive(left)).status).toBe("applied");
      expect(local.model.read()).toEqual(peer.model.read());
      expect(local.board.children).toEqual(peer.board.children);
      for (const id of ["offline-local", "offline-peer"])
        expect(local.board.children.filter(node => node.id === id)).toHaveLength(1);
      checks++;
    }
    local.insert({
      ...nodes[5],
      id: "orphan-parent",
      children: [{ ...nodes[1], id: "orphan-child" }],
    });
    local.binding.submit([{ type: "remove_nodes", ids: ["orphan-parent"] }]);
    const recovered = local.model.read().pages[0].recovery;
    expect(recovered.map(node => node.id)).toContain("orphan-child");
    local.binding.appendStroke("recovery-neighbor", samples(50, 0, 64), style);
    await compare("恢复区旁新增笔迹");
    expect(local.binding.readSnapshot().pages[0].recovery).toEqual(recovered);
    const restored = await setup(Y.encodeStateAsUpdate(local.doc));
    expect(restored.board.children).toEqual(local.board.children);
    console.info("MIXED_PARITY", {
      checks,
      reopened: true,
      localProjections: localProjection.mock.results.filter(result => result.value === true).length,
    });
  },
  90000
);

it.runIf(process.env.WHITEBOARD_INK_MIXED === "1")(
  "两页用满元素额度时追加笔迹整段拒绝，已有前缀与撤销栈保持一致",
  async () => {
    const { model, board, binding, builtins } = await setup(undefined, {
      coalesceLocalGesture: () => true,
    });
    const pages = model.read().pages;
    const frame = builtins.types.frame.contractId;
    let count = 0;
    while (count < WHITEBOARD_LIMITS.elements - 2) {
      const batch = Math.min(
        WHITEBOARD_LIMITS.commandsPerBatch,
        WHITEBOARD_LIMITS.elements - 2 - count
      );
      model.submit(
        Array.from({ length: batch }, (_, i) => ({
          type: "create" as const,
          contractId: frame,
          parent: { kind: "page" as const, id: pages[(count + i) % 2].id },
          data: { title: "边界" },
          geometry: rect,
        })),
        null,
        builtins.prepared.filter(entry => entry.id === frame)
      );
      count += batch;
    }
    const points = [
        { x: 0, y: 0, pressure: 0.25 },
        { x: 20, y: 10, pressure: 0.75 },
      ],
      style = getDefaultHandwriteStyle();
    binding.appendStroke("last-ink", points, style);
    expect(model.elements.size).toBe(WHITEBOARD_LIMITS.elements);
    const checkpoint = Y.encodeStateAsUpdate(model.doc),
      history = binding.history.undoStack.length;
    expect(() =>
      binding.appendStroke("last-ink", [{ x: 30, y: 20, pressure: 0.5 }], style)
    ).toThrow(/预算/);
    expect(() => binding.appendStroke("overflow-ink", points, style)).toThrow(/预算/);
    expect(
      Buffer.compare(Buffer.from(checkpoint), Buffer.from(Y.encodeStateAsUpdate(model.doc)))
    ).toBe(0);
    expect(binding.history.undoStack).toHaveLength(history);
    expect(board.children.find(node => node.id === "last-ink")?.points).toHaveLength(2);
    expect(board.children.some(node => node.id === "overflow-ink")).toBe(false);
  },
  90000
);

it("分段采样数相同时，替换折点会更新画布上的笔迹", async () => {
  const f = await setup();
  const points = [
    { x: 0, y: 0, pressure: 0.5 },
    { x: 50, y: 40, pressure: 0.5 },
    { x: 100, y: 0, pressure: 0.5 },
  ];
  f.binding.appendStroke(crypto.randomUUID(), points, getDefaultHandwriteStyle());
  expect(f.board.children[0].points[1].y).toBeGreaterThan(f.board.children[0].points[0].y);
  const segment = f.model.read().pages[0].children[0].children[0];
  f.model.submit(
    [
      {
        type: "set_data",
        id: segment.id,
        patch: { points: [points[0], { ...points[1], y: -40 }, points[2]] },
      },
    ],
    null
  );
  expect(f.board.children[0].points[1].y).toBeLessThan(f.board.children[0].points[0].y);
});

it.each([false, true])("箭头在连续拖动预览中跟随双端绑定，提交=%s", async commit => {
  const f = await setup();
  const source = { ...nodes[1], ...rect, id: crypto.randomUUID() };
  const target = { ...nodes[1], ...rect, id: crypto.randomUUID(), x: 300, y: 200 };
  const arrow = {
    ...nodes[2],
    source: { marker: "none", bindId: source.id, connectId: "right" },
    target: {
      marker: "arrow",
      bindId: target.id,
      connectId: "custom",
      customOffset: { u: 0, v: 0.25 },
    },
    points: [
      { x: 0, y: 0 },
      { x: 220, y: 100 },
      { x: 0, y: 0 },
    ],
  };
  f.insert(source);
  f.insert(target);
  f.insert(arrow);
  const originalPoints = structuredClone(f.board.children[2].points);
  const before = Y.encodeStateAsUpdate(f.doc);
  const historyLength = f.binding.history.undoStack.length;
  f.binding.beginGesture();
  for (const offset of [30, 80]) {
    f.board.apply(
      [0, 1].map(index => ({
        type: "set_node" as const,
        path: [index],
        properties: { x: f.board.children[index].x, y: f.board.children[index].y },
        newProperties: {
          x: [source, target][index].x + offset,
          y: [source, target][index].y + offset,
        },
      })),
      false
    );
    expect(f.board.children[2].points).toEqual([
      { x: 110 + offset, y: 50 + offset },
      { x: 220, y: 100 },
      { x: 300 + offset, y: 215 + offset },
    ]);
    expect(Y.encodeStateAsUpdate(f.doc)).toEqual(before);
    expect(f.binding.history.undoStack).toHaveLength(historyLength);
  }
  const previewPoints = structuredClone(f.board.children[2].points);
  f.binding.endGesture(commit);
  expect(f.board.children[2].points).toEqual(commit ? previewPoints : originalPoints);
  expect(f.binding.history.undoStack).toHaveLength(historyLength + Number(commit));
  if (commit) {
    f.board.undo();
    expect(f.board.children[0].x).toBe(source.x);
    expect(f.board.children[1].x).toBe(target.x);
    expect(f.board.children[2].points).toEqual(originalPoints);
    f.board.redo();
    expect(f.board.children[2].points).toEqual(previewPoints);
  } else {
    expect(Y.encodeStateAsUpdate(f.doc)).toEqual(before);
  }
});

it("拖动容器内元素时箭头实时跟随，未绑定端点保持原位", async () => {
  const f = await setup();
  const shape = { ...nodes[1], ...rect, id: crypto.randomUUID() };
  const arrow = {
    ...nodes[2],
    target: { marker: "arrow", bindId: shape.id, connectId: "left" },
  };
  f.insert({ ...nodes[5], children: [shape] });
  f.insert(arrow);
  const before = Y.encodeStateAsUpdate(f.doc);
  const originalPoints = structuredClone(f.board.children[1].points);
  f.binding.beginGesture();
  f.board.apply(
    {
      type: "set_node",
      path: [0, 0],
      properties: { x: shape.x, y: shape.y },
      newProperties: { x: 90, y: 120 },
    },
    false
  );
  expect(f.board.children[1].points).toEqual([originalPoints[0], { x: 90, y: 150 }]);
  expect(Y.encodeStateAsUpdate(f.doc)).toEqual(before);
  f.binding.endGesture(false);
  expect(f.board.children[1].points).toEqual(originalPoints);
});

it("复制内部连线与演示重写身份，缺失目标引用仍保留以供撤销恢复", async () => {
  const f = await setup();
  const shape = nodes[1],
    arrow = { ...nodes[2], source: { marker: "none", bindId: shape.id, connectId: "right" } };
  f.insert(shape);
  f.insert(arrow);
  f.board.presentationManager.addSequence("演示", [
    { id: "frame-copy", elements: [shape.id, arrow.id] },
  ]);
  const target = await setup();
  await target.binding.importTransfer(f.binding.exportTransfer());
  const values = target.model.read().pages[0].children,
    copiedShape = values.find(node => node.type === "geometry")!,
    copiedArrow = values.find(node => node.type === "arrow")!;
  expect((copiedArrow.data.source as { bindId: string }).bindId).toBe(copiedShape.id);
  expect(target.model.read().presentations?.[0].frames[0].elements).toEqual([
    copiedShape.id,
    copiedArrow.id,
  ]);
  target.binding.submit([{ type: "remove_nodes", ids: [copiedShape.id] }]);
  expect((target.model.read().pages[0].children[0].data.source as { bindId: string }).bindId).toBe(
    copiedShape.id
  );
  target.board.undo();
  expect(target.model.read().pages[0].children.some(node => node.id === copiedShape.id)).toBe(true);
});
it("缺插件默认阻止完整图片导出，只有明确允许才保留占位导出", async () => {
  const f = await setup();
  const contract = await prepareWhiteboardContract("unknown", { type: "geometry", dataVersion: 5 });
  f.model.submit(
    [
      {
        type: "create",
        contractId: contract.id,
        geometry: rect,
        data: { kept: true },
        parent: { kind: "page", id: f.binding.pageId },
      },
    ],
    null,
    [contract]
  );
  expect(() => assertVisualExport(f.board, f.board.children)).toThrow("插件");
  expect(() => assertVisualExport(f.board, f.board.children, true)).not.toThrow();
  expect(f.binding.exportTransfer().pages[0].elements[0].data).toEqual({ kept: true });
});

it("复制整页包含画风和新身份，页名输入使用同一历史且保留并发字符", async () => {
  const f = await setup();
  f.insert(nodes[1]);
  f.board.apply({
    type: "set_sketch",
    properties: f.board.sketch,
    newProperties: { mode: "sketch" },
  });
  const first = f.binding.pageId,
    duplicate = await f.binding.duplicatePage(first);
  expect(f.model.read().pages.find(page => page.id === duplicate)?.sketch?.mode).toBe("sketch");
  const copied = f.model.read().pages.find(page => page.id === duplicate)!.children[0];
  expect(copied.id).not.toBe(nodes[1].id);
  const peer = await setup(Y.encodeStateAsUpdate(f.doc));
  const field = f.binding.pageTitle(first),
    revision = field.getSnapshot().revision;
  field.edit({ offset: 0, remove: 0, text: "本地", revision });
  peer.binding.submit([
    { type: "edit_page_title", id: first, edit: { offset: 0, remove: 0, text: "远端" } },
  ]);
  await f.model.receive(Y.encodeStateAsUpdate(peer.doc));
  expect(field.getSnapshot().value).toContain("本地");
  expect(field.getSnapshot().value).toContain("远端");
  f.board.undo();
  expect(f.model.read().pages[0].title).toBe("远端第一页");
  field.dispose();
});

it("板内新增编辑器节点时惰性登记公共契约，撤销保留契约与文本根", async () => {
  const paragraph = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const source = await prepareContentContract("test.source", {
    type: "test.source",
    dataVersion: 1,
    kind: "block",
    collaboration: { textFields: ["source"] },
  });
  const entries = new Map([paragraph, source].map(entry => [entry.contract.type, entry]));
  const f = await setup(undefined, {
    preparedContracts: [paragraph, source],
    editorVersions: {
      current: type => entries.get(type),
      resolve: node => {
        const entry = entries.get(String(node.type));
        if (!entry || node.tauContract !== entry.id) return undefined;
        return {
          access: "edit",
          element: { type: entry.contract.type, dataVersion: 1, kind: "block", render: () => null },
        };
      },
    },
  });
  f.insert(nodes[0]);
  expect(f.model.contracts.has(source.id)).toBe(false);
  const doc = f.binding.textDocument(nodes[0].id)!;
  const editor = doc.binding!.install(createEditor()) as NodeTreeEditor;
  editor.connectNodeTree();
  Transforms.insertNodes(
    editor,
    { type: "test.source", source: "abc", children: [{ text: "" }] } as never,
    { at: [1] }
  );
  expect(f.model.contracts.has(source.id)).toBe(true);
  expect(f.model.richText(nodes[0].id).read()[1].source).toBe("abc");
  f.board.undo();
  expect(f.model.contracts.has(source.id)).toBe(true);
  f.board.redo();
  expect(f.model.richText(nodes[0].id).read()[1].source).toBe("abc");
  editor.disposeNodeTree();
});
it("未知宿主版本的同名字段不按当前连线规则改写", async () => {
  const f = await setup();
  const future = await prepareWhiteboardContract("host.whiteboard", {
    type: "arrow",
    dataVersion: 99,
  });
  const [id] = f.model.submit(
    [
      {
        type: "create",
        contractId: future.id,
        geometry: rect,
        data: { source: { bindId: "opaque-business-value" }, groupId: "opaque-group" },
        parent: { kind: "page", id: f.binding.pageId },
      },
    ],
    null,
    [future]
  ).createdIds;
  const pack = exportWhiteboardTransfer(f.model, "another-document", [id]),
    target = await setup();
  await target.binding.importTransfer(pack);
  expect(target.model.read().pages[0].children[0].data).toEqual(
    f.model.read().pages[0].children[0].data
  );
});
it("可编辑包带托管资源字节，导入按目标身份重登记且不携带本机路径", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  const bytes = new Uint8Array([2, 4, 6]);
  const source = await setup(undefined, {
    readResource: async () => ({
      name: "image.png",
      mime: "image/png",
      size: bytes.length,
      read: async (offset, length) => bytes.slice(offset, offset + length),
    }),
  });
  source.insert(base("image", { src: "tau-collab-local:00000000-0000-4000-8000-000000000001" }));
  const blob = await source.binding.exportFile();
  const upload = vi.fn(async (file: { blob: Blob }) => {
    expect(new Uint8Array(await file.blob.arrayBuffer())).toEqual(bytes);
    return "tau-collab-local:00000000-0000-4000-8000-000000000002";
  });
  const target = await setup(undefined, { uploadResource: upload });
  await target.binding.importFile(blob);
  expect(upload).toHaveBeenCalledWith(
    expect.objectContaining({ name: "image.png", mime: "image/png" })
  );
  expect(target.model.read().pages[0].children[0].data.src).toBe(
    "tau-collab-local:00000000-0000-4000-8000-000000000002"
  );
  expect(blob.type).toBe("application/zip");
});
it("资源缺失或包清单被篡改时不生成完整导出，不写入目标", async () => {
  const source = await setup(undefined, {
    readResource: async () => {
      throw new Error("资源缺失");
    },
  });
  source.insert(base("image", { src: "tau-collab-local:00000000-0000-4000-8000-000000000001" }));
  await expect(source.binding.exportFile()).rejects.toThrow("资源缺失");
  const pack = source.binding.exportTransfer(),
    target = await setup(),
    before = Y.encodeStateAsUpdate(target.doc);
  pack.resources = [];
  await expect(target.binding.importTransfer(pack)).rejects.toThrow("清单");
  expect(Y.encodeStateAsUpdate(target.doc)).toEqual(before);
});
it("已有 JSON 包仍可恢复附件；附件保存时切页不会写入另一个页面", async () => {
  const source = await setup();
  const reference = "tau-collab-local:00000000-0000-4000-8000-000000000001";
  source.insert(base("image", { src: reference }));
  const legacy = source.binding.exportTransfer();
  legacy.assets = [{ reference, name: "original.png", mime: "image/png", base64: "AP8B" }];
  const restored = await setup(undefined, {
    uploadResource: async file => {
      expect(new Uint8Array(await file.blob.arrayBuffer())).toEqual(new Uint8Array([0, 255, 1]));
      return "tau-collab-local:00000000-0000-4000-8000-000000000002";
    },
  });
  await restored.binding.importFile(new Blob([JSON.stringify(legacy)]), true);
  expect(
    restored.model
      .read()
      .pages.flatMap(page => page.children)
      .map(node => node.data.src)
  ).toEqual(["tau-collab-local:00000000-0000-4000-8000-000000000002"]);
  const target = await setup(undefined, {
    uploadResource: async () => {
      target.binding.switchPage(target.model.read().pages[1].id);
      return "tau-collab-local:00000000-0000-4000-8000-000000000003";
    },
  });
  const before = Y.encodeStateAsUpdate(target.doc);
  await expect(target.binding.importFile(new Blob([JSON.stringify(legacy)]), true)).rejects.toThrow(
    /目标已变化/
  );
  expect(Y.encodeStateAsUpdate(target.doc)).toEqual(before);
});
it("超过单批命令数的导入分段预检但只记一次历史，整页可撤销恢复", async () => {
  const source = await setup(),
    contract = await prepareWhiteboardContract("example", {
      type: "example.opaque",
      dataVersion: 1,
    });
  for (let batch = 0; batch < 3; batch++)
    source.model.submit(
      Array.from({ length: 100 }, (_, index) => ({
        type: "create" as const,
        contractId: contract.id,
        geometry: { ...rect, x: batch * 100 + index },
        data: {},
        parent: { kind: "page" as const, id: source.binding.pageId },
      })),
      null,
      [contract]
    );
  const target = await setup();
  await target.binding.importTransfer(source.binding.exportTransfer());
  expect(target.model.read().pages[0].children).toHaveLength(300);
  expect(target.binding.history.undoStack).toHaveLength(1);
  target.board.undo();
  expect(target.model.read().pages[0].children).toHaveLength(0);
  target.board.redo();
  expect(target.model.read().pages[0].children).toHaveLength(300);
  await target.model.validate();
});
it("大文本与多属性导入保持冻结单批预算，撤销仍保留初始化载荷", async () => {
  const source = await setup(),
    contract = await prepareWhiteboardContract("opaque", {
      type: "opaque.source",
      dataVersion: 1,
      collaboration: { textFields: ["source"] },
    });
  const [id] = source.model.submit(
    [
      {
        type: "create",
        contractId: contract.id,
        data: {},
        geometry: rect,
        parent: { kind: "page", id: source.binding.pageId },
      },
    ],
    null,
    [contract]
  ).createdIds;
  const value = "x".repeat(16383) + "😀" + "y".repeat(65000);
  source.model.submit(
    [
      { type: "edit_text", id, field: "source", edit: { offset: 0, remove: 0, text: value } },
      { type: "set_data", id, patch: { a: "a".repeat(40000) } },
      { type: "set_data", id, patch: { b: "b".repeat(40000) } },
    ],
    null
  );
  const target = await setup();
  await target.binding.importTransfer(source.binding.exportTransfer([id]));
  const copied = target.model.read().pages[0].children[0];
  expect(copied.data.source).toBe(value);
  target.board.undo();
  expect(target.model.strings.get(copied.fieldBindings.data.source)?.toString()).toBe(value);
  expect((target.model.elements.get(copied.id)!.get("data") as Y.Map<unknown>).get("a")).toBe(
    "a".repeat(40000)
  );
  target.board.redo();
  expect(target.model.read().pages[0].children[0].data).toEqual(
    source.model.read().pages[0].children[0].data
  );
});
it("64 层可见子树的无损包不把结构层级算成业务 JSON 深度", async () => {
  const source = await setup(),
    contract = await prepareWhiteboardContract("opaque", {
      type: "opaque.container",
      dataVersion: 1,
      structure: { container: "free" },
    });
  const ids = Array.from({ length: 64 }, () => crypto.randomUUID());
  source.model.submit(
    ids.map((id, index) => ({
      type: "create" as const,
      id,
      contractId: contract.id,
      data: {},
      geometry: rect,
      parent: index
        ? { kind: "element" as const, id: ids[index - 1] }
        : { kind: "page" as const, id: source.binding.pageId },
    })),
    null,
    [contract]
  );
  const target = await setup();
  await target.binding.importTransfer(source.binding.exportTransfer());
  let current = target.model.read().pages[0].children[0],
    depth = 1;
  while (current.children.length) {
    current = current.children[0];
    depth++;
  }
  expect(depth).toBe(64);
  target.board.undo();
  expect(target.model.read().pages[0].children).toEqual([]);
});
it("合法大资源包的 Base64 校验不耗尽调用栈", async () => {
  const source = await setup();
  const reference = "tau-collab-local:00000000-0000-4000-8000-000000000001";
  source.insert(base("image", { src: reference }));
  const pack = source.binding.exportTransfer();
  pack.assets = [
    { reference, name: "large.png", mime: "image/png", base64: "A".repeat(16 * 1024 * 1024) },
  ];
  const target = await setup();
  await expect(
    prepareWhiteboardTransfer(target.model, pack, {
      targetDocumentId: "target",
      pageId: target.binding.pageId,
      importResource: async () => "tau-collab-local:00000000-0000-4000-8000-000000000002",
    })
  ).resolves.toHaveProperty("commands");
});
it("演示结束不能解除宿主冻结，测量反馈不能覆盖用户几何", async () => {
  let writable = true;
  const f = await setup(undefined, { canWrite: () => writable });
  f.insert(nodes[0]);
  f.binding.measureElement(nodes[0].id, { width: 100, height: 180 });
  f.board.apply({ type: "set_node", path: [0], properties: { x: 10 }, newProperties: { x: 50 } });
  expect(f.model.read().pages[0].children[0].geometry.height).toBe(60);
  f.board.apply({
    type: "set_node",
    path: [0],
    properties: { width: 100 },
    newProperties: { width: 200 },
  });
  expect(f.board.children[0].width).toBe(200);
  f.board.presentationManager.isPresentationMode = true;
  f.board.readonly = true;
  writable = false;
  f.board.presentationManager.stopPresentationMode();
  expect(f.board.readonly).toBe(true);
  expect(() =>
    f.binding.submit([{ type: "set_node", id: nodes[0].id, patch: { name: "不能写" } }])
  ).toThrow();
});

it("文档白板通过 Ctrl+Z 和 Ctrl+Shift+Z 撤销和重做", async () => {
  stubHotkeyPlatform("other");
  const f = await setup();
  const node = base("image", { src: "https://example.com/image.png" });
  f.insert(node);
  expect(f.board.undos).toHaveLength(0);
  expect(f.binding.history.undoStack).toHaveLength(1);
  const press = (shiftKey = false) => {
    const event = new KeyboardEvent("keydown", {
      key: "z",
      cancelable: true,
      shiftKey,
      ctrlKey: true,
    });
    f.board.onKeyDown(event);
    return event;
  };
  expect(press().defaultPrevented).toBe(true);
  expect(f.board.children).toHaveLength(0);
  expect(f.model.read().pages[0].children).toHaveLength(0);
  expect(press().defaultPrevented).toBe(false);
  expect(press(true).defaultPrevented).toBe(true);
  expect(f.board.children[0].id).toBe(node.id);
  expect(press(true).defaultPrevented).toBe(false);
  f.board.readonly = true;
  expect(press().defaultPrevented).toBe(false);
  expect(f.board.children).toHaveLength(1);
});

it("文档白板冻结时不消费撤销按键，恢复后仍可撤销", async () => {
  stubHotkeyPlatform("other");
  let writable = true;
  const f = await setup(undefined, { canWrite: () => writable });
  f.insert(base("image", { src: "https://example.com/image.png" }));
  const press = () => {
    const event = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, cancelable: true });
    f.board.onKeyDown(event);
    return event;
  };
  writable = false;
  expect(press().defaultPrevented).toBe(false);
  expect(f.board.children).toHaveLength(1);
  writable = true;
  expect(press().defaultPrevented).toBe(true);
  expect(f.board.children).toHaveLength(0);
});

it("适应选区完成后不把旧选区写回", async () => {
  vi.useFakeTimers();
  vi.spyOn(ViewPortTransforms, "fitAllElements").mockImplementation(() => {});
  const f = await setup();
  f.insert(base("image", { src: "https://example.com/a.png" }));
  f.insert(base("image", { src: "https://example.com/b.png" }));
  const select = (index: number) =>
    f.board.apply(
      {
        type: "set_selection",
        properties: f.board.selection,
        newProperties: { selectArea: null, selectedElements: [f.board.children[index]] },
      },
      false
    );
  select(0);
  await f.board.extensions!.execute("tau.viewport.fit");
  select(1);
  vi.runOnlyPendingTimers();
  expect(f.board.selection.selectedElements).toEqual([f.board.children[1]]);
});

it.each(["delete", "cut", "move"])(
  "文档冻结但 UI 尚未更新时，%s 不消费事件或触发写入",
  async action => {
    let writable = true;
    const f = await setup(undefined, { canWrite: () => writable });
    f.insert(base("image", { src: "https://example.com/a.png" }));
    f.board.apply(
      {
        type: "set_selection",
        properties: f.board.selection,
        newProperties: { selectArea: null, selectedElements: [...f.board.children] },
      },
      false
    );
    const event = new KeyboardEvent("keydown", {
      key: action === "move" ? "ArrowRight" : "Delete",
      cancelable: true,
    });
    const clipboard = { setData: vi.fn() };
    Object.defineProperty(event, "clipboardData", { value: clipboard });
    writable = false;
    expect(() =>
      action === "cut"
        ? f.board.onCut(event as unknown as ClipboardEvent)
        : f.board.onKeyDown(event)
    ).not.toThrow();
    expect(event.defaultPrevented).toBe(false);
    expect(clipboard.setData).not.toHaveBeenCalled();
    expect(f.model.read().pages[0].children).toHaveLength(1);
    expect(f.board.children[0].x).toBe(rect.x);
  }
);

it.each([false, true])("右键菜单在手势结束后保持打开（命中元素：%s）", async hit => {
  const f = await setup();
  f.insert(base("image", { src: "https://example.com/a.png" }));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup.push(() => {
    act(() => root.unmount());
    BOARD_TO_CONTAINER.delete(f.board);
    host.remove();
  });
  BOARD_TO_CONTAINER.set(f.board, host);
  vi.spyOn(host, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  function MenuProbe() {
    const { context } = useContextMenu(f.board);
    return context ? <div role="menu">{context.targetElements.length}</div> : null;
  }
  await act(async () => root.render(<MenuProbe />));
  const pointer = (type: string) =>
    new MouseEvent(type, {
      button: 2,
      clientX: hit ? 30 : 400,
      clientY: hit ? 30 : 300,
    }) as PointerEvent;
  await act(async () => {
    f.board.onPointerDown(pointer("pointerdown"));
    f.board.onPointerUp(pointer("pointerup"));
    f.board.onGlobalPointerUp(pointer("pointerup"));
  });
  expect(host.querySelector('[role="menu"]')?.textContent).toBe(hit ? "1" : "0");
  expect(f.board.interactions.activePointerState).toBeNull();
  await act(async () => {
    f.binding.submit([{ type: "set_node", id: f.board.children[0].id, patch: { name: "更新" } }]);
  });
  expect(host.querySelector('[role="menu"]')).toBeNull();
});

it("文档更新后旧右键菜单失效，重新打开菜单可操作最新元素", async () => {
  const f = await setup();
  f.insert(base("image", { src: "https://example.com/a.png" }));
  const context = () => ({
    board: f.board,
    clientX: 0,
    clientY: 0,
    viewPortPoint: { x: 0, y: 0 },
    selectedElements: [...f.board.children],
    hitElements: [...f.board.children],
    targetElements: [...f.board.children],
    isHitSelected: true,
  });
  const previous = context();
  const oldMenu = f.board.getContextMenu(previous).find(item => item.key === "delete")!;
  f.binding.submit([{ type: "set_node", id: f.board.children[0].id, patch: { name: "新状态" } }]);
  oldMenu.onSelect(previous);
  expect(f.model.read().pages[0].children).toHaveLength(1);
  const current = context();
  const newMenu = f.board.getContextMenu(current).find(item => item.key === "delete")!;
  newMenu.onSelect(current);
  expect(f.model.read().pages[0].children).toHaveLength(0);
});

it("文档投影更新选中元素后发布最新选区，删除后通知选区清空", async () => {
  const f = await setup();
  f.insert(base("image", { src: "https://example.com/a.png" }));
  f.board.apply(
    {
      type: "set_selection",
      properties: f.board.selection,
      newProperties: { selectArea: null, selectedElements: [...f.board.children] },
    },
    false
  );
  const listener = vi.fn();
  f.board.on("selection:change", listener);
  f.binding.submit([{ type: "set_node", id: f.board.children[0].id, patch: { name: "更新后" } }]);
  expect(listener).toHaveBeenLastCalledWith(f.board.selection);
  expect(f.board.selection.selectedElements[0]).toBe(f.board.children[0]);
  f.binding.submit([{ type: "remove_nodes", ids: [f.board.children[0].id] }]);
  expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ selectedElements: [] }));
});

it("持续方向键移动期间冻结会终止计时并回退未提交预览", async () => {
  vi.useFakeTimers();
  let writable = true;
  const f = await setup(undefined, { canWrite: () => writable });
  f.insert(base("image", { src: "https://example.com/a.png" }));
  f.board.apply(
    {
      type: "set_selection",
      properties: f.board.selection,
      newProperties: { selectArea: null, selectedElements: [...f.board.children] },
    },
    false
  );
  f.board.onKeyDown(new KeyboardEvent("keydown", { key: "ArrowRight" }));
  expect(f.board.children[0].x).toBe(rect.x + 5);
  writable = false;
  expect(() => vi.advanceTimersByTime(240)).not.toThrow();
  expect(f.board.children[0].x).toBe(rect.x);
  writable = true;
  vi.advanceTimersByTime(240);
  expect(f.board.children[0].x).toBe(rect.x);
});

it.each(["copy", "cut", "paste"])("%s 让位画布内的纯文本编辑区域", async action => {
  const f = await setup();
  f.insert(base("image", { src: "https://example.com/a.png" }));
  f.board.apply(
    {
      type: "set_selection",
      properties: f.board.selection,
      newProperties: { selectArea: null, selectedElements: [...f.board.children] },
    },
    false
  );
  const input = document.createElement("div");
  input.setAttribute("contenteditable", "plaintext-only");
  Object.defineProperty(input, "isContentEditable", { value: true });
  const event = new Event(action, { cancelable: true });
  const clipboard = { getData: vi.fn(() => "文字"), setData: vi.fn(), items: [] };
  Object.defineProperties(event, { target: { value: input }, clipboardData: { value: clipboard } });
  const handlers = {
    copy: f.board.onCopy.bind(f.board),
    cut: f.board.onCut.bind(f.board),
    paste: f.board.onPaste.bind(f.board),
  };
  handlers[action as keyof typeof handlers](event as ClipboardEvent);
  expect(event.defaultPrevented).toBe(false);
  expect(clipboard.getData).not.toHaveBeenCalled();
  expect(clipboard.setData).not.toHaveBeenCalled();
  expect(f.board.children).toHaveLength(1);
});

it.each(["手动视口", "新动画"])("适应视口的旧动画不会覆盖之后的%s", async mode => {
  vi.useFakeTimers();
  const frame = vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation(callback => window.setTimeout(() => callback(performance.now()), 16));
  try {
    const f = await setup();
    const animation = ViewPortTransforms.animateToViewport(
      f.board,
      f.board.viewPort,
      { ...f.board.viewPort, zoom: 2, minX: 100 },
      160
    );
    vi.advanceTimersByTime(32);
    const next =
      mode === "新动画"
        ? ViewPortTransforms.animateToViewport(
            f.board,
            f.board.viewPort,
            { ...f.board.viewPort, zoom: 3, minX: 500 },
            32
          )
        : f.board.apply(
            {
              type: "set_viewport",
              properties: f.board.viewPort,
              newProperties: { zoom: 3, minX: 500 },
            },
            false
          );
    vi.advanceTimersByTime(200);
    await Promise.all([animation, next]);
    expect(f.board.viewPort.zoom).toBe(3);
    expect(f.board.viewPort.minX).toBe(500);
  } finally {
    frame.mockRestore();
  }
});

// 大批量 DOM 更新与耗时采样只在显式基准中运行。
it.skipIf(process.env.WHITEBOARD_PREVIEW_BENCH !== "1")(
  "内置字段预览生命周期压测",
  async () => {
    const f = await setup();
    const seeds = nodes.filter(node => ["frame", "column", "image"].includes(node.type));
    const cycles = Number(process.env.PREVIEW_BENCH_CYCLES ?? 600);
    const steps = 8;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      }
    );
    cleanup.push(() => vi.unstubAllGlobals());
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    cleanup.push(() => {
      act(() => root.unmount());
      host.remove();
    });
    await act(async () =>
      root.render(
        <DndProvider backend={HTML5Backend}>
          <BoardContext.Provider value={f.board}>
            <svg>
              <CreationPreview board={f.board} zoom={1} />
            </svg>
          </BoardContext.Provider>
        </DndProvider>
      )
    );
    const before = Y.encodeStateAsUpdate(f.doc);
    const durations: number[] = [];
    for (let round = 0; round < cycles; round++) {
      const seed = seeds[Math.floor(round / 2) % seeds.length];
      const field = seed.type === "image" ? "description" : "title";
      const started = performance.now();
      // 同一轮 React 批处理中关闭并重开，避免靠中间卸载掩盖旧绑定。
      await act(async () => {
        f.board.setCreationPreview(null);
        f.board.setCreationPreview({ ...seed, id: "reused-preview", [field]: `开始-${round}` });
      });
      for (let step = 0; step < steps; step++) {
        const expected = `更新-${round}-${step}`;
        await act(async () =>
          f.board.setCreationPreview({
            ...seed,
            id: "reused-preview",
            [field]: expected,
            width: seed.width + step,
          })
        );
        expect(host.querySelector("[data-unknown-element]")).toBeNull();
        expect(host.querySelector<HTMLInputElement>("input")?.value).toBe(expected);
      }
      durations.push(performance.now() - started);
    }
    await act(async () => f.board.setCreationPreview(null));
    expect(Y.encodeStateAsUpdate(f.doc)).toEqual(before);
    expect(f.binding.history.undoStack).toHaveLength(0);
    durations.sort((a, b) => a - b);
    console.log(
      "WHITEBOARD_PREVIEW_MEASURE",
      JSON.stringify({
        scenario: "builtin-fields",
        cycles,
        updates: cycles * steps,
        cycleP50Ms: durations[Math.floor(cycles * 0.5)],
        cycleP95Ms: durations[Math.floor(cycles * 0.95)],
      })
    );
  },
  120000
);

it("空图形只读挂载不写入正文，远端加入标签后能显示且移动不丢字", async () => {
  const f = await setup(undefined, { editorVersions: undefined });
  const paragraph = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  await f.model.installContracts({ [paragraph.id]: paragraph.contract });
  const shape = base("geometry", {
    geometryType: "rectangle",
    paths: ["M 0 0 L 1 0 L 1 1 L 0 1 Z"],
    extraInfo: {},
    text: { align: "center", content: [] },
  });
  f.insert(shape);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
  );
  cleanup.push(() => vi.unstubAllGlobals());
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup.push(() => {
    act(() => root.unmount());
    host.remove();
  });
  function View() {
    const snapshot = useSyncExternalStore(f.board.subscribe, () => f.board.getSnapshot());
    return (
      <DndProvider backend={HTML5Backend}>
        <BoardContext.Provider value={f.board}>
          <svg>{f.board.renderElement(snapshot.children[0])}</svg>
        </BoardContext.Provider>
      </DndProvider>
    );
  }
  const before = Y.encodeStateVector(f.doc);
  await act(async () => root.render(<View />));
  expect(Y.encodeStateVector(f.doc)).toEqual(before);
  const body = f.model.richText(shape.id);
  await act(async () =>
    body.insertNode(
      { type: "paragraph", tauContract: paragraph.id, children: [{ text: "远端标签" }] },
      null,
      0,
      {}
    )
  );
  expect(host.textContent).toContain("远端标签");
  await act(async () =>
    f.board.apply({ type: "set_node", path: [0], properties: {}, newProperties: { x: 300 } })
  );
  expect(host.textContent).toContain("远端标签");
});

const mindNode = (id: string, children: MindNodeElement[] = []): MindNodeElement => ({
  id,
  type: "mind-node",
  ...rect,
  level: 1,
  direction: "right",
  text: markdownLineToText(id),
  actualHeight: rect.height,
  childrenHeight: 0,
  leftChildrenHeight: 0,
  rightChildrenHeight: 0,
  children,
});

it.each([false, true])(
  "并发删除与新增联系线在合并和重开后不残留，撤销恢复原身份（逆序接收：%s）",
  async reverse => {
    // 删除时尚未知晓远端的新线，不能靠本端删除清单或组件挂载完成清理。
    const local = await setup();
    const tree = MindUtil.layout(mindNode("root", [mindNode("a"), mindNode("b"), mindNode("c")]));
    local.insert(tree);
    const remote = await setup(Y.encodeStateAsUpdate(local.doc));
    const get = (id: string) => BoardUtil.getElementById(remote.board, id) as MindNodeElement;
    const arrow = createMindRelation(get("a"), get("b"));
    const kept = createMindRelation(get("b"), get("c"));
    local.binding.splitHistory();
    deleteBoardElements(local.board, [BoardUtil.getElementById(local.board, "a")!]);
    remote.insert(arrow);
    remote.insert(kept);
    const updates = [local, remote].map(client => Y.encodeStateAsUpdate(client.doc));
    if (reverse) updates.reverse();
    for (const client of [local, remote])
      for (const update of updates) await client.model.receive(update);
    expect(local.model.read()).toEqual(remote.model.read());
    for (const client of [local, remote]) {
      expect(BoardUtil.getElementById(client.board, arrow.id)).toBeNull();
      expect(BoardUtil.getElementById(client.board, kept.id)?.source.bindId).toBe("b");
      expect(client.model.readElementIdentity("a")).toBeUndefined();
      expect(client.model.readElementIdentity("a", { includeRemoved: true })?.type).toBe(
        "mind-node"
      );
    }
    const state = Y.encodeStateAsUpdate(local.doc);
    const reopened = await setup(state);
    expect(BoardUtil.getElementById(reopened.board, arrow.id)).toBeNull();
    const pack = exportWhiteboardTransfer(local.model, "source");
    expect(pack.pages.flatMap(page => page.elements).some(node => node.id === arrow.id)).toBe(
      false
    );
    expect(pack.pages.flatMap(page => page.elements).some(node => node.id === kept.id)).toBe(true);
    const imported = await setup();
    await imported.binding.importTransfer(pack);
    expect(imported.board.children.filter(node => node.type === "arrow")).toHaveLength(1);
    expect(Y.encodeStateAsUpdate(local.doc)).toEqual(state);

    const sync = async () => {
      const states = [local, remote].map(client => Y.encodeStateAsUpdate(client.doc));
      for (const client of [local, remote])
        for (const update of states) await client.model.receive(update);
      expect(remote.model.read()).toEqual(local.model.read());
    };
    local.binding.undo();
    await sync();
    for (const client of [local, remote]) {
      const restored = BoardUtil.getElementById(client.board, arrow.id);
      expect(restored?.source.bindId).toBe("a");
      expect(restored?.target.bindId).toBe("b");
    }
    const selected = exportWhiteboardTransfer(local.model, "source", [arrow.id]);
    expect(selected.pages.flatMap(page => page.elements).map(node => node.id)).toEqual([arrow.id]);
    local.binding.redo();
    await sync();
    expect(BoardUtil.getElementById(local.board, arrow.id)).toBeNull();
    local.binding.splitHistory();
    deleteBoardElements(local.board, [BoardUtil.getElementById(local.board, "b")!]);
    await sync();
    expect(BoardUtil.getElementById(local.board, arrow.id)).toBeNull();
    const final = await setup(Y.encodeStateAsUpdate(local.doc));
    expect(BoardUtil.getElementById(final.board, arrow.id)).toBeNull();
    local.binding.undo();
    await sync();
    expect(BoardUtil.getElementById(local.board, arrow.id)).toBeNull();
    local.binding.undo();
    await sync();
    expect(BoardUtil.getElementById(local.board, arrow.id)?.source.bindId).toBe("a");
  }
);

it("失效联系线过滤保留普通箭头和同名第三方元素", async () => {
  const local = await setup();
  local.insert(MindUtil.layout(mindNode("root", [mindNode("a"), mindNode("b")])));
  const shape = base("geometry", { geometryType: "rectangle" });
  local.insert(shape);
  const remote = await setup(Y.encodeStateAsUpdate(local.doc));
  const from = BoardUtil.getElementById(remote.board, "a") as MindNodeElement;
  const to = BoardUtil.getElementById(remote.board, "b") as MindNodeElement;
  deleteBoardElements(local.board, [BoardUtil.getElementById(local.board, "a")!]);
  const ordinary = {
    ...createMindRelation(from, to),
    target: { ...createMindRelation(from, to).target, bindId: shape.id },
  };
  remote.insert(ordinary);
  const foreign = await prepareWhiteboardContract("test.plugin", {
    type: "arrow",
    dataVersion: 1,
  });
  remote.model.submit(
    [
      {
        type: "create",
        id: "foreign-arrow",
        contractId: foreign.id,
        data: { source: { bindId: "a" }, target: { bindId: "b" } },
        geometry: rect,
        parent: { kind: "page", id: remote.model.read().pages[0].id },
      },
    ],
    {},
    [foreign]
  );
  await local.model.receive(Y.encodeStateAsUpdate(remote.doc));
  expect(BoardUtil.getElementById(local.board, ordinary.id)?.target.bindId).toBe(shape.id);
  expect(BoardUtil.getElementById(local.board, "foreign-arrow")?.contractId).toBe(foreign.id);
  const exported = exportWhiteboardTransfer(local.model, "source").pages.flatMap(
    page => page.elements
  );
  expect(exported.some(node => node.id === ordinary.id)).toBe(true);
  expect(exported.some(node => node.id === "foreign-arrow")).toBe(true);
});

it.skipIf(process.env.WHITEBOARD_MIND_STRESS !== "1")(
  "三端联系线并发创建与端点删除反复合并、撤销和重开一致",
  async () => {
    const first = await setup();
    first.insert(MindUtil.layout(mindNode("root", [mindNode("a"), mindNode("b")])));
    const clients = [
      first,
      await setup(Y.encodeStateAsUpdate(first.doc)),
      await setup(Y.encodeStateAsUpdate(first.doc)),
    ];
    const sync = async (reverse: boolean) => {
      const updates = clients.map(client => Y.encodeStateAsUpdate(client.doc));
      if (reverse) updates.reverse();
      for (const client of clients)
        for (const update of updates) await client.model.receive(update);
      for (const client of clients.slice(1))
        expect(client.model.read()).toEqual(first.model.read());
    };
    const rounds = 20;
    for (let round = 0; round < rounds; round++) {
      const [a, b, c] = clients;
      const arrow = createMindRelation(
        BoardUtil.getElementById(b.board, "a") as MindNodeElement,
        BoardUtil.getElementById(b.board, "b") as MindNodeElement
      );
      a.binding.splitHistory();
      c.binding.splitHistory();
      deleteBoardElements(a.board, [BoardUtil.getElementById(a.board, "a")!]);
      b.insert(arrow);
      deleteBoardElements(c.board, [BoardUtil.getElementById(c.board, "b")!]);
      await sync(round % 2 === 0);
      for (const client of clients) {
        expect(BoardUtil.getElementById(client.board, arrow.id)).toBeNull();
        const pack = exportWhiteboardTransfer(client.model, "doc");
        expect(pack.pages.flatMap(page => page.elements).some(node => node.id === arrow.id)).toBe(
          false
        );
      }
      a.binding.undo();
      await sync(false);
      expect(BoardUtil.getElementById(first.board, arrow.id)).toBeNull();
      c.binding.undo();
      await sync(true);
      for (const client of clients) {
        const restored = BoardUtil.getElementById(client.board, arrow.id);
        expect(restored?.source.bindId).toBe("a");
        expect(restored?.target.bindId).toBe("b");
      }
      if (round % 5 === 0) {
        const reopened = await setup(Y.encodeStateAsUpdate(first.doc));
        expect(reopened.model.read()).toEqual(first.model.read());
        expect(BoardUtil.getElementById(reopened.board, arrow.id)?.source.bindId).toBe("a");
      }
      b.binding.splitHistory();
      deleteBoardElements(b.board, [BoardUtil.getElementById(b.board, arrow.id)!]);
      await sync(false);
      for (const client of clients)
        expect(BoardUtil.getElementById(client.board, arrow.id)).toBeNull();
    }
    console.log(
      "MIND_RELATION_CONCURRENCY",
      JSON.stringify({ clients: 3, rounds, bytes: Y.encodeStateAsUpdate(first.doc).length })
    );
  },
  120000
);

it.each([false, true])(
  "复制到节点下保留独立身份、概要、外框和正文，可撤销重开（框内：%s）",
  async inFrame => {
    // transfer 转投影时曾把所有 id 清空，整个粘贴被真实协作模型拒绝。
    const f = await setup();
    const initial = MindUtil.layout(
      mindNode("mind-root", [mindNode("a"), mindNode("b"), mindNode("c")])
    );
    const summary = MindUtil.addSummary(initial, ["a", "b"], markdownLineToText("已有总结"))!;
    const boundary = MindUtil.addBoundary(summary.root, ["a", "b"])!;
    const tree = MindUtil.updateBoundary(boundary.root, boundary.boundaryId, "分组")!;
    f.insert(inFrame ? base("frame", { children: [tree] }) : tree);
    const before = f.model.read();
    const bundle = exportWhiteboardTransfer(f.model, "doc", [tree.id]);
    const target = BoardUtil.getElementById(f.board, "c")!;
    const paste = f.board.capabilityService.getClipboardCapability("mind-node").pasteInto;
    if (!paste) throw new Error("导图缺少粘贴能力");
    f.binding.splitHistory();
    expect(paste(f.board, target, { payloads: [bundle] })).toBe(true);
    const copied = (BoardUtil.getElementById(f.board, "c") as MindNodeElement).children[0];
    const oldIds = new Set<string>(),
      newIds = new Set<string>();
    MindUtil.dfs(tree, { before: node => void oldIds.add(node.id) });
    MindUtil.dfs(copied, {
      before: node => {
        expect(oldIds.has(node.id)).toBe(false);
        expect(newIds.has(node.id)).toBe(false);
        newIds.add(node.id);
      },
    });
    const [a, b] = copied.children;
    const copiedSummary = copied.children.find(node => node.summaryRange)!;
    expect(copiedSummary.summaryRange).toEqual({ startId: a.id, endId: b.id });
    expect(textToMarkdownLine(copiedSummary.text)).toBe("已有总结");
    expect(copied.boundaries).toEqual([
      { id: expect.any(String), startId: a.id, endId: b.id, title: "分组" },
    ]);
    expect(copied.boundaries![0].id).not.toBe(boundary.boundaryId);
    const after = f.model.read();
    f.binding.undo();
    expect(f.model.read()).toEqual(before);
    f.binding.redo();
    expect(f.model.read()).toEqual(after);
    const reopened = await setup(Y.encodeStateAsUpdate(f.doc));
    expect(reopened.model.read()).toEqual(after);
  }
);

const dragScenarios = ["换父", "跨导图", "拖出", "整图合并", "同级排序"] as const;
it.each(
  ["mind", "logic", "org", "tree"].flatMap(layout =>
    dragScenarios.flatMap(scenario => [false, true].map(inFrame => ({ layout, scenario, inFrame })))
  )
)(
  "$layout $scenario 保留节点正文身份并原子清理消失概要的联系线（框内：$inFrame）",
  async ({ layout, scenario, inFrame }) => {
    const f = await setup();
    const tree = MindUtil.layout({
      ...mindNode("root", [mindNode("p", [mindNode("a"), mindNode("b")]), mindNode("q")]),
      layout,
    });
    const summary = MindUtil.addSummary(tree, ["a"], markdownLineToText("总结"))!;
    f.insert(inFrame ? base("frame", { children: [summary.root] }) : summary.root);
    f.insert(MindUtil.layout(mindNode("other", [mindNode("z")])));
    const get = (id: string) => BoardUtil.getElementById(f.board, id) as MindNodeElement;
    const summaryArrow = createMindRelation(get(summary.summaryId), get("z"));
    const keptArrow = createMindRelation(get("a"), get("z"));
    f.insert(summaryArrow);
    f.insert(keptArrow);
    const before = f.model.read(),
      record = f.model.elements.get("a"),
      body = get("a").text;
    const peer = await setup(Y.encodeStateAsUpdate(f.doc));
    const plugin = f.board.getPlugin<MindPlugin>("mind-node");
    if (!plugin) throw new Error("导图缺少手势处理器");
    const dragged = get(scenario === "整图合并" ? "root" : "a");
    const target =
      scenario === "拖出"
        ? null
        : get(scenario === "换父" ? "q" : scenario === "同级排序" ? "p" : "other");
    const preview = target
      ? { ...dragged, x: target.x + target.width + 130, y: target.y + 10000 }
      : { ...dragged, x: 1400, y: 900 };
    plugin.setDragState({
      ...plugin.getSnapshot(),
      draggedNode: dragged,
      sourceRootId: "root",
      previewNode: preview,
      currentTarget: target
        ? {
            node: target,
            insertIndex: target.children.length,
            direction: "right",
            horizontalDistance: 0,
            verticalDistance: 0,
            score: 0,
            connectionStart: { x: 0, y: 0 },
            connectionEnd: { x: 0, y: 0 },
          }
        : null,
    });
    f.binding.splitHistory();
    plugin.commitDrop(f.board);
    const after = f.model.read();
    expect(f.model.elements.get("a")).toBe(record);
    expect(get("a").text).toEqual(body);
    expect(BoardUtil.getElementById(f.board, keptArrow.id)?.source?.bindId).toBe("a");
    const keepsSummary = scenario === "整图合并" || scenario === "同级排序";
    expect(Boolean(BoardUtil.getElementById(f.board, summary.summaryId))).toBe(keepsSummary);
    expect(Boolean(BoardUtil.getElementById(f.board, summaryArrow.id))).toBe(keepsSummary);
    if (scenario === "拖出") expect(f.board.children.some(node => node.id === "a")).toBe(true);
    else if (scenario === "整图合并")
      expect(get("other").children.some(node => node.id === "root")).toBe(true);
    else expect(target && get(target.id).children.some(node => node.id === "a")).toBe(true);
    if (scenario === "同级排序")
      expect(
        get("p")
          .children.filter(node => !node.summaryRange)
          .map(node => node.id)
      ).toEqual(["b", "a"]);
    f.binding.undo();
    expect(f.model.read()).toEqual(before);
    f.binding.redo();
    expect(f.model.read()).toEqual(after);
    await peer.model.receive(Y.encodeStateAsUpdate(f.doc));
    expect(peer.model.read()).toEqual(after);
    const reopened = await setup(Y.encodeStateAsUpdate(f.doc));
    expect(reopened.model.read()).toEqual(after);
  }
);

it("升级使概要消失时联系线一起撤销恢复", async () => {
  const f = await setup();
  const summary = MindUtil.addSummary(
    MindUtil.layout(mindNode("root", [mindNode("p", [mindNode("leaf")]), mindNode("q")])),
    ["leaf"],
    markdownLineToText("总结")
  )!;
  f.insert(summary.root);
  const get = (id: string) => BoardUtil.getElementById(f.board, id) as MindNodeElement;
  const arrow = createMindRelation(get(summary.summaryId), get("q"));
  f.insert(arrow);
  const leaf = get("leaf");
  f.board.apply(
    {
      type: "set_selection",
      properties: f.board.selection,
      newProperties: { selectArea: null, selectedElements: [leaf] },
    },
    false
  );
  const before = f.model.read();
  let handle: ((event: KeyboardEvent) => void) | undefined;
  function Harness() {
    handle = useMindNodeKeyboardNavigation(
      f.board,
      leaf,
      true,
      false,
      () => {},
      null
    ).handleKeyDown;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Harness />));
    const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, cancelable: true });
    Object.defineProperty(event, "which", { value: 9 });
    f.binding.splitHistory();
    handle!(event);
    expect(BoardUtil.getElementById(f.board, summary.summaryId)).toBeNull();
    expect(BoardUtil.getElementById(f.board, arrow.id)).toBeNull();
    f.binding.undo();
    expect(f.model.read()).toEqual(before);
  } finally {
    await act(async () => root.unmount());
  }
});

it.skipIf(process.env.WHITEBOARD_MIND_STRESS !== "1")(
  "导图结构长会话逐操作撤销重做、同步及重开一致",
  async () => {
    const f = await setup();
    f.insert(MindUtil.layout(mindNode("root", [mindNode("a"), mindNode("b"), mindNode("c")])));
    const peer = await setup(Y.encodeStateAsUpdate(f.doc));
    const root = () => f.board.children[0] as MindNodeElement;
    const sync = () => {
      Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(f.doc, Y.encodeStateVector(peer.doc)));
      expect(peer.model.read()).toEqual(f.model.read());
    };
    const commit = (next: MindNodeElement) => {
      const ops = BoardUtil.diffNode(root(), next, [0]);
      BoardUtil.normalizeOperations(ops);
      f.board.apply(ops);
    };
    const verify = (change: () => void) => {
      const before = f.model.read();
      f.binding.splitHistory();
      change();
      const after = f.model.read();
      sync();
      f.binding.undo();
      expect(f.model.read()).toEqual(before);
      sync();
      f.binding.redo();
      expect(f.model.read()).toEqual(after);
      sync();
    };
    const rounds = 80;
    for (let round = 0; round < rounds; round++) {
      verify(() =>
        commit(MindUtil.layout({ ...root(), layout: ["mind", "logic", "org", "tree"][round % 4] }))
      );
      const summary = MindUtil.addSummary(root(), ["a", "b"], markdownLineToText("总结"))!;
      verify(() => commit(summary.root));
      const boundary = MindUtil.addBoundary(root(), ["a", "b"])!;
      verify(() => commit(boundary.root));
      verify(() => commit(MindUtil.updateBoundary(root(), boundary.boundaryId, "分组")!));
      verify(() => {
        f.insert(
          createMindRelation(
            MindUtil.findNodeInTree(root(), summary.summaryId)!,
            MindUtil.findNodeInTree(root(), "c")!
          )
        );
      });
      verify(() => commit(MindUtil.toggleCollapsed(root(), "root")!));
      verify(() => commit(MindUtil.toggleCollapsed(root(), "root")!));
      verify(() => {
        deleteBoardElements(f.board, [MindUtil.findNodeInTree(root(), summary.summaryId)!]);
      });
      expect(f.board.children.some(node => node.type === "arrow")).toBe(false);
      verify(() => commit(MindUtil.removeBoundary(root(), boundary.boundaryId)!));
      if (round % 10 === 0) {
        const reopened = await setup(Y.encodeStateAsUpdate(f.doc));
        expect(reopened.model.read()).toEqual(f.model.read());
      }
    }
    console.log(
      JSON.stringify({
        rounds,
        operations: rounds * 9,
        undoRedo: rounds * 18,
        bytes: Y.encodeStateAsUpdate(f.doc).length,
      })
    );
  },
  120000
);

it("两端同时添加同区间概要后正文都保留，重复概要成为可独立编辑的普通节点", async () => {
  const local = await setup();
  local.insert(MindUtil.layout(mindNode("root", [mindNode("a"), mindNode("b")])));
  const peer = await setup(Y.encodeStateAsUpdate(local.doc));
  const add = (f: Awaited<ReturnType<typeof setup>>, text: string) => {
    const root = f.board.children[0] as MindNodeElement;
    const added = MindUtil.addSummary(root, ["a", "b"], markdownLineToText(text));
    if (!added) throw new Error("缺少概要范围");
    const operations = BoardUtil.diffNode(root, added.root, [0]);
    BoardUtil.normalizeOperations(operations);
    f.binding.splitHistory();
    f.board.apply(operations);
    return added.summaryId;
  };
  const firstId = add(local, "本端总结"),
    secondId = add(peer, "另一端总结");
  await local.model.receive(Y.encodeStateAsUpdate(peer.doc));
  await peer.model.receive(Y.encodeStateAsUpdate(local.doc));
  expect(peer.model.read()).toEqual(local.model.read());
  for (const f of [local, peer]) {
    const root = f.board.children[0] as MindNodeElement;
    const first = MindUtil.findNodeInTree(root, firstId)!,
      second = MindUtil.findNodeInTree(root, secondId)!;
    expect(root.children.filter(child => child.summaryRange)).toHaveLength(1);
    expect(textToMarkdownLine(first.text)).toBe("本端总结");
    expect(textToMarkdownLine(second.text)).toBe("另一端总结");
    expect(
      first.x + first.width <= second.x ||
        second.x + second.width <= first.x ||
        first.y + first.height <= second.y ||
        second.y + second.height <= first.y
    ).toBe(true);
  }
  local.binding.undo();
  expect(BoardUtil.getElementById(local.board, firstId)).toBeNull();
  expect(
    textToMarkdownLine((BoardUtil.getElementById(local.board, secondId) as MindNodeElement).text)
  ).toBe("另一端总结");
});

it.each(["新增", "改标题", "删除与修改"])(
  "两端%s不同外框后可局部撤销、同步和重开",
  async scenario => {
    const f = await setup();
    let tree = MindUtil.layout(mindNode("root", [mindNode("a"), mindNode("b")]));
    const a = MindUtil.addBoundary(tree, ["a"])!;
    const b = MindUtil.addBoundary(a.root, ["b"])!;
    if (scenario !== "新增") tree = b.root;
    f.insert(tree);
    const peer = await setup(Y.encodeStateAsUpdate(f.doc));
    const commit = (client: typeof f, next: MindNodeElement) => {
      const operations = BoardUtil.diffNode(client.board.children[0], next, [0]);
      BoardUtil.normalizeOperations(operations);
      client.binding.splitHistory();
      client.board.apply(operations);
    };
    let localId = a.boundaryId,
      remoteId = b.boundaryId;
    if (scenario === "新增") {
      const local = MindUtil.addBoundary(f.board.children[0] as MindNodeElement, ["a"])!;
      const remote = MindUtil.addBoundary(peer.board.children[0] as MindNodeElement, ["b"])!;
      localId = local.boundaryId;
      remoteId = remote.boundaryId;
      commit(f, local.root);
      commit(peer, remote.root);
    } else {
      commit(
        f,
        scenario === "改标题"
          ? MindUtil.updateBoundary(f.board.children[0] as MindNodeElement, localId, "本端标题")!
          : MindUtil.removeBoundary(f.board.children[0] as MindNodeElement, localId)!
      );
      commit(
        peer,
        MindUtil.updateBoundary(peer.board.children[0] as MindNodeElement, remoteId, "远端标题")!
      );
    }
    const sync = async () => {
      await f.model.receive(Y.encodeStateAsUpdate(peer.doc, Y.encodeStateVector(f.doc)));
      await peer.model.receive(Y.encodeStateAsUpdate(f.doc, Y.encodeStateVector(peer.doc)));
      expect(peer.model.read()).toEqual(f.model.read());
    };
    await sync();
    const boundaries = () => (f.board.children[0] as MindNodeElement).boundaries ?? [];
    expect(boundaries().some(item => item.id === localId)).toBe(scenario !== "删除与修改");
    expect(boundaries().find(item => item.id === remoteId)?.title).toBe(
      scenario === "新增" ? undefined : "远端标题"
    );
    expect(boundaries().some(item => item.id === remoteId)).toBe(true);
    if (scenario === "改标题")
      expect(boundaries().find(item => item.id === localId)?.title).toBe("本端标题");
    const merged = f.model.read();
    f.binding.undo();
    await sync();
    expect(boundaries().some(item => item.id === localId)).toBe(scenario !== "新增");
    expect(boundaries().some(item => item.id === remoteId)).toBe(true);
    if (scenario !== "新增")
      expect(boundaries().find(item => item.id === remoteId)?.title).toBe("远端标题");
    f.binding.redo();
    await sync();
    expect(f.model.read()).toEqual(merged);
    const reopened = await setup(Y.encodeStateAsUpdate(f.doc));
    expect(reopened.model.read()).toEqual(merged);
    const bundle = exportWhiteboardTransfer(f.model, "doc", ["root"]);
    const paste = f.board.capabilityService.getClipboardCapability("mind-node").pasteInto;
    if (!paste) throw new Error("导图缺少粘贴能力");
    const titles = boundaries()
      .map(item => item.title ?? "")
      .sort();
    f.binding.splitHistory();
    expect(paste(f.board, BoardUtil.getElementById(f.board, "a")!, { payloads: [bundle] })).toBe(
      true
    );
    const copied = (BoardUtil.getElementById(f.board, "a") as MindNodeElement).children[0];
    expect(copied.boundaries!.map(item => item.title ?? "").sort()).toEqual(titles);
    const childIds = new Set(copied.children.map(child => child.id));
    for (const item of copied.boundaries!)
      expect(childIds.has(item.startId) && childIds.has(item.endId)).toBe(true);
    f.binding.undo();
    expect(f.model.read()).toEqual(merged);
  }
);

it.each([false, true])(
  "删除含导图的嵌套画框连同内外联系线一次撤销恢复（连线在前：%s）",
  async arrowFirst => {
    const f = await setup();
    const tree = MindUtil.layout(mindNode("inside", [mindNode("a"), mindNode("b")]));
    const outside = MindUtil.layout(mindNode("outside", [mindNode("x"), mindNode("y")]));
    const frame = base("frame", { children: [base("frame", { children: [tree] })] });
    f.insert(frame);
    f.insert(outside);
    const internal = createMindRelation(tree.children[0], tree.children[1]);
    const crossing = createMindRelation(tree.children[0], outside.children[0]);
    const retained = createMindRelation(outside.children[0], outside.children[1]);
    for (const arrow of [internal, crossing, retained])
      f.board.apply({
        type: "insert_node",
        path: [arrowFirst ? 0 : f.board.children.length],
        node: arrow,
      });
    const before = f.model.read();
    f.binding.splitHistory();
    deleteBoardElements(f.board, [BoardUtil.getElementById(f.board, frame.id)!]);
    expect(BoardUtil.getElementById(f.board, "a")).toBeNull();
    expect(BoardUtil.getElementById(f.board, internal.id)).toBeNull();
    expect(BoardUtil.getElementById(f.board, crossing.id)).toBeNull();
    expect(BoardUtil.getElementById(f.board, retained.id)?.source?.bindId).toBe("x");
    const after = f.model.read();
    f.binding.undo();
    expect(f.model.read()).toEqual(before);
    f.binding.redo();
    expect(f.model.read()).toEqual(after);
    const peer = await setup(Y.encodeStateAsUpdate(f.doc));
    expect(peer.model.read()).toEqual(after);
  }
);

it.skipIf(process.env.WHITEBOARD_MIND_STRESS !== "1")(
  "三端独立外框反复并发增删改、局部撤销和重开一致",
  async () => {
    const first = await setup();
    first.insert(MindUtil.layout(mindNode("root", [mindNode("a"), mindNode("b"), mindNode("c")])));
    const clients = [
      first,
      await setup(Y.encodeStateAsUpdate(first.doc)),
      await setup(Y.encodeStateAsUpdate(first.doc)),
    ];
    const root = (client: typeof first) => client.board.children[0] as MindNodeElement;
    const commit = (client: typeof first, next: MindNodeElement) => {
      const operations = BoardUtil.diffNode(root(client), next, [0]);
      BoardUtil.normalizeOperations(operations);
      client.binding.splitHistory();
      client.board.apply(operations);
    };
    const sync = async () => {
      const updates = clients.map(client => Y.encodeStateAsUpdate(client.doc));
      for (const client of clients)
        for (const update of updates) await client.model.receive(update);
      for (const client of clients.slice(1))
        expect(client.model.read()).toEqual(first.model.read());
    };
    for (let round = 0; round < 40; round++) {
      const ids = clients.map((client, i) => {
        const added = MindUtil.addBoundary(root(client), [["a", "b", "c"][i]])!;
        commit(client, MindUtil.updateBoundary(added.root, added.boundaryId, `初始-${i}`)!);
        return added.boundaryId;
      });
      await sync();
      expect(new Set(root(first).boundaries!.map(item => item.id))).toEqual(new Set(ids));
      clients.forEach((client, i) =>
        commit(client, MindUtil.updateBoundary(root(client), ids[i], `改字-${i}`)!)
      );
      await sync();
      for (const [i, id] of ids.entries())
        expect(root(first).boundaries!.find(item => item.id === id)?.title).toBe(`改字-${i}`);
      first.binding.undo();
      await sync();
      expect(root(first).boundaries!.find(item => item.id === ids[0])?.title).toBe("初始-0");
      expect(root(first).boundaries!.find(item => item.id === ids[1])?.title).toBe("改字-1");
      first.binding.redo();
      await sync();
      clients
        .slice(0, 2)
        .forEach(client => commit(client, MindUtil.removeBoundary(root(client), ids[0])!));
      await sync();
      expect(root(first).boundaries!.some(item => item.id === ids[0])).toBe(false);
      first.binding.undo();
      await sync();
      expect(root(first).boundaries!.some(item => item.id === ids[0])).toBe(false);
      clients[1].binding.undo();
      await sync();
      expect(root(first).boundaries!.find(item => item.id === ids[0])?.title).toBe("改字-0");
      clients.forEach((client, i) => {
        const next = MindUtil.removeBoundary(root(client), ids[i])!;
        commit(client, MindUtil.updateBoundary(next, ids[(i + 1) % 3], `删除期间-${i}`)!);
      });
      await sync();
      expect(root(first).boundaries ?? []).toEqual([]);
      first.binding.undo();
      await sync();
      expect(root(first).boundaries).toEqual([
        { id: ids[0], startId: "a", endId: "a", title: "删除期间-2" },
      ]);
      first.binding.redo();
      await sync();
      expect(root(first).boundaries ?? []).toEqual([]);
      if (round % 10 === 0) {
        const reopened = await setup(Y.encodeStateAsUpdate(first.doc));
        expect(reopened.model.read()).toEqual(first.model.read());
      }
    }
    console.log(
      "MIND_BOUNDARY_CONCURRENCY",
      JSON.stringify({
        clients: 3,
        rounds: 40,
        edits: 440,
        undoRedo: 240,
        bytes: Y.encodeStateAsUpdate(first.doc).length,
      })
    );
  },
  120000
);
