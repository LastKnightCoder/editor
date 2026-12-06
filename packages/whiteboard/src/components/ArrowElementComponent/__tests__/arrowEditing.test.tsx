import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("..", () => ({ default: () => null }));

import Board from "../../../Board";
import { createRemovalFixture } from "../../../collaboration/__tests__/removal-fixture";
import { BOARD_TO_CONTAINER } from "../../../constants";
import { BoardContext } from "../../../context";
import { createStandardWhiteboardExtensions } from "../../../extensions/builtins";
import { ArrowUtil } from "../../../utils/ArrowUtil";
import { BoardUtil } from "../../../utils/BoardUtil";
import { releaseBoardPointers } from "../../../utils/events";
import { EArrowLineType, EMarkerType, type ArrowElement } from "../../../types";
import ArrowActivePoint from "../ArrowActivePoint";
import ArrowWaypointHandles from "../ArrowWaypointHandles";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
});

const initialArrow = (manual = true): ArrowElement => ({
  id: "edge",
  type: "arrow",
  lineType: EArrowLineType.ORTHOGONAL,
  source: { marker: EMarkerType.None },
  target: { marker: EMarkerType.Arrow },
  lineWidth: 2,
  points: [
    { x: 0, y: 0 },
    { x: 200, y: 100 },
  ],
  ...(manual
    ? {
        waypoints: [
          { x: 100, y: 0 },
          { x: 100, y: 100 },
        ],
      }
    : {}),
});

function pointer(type: string, x: number, y: number, extra: MouseEventInit = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    ...extra,
  });
  Object.defineProperty(event, "pointerId", { value: 1 });
  return event;
}

async function setup(mode: "document" | "value", endpoint = false, manual = true) {
  const documentFixture = mode === "document" ? await createRemovalFixture() : undefined;
  const original = initialArrow(manual);
  const board =
    documentFixture?.board ??
    new Board(
      [],
      { minX: 0, minY: 0, width: 1000, height: 700, zoom: 1 },
      { selectedElements: [], selectArea: null }
    );
  if (!documentFixture) board.installExtensions(createStandardWhiteboardExtensions());
  cleanups.push(() => {
    releaseBoardPointers(board);
    documentFixture ? documentFixture.dispose() : board.destroy();
  });
  if (endpoint) {
    board.apply({
      type: "insert_node",
      path: [board.children.length],
      node: {
        id: "source",
        type: "geometry",
        geometryType: "rectangle",
        x: -100,
        y: -30,
        width: 100,
        height: 60,
      },
    });
    original.source = { ...original.source, bindId: "source", connectId: "right" };
  }
  board.apply({ type: "insert_node", path: [board.children.length], node: original });
  documentFixture?.binding.history.clear();
  board.undos = [];
  board.redos = [];
  const arrow = () => {
    const element = BoardUtil.getElementById(board, "edge");
    if (element?.type !== "arrow") throw new Error("被编辑箭头丢失");
    return element as ArrowElement;
  };
  const host = document.createElement("div");
  host.tabIndex = 0;
  document.body.append(host);
  BOARD_TO_CONTAINER.set(board, host);
  const root = createRoot(host);
  function View() {
    useSyncExternalStore(
      listener => {
        board.on("value:change", listener);
        return () => board.off("value:change", listener);
      },
      () => board.children
    );
    const element = arrow();
    const find = (id: string) => BoardUtil.getElementById(board, id);
    const rotations = ArrowUtil.getBoundRotations(board, find, element);
    return (
      <svg>
        {endpoint ? (
          <ArrowActivePoint arrowElement={element} point={element.points[0]} index={0} />
        ) : (
          <ArrowWaypointHandles
            arrowElement={element}
            resolvedPoints={ArrowUtil.getCachedOrthogonalPoints(board, find, element)}
            {...rotations}
          />
        )}
      </svg>
    );
  }
  await act(async () =>
    root.render(
      <BoardContext.Provider value={board}>
        <View />
      </BoardContext.Provider>
    )
  );
  const move = (event: Event) => board.onGlobalPointerMove(event as PointerEvent);
  const up = (event: Event) => {
    board.onPointerUp(event as PointerEvent);
    board.onGlobalPointerUp(event as PointerEvent);
  };
  const cancel = (event: Event) => board.onGlobalPointerCancel(event as PointerEvent);
  const key = (event: KeyboardEvent) => board.onKeyDown(event);
  const blur = () => board.interactions.cancel();
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", up, true);
  document.addEventListener("pointercancel", cancel, true);
  document.addEventListener("keydown", key);
  window.addEventListener("blur", blur);
  cleanups.push(() => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up, true);
    document.removeEventListener("pointercancel", cancel, true);
    document.removeEventListener("keydown", key);
    window.removeEventListener("blur", blur);
    host.remove();
  });
  let mounted = true;
  const unmount = async () => {
    if (mounted) {
      mounted = false;
      await act(async () => root.unmount());
    }
  };
  cleanups.push(unmount);
  const send = async (type: string, x: number, y: number, extra?: MouseEventInit) => {
    await act(async () => {
      const target =
        type === "pointerdown"
          ? host.querySelector(endpoint ? "circle" : '[data-seg-index="1"]')
          : document;
      if (!target) throw new Error("编辑手柄不存在");
      target.dispatchEvent(pointer(type, x, y, extra));
    });
  };
  return { board, original, arrow, send, unmount, host, documentFixture };
}

