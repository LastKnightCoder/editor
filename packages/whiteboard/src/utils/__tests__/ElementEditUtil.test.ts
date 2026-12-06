import { afterEach, expect, it } from "vitest";
import Board from "../../Board";
import { createStandardWhiteboardExtensions } from "../../extensions/builtins";
import { buildMindRootElement } from "../../extensions/creators/mind";
import { buildHandwriteElement } from "../../extensions/creators/handwrite";
import { FrameUtil } from "../FrameUtil";
import { ColumnUtil } from "../ColumnUtil";
import {
  commitElementChanges,
  copyElementStyle,
  distributeElements,
  pasteElementStyle,
  toggleElementsLock,
  groupElements,
  ungroupElements,
} from "../ElementEditUtil";
import { createRemovalFixture } from "../../collaboration/__tests__/removal-fixture";
import { denormalizePoints, getDefaultHandwriteStyle } from "../HandwriteUtil";
import { getSketchTargets, buildSketchOps } from "../sketch/batch";
import type { BoardElement } from "../../types";

const boards: Board[] = [];
afterEach(() => boards.splice(0).forEach(board => board.destroy()));
function setup(elements: BoardElement[]) {
  const board = new Board(
    elements,
    { minX: 0, minY: 0, width: 1000, height: 700, zoom: 1 },
    { selectedElements: elements, selectArea: null }
  );
  board.installExtensions(createStandardWhiteboardExtensions());
  boards.push(board);
  return board;
}

it.each([false, true])(
  "粘贴非正交线型清空内部拐点，撤销恢复原线型与路径，文档=%s",
  async documentMode => {
    const target: BoardElement = {
      id: "manual",
      type: "arrow",
      lineType: "orthogonal",
      lineWidth: 2,
      source: { marker: "none" },
      target: { marker: "arrow" },
      points: [
        { x: 0, y: 0 },
        { x: 200, y: 100 },
      ],
      waypoints: [
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ],
    };
    const source = { ...target, id: "style", lineType: "straight", waypoints: undefined };
    const fixture = documentMode ? await createRemovalFixture() : undefined;
    const board = fixture?.board ?? setup([source, target]);
    try {
      if (fixture) {
        fixture.insert(source);
        fixture.insert(target);
        fixture.binding.history.clear();
      }
      board.undos = [];
      copyElementStyle(board, board.children[0]);
      commitElementChanges(board, pasteElementStyle(board, [board.children[1]]));
      expect(board.children[1].lineType).toBe("straight");
      expect(board.children[1].waypoints).toBeUndefined();
      board.undo();
      expect(board.children[1].lineType).toBe("orthogonal");
      expect(board.children[1].waypoints).toEqual(target.waypoints);
      expect(board.canUndo()).toBe(false);
    } finally {
      fixture?.dispose();
    }
  }
);

it.each(["frame", "column", "mind-node"])("%s 的非位置属性可编辑、可撤销，子元素不移动", type => {
  const child =
    type === "mind-node"
      ? { ...buildMindRootElement(20, 40, 13), id: "child", level: 2 }
      : { id: "child", type: "richtext", x: 20, y: 40, width: 60, height: 30 };
  const root: BoardElement =
    type === "frame"
      ? FrameUtil.createFrame(0, 0, 400, 300)
      : type === "column"
        ? ColumnUtil.createColumn(0, 0)
        : buildMindRootElement(0, 0, 13);
  root.children = [child];
  const board = setup([root]);
  toggleElementsLock(board, board.selection.selectedElements);
  expect(board.children[0].locked).toBe(true);
  expect(board.selection.selectedElements[0]).toBe(board.children[0]);
  expect(board.children[0].children?.[0]).toEqual(child);
  board.undo();
  expect(board.children[0].locked).toBeUndefined();
  if (type === "frame") {
    commitElementChanges(board, [{ ...board.children[0], width: 150 }]);
    expect(board.children[0].width).toBe(150);
    expect(board.children[0].children?.[0]).toEqual(child);
  }
});

