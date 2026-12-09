import { afterEach, expect, it, vi } from "vitest";
import Board from "../Board";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import Whiteboard from "../Whiteboard";
import { useBoard } from "../hooks/useBoard";
import { defineWhiteboardExtension } from "../extensions/api";
import {
  createServiceRegistry,
  createEmbeddedRichTextService,
  IWhiteboardRichText,
} from "../extensions";
import { createRemovalFixture } from "../collaboration/__tests__/removal-fixture";
import { FrameUtil } from "../utils/FrameUtil";
import { ColumnUtil } from "../utils/ColumnUtil";
import { DocumentPlugin } from "../plugins/DocumentPlugin";
import { MindUtil } from "../utils/MindUtil";
import { buildMindRootElement } from "../extensions/creators/mind";
import { useMindNodeKeyboardNavigation } from "../components/MindNode/hooks/useMindNodeKeyboardNavigation";
import useEventHandlers from "../hooks/useEventHandlers";

import { createDocumentExtension, createStandardWhiteboardExtensions } from "../extensions";
import { BOARD_TO_CONTAINER } from "../constants/map";
import { GEOMETRY_TOOL_ID, HAND_TOOL_ID } from "../constants/tools";
import type { BoardElement, MindNodeElement } from "../types";

const boards: Board[] = [];
const disposers: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose();
  boards.splice(0).forEach(board => board.destroy());
  vi.unstubAllGlobals();
});

const card = (id: string, x: number, y: number, extra: Partial<BoardElement> = {}) =>
  ({ id, type: "document", x, y, width: 80, height: 50, title: id, ...extra }) as BoardElement;

function extensionsOf(board: Board) {
  if (!board.extensions) throw new Error("白板扩展未安装");
  return board.extensions;
}
function containerOf(board: Board) {
  const container = BOARD_TO_CONTAINER.get(board);
  if (!container) throw new Error("画布容器未挂载");
  return container;
}
function setup(children: BoardElement[]) {
  const board = new Board(
    children,
    { minX: 0, minY: 0, width: 1000, height: 700, zoom: 1 },
    { selectedElements: [], selectArea: null }
  );
  boards.push(board);
  board.installExtensions([
    ...createStandardWhiteboardExtensions(),
    createDocumentExtension({ Body: () => null }),
  ]);
  // 容器与视口 1:1，屏幕坐标即画布坐标
  const host = document.createElement("div");
  host.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1000,
      bottom: 700,
      width: 1000,
      height: 700,
    }) as DOMRect;
  Object.defineProperty(host, "clientWidth", { value: 1000 });
  Object.defineProperty(host, "clientHeight", { value: 700 });
  BOARD_TO_CONTAINER.set(board, host);
  const pointer = (x: number, y: number, init: PointerEventInit = {}) =>
    new MouseEvent("pointermove", { clientX: x, clientY: y, button: 0, ...init }) as PointerEvent;
  /** 走交互内核的完整一次按下—移动—松手 */
  const press = (
    from: [number, number],
    to?: [number, number],
    init: PointerEventInit = {},
    moveInit = init
  ) => {
    board.interactions.tryStartPointerGesture(pointer(...from, init));
    if (to) {
      board.interactions.routePointerMove(pointer(...to, moveInit));
      board.interactions.routePointerMove(pointer(...to, moveInit));
    }
    const end = pointer(...(to ?? from), to ? moveInit : init);
    board.interactions.routePointerUp(end);
    board.interactions.routeGlobalPointerUp(end);
  };
  const selectedIds = () => board.selection.selectedElements.map(element => element.id).sort();
  const byId = (id: string) => board.children.find(element => element.id === id);
  return { board, press, selectedIds, byId };
}

const key = (type: "keydown" | "keyup", value: string) =>
  new KeyboardEvent(type, { key: value, cancelable: true });

