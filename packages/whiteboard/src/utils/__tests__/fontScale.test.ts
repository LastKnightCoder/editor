import { afterEach, describe, expect, it } from "vitest";
import Board from "../../Board";
import { createStandardWhiteboardExtensions } from "../../extensions/builtins";
import { createRemovalFixture } from "../../collaboration/__tests__/removal-fixture";
import {
  buildFontScaleOps,
  fontScaleStyle,
  getFontScaleTargets,
  normalizeFontScale,
  percentToFontScale,
  resolveFontScale,
} from "../fontScale";
import { commitElementChanges, copyElementStyle, pasteElementStyle } from "../ElementEditUtil";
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

const makeRichText = (id: string, fontScale?: number): BoardElement => ({
  id,
  type: "richtext",
  x: 0,
  y: 0,
  width: 200,
  height: 60,
  maxWidth: 420,
  maxHeight: 1000,
  resized: false,
  content: [{ type: "paragraph", children: [{ type: "formatted", text: "hi" }] }],
  ...(fontScale !== undefined ? { fontScale } : {}),
});

const makeGeometry = (id: string, fontScale?: number): BoardElement => ({
  id,
  type: "geometry",
  geometryType: "rectangle",
  x: 240,
  y: 0,
  width: 160,
  height: 80,
  paths: ["M0 0 H100 V100 H0 Z"],
  text: {
    align: "center",
    content: [{ type: "paragraph", children: [{ type: "formatted", text: "box" }] }],
  },
  ...(fontScale !== undefined ? { fontScale } : {}),
});

const makeArrow = (id: string, fontScale?: number): BoardElement => ({
  id,
  type: "arrow",
  lineType: "straight",
  lineWidth: 2,
  source: { marker: "none" },
  target: { marker: "arrow" },
  points: [
    { x: 0, y: 120 },
    { x: 200, y: 120 },
  ],
  ...(fontScale !== undefined ? { fontScale } : {}),
});

describe("fontScale 边界与批量操作", () => {
  it("归一化钳制在 [0.6, 4] 且 100% 归为 undefined", () => {
    expect(normalizeFontScale(1)).toBeUndefined();
    expect(normalizeFontScale(Number.NaN)).toBeUndefined();
    expect(normalizeFontScale(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(normalizeFontScale(0.2)).toBe(0.6);
    expect(normalizeFontScale(9)).toBe(4);
    expect(normalizeFontScale(1.354)).toBe(1.35);
    expect(percentToFontScale(100)).toBeUndefined();
    expect(percentToFontScale(75)).toBe(0.75);
    expect(resolveFontScale({})).toBe(1);
    expect(fontScaleStyle(1)).toBeUndefined();
    expect(fontScaleStyle(1.35)).toEqual({ fontSize: "1.35em" });
  });

  it.each([false, true])(
    "多选批量修改只更新未锁定的文字类元素并支持单步撤销，文档=%s",
    async documentMode => {
      const rt = makeRichText("rt-1");
      const geo = makeGeometry("geo-1", 1.35);
      const lockedGeo: BoardElement = { ...makeGeometry("geo-locked", 0.75), locked: true };
      const arrow = makeArrow("arrow-1");
      const fixture = documentMode ? await createRemovalFixture() : undefined;
      const board = fixture?.board ?? setup([rt, geo, lockedGeo, arrow]);
      try {
        if (fixture) {
          [rt, geo, lockedGeo, arrow].forEach(el => fixture.insert(el));
          fixture.binding.history.clear();
        }
        board.undos = [];

        const targets = getFontScaleTargets(board.children);
        expect(targets.map(t => t.id)).toEqual(["rt-1", "geo-1", "arrow-1"]);

        const ops = buildFontScaleOps(board, targets, 2);
        board.apply(ops);

        expect(board.children[0].fontScale).toBe(2);
        expect(board.children[1].fontScale).toBe(2);
        expect(board.children[2].fontScale).toBe(0.75);
        expect(board.children[3].fontScale).toBe(2);

        board.undo();
        expect(board.children[0].fontScale).toBeUndefined();
        expect(board.children[1].fontScale).toBe(1.35);
        expect(board.children[2].fontScale).toBe(0.75);
        expect(board.children[3].fontScale).toBeUndefined();
        expect(board.canUndo()).toBe(false);
      } finally {
        fixture?.dispose();
      }
    }
  );

  it("跨类型样式复制粘贴携带并可清除 fontScale", () => {
    const rt = makeRichText("rt-style", 2);
    const geo = makeGeometry("geo-target");
    const arrow = makeArrow("arrow-target", 0.75);
    const board = setup([rt, geo, arrow]);

    copyElementStyle(board, board.children[0]);
    commitElementChanges(board, pasteElementStyle(board, [board.children[1], board.children[2]]));
    expect(board.children[1].fontScale).toBe(2);
    expect(board.children[2].fontScale).toBe(2);

    // 从默认字号的箭头复制回内容框，应清除显式 fontScale
    const defaultArrow = makeArrow("arrow-default");
    board.apply({ type: "insert_node", path: [board.children.length], node: defaultArrow });
    copyElementStyle(board, board.children[3]);
    commitElementChanges(board, pasteElementStyle(board, [board.children[0]]));
    expect(board.children[0].fontScale).toBeUndefined();
  });
});
