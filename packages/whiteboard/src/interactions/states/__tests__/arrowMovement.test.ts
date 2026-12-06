import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../../components/ArrowElementComponent", () => ({ default: () => null }));

import Board from "../../../Board";
import { createRemovalFixture } from "../../../collaboration/__tests__/removal-fixture";
import { BOARD_TO_CONTAINER } from "../../../constants";
import { createStandardWhiteboardExtensions } from "../../../extensions/builtins";
import {
  EArrowLineType,
  EMarkerType,
  type ArrowElement,
  type BoardElement,
  type Point,
} from "../../../types";
import { BoardUtil } from "../../../utils/BoardUtil";
import { PathUtil } from "../../../utils/PathUtil";
import { releaseBoardPointers } from "../../../utils/events";

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups
    .splice(0)
    .reverse()
    .forEach(cleanup => cleanup());
  vi.useRealTimers();
});

function event(type: string, point: Point, extra: MouseEventInit = {}): PointerEvent {
  const value = new MouseEvent(type, { button: 0, clientX: point.x, clientY: point.y, ...extra });
  Object.defineProperty(value, "pointerId", { value: 1 });
  return value as PointerEvent;
}
const shift = (points: Point[], dx: number, dy: number) =>
  points.map(p => ({ x: p.x + dx, y: p.y + dy }));

async function setup(documentMode: boolean, kind = "multi", locked = false) {
  const f = documentMode ? await createRemovalFixture() : undefined;
  const board =
    f?.board ??
    new Board(
      [],
      { minX: 0, minY: 0, width: 1600, height: 900, zoom: 1 },
      { selectArea: null, selectedElements: [] }
    );
  if (!f) board.installExtensions(createStandardWhiteboardExtensions());
  cleanups.push(() => {
    releaseBoardPointers(board);
    f ? f.dispose() : board.destroy();
  });
  const insert = (node: BoardElement) =>
    board.apply({ type: "insert_node", path: [board.children.length], node });
  const nodes = [
    { id: "a", type: "richtext", content: [], x: 0, y: 0, width: 100, height: 60 },
    { id: "b", type: "richtext", content: [], x: 220, y: 0, width: 100, height: 60 },
  ];
  if (kind === "frame") {
    insert({
      id: "container",
      type: "frame",
      x: -50,
      y: -50,
      width: 600,
      height: 400,
      title: "Frame",
      padding: 20,
      autoResize: false,
      minWidth: 100,
      minHeight: 60,
      containmentPolicy: "partial",
      removalPolicy: "partial",
      children: nodes,
    });
  } else if (kind === "column") {
    insert(
      board.capabilityService.layoutContainer({
        id: "container",
        type: "column",
        x: 0,
        y: 0,
        width: 300,
        height: 100,
        title: "Column",
        padding: 8,
        gap: 8,
        minWidth: 200,
        maxWidth: 600,
        children: nodes,
      })
    );
  } else nodes.forEach(insert);
  const get = (id: string) => {
    const value = BoardUtil.getElementById(board, id);
    if (!value) throw new Error(`元素 ${id} 丢失`);
    return value;
  };
  const start = board.getArrowBindPoint(get("a"), "right");
  const targetPort = kind === "column" ? "right" : "left";
  const end = board.getArrowBindPoint(get("b"), targetPort);
  if (!start || !end) throw new Error("绑定节点未提供端口");
  const waypoints =
    kind === "column"
      ? [
          { x: 350, y: start.y },
          { x: 350, y: end.y },
        ]
      : [
          { x: 120, y: 30 },
          { x: 120, y: 110 },
          { x: 200, y: 110 },
          { x: 200, y: 30 },
        ];
  const original = {
    id: "edge",
    type: "arrow",
    lineType: EArrowLineType.ORTHOGONAL,
    source: { marker: EMarkerType.None, bindId: "a", connectId: "right" },
    target: { marker: EMarkerType.Arrow, bindId: "b", connectId: targetPort },
    points: [start, end],
    lineWidth: 2,
    waypoints,
    locked,
  } satisfies ArrowElement;
  insert(original);
  f?.binding.history.clear();
  board.undos = [];
  board.redos = [];
  const host = document.createElement("div");
  document.body.append(host);
  BOARD_TO_CONTAINER.set(board, host);
  cleanups.push(() => host.remove());
  if (kind === "frame")
    cleanups.push(
      board.framePresentation.register(
        get("container"),
        document.createElementNS("http://www.w3.org/2000/svg", "g")
      )
    );
  const roots = kind === "frame" ? [get("container")] : [get("a"), get("b")];
  const first = roots[0];
  const down = { x: first.x + 2, y: first.y + 2 };
  const select = () =>
    board.apply(
      {
        type: "set_selection",
        properties: board.selection,
        newProperties: { selectArea: null, selectedElements: roots },
      },
      false
    );
  select();
  const currentArrow = () => get("edge") as ArrowElement;
  const persistedArrow = () =>
    f?.model.read().pages[0].children.find(node => node.id === "edge")?.data;
  const clearHistory = () => {
    f?.binding.history.clear();
    board.undos = [];
    board.redos = [];
  };
  return { board, original, get, currentArrow, persistedArrow, down, select, clearHistory };
}