// 回归：结束节点编辑后焦点曾落到 body，后续结构快捷键必须重新选中才生效。
it.each(
  [false, true].flatMap(documentMode =>
    ["Enter", "Escape"].flatMap(finishKey =>
      ["Tab", "Enter"].map(nextKey => [documentMode, finishKey, nextKey] as const)
    )
  )
)(
  "节点结束编辑后可直接继续创建节点：文档=%s，结束=%s，继续=%s",
  async (documentMode, finishKey, nextKey) => {
    const tree = MindUtil.layout({
      ...buildMindRootElement(100, 100, 13),
      id: "root",
      defaultFocus: false,
      children: [{ ...buildMindRootElement(0, 0, 13), id: "child", level: 2, defaultFocus: false }],
    });
    const fixture = documentMode ? await createRemovalFixture() : null;
    const board = fixture?.board ?? setup([tree]).board;
    if (fixture) {
      disposers.push(fixture.dispose);
      fixture.insert(tree);
    }
    const element = board.children[0].children?.[0] as MindNodeElement;
    board.isEditingElements = [element.id];
    function EditorHarness() {
      const [isEditing, setIsEditing] = useState(true);
      const { handleEditingKeyDown } = useMindNodeKeyboardNavigation(
        board,
        element,
        false,
        isEditing,
        setIsEditing,
        null
      );
      const { handleKeyDown } = useEventHandlers(board);
      return (
        <div
          tabIndex={0}
          data-whiteboard-root
          ref={node => {
            if (node) BOARD_TO_CONTAINER.set(board, node);
          }}
          onKeyDown={event => handleKeyDown(event.nativeEvent)}
        >
          <input defaultValue="d" readOnly={!isEditing} onKeyDown={handleEditingKeyDown} />
        </div>
      );
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<EditorHarness />));
      const input = host.querySelector("input");
      if (!input) throw new Error("节点编辑器未挂载");
      await act(async () => input.focus());
      const press = async (value: string) => {
        const keyCode = value === "Tab" ? 9 : value === "Escape" ? 27 : 13;
        await act(async () =>
          document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: value,
              keyCode,
              which: keyCode,
              bubbles: true,
              cancelable: true,
            })
          )
        );
      };
      await press(finishKey);
      expect(document.activeElement).toBe(containerOf(board));
      expect(board.isEditingElements).toEqual([]);
      expect(board.selection.selectedElements.map(node => node.id)).toEqual([element.id]);
      await press(nextKey);
      const current = board.children[0] as MindNodeElement;
      const siblings = current.children.filter(node => node.id !== element.id);
      const child = current.children.find(node => node.id === element.id);
      if (nextKey === "Tab") {
        expect(child?.children).toHaveLength(1);
        expect(siblings).toEqual([]);
      } else {
        expect(siblings).toHaveLength(1);
        expect(child?.children).toEqual([]);
      }
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  }
);

it("在锁定元素上拖动是框选：锁定元素不动，只选中框里未锁定的元素；不移动就松手则选中它", () => {
  // 锁定的底板铺在下面，上面放一张卡片
  const { press, selectedIds, byId } = setup([
    { ...card("base", 0, 0), width: 600, height: 400, locked: true },
    card("inner", 300, 200),
  ]);
  press([20, 20], [500, 320]);
  expect(byId("base")).toMatchObject({ x: 0, y: 0 });
  expect(selectedIds()).toEqual(["inner"]);

  press([20, 20]);
  expect(selectedIds()).toEqual(["base"]);
});

it("双击组内元素进入组只选中它，组内点选不再扩成整组；Esc 退出并选回整组", () => {
  const { board, press, selectedIds } = setup([
    card("a", 100, 100, { groupId: "g" }),
    card("b", 300, 100, { groupId: "g" }),
    card("c", 600, 100),
  ]);
  press([120, 120]);
  expect(selectedIds()).toEqual(["a", "b"]);

  expect(board.enterGroupAt(new MouseEvent("dblclick", { clientX: 120, clientY: 120 }))).toBe(true);
  expect(selectedIds()).toEqual(["a"]);
  press([320, 120]);
  expect(selectedIds()).toEqual(["b"]);

  board.onKeyDown(key("keydown", "Escape"));
  expect(board.enteredGroupId).toBeNull();
  expect(selectedIds()).toEqual(["a", "b"]);

  // 点到组外也会退出组
  board.enterGroupAt(new MouseEvent("dblclick", { clientX: 120, clientY: 120 }));
  press([620, 120]);
  expect(board.enteredGroupId).toBeNull();
  press([120, 120]);
  expect(selectedIds()).toEqual(["a", "b"]);
});