describe.each(["document", "value"] as const)("%s 模式箭头编辑", mode => {
  it("多个预览帧后仍以按下快照计算最终路径，并只提交一次撤销", async () => {
    const f = await setup(mode);
    vi.useFakeTimers();
    await f.send("pointerdown", 100, 50);
    for (const x of [120, 140, 160]) {
      await f.send("pointermove", x, 50);
      await act(async () => vi.advanceTimersByTime(20));
      expect(f.arrow().waypoints).toEqual([
        { x, y: 0 },
        { x, y: 100 },
      ]);
      expect(f.board.interactions.activePointerState).not.toBeNull();
    }
    await f.send("pointerup", 180, 50);
    expect(f.arrow().waypoints).toEqual([
      { x: 180, y: 0 },
      { x: 180, y: 100 },
    ]);
    await act(async () => f.board.undo());
    expect(f.arrow().waypoints).toEqual(f.original.waypoints);
    expect(f.board.canUndo()).toBe(false);
  });

  it("编辑中切为只读会立即回滚并取消尾调用", async () => {
    const f = await setup(mode);
    vi.useFakeTimers();
    await f.send("pointerdown", 100, 50);
    await f.send("pointermove", 150, 50);
    await f.send("pointermove", 170, 50);
    await act(async () => {
      f.board.readonly = true;
      vi.runOnlyPendingTimers();
    });
    expect(f.arrow().waypoints).toEqual(f.original.waypoints);
    expect(f.board.interactions.activePointerState).toBeNull();
  });
  it.each(["readonly", "locked"])("%s 时手柄不能启动编辑或清理路径", async state => {
    const f = await setup(mode);
    if (state === "readonly") f.board.readonly = true;
    else
      await act(async () =>
        f.board.apply({
          type: "set_node",
          path: [0],
          properties: {},
          newProperties: { locked: true },
        })
      );
    await f.send("pointerdown", 100, 50);
    await f.send("pointerup", 150, 50);
    expect(f.board.interactions.activePointerState).toBeNull();
    expect(f.arrow().waypoints).toEqual(f.original.waypoints);
  });
  it("快速松手使用最终位置，整次编辑只有一次撤销和重做", async () => {
    const f = await setup(mode);
    vi.useFakeTimers();
    await f.send("pointerdown", 100, 50);
    await f.send("pointermove", 101, 50);
    await f.send("pointerup", 150, 50);
    expect(f.arrow().points).toEqual(f.original.points);
    expect(f.arrow().waypoints).toEqual([
      { x: 150, y: 0 },
      { x: 150, y: 100 },
    ]);
    await act(async () => f.board.undo());
    expect(f.arrow().waypoints).toEqual(f.original.waypoints);
    expect(f.board.canUndo()).toBe(false);
    await act(async () => f.board.redo());
    expect(f.arrow().waypoints).toEqual([
      { x: 150, y: 0 },
      { x: 150, y: 100 },
    ]);
  });

  it("自动折线拖回原位或仅沿线移动时保持自动路由且没有空历史", async () => {
    const f = await setup(mode, false, false);
    await f.send("pointerdown", 100, 50);
    await f.send("pointermove", 150, 50);
    await f.send("pointerup", 100, 50);
    expect(f.arrow().waypoints).toBeUndefined();
    expect(f.board.canUndo()).toBe(false);
    await f.send("pointerdown", 100, 50);
    await f.send("pointerup", 100, 80);
    expect(f.arrow().waypoints).toBeUndefined();
    expect(f.board.canUndo()).toBe(false);
  });

  for (const endpoint of [false, true]) {
    it.each(["Escape", "pointercancel", "blur", "unmount", "undo"])(
      `${endpoint ? "端点" : "拐点"} 编辑在 %s 时回滚并清理待执行移动`,
      async reason => {
        const f = await setup(mode, endpoint);
        vi.useFakeTimers();
        const start = endpoint ? [0, 0] : [100, 50];
        await f.send("pointerdown", start[0], start[1]);
        await f.send("pointermove", 150, 70);
        await f.send("pointermove", 180, 80);
        if (reason === "unmount") await f.unmount();
        else
          await act(async () => {
            if (reason === "undo") f.board.undo();
            else if (reason === "Escape")
              document.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
              );
            else if (reason === "blur") window.dispatchEvent(new Event("blur"));
            else document.dispatchEvent(pointer("pointercancel", 180, 80));
          });
        await act(async () => vi.runOnlyPendingTimers());
        await f.send("pointerup", 190, 90);
        expect(f.arrow().waypoints).toEqual(f.original.waypoints);
        expect(f.arrow().points).toEqual(f.original.points);
        expect(f.arrow().source).toEqual(f.original.source);
        expect(f.board.interactions.activePointerState).toBeNull();
        expect(f.board.canUndo()).toBe(false);
      }
    );
  }

  it("端点解绑清空手动路径，撤销恢复绑定与原路径", async () => {
    const f = await setup(mode, true);
    await f.send("pointerdown", 0, 0);
    await f.send("pointerup", 40, 70);
    expect(f.arrow().source.bindId).toBeUndefined();
    expect(f.arrow().waypoints).toBeUndefined();
    await act(async () => f.board.undo());
    expect(f.arrow().source).toEqual(f.original.source);
    expect(f.arrow().waypoints).toEqual(f.original.waypoints);
    expect(f.board.canUndo()).toBe(false);
  });

  it("双击手柄只重置路由，点击与轻微抖动不产生额外历史", async () => {
    const f = await setup(mode);
    for (const detail of [1, 2]) {
      await f.send("pointerdown", 100, 50, { detail });
      await f.send("pointerup", 101, 50, { detail });
    }
    const handle = f.host.querySelector('[data-seg-index="1"]');
    if (!handle) throw new Error("重置手柄不存在");
    await act(async () => handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(f.arrow().waypoints).toBeUndefined();
    await act(async () => f.board.undo());
    expect(f.arrow().waypoints).toEqual(f.original.waypoints);
    expect(f.board.canUndo()).toBe(false);
  });
});

