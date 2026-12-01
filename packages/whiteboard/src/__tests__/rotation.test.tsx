import { afterEach, expect, it } from "vitest";
import Board from "../Board";
import { createDocumentExtension, createStandardWhiteboardExtensions } from "../extensions";
import { CommonPlugin, type CommonElement } from "../plugins/CommonPlugin";
import { ARROW_CONNECT_ID } from "../constants/arrow";
import { EHandlerPosition } from "../types/resize";
import { PointUtil } from "../utils/PointUtil";
import { flipElements, getRotateTargets } from "../utils/ElementEditUtil";
import { AudioPlugin } from "../plugins/AudioPlugin";
import { WhiteboardPlugin } from "../plugins/WhiteboardPlugin";
import { AUDIO_CARD_HEIGHT } from "../constants/audio";
import { WHITEBOARD_CARD_HEIGHT } from "../components/WhiteboardCard";
import { ColumnUtil } from "../utils/ColumnUtil";
import { FrameUtil } from "../utils/FrameUtil";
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

// 回归：音频按画布 X 轴缩放、嵌入白板丢弃 Y 位移，都会让旋转后的对侧锚点漂移。
it.each(["audio", "whiteboard"] as const)("旋转后的 %s 沿自身方向加宽且对侧不动", type => {
  const height = type === "audio" ? AUDIO_CARD_HEIGHT : WHITEBOARD_CARD_HEIGHT;
  const origin = {
    ...turned,
    type,
    x: 100,
    y: 100,
    width: 300,
    height,
    src: "https://example.com/audio.mp3",
    name: "Board",
    maxWidth: 300,
    maxHeight: height,
    resized: true,
  };
  const board = setup([origin]);
  const plugin = type === "audio" ? new AudioPlugin() : new WhiteboardPlugin();
  board.addPlugin(plugin);
  plugin.originResizeElement = origin;
  const start = { x: 250, y: 100 + height / 2 + 150 };
  const end = { x: start.x, y: start.y + 50 };
  if (plugin instanceof WhiteboardPlugin)
    plugin.onResize(board, { ...origin, type: "whiteboard" }, EHandlerPosition.Right, start, end);
  else plugin.onResize(board, origin, EHandlerPosition.Right, start, end);
  const next = board.children[0] as CommonElement;
  expect(next.width).toBeCloseTo(350);
  expect(next.height).toBe(height);
  const anchor = rotatePoint({ x: next.x, y: next.y + next.height / 2 }, boxCenter(next), 90);
  expect(anchor.x).toBeCloseTo(250);
  expect(anchor.y).toBeCloseTo(100 + height / 2 - 150);
});

it.each([1000, -350])("音频缩放遇到宽度限制或越过对侧时仍守住锚点，位移=%s", delta => {
  const origin = {
    ...turned,
    type: "audio",
    src: "https://example.com/audio.mp3",
    x: 100,
    y: 100,
    width: 300,
    height: AUDIO_CARD_HEIGHT,
  };
  const board = setup([origin]);
  const plugin = new AudioPlugin();
  board.addPlugin(plugin);
  plugin.originResizeElement = origin;
  const start = { x: 250, y: 100 + origin.height / 2 + 150 };
  plugin.onResize(board, origin, EHandlerPosition.Right, start, { x: start.x, y: start.y + delta });
  const next = board.children[0] as CommonElement;
  const requested = Math.abs(origin.width + delta);
  if (delta > 0) expect(next.width).toBeLessThan(requested);
  else expect(next.width).toBeGreaterThan(requested);
  const anchor = rotatePoint(
    { x: next.x + (delta < -origin.width ? next.width : 0), y: next.y + next.height / 2 },
    boxCenter(next),
    90
  );
  expect(anchor.x).toBeCloseTo(250);
  expect(anchor.y).toBeCloseTo(100 + origin.height / 2 - 150);
});

// 回归：分栏的派生坐标曾被当成自由坐标提交，刷新排版后只剩角度或镜像标记。
it("分栏成员允许原地变换，但拒绝多选位置变换", () => {
  const image = { id: "a", type: "image", x: 0, y: 0, width: 80, height: 50 } as BoardElement;
  const column = ColumnUtil.layoutColumn({
    ...ColumnUtil.createColumn(100, 100, 300),
    children: [image, { ...image, id: "b" }],
  });
  const board = setup([column]);
  const elements = column.children;
  expect(getRotateTargets(board, elements)).toEqual([]);
  expect(flipElements(board, elements, "vertical")).toEqual([]);
  expect(
    board.extensions?.isCommandEnabled("tau.arrange.flip-vertical", { elementIds: ["a", "b"] })
  ).toBe(false);
  expect(getRotateTargets(board, elements.slice(0, 1)).map(element => element.id)).toEqual(["a"]);
  expect(
    board.extensions?.isCommandEnabled("tau.arrange.flip-vertical", { elementIds: ["a"] })
  ).toBe(true);
});

it.each(["full", "partial"] as const)("画框按旋转后外接矩形判定 %s 收纳", policy => {
  const element = {
    ...turned,
    type: "image",
    x: 10,
    y: 10,
    width: 200,
    height: 20,
  } as BoardElement;
  const board = setup([element]);
  const frame = { ...FrameUtil.createFrame(0, 0, 220, 40), padding: 0, containmentPolicy: policy };
  // 原框完全在画框内；旋转后 y=-80~120，和画框的重叠不足一半。
  expect(board.capabilityService.isElementInContainer(frame, element)).toBe(false);
  expect(board.capabilityService.isElementInContainer(frame, { ...element, rotation: 0 })).toBe(
    true
  );
});