it("按住 Alt 拖动：原元素回到原位，在落点放一份副本", async () => {
  const { board, press, byId } = setup([card("a", 100, 100)]);
  press([120, 120], [320, 220], { altKey: true });
  expect(byId("a")).toMatchObject({ x: 100, y: 100 });
  await vi.waitFor(() => expect(board.children).toHaveLength(2));
  const copy = board.children.find(element => element.id !== "a");
  expect(copy).toMatchObject({ type: "document", x: 300, y: 200 });
});

it("按住空格临时切到抓手，松开回到原来的工具与参数", () => {
  const { board } = setup([]);
  board.setActiveTool(GEOMETRY_TOOL_ID, { geometryType: "circle" });
  board.onKeyDown(key("keydown", " "));
  expect(board.activeTool).toBe(HAND_TOOL_ID);
  board.onKeyUp(key("keyup", " "));
  expect(board.activeTool).toBe(GEOMETRY_TOOL_ID);
  expect(board.activeToolOptions).toEqual({ geometryType: "circle" });
});

// 回归：组内直接拖另一个成员和修饰键点选曾绕过 enteredGroupId。
it("进入组后直接拖动另一成员只移动它，修饰键逐个切换成员", () => {
  const { board, press, selectedIds, byId } = setup([
    card("a", 100, 100, { groupId: "g" }),
    card("b", 300, 100, { groupId: "g" }),
  ]);
  board.enterGroupAt(new MouseEvent("dblclick", { clientX: 120, clientY: 120 }));
  press([320, 120], [400, 200], {}, { ctrlKey: true });
  expect(byId("a")).toMatchObject({ x: 100, y: 100 });
  expect(byId("b")).toMatchObject({ x: 380, y: 180 });
  press([120, 120]);
  press([400, 200], undefined, { ctrlKey: true });
  press([120, 120], undefined, { ctrlKey: true });
  expect(selectedIds()).toEqual(["b"]);
  extensionsOf(board).api.select([]);
  press([120, 120]);
  expect(selectedIds()).toEqual(["a", "b"]);
});

it("已选中的锁定组仍可作为框选起点，组扩展不会重新加入锁定成员", () => {
  const { board, press, selectedIds } = setup([
    card("a", 100, 100, { groupId: "g", locked: true }),
    card("b", 300, 100, { groupId: "g", locked: true }),
    card("c", 600, 200),
  ]);
  extensionsOf(board).api.select(["a", "b"]);
  press([120, 120], [800, 400]);
  expect(selectedIds()).toEqual(["c"]);
  board.apply({
    type: "set_node",
    path: [1],
    properties: { locked: true },
    newProperties: { locked: undefined },
  });
  extensionsOf(board).api.select([]);
  press([290, 90], [400, 170]);
  expect(selectedIds()).toEqual(["b"]);
});

it.each([
  [false, "frame"],
  [true, "frame"],
  [false, "column"],
  [true, "column"],
] as const)("Alt 副本按落点进入容器且整次一步撤销，文档=%s，容器=%s", async (document, type) => {
  const fixture = document ? await createRemovalFixture() : null;
  const { board: valueBoard } = setup([]);
  const board = fixture?.board ?? valueBoard;
  if (fixture) {
    disposers.push(fixture.dispose);
    board.addPlugin(new DocumentPlugin());
  }
  BOARD_TO_CONTAINER.set(board, containerOf(valueBoard));
  const frame = {
    ...(type === "frame"
      ? FrameUtil.createFrame(300, 100, 500, 500)
      : ColumnUtil.createColumn(300, 100, 500)),
    id: "frame",
  };
  board.apply([
    { type: "insert_node", path: [0], node: frame },
    { type: "insert_node", path: [1], node: card("source", 100, 100) },
  ]);
  const event = (x: number, y: number, down = false) =>
    new MouseEvent("pointermove", {
      clientX: x,
      clientY: y,
      button: 0,
      altKey: true,
      ctrlKey: !down,
    }) as PointerEvent;
  if (!document) board.undos = [];
  board.interactions.tryStartPointerGesture(event(120, 120, true));
  board.interactions.routePointerMove(event(420, 180));
  const end = event(420, 180);
  board.interactions.routePointerUp(end);
  board.interactions.routeGlobalPointerUp(end);
  await vi.waitFor(() => expect(board.children[0].children).toHaveLength(1));
  expect(board.children[1]).toMatchObject({ id: "source", x: 100, y: 100 });
  if (type === "frame") expect(board.children[0].children?.[0]).toMatchObject({ x: 400, y: 160 });
  else expect(board.children[0].children?.[0]).toMatchObject({ x: 308, resizable: false });
  board.undo();
  expect(board.children[0].children).toHaveLength(0);
  expect(board.children.map(node => node.id)).toEqual(["frame", "source"]);
});

