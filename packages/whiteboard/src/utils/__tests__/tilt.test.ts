import { describe, expect, it } from "vitest";
import { EHandlerPosition } from "../../types/resize";
import { getResizedBBox } from "../common";
import { hitTilted, keepAnchor, rotatePoint, tiltOf, tiltedBounds } from "../tilt";
import { getCustomConnectCandidate } from "../ConnectPointUtil";
import { ArrowUtil } from "../ArrowUtil";
import { ARROW_CONNECT_ID } from "../../constants";

const box = { x: 0, y: 0, width: 100, height: 40 };

describe("小角度倾斜几何", () => {
  it("90° 倾斜的外接框是宽高互换后绕中心放置", () => {
    // 手算：中心 (50,20)，转 90° 后宽 40 高 100
    const bounds = tiltedBounds(box, 90);
    expect(bounds.minX).toBeCloseTo(30);
    expect(bounds.maxX).toBeCloseTo(70);
    expect(bounds.minY).toBeCloseTo(-30);
    expect(bounds.maxY).toBeCloseTo(70);
  });

  it("外接框的空角不算命中，倾斜后的矩形内才算", () => {
    expect(hitTilted(box, 10, { x: 1, y: 1 })).toBe(false);
    expect(hitTilted(box, 10, { x: 50, y: 20 })).toBe(true);
  });

  it("拖动倾斜元素的右下角时，左上角在画布上保持不动", () => {
    const degrees = 12;
    const fixedBefore = rotatePoint({ x: 0, y: 0 }, { x: 50, y: 20 }, degrees);
    const next = getResizedBBox(
      box,
      EHandlerPosition.BottomRight,
      { x: 100, y: 40 },
      { x: 160, y: 90 }
    );
    const moved = keepAnchor(box, next, { x: 0, y: 0 }, { x: next.x, y: next.y }, degrees);
    const fixedAfter = rotatePoint(
      { x: moved.x, y: moved.y },
      { x: moved.x + moved.width / 2, y: moved.y + moved.height / 2 },
      degrees
    );
    expect(moved.width).toBe(160);
    expect(fixedAfter.x).toBeCloseTo(fixedBefore.x);
    expect(fixedAfter.y).toBeCloseTo(fixedBefore.y);
  });

  it("未声明倾斜的元素忽略 rotation，越界角度按上限截断", () => {
    expect(tiltOf({ rotation: 8 }, undefined)).toBe(0);
    expect(tiltOf({ rotation: 40 }, 12)).toBe(12);
    expect(tiltOf({ rotation: -40 }, 12)).toBe(-12);
  });

  it("自定义连接点在倾斜元素上落在倾斜后的边上，比例位置按元素自身方向记", () => {
    // 中心 (50,20)，顺时针转 90° 后右边中点 (100,20) 落到 (50,70)；鼠标从正下方靠近
    const candidate = getCustomConnectCandidate(
      { id: "a", type: "acme.tilted", ...box },
      { x: 50, y: 74 },
      1,
      90
    )!;
    expect(candidate.customOffset.u).toBeCloseTo(1);
    expect(candidate.customOffset.v).toBeCloseTo(0.5);
    expect(candidate.point.x).toBeCloseTo(50);
    expect(candidate.point.y).toBeCloseTo(70);
  });

  it("正交线从倾斜元素的边上出发时，首段沿倾斜后的边缘法线伸出", () => {
    // 右边转 90° 后朝下：首段应从起点竖直向下，未倾斜的终点仍按原规则水平进入
    const points = ArrowUtil.getOrthogonalPoints(
      { x: 50, y: 70 },
      { x: 300, y: 200 },
      ARROW_CONNECT_ID.RIGHT,
      ARROW_CONNECT_ID.LEFT,
      undefined,
      undefined,
      90,
      0
    );
    expect(points[0]).toEqual({ x: 50, y: 70 });
    expect(points[1].x).toBeCloseTo(50);
    expect(points[1].y).toBeGreaterThan(70);
    const last = points.at(-1)!,
      beforeLast = points.at(-2)!;
    expect(last).toEqual({ x: 300, y: 200 });
    expect(beforeLast.y).toBe(200);
  });

  it("两端都未倾斜时正交线与原规则一致", () => {
    const args = [
      { x: 0, y: 0 },
      { x: 200, y: 100 },
      ARROW_CONNECT_ID.RIGHT,
      ARROW_CONNECT_ID.LEFT,
    ] as const;
    expect(ArrowUtil.getOrthogonalPoints(...args)).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 200, y: 100 },
    ]);
  });
});