it.each([
  { moved: false, phase: "按下后" },
  { moved: true, phase: "预览后" },
])("协作插入发生在$phase时取消会话且不改写其他箭头", async ({ moved }) => {
  // 事故：手柄保存数组下标，远端在其前插入箭头后，拖动会覆盖新箭头。
  const f = await setup("document");
  vi.useFakeTimers();
  await f.send("pointerdown", 100, 50);
  if (moved) {
    await f.send("pointermove", 150, 50);
    await f.send("pointermove", 170, 50);
  }
  const other = {
    ...initialArrow(false),
    id: "other",
    points: [
      { x: 400, y: 400 },
      { x: 600, y: 500 },
    ],
  };
  const fixture = f.documentFixture;
  if (!fixture) throw new Error("协作文档未建立");
  await act(async () =>
    fixture.model.submit(
      [
        {
          type: "create",
          id: other.id,
          contractId: fixture.schema.types.arrow.contractId,
          geometry: { x: 400, y: 400, width: 200, height: 100, rotation: 0 },
          data: {
            lineType: other.lineType,
            source: { marker: other.source.marker },
            target: { marker: other.target.marker },
            points: other.points,
            lineWidth: 2,
          },
          parent: { kind: "page", id: "page" },
          beforeId: "edge",
        },
      ],
      "peer"
    )
  );
  await act(async () => vi.runOnlyPendingTimers());
  await f.send("pointermove", 180, 50);
  await f.send("pointerup", 180, 50);
  expect(BoardUtil.getElementById(f.board, "other")?.points).toEqual(other.points);
  expect(f.arrow().points).toEqual(f.original.points);
  expect(f.arrow().waypoints).toEqual(f.original.waypoints);
  expect(f.board.interactions.activePointerState).toBeNull();
});
