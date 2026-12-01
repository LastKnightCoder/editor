import { afterEach, expect, it } from "vitest";
import Board from "../Board";
import { createDocumentExtension, createStandardWhiteboardExtensions } from "../extensions";
import { CommonPlugin, type CommonElement } from "../plugins/CommonPlugin";
import { ARROW_CONNECT_ID } from "../constants/arrow";
import { EHandlerPosition } from "../types/resize";
import { PointUtil } from "../utils/PointUtil";
import { flipElements } from "../utils/ElementEditUtil";
import { boxCenter, rotateBoxAround, rotatePoint, snapRotation } from "../utils/tilt";
import type { BoardElement } from "../types";

const boards: Board[] = [];
afterEach(() => {
  boards.splice(0).forEach(board => board.destroy());
});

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
  return board;
}

// 100×40 的卡片绕中心 (50,20) 转 90°：手算外接框 x 30~70、y -30~70
const turned = {
  id: "card",
  type: "document",
  x: 0,
  y: 0,
  width: 100,
  height: 40,
  rotation: 90,
  title: "card",
} as BoardElement;

it("旋转后的元素按旋转后的框计算包围盒、命中与连接点", () => {
  const board = setup([turned]);
  const bounds = board.getBounds(turned)!;
  expect(bounds.minX).toBeCloseTo(30);
  expect(bounds.maxX).toBeCloseTo(70);
  expect(bounds.minY).toBeCloseTo(-30);
  expect(bounds.maxY).toBeCloseTo(70);
  // (50,60) 在转后的框里、不在原框里；(90,20) 在原框里、不在转后的框里
  expect(board.isHit(turned, 50, 60)).toBe(true);
  expect(board.isHit(turned, 90, 20)).toBe(false);
  // 右侧连接点 (100,20) 转 90° 后落到下沿中点 (50,70)
  const right = board.getArrowBindPoint(turned, ARROW_CONNECT_ID.RIGHT)!;
  expect(right.x).toBeCloseTo(50);
  expect(right.y).toBeCloseTo(70);
});

it("旋转元素拖右下手柄缩放时，对角的左上角在画布上不动", () => {
  const origin = turned as CommonElement;
  const anchorBefore = rotatePoint({ x: 0, y: 0 }, boxCenter(origin), 90);
  const handle = PointUtil.getResizePointFromRect(origin)[EHandlerPosition.BottomRight];
  const start = rotatePoint(handle, boxCenter(origin), 90);
  const end = { x: start.x - 20, y: start.y + 30 };
  const box = CommonPlugin.rotatedResizeBox(
    origin,
    EHandlerPosition.BottomRight,
    start,
    end,
    false,
    90
  );
  // 指针沿元素自身方向移动：局部 +30 宽、+20 高
  expect(box.width).toBeCloseTo(130);
  expect(box.height).toBeCloseTo(60);
  const anchorAfter = rotatePoint({ x: box.x, y: box.y }, boxCenter(box), 90);
  expect(anchorAfter.x).toBeCloseTo(anchorBefore.x);
  expect(anchorAfter.y).toBeCloseTo(anchorBefore.y);
});

it("多选绕公共中心旋转：中心跟着转，自身角度累加", () => {
  const pivot = { x: 100, y: 100 };
  const next = rotateBoxAround({ x: 190, y: 90, width: 20, height: 20 }, pivot, 90, 30);
  // 中心 (200,100) 绕 (100,100) 转 90° 到 (100,200)
  expect(next.x + next.width / 2).toBeCloseTo(100);
  expect(next.y + next.height / 2).toBeCloseTo(200);
  expect(next.rotation).toBe(120);
  expect(rotateBoxAround({ x: 0, y: 0, width: 10, height: 10 }, pivot, 100, 170).rotation).toBe(
    -90
  );
});

it("旋转角度吸附：按住 ⇧ 按 15° 步进，否则只在直角附近 4° 内吸附", () => {
  expect(snapRotation(52, true)).toBe(45);
  expect(snapRotation(87, false)).toBe(90);
  expect(snapRotation(-178, false)).toBe(-180);
  expect(snapRotation(80, false)).toBe(80);
});

it("多选水平翻转以选区中心为轴镜像位置、切换翻转标记并取反角度；不能翻转的类型不动", () => {
  const left = { id: "left", type: "geometry", x: 0, y: 0, width: 40, height: 40 } as BoardElement;
  const right = {
    id: "right",
    type: "geometry",
    x: 160,
    y: 0,
    width: 40,
    height: 40,
    // 正方形转 90° 外接框不变，选区仍是 x 0~200
    rotation: 90,
    flipX: true,
  } as BoardElement;
  const text = { ...turned, id: "text", rotation: 0, x: 80, y: 0 } as BoardElement;
  const board = setup([left, right, text]);
  const next = flipElements(board, [left, right, text], "horizontal");
  expect(next.map(element => element.id)).toEqual(["left", "right"]);
  // 选区 x 0~200，轴在 100：左块中心 20 → 180，右块中心 180 → 20
  expect(next[0]).toMatchObject({ x: 160, flipX: true });
  expect(next[1]).toMatchObject({ x: 0, rotation: -90 });
  expect(next[1].flipX).toBeUndefined();
});
