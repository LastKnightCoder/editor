import { describe, expect, it } from "vitest";
import { ARROW_CONNECT_ID } from "../../constants";
import type { ElementBounds, Point } from "../../types";
import { ArrowUtil } from "../ArrowUtil";

function segmentHitsRectInterior(a: Point, b: Point, rect: ElementBounds, eps = 0.5): boolean {
  if (Math.abs(a.y - b.y) <= eps) {
    const y = (a.y + b.y) / 2;
    if (y <= rect.minY + eps || y >= rect.maxY - eps) return false;
    return Math.max(a.x, b.x) > rect.minX + eps && Math.min(a.x, b.x) < rect.maxX - eps;
  }
  if (Math.abs(a.x - b.x) <= eps) {
    const x = (a.x + b.x) / 2;
    if (x <= rect.minX + eps || x >= rect.maxX - eps) return false;
    return Math.max(a.y, b.y) > rect.minY + eps && Math.min(a.y, b.y) < rect.maxY - eps;
  }
  return false;
}

function expectOrthogonalAndClear(points: Point[], rects: ElementBounds[]) {
  expect(points.length).toBeGreaterThanOrEqual(2);
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const isOrtho = Math.abs(a.x - b.x) <= 0.5 || Math.abs(a.y - b.y) <= 0.5;
    expect(isOrtho).toBe(true);
    for (const rect of rects) {
      expect(segmentHitsRectInterior(a, b, rect)).toBe(false);
    }
  }
}

describe("正交线避障路由", () => {
  it("顺向且无障碍时保持原有对称 Z 型路径", () => {
    const sourceBounds = { minX: 0, minY: 0, maxX: 100, maxY: 60 };
    const targetBounds = { minX: 300, minY: 100, maxX: 400, maxY: 160 };
    const points = ArrowUtil.getOrthogonalPoints(
      { x: 100, y: 30 },
      { x: 300, y: 130 },
      ARROW_CONNECT_ID.RIGHT,
      ARROW_CONNECT_ID.LEFT,
      undefined,
      undefined,
      0,
      0,
      { sourceBounds, targetBounds, obstacles: [] }
    );
    expect(points).toEqual([
      { x: 100, y: 30 },
      { x: 200, y: 30 },
      { x: 200, y: 130 },
      { x: 300, y: 130 },
    ]);
  });

  it("反向连接（右端连左侧元素左端）自动绕开起止元素自身内部", () => {
    const sourceBounds = { minX: 300, minY: 100, maxX: 400, maxY: 180 };
    const targetBounds = { minX: 40, minY: 100, maxX: 140, maxY: 180 };
    const points = ArrowUtil.getOrthogonalPoints(
      { x: 400, y: 140 },
      { x: 40, y: 140 },
      ARROW_CONNECT_ID.RIGHT,
      ARROW_CONNECT_ID.LEFT,
      undefined,
      undefined,
      0,
      0,
      { sourceBounds, targetBounds, obstacles: [] }
    );
    expect(points[0]).toEqual({ x: 400, y: 140 });
    expect(points.at(-1)).toEqual({ x: 40, y: 140 });
    // 首段向右伸出，不逆行穿回源元素
    expect(points[1].x).toBeGreaterThan(400);
    expectOrthogonalAndClear(points, [sourceBounds, targetBounds]);
  });

  it("路径中间存在障碍物时自动绕行且不穿透起止元素与中间障碍", () => {
    const sourceBounds = { minX: 0, minY: 100, maxX: 100, maxY: 180 };
    const obstacle = { minX: 180, minY: 70, maxX: 280, maxY: 210 };
    const targetBounds = { minX: 360, minY: 100, maxX: 460, maxY: 180 };
    const points = ArrowUtil.getOrthogonalPoints(
      { x: 100, y: 140 },
      { x: 360, y: 140 },
      ARROW_CONNECT_ID.RIGHT,
      ARROW_CONNECT_ID.LEFT,
      undefined,
      undefined,
      0,
      0,
      { sourceBounds, targetBounds, obstacles: [obstacle] }
    );
    expect(points[0]).toEqual({ x: 100, y: 140 });
    expect(points.at(-1)).toEqual({ x: 360, y: 140 });
    expectOrthogonalAndClear(points, [sourceBounds, obstacle, targetBounds]);
  });

  it("两张障碍卡之间存在走廊时优先走干净通道且拐弯最少", () => {
    const sourceBounds = { minX: 0, minY: 100, maxX: 100, maxY: 160 };
    const upperObs = { minX: 160, minY: 0, maxX: 260, maxY: 110 };
    const lowerObs = { minX: 160, minY: 180, maxX: 260, maxY: 320 };
    const targetBounds = { minX: 320, minY: 100, maxX: 420, maxY: 160 };
    const points = ArrowUtil.getOrthogonalPoints(
      { x: 100, y: 130 },
      { x: 320, y: 130 },
      ARROW_CONNECT_ID.RIGHT,
      ARROW_CONNECT_ID.LEFT,
      undefined,
      undefined,
      0,
      0,
      { sourceBounds, targetBounds, obstacles: [upperObs, lowerObs] }
    );
    expectOrthogonalAndClear(points, [sourceBounds, upperObs, lowerObs, targetBounds]);
    // 穿过中间走廊只需直线或极少拐弯，不会绕大外圈
    expect(points.every(p => p.y > 100 && p.y < 190)).toBe(true);
  });

  it("起止元素严重重叠时仍平稳返回合法折线而不异常", () => {
    const overlap = { minX: 0, minY: 0, maxX: 200, maxY: 200 };
    const points = ArrowUtil.getOrthogonalPoints(
      { x: 100, y: 100 },
      { x: 120, y: 120 },
      ARROW_CONNECT_ID.RIGHT,
      ARROW_CONNECT_ID.LEFT,
      undefined,
      undefined,
      0,
      0,
      { sourceBounds: overlap, targetBounds: overlap, obstacles: [overlap] }
    );
    expect(points[0]).toEqual({ x: 100, y: 100 });
    expect(points.at(-1)).toEqual({ x: 120, y: 120 });
  });
});