it("锁定导图拒绝粘贴和结构菜单，子节点解锁会解锁中心主题", async () => {
  const root = MindUtil.layout({
    ...buildMindRootElement(100, 100, 13),
    id: "root",
    locked: true,
    defaultFocus: false,
    children: [{ ...buildMindRootElement(0, 0, 13), id: "child", level: 2, defaultFocus: false }],
  });
  const { board } = setup([root]);
  const paste = board.capabilityService.getClipboardCapability("mind-node").pasteInto;
  if (!paste) throw new Error("导图未提供粘贴能力");
  paste(board, root.children[0], { payloads: [], text: "new child" });
  expect(board.children[0].children?.map(node => node.id)).toEqual(["child"]);
  const menu = board.getContextMenu({
    targetElements: [root],
    selectedElements: [root],
    hitElements: [root],
    isHitSelected: true,
    viewPortPoint: { x: 100, y: 100 },
    clientX: 100,
    clientY: 100,
  });
  expect(menu.some(item => item.key === "add-mind-node")).toBe(false);
  extensionsOf(board).api.select(["child"]);
  await extensionsOf(board).execute("tau.selection.toggle-lock");
  expect(board.children[0].locked).not.toBe(true);
});

// 回归：锁定导图不进入 MindPlugin/DraggingState，左键 pointerdown 若不 preventDefault，
// 原生 mousedown 会把焦点转到 SVG portal 宿主 <g data-element-host> 并触发浏览器聚焦框。
it("点击锁定导图时阻止 pointerdown 默认聚焦行为且保留点选，可编辑节点不拦截", () => {
  const root = MindUtil.layout({
    ...buildMindRootElement(100, 100, 13),
    id: "root",
    width: 120,
    height: 60,
    locked: true,
    defaultFocus: false,
  });
  const { board } = setup([root]);
  const readonlySlate = document.createElement("div");
  readonlySlate.setAttribute("data-slate-editor", "true");
  readonlySlate.setAttribute("contenteditable", "false");
  const down = new MouseEvent("pointerdown", {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: 120,
    clientY: 120,
  }) as PointerEvent;
  Object.defineProperty(down, "target", { value: readonlySlate });
  board.onPointerDown(down);
  expect(down.defaultPrevented).toBe(true);
  const up = new MouseEvent("pointerup", {
    bubbles: true,
    button: 0,
    clientX: 120,
    clientY: 120,
  }) as PointerEvent;
  board.onPointerUp(up);
  board.onGlobalPointerUp(up);
  expect(board.selection.selectedElements.map(el => el.id)).toEqual(["root"]);

  const editable = document.createElement("div");
  editable.setAttribute("contenteditable", "true");
  const editableDown = new MouseEvent("pointerdown", {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: 400,
    clientY: 400,
  }) as PointerEvent;
  Object.defineProperty(editableDown, "target", { value: editable });
  board.onPointerDown(editableDown);
  expect(editableDown.defaultPrevented).toBe(false);
});

it.each([false, true])(
  "Alt 拖动导图保留原图，落点产生独立副本且可一次撤销，文档=%s",
  async document => {
    const root = {
      ...buildMindRootElement(100, 100, 13),
      id: "root",
      width: 100,
      defaultFocus: false,
    };
    const fixture = document ? await createRemovalFixture() : null;
    const { board: local } = setup([root]);
    const board = fixture?.board ?? local;
    if (fixture) {
      disposers.push(fixture.dispose);
      fixture.insert(root);
      BOARD_TO_CONTAINER.set(board, containerOf(local));
    }
    const event = (x: number, y: number) =>
      new MouseEvent("pointermove", {
        clientX: x,
        clientY: y,
        button: 0,
        altKey: true,
      }) as PointerEvent;
    board.onPointerDown(event(120, 120));
    board.onGlobalPointerMove(event(420, 320));
    board.onPointerUp(event(420, 320));
    board.onGlobalPointerUp(event(420, 320));
    expect(board.children.find(node => node.id === "root")).toMatchObject({ x: 100, y: 100 });
    expect(board.children.find(node => node.id !== "root")).toMatchObject({
      type: "mind-node",
      x: 400,
      y: 300,
    });
    board.undo();
    expect(board.children.map(node => node.id)).toEqual(["root"]);
  }
);

