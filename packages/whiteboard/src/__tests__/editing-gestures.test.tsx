import { afterEach, expect, it, vi } from "vitest";
import Board from "../Board";
import { createDocumentExtension, createStandardWhiteboardExtensions } from "../extensions";
import { BOARD_TO_CONTAINER } from "../constants/map";
import { GEOMETRY_TOOL_ID, HAND_TOOL_ID } from "../constants/tools";
import type { BoardElement } from "../types";

const boards: Board[] = [];
afterEach(() => {
  boards.splice(0).forEach(board => board.destroy());
});

const card = (id: string, x: number, y: number, extra: Partial<BoardElement> = {}) =>
  ({ id, type: "document", x, y, width: 80, height: 50, title: id, ...extra }) as BoardElement;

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
  const press = (from: [number, number], to?: [number, number], init: PointerEventInit = {}) => {
    board.interactions.tryStartPointerGesture(pointer(...from, init));
    if (to) {
      board.interactions.routePointerMove(pointer(...to, init));
      board.interactions.routePointerMove(pointer(...to, init));
    }
    const end = pointer(...(to ?? from), init);
    board.interactions.routePointerUp(end);
    board.interactions.routeGlobalPointerUp(end);
  };
  const selectedIds = () => board.selection.selectedElements.map(element => element.id).sort();
  const byId = (id: string) => board.children.find(element => element.id === id);
  return { board, press, selectedIds, byId };
}

const key = (type: "keydown" | "keyup", value: string) =>
  new KeyboardEvent(type, { key: value, cancelable: true });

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