for (const documentMode of [false, true]) {
  it(`自由箭头排在多选首位时，绑定箭头仍按节点的实际位移提交，文档=${documentMode}`, async () => {
    const f = await setup(documentMode);
    const free: ArrowElement = {
      ...f.original,
      id: "free",
      x: 400,
      y: 0,
      width: 200,
      height: 100,
      source: { marker: EMarkerType.None },
      target: { marker: EMarkerType.None },
      points: [
        { x: 400, y: 0 },
        { x: 600, y: 100 },
      ],
      waypoints: [
        { x: 500, y: 0 },
        { x: 500, y: 100 },
      ],
    };
    f.board.apply({ type: "insert_node", path: [f.board.children.length], node: free });
    f.clearHistory();
    f.board.apply(
      {
        type: "set_selection",
        properties: f.board.selection,
        newProperties: {
          selectArea: null,
          selectedElements: [f.get("free"), f.get("a"), f.get("b")],
        },
      },
      false
    );
    const target = { x: f.down.x + 60, y: f.down.y + 40 };
    f.board.interactions.tryStartPointerGesture(event("pointerdown", f.down));
    f.board.interactions.routePointerMove(event("pointermove", target, { ctrlKey: true }));
    f.board.interactions.routePointerUp(event("pointerup", target, { ctrlKey: true }));
    f.board.interactions.routeGlobalPointerUp(event("pointerup", target, { ctrlKey: true }));
    expect(f.currentArrow().waypoints).toEqual(shift(f.original.waypoints, 60, 40));
    if (documentMode)
      expect(f.persistedArrow()?.waypoints).toEqual(shift(f.original.waypoints, 60, 40));
    f.board.undo();
    expect(f.currentArrow().waypoints).toEqual(f.original.waypoints);
    expect(f.get("free").points).toEqual(free.points);
  });
  it(`方向键在同一手势内返回原位不留下空历史，文档=${documentMode}`, async () => {
    const f = await setup(documentMode);
    vi.useFakeTimers();
    f.board.interactions.routeKeyDown(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    f.board.interactions.routeKeyDown(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    f.board.interactions.routeKeyUp(new KeyboardEvent("keyup", { key: "ArrowLeft" }));
    expect(f.currentArrow().points).toEqual(f.original.points);
    expect(f.currentArrow().waypoints).toEqual(f.original.waypoints);
    expect(f.board.canUndo()).toBe(false);
  });
  it(`有序分栏内的子元素未实际平移时不写入虚假的箭头位移，文档=${documentMode}`, async () => {
    const f = await setup(documentMode, "column");
    vi.useFakeTimers();
    f.board.interactions.routeKeyDown(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    vi.advanceTimersByTime(121);
    f.board.interactions.routeKeyUp(new KeyboardEvent("keyup", { key: "ArrowRight" }));
    expect(f.currentArrow().points).toEqual(f.original.points);
    expect(f.currentArrow().waypoints).toEqual(f.original.waypoints);
    if (documentMode) expect(f.persistedArrow()?.waypoints).toEqual(f.original.waypoints);
    expect(f.board.canUndo()).toBe(false);
  });
  for (const kind of ["multi", "frame", "column"]) {
    it.each([false, true])(
      `${kind} 拖动两端时预览与落库只平移一次，后续单端移动及撤销不跳变，文档=${documentMode}，锁定=%s`,
      async locked => {
        const f = await setup(documentMode, kind, locked);
        const dx = kind === "column" ? 500 : 60,
          dy = kind === "column" ? 200 : 40;
        const target = { x: f.down.x + dx, y: f.down.y + dy };
        vi.useFakeTimers();
        f.board.interactions.tryStartPointerGesture(event("pointerdown", f.down));
        expect(f.board.interactions.activePointerState).not.toBeNull();
        f.board.interactions.routePointerMove(
          event("pointermove", { x: f.down.x + dx / 2, y: f.down.y + dy / 2 }, { ctrlKey: true })
        );
        if (kind !== "column") {
          const visual = f.board.framePresentation.queryElement(f.currentArrow());
          expect(visual.waypoints).toEqual(shift(f.original.waypoints, dx / 2, dy / 2));
        }
        vi.advanceTimersByTime(70);
        f.board.interactions.routePointerMove(event("pointermove", target, { ctrlKey: true }));
        f.board.interactions.routePointerUp(event("pointerup", target, { ctrlKey: true }));
        f.board.interactions.routeGlobalPointerUp(event("pointerup", target, { ctrlKey: true }));
        const expected = shift(f.original.waypoints, dx, dy);
        expect(f.currentArrow().waypoints).toEqual(expected);
        expect(f.currentArrow().points).toEqual(shift(f.original.points, dx, dy));
        if (documentMode) {
          expect(f.persistedArrow()?.waypoints).toEqual(expected);
          expect(f.persistedArrow()?.points).toEqual(shift(f.original.points, dx, dy));
        }
        const source = f.get("a"),
          path = PathUtil.getPathByElement(f.board, source);
        if (!path) throw new Error("源节点路径失效");
        f.board.apply(
          {
            type: "set_node",
            path,
            properties: { y: source.y },
            newProperties: { y: source.y + 15 },
          },
          true,
          "single-node-move"
        );
        expect(f.currentArrow().waypoints).toEqual(expected);
        f.board.undo();
        expect(f.currentArrow().waypoints).toEqual(expected);
        f.board.undo();
        expect(f.currentArrow().waypoints).toEqual(f.original.waypoints);
        expect(f.currentArrow().points).toEqual(f.original.points);
        expect(f.board.canUndo()).toBe(false);
        f.board.redo();
        expect(f.currentArrow().waypoints).toEqual(expected);
      }
    );
  }

  it.each([false, true])(
    `连续方向键多个 tick 的两点和拐点同步且可整次撤销，文档=${documentMode}，锁定=%s`,
    async locked => {
      const f = await setup(documentMode, "multi", locked);
      vi.useFakeTimers();
      f.board.interactions.routeKeyDown(new KeyboardEvent("keydown", { key: "ArrowRight" }));
      vi.advanceTimersByTime(121);
      f.board.interactions.routeKeyUp(new KeyboardEvent("keyup", { key: "ArrowRight" }));
      expect(f.currentArrow().waypoints).toEqual(shift(f.original.waypoints, 15, 0));
      if (documentMode)
        expect(f.persistedArrow()?.waypoints).toEqual(shift(f.original.waypoints, 15, 0));
      f.board.undo();
      expect(f.currentArrow().waypoints).toEqual(f.original.waypoints);
      expect(f.currentArrow().points).toEqual(f.original.points);
      expect(f.board.canUndo()).toBe(false);
      f.board.redo();
      expect(f.currentArrow().waypoints).toEqual(shift(f.original.waypoints, 15, 0));
    }
  );

  it.each(["multi", "frame"])(
    `%s 拖动跨过实时提交后 Escape 回滚整个手动路径，文档=${documentMode}`,
    async kind => {
      const f = await setup(documentMode, kind);
      vi.useFakeTimers();
      f.board.interactions.tryStartPointerGesture(event("pointerdown", f.down));
      f.board.interactions.routePointerMove(
        event("pointermove", { x: f.down.x + 60, y: f.down.y + 40 }, { ctrlKey: true })
      );
      vi.advanceTimersByTime(70);
      f.board.interactions.routeKeyDown(new KeyboardEvent("keydown", { key: "Escape" }));
      vi.runOnlyPendingTimers();
      expect(f.currentArrow().waypoints).toEqual(f.original.waypoints);
      expect(f.currentArrow().points).toEqual(f.original.points);
      expect(f.board.canUndo()).toBe(false);
    }
  );

  it(`Alt 拖出副本保留原路径，副本仅平移一次并且创建可撤销，文档=${documentMode}`, async () => {
    const f = await setup(documentMode);
    f.board.interactions.tryStartPointerGesture(event("pointerdown", f.down, { altKey: true }));
    const target = { x: f.down.x + 60, y: f.down.y + 40 };
    f.board.interactions.routePointerMove(event("pointermove", target, { ctrlKey: true }));
    f.board.interactions.routePointerUp(event("pointerup", target, { ctrlKey: true }));
    await vi.waitFor(() =>
      expect(f.board.children.filter(node => node.type === "arrow").length).toBe(2)
    );
    const copy = f.board.children.find(
      node => node.type === "arrow" && node.id !== "edge"
    ) as ArrowElement;
    expect(copy.waypoints).toEqual(shift(f.original.waypoints, 60, 40));
    expect(copy.points).toEqual(shift(f.original.points, 60, 40));
    expect(f.currentArrow().waypoints).toEqual(f.original.waypoints);
    f.board.undo();
    expect(BoardUtil.getElementById(f.board, copy.id)).toBeNull();
    expect(f.currentArrow().waypoints).toEqual(f.original.waypoints);
  });
}