async function renderBoard(children: BoardElement[]) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
  );
  let board: Board | undefined;
  function Capture() {
    board = useBoard();
    return null;
  }
  const capture = defineWhiteboardExtension({
    id: "test.capture",
    create: () => ({
      layers: [{ id: "test.capture.layer", position: "canvas", component: Capture }],
    }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  disposers.push(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  await act(async () =>
    root.render(
      <Whiteboard
        extensions={[
          ...createStandardWhiteboardExtensions(),
          createDocumentExtension({ Body: () => null }),
          capture,
        ]}
        services={createServiceRegistry(register =>
          register(IWhiteboardRichText, createEmbeddedRichTextService())
        )}
        initData={children}
        initViewPort={{ minX: 0, minY: 0, width: 1000, height: 700, zoom: 1 }}
        showToolbar={false}
        showAttributeSetter={false}
        showStatusBar={false}
      />
    )
  );
  if (!board) throw new Error("画布未挂载");
  const current: Board = board;
  const container = containerOf(current);
  container.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1000,
      bottom: 700,
      width: 1000,
      height: 700,
    }) as DOMRect;
  Object.defineProperty(container, "clientWidth", { value: 1000 });
  Object.defineProperty(container, "clientHeight", { value: 700 });
  return { board: current, host, container };
}

// 回归：容器只移动位置不会触发 ResizeObserver，旧坐标曾让节点拖动变成偏移的框选。
it("画布只移动位置后仍能点选导图节点，并从下一处位置开始拖动", async () => {
  const node = {
    ...buildMindRootElement(100, 100, 13),
    id: "mind",
    width: 100,
    defaultFocus: false,
  };
  const { board, container } = await renderBoard([node]);
  let origin = { x: 238, y: 50 };
  container.getBoundingClientRect = () => new DOMRect(origin.x, origin.y, 1000, 700);
  board.invalidateContainerRect();
  const pointer = (type: string, clientX: number, clientY: number) =>
    act(async () => {
      container.dispatchEvent(
        new MouseEvent(type, {
          clientX,
          clientY,
          button: 0,
          bubbles: true,
          cancelable: true,
        })
      );
    });

  await pointer("pointermove", 358, 170);
  origin = { x: 0, y: 0 };
  await pointer("pointerdown", 120, 120);
  await pointer("pointerup", 120, 120);
  expect(board.selection.selectedElements.map(element => element.id)).toEqual(["mind"]);

  origin = { x: 120, y: 80 };
  await pointer("pointerdown", 240, 200);
  await pointer("pointermove", 300, 240);
  expect(board.selection.selectArea ?? null).toBeNull();
  await pointer("pointerup", 300, 240);
  expect(board.children[0]).toMatchObject({ id: "mind", x: 160, y: 140 });
});

it("选中时解锁会重新启用缩放手柄", async () => {
  const { board, host, container } = await renderBoard([
    { ...FrameUtil.createFrame(100, 100, 300, 300), id: "frame", locked: true },
  ]);
  await act(async () => extensionsOf(board).api.select(["frame"]));
  await act(async () => extensionsOf(board).execute("tau.selection.toggle-lock"));
  const handle = host.querySelector('g[style*="resize"]');
  if (!handle) throw new Error("解锁后未出现手柄");
  await act(async () =>
    handle.dispatchEvent(
      new MouseEvent("pointerdown", {
        button: 0,
        clientX: 100,
        clientY: 100,
        bubbles: true,
        cancelable: true,
      })
    )
  );
  await act(async () =>
    container.dispatchEvent(
      new MouseEvent("pointermove", {
        button: 0,
        clientX: 50,
        clientY: 50,
        bubbles: true,
        cancelable: true,
      })
    )
  );
  await act(async () =>
    container.dispatchEvent(
      new MouseEvent("pointerup", {
        button: 0,
        clientX: 50,
        clientY: 50,
        bubbles: true,
        cancelable: true,
      })
    )
  );
  expect(board.children[0]).toMatchObject({ x: 50, y: 50, width: 350, height: 350 });
});

// 回归：旋转手柄只读可变 Board 字段，工具或只读状态变化后没有更新交互状态。
it("切换工具或只读状态会停用旋转手柄，恢复后同一手柄仍能发起旋转", async () => {
  const { board, host } = await renderBoard([card("turn", 100, 100)]);
  await act(async () => extensionsOf(board).api.select(["turn"]));
  const handle = host.querySelector("[data-rotate-handle]");
  if (!handle) throw new Error("旋转手柄未挂载");
  expect(handle.getAttribute("aria-hidden")).toBe("false");
  await act(async () => board.setActiveTool(HAND_TOOL_ID));
  expect(handle.getAttribute("aria-hidden")).toBe("true");
  await act(async () => board.setActiveTool("tau.select"));
  await act(async () => {
    board.readonly = true;
  });
  expect(handle.getAttribute("aria-hidden")).toBe("true");
  await act(async () => {
    board.readonly = false;
  });
  expect(handle.getAttribute("aria-hidden")).toBe("false");
  await act(async () =>
    handle.dispatchEvent(
      new MouseEvent("pointerdown", {
        button: 0,
        clientX: 140,
        clientY: 74,
        bubbles: true,
        cancelable: true,
      })
    )
  );
  const end = new MouseEvent("pointerup", {
    clientX: 191,
    clientY: 125,
    button: 0,
  }) as PointerEvent;
  await act(async () => {
    board.interactions.routeGlobalPointerMove(end);
    board.interactions.routeGlobalPointerUp(end);
  });
  expect(board.children[0].rotation).toBeCloseTo(90);
});

it("画框标题双击不会进入背后的组，锁定标题不进入编辑", async () => {
  const { board, host } = await renderBoard([
    card("a", 500, 60, { groupId: "g" }),
    card("b", 700, 60, { groupId: "g" }),
    { ...FrameUtil.createFrame(500, 100, 300, 300), id: "frame", locked: true },
  ]);
  const title = host.querySelector("#frame-title-frame");
  if (!title) throw new Error("标题未挂载");
  await act(async () =>
    title.dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: 520, clientY: 80 })
    )
  );
  expect(board.selection.selectedElements).toEqual([]);
  expect(title.getAttribute("contenteditable")).toBe("false");
});