it("粘贴粗笔样式会重建轮廓，保留笔迹中心线并可撤销", () => {
  const points = [
    { x: 0, y: 0, pressure: 0.5 },
    { x: 100, y: 50, pressure: 0.5 },
  ];
  const style = getDefaultHandwriteStyle();
  const source = buildHandwriteElement(points, { ...style, size: 48 }, "source");
  const target = buildHandwriteElement(points, style, "target");
  if (!source || !target) throw new Error("笔迹未创建");
  const board = setup([target]);
  copyElementStyle(board, source);
  const [next] = pasteElementStyle(board, [target]);
  expect(next.outline).not.toEqual(target.outline);
  expect(next.height).toBeGreaterThan(target.height);
  const before = denormalizePoints(target.points, target),
    after = denormalizePoints(next.points, {
      x: next.x,
      y: next.y,
      width: next.width,
      height: next.height,
    });
  after.forEach((point, index) => {
    expect(point.x).toBeCloseTo(before[index].x);
    expect(point.y).toBeCloseTo(before[index].y);
  });
  commitElementChanges(board, [next]);
  board.undo();
  expect(board.children[0]).toEqual(target);
});

it("混合锁定选区与锁定导图的子节点不参与批量笔触编辑", () => {
  const locked = { id: "locked", type: "geometry", locked: true };
  const editable = { id: "editable", type: "geometry" };
  const root = {
    ...buildMindRootElement(0, 0, 13),
    locked: true,
    children: [{ ...buildMindRootElement(20, 30, 13), id: "branch", level: 2 }],
  };
  const board = setup([locked, editable, root]);
  const targets = getSketchTargets(board, [locked, editable, root.children[0]]);
  board.apply(buildSketchOps(board, targets, () => ({ sketch: { mode: "sketch" } })));
  expect(board.children[0].sketch).toBeUndefined();
  expect(board.children[1].sketch?.mode).toBe("sketch");
  expect(board.children[2].sketch).toBeUndefined();
});

it("协作组合后继续锁定不覆盖分组，解锁与取消组合可完整撤销", async () => {
  const f = await createRemovalFixture();
  try {
    for (const id of ["a", "b"])
      f.insert({ id, type: "geometry", x: 0, y: 0, width: 100, height: 80 });
    f.board.apply(
      {
        type: "set_selection",
        properties: f.board.selection,
        newProperties: { selectedElements: f.board.children, selectArea: null },
      },
      false
    );
    groupElements(f.board, f.board.selection.selectedElements);
    const group = f.board.children[0].groupId;
    if (!group) throw new Error("组合未建立");
    f.binding.splitHistory();
    toggleElementsLock(f.board, f.board.selection.selectedElements);
    expect(f.board.children.map(node => node.groupId)).toEqual([group, group]);
    f.binding.splitHistory();
    toggleElementsLock(f.board, f.board.selection.selectedElements);
    expect(f.model.readElementData("a")?.data).not.toHaveProperty("locked");
    f.binding.undo();
    expect(f.board.children[0].locked).toBe(true);
    f.binding.redo();
    expect(f.board.children[0].locked).toBeUndefined();
    f.binding.splitHistory();
    ungroupElements(f.board, f.board.selection.selectedElements);
    expect(f.model.readElementData("a")?.data).not.toHaveProperty("groupId");
    f.binding.undo();
    expect(f.board.children.map(node => node.groupId)).toEqual([group, group]);
    expect(f.board.selection.selectedElements[0]).toBe(f.board.children[0]);
  } finally {
    f.dispose();
  }
});

it("均分保持最外侧元素固定并按等间距分布中间元素，少于 3 个元素不改动", () => {
  const a = { id: "a", type: "geometry", x: 0, y: 0, width: 100, height: 40 };
  const b = { id: "b", type: "geometry", x: 110, y: 0, width: 60, height: 40 };
  const c = { id: "c", type: "geometry", x: 300, y: 0, width: 100, height: 40 };
  const board = setup([a, b, c]);

  expect(distributeElements(board, [a, c], "horizontal")).toEqual([]);

  const moved = distributeElements(board, [c, a, b], "horizontal");
  // totalSpan = 400 - 0 = 400, sumWidth = 260, gap = 70 -> b.x = 100 + 70 = 170
  expect(moved).toHaveLength(1);
  expect(moved[0]).toMatchObject({ id: "b", x: 170, y: 0 });
});

it("跨类型粘贴样式只同步 sketch，不覆盖不兼容的同名 color 字段", () => {
  const rect = {
    id: "rect",
    type: "geometry",
    color: "#ffffff",
    fill: "#111827",
    sketch: { mode: "sketch" as const },
  };
  const col = { ...ColumnUtil.createColumn(0, 0), id: "col", color: "blue" as const };
  const board = setup([rect, col]);

  copyElementStyle(board, rect);
  const [nextCol] = pasteElementStyle(board, [col]);
  expect(nextCol.color).toBe("blue");
  expect(nextCol.sketch).toEqual({ mode: "sketch" });
});