it("新增导图的空格优先编辑，临时抓手在画布外松开也恢复", async () => {
  const { board, container } = await renderBoard([]);
  const node = {
    ...buildMindRootElement(100, 100, 13),
    id: "mind",
    width: 100,
    defaultFocus: false,
  };
  await act(async () => {
    board.apply({ type: "insert_node", path: [0], node });
    extensionsOf(board).api.select([node.id]);
  });
  container.focus();
  await act(async () =>
    container.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: " ",
        code: "Space",
        keyCode: 32,
        bubbles: true,
        cancelable: true,
      })
    )
  );
  expect(board.activeTool).not.toBe(HAND_TOOL_ID);
  expect(board.selection.selectedElements).toEqual([]);
  await act(async () => board.apply({ type: "remove_node", path: [0], node: board.children[0] }));
  container.focus();
  await act(async () =>
    container.dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })
    )
  );
  expect(board.activeTool).toBe(HAND_TOOL_ID);
  const outside = document.createElement("input");
  document.body.append(outside);
  disposers.push(() => outside.remove());
  outside.focus();
  await act(async () =>
    outside.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }))
  );
  expect(board.activeTool).toBe("tau.select");
});

it.each([false, true])("多选 Alt 副本分别落入各自命中的画框，文档=%s", async document => {
  const fixture = document ? await createRemovalFixture() : null;
  const { board: local } = setup([]);
  const board = fixture?.board ?? local;
  if (fixture) disposers.push(fixture.dispose);
  BOARD_TO_CONTAINER.set(board, containerOf(local));
  const nodes = [
    { ...FrameUtil.createFrame(400, 300, 150, 150), id: "left" },
    { ...FrameUtil.createFrame(650, 300, 150, 150), id: "right" },
    card("a", 100, 100),
    card("b", 350, 100),
  ];
  nodes.forEach(node => board.apply({ type: "insert_node", path: [board.children.length], node }));
  extensionsOf(board).api.select(["a", "b"]);
  const event = (x: number, y: number, down = false) =>
    new MouseEvent("pointermove", {
      clientX: x,
      clientY: y,
      button: 0,
      altKey: true,
      ctrlKey: !down,
    }) as PointerEvent;
  board.interactions.tryStartPointerGesture(event(120, 120, true));
  board.interactions.routePointerMove(event(420, 320));
  board.interactions.routePointerUp(event(420, 320));
  board.interactions.routeGlobalPointerUp(event(420, 320));
  await vi.waitFor(() =>
    expect(board.children.slice(0, 2).map(node => node.children?.map(child => child.x))).toEqual([
      [400],
      [650],
    ])
  );
  expect(board.children.slice(2).map(node => [node.id, node.x, node.y])).toEqual([
    ["a", 100, 100],
    ["b", 350, 100],
  ]);
});

it.each([false, true])(
  "从分栏 Alt 拖出的副本恢复独立缩放，原元素仍留在分栏，文档=%s",
  async document => {
    const column = {
      ...ColumnUtil.createColumn(100, 100, 300),
      id: "column",
      children: [card("source", 0, 0)],
    };
    const fixture = document ? await createRemovalFixture() : null;
    const { board: local } = setup([ColumnUtil.layoutColumn(column)]);
    const board = fixture?.board ?? local;
    if (fixture) {
      disposers.push(fixture.dispose);
      board.addPlugin(new DocumentPlugin());
      fixture.insert(column);
    }
    BOARD_TO_CONTAINER.set(board, containerOf(local));
    const source = board.children[0].children?.[0];
    if (!source) throw new Error("分栏缺少源元素");
    const event = (x: number, y: number, down = false) =>
      new MouseEvent("pointermove", {
        clientX: x,
        clientY: y,
        button: 0,
        altKey: true,
        ctrlKey: !down,
      }) as PointerEvent;
    board.interactions.tryStartPointerGesture(event(source.x + 10, source.y + 10, true));
    board.interactions.routePointerMove(event(700, 400));
    board.interactions.routePointerUp(event(700, 400));
    board.interactions.routeGlobalPointerUp(event(700, 400));
    await vi.waitFor(() =>
      expect(board.children.find(node => node.id !== "column")).toMatchObject({
        x: 690,
        y: 390,
        resizable: true,
        autoHeight: false,
      })
    );
    expect(board.children[0].children?.[0]).toMatchObject({
      id: "source",
      x: source.x,
      y: source.y,
      resizable: false,
    });
  }
);

it("切页后退出组，即使两页保留了相同的组标识", async () => {
  const fixture = await createRemovalFixture();
  disposers.push(fixture.dispose);
  const { board: local } = setup([]);
  const { board, binding, model, insert } = fixture;
  board.addPlugin(new DocumentPlugin());
  BOARD_TO_CONTAINER.set(board, containerOf(local));
  model.submit([{ type: "create_page", id: "next", title: "下一页" }], null);
  insert(card("a", 100, 100, { groupId: "g" }));
  insert(card("b", 300, 100, { groupId: "g" }));
  binding.switchPage("next");
  insert(card("c", 100, 100, { groupId: "g" }));
  insert(card("d", 300, 100, { groupId: "g" }));
  binding.switchPage("page");
  board.enterGroupAt(new MouseEvent("dblclick", { clientX: 120, clientY: 120 }));
  binding.switchPage("next");
  const pointer = new MouseEvent("pointermove", {
    clientX: 120,
    clientY: 120,
    button: 0,
  }) as PointerEvent;
  board.interactions.tryStartPointerGesture(pointer);
  board.interactions.routePointerUp(pointer);
  board.interactions.routeGlobalPointerUp(pointer);
  expect(board.selection.selectedElements.map(node => node.id).sort()).toEqual(["c", "d"]);
});
