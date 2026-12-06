import { afterEach, describe, expect, it, vi } from "vitest";

// Board.tsx 的导入链会拉到依赖 Electron bridge 的模块，在无 bridge 的 jsdom 环境下会抛错。

// ArrowPlugin 顶层会引入 ArrowElementComponent（拉入 @tau/editor 等重组件），
// 命中测试不需要渲染，直接 mock 掉以保持单测轻量。
vi.mock("../../components/ArrowElementComponent", () => ({
  default: () => null,
}));

import Board from "../../Board";
import {
  ArrowElement,
  EArrowLineType,
  EMarkerType,
  Point,
  Selection,
  type ContextMenuContext,
} from "../../types";
import { ArrowUtil } from "../../utils";
import { ArrowPlugin } from "../ArrowPlugin";

const createArrow = (
  points: Point[],
  midPoint?: Point,
  overrides: Partial<ArrowElement> = {}
): ArrowElement => ({
  id: "arrow-1",
  type: "arrow",
  lineType: EArrowLineType.STRAIGHT,
  source: { marker: EMarkerType.None },
  target: { marker: EMarkerType.None },
  lineWidth: 2,
  points,
  ...(midPoint ? { midPoint } : {}),
  ...overrides,
});

const selectArea = (x1: number, y1: number, x2: number, y2: number): Selection["selectArea"] => ({
  anchor: { x: x1, y: y1 },
  focus: { x: x2, y: y2 },
});

const plugin = new ArrowPlugin();
const stubBoard = {} as unknown as Board;

describe("手动正交路径的选择与编辑边界", () => {
  const boards: Board[] = [];
  afterEach(() => boards.splice(0).forEach(board => board.destroy()));
  function setup() {
    const arrow = createArrow(
      [
        { x: 0, y: 0 },
        { x: 200, y: 0 },
      ],
      undefined,
      {
        lineType: EArrowLineType.ORTHOGONAL,
        waypoints: [
          { x: 0, y: 200 },
          { x: 200, y: 200 },
        ],
      }
    );
    const board = new Board(
      [arrow],
      { minX: 0, minY: 0, width: 800, height: 600, zoom: 1 },
      { selectArea: null, selectedElements: [arrow] }
    );
    board.addPlugin(plugin);
    boards.push(board);
    const context: ContextMenuContext = {
      board,
      targetElements: [arrow],
      selectedElements: [arrow],
      hitElements: [arrow],
      viewPortPoint: { x: 100, y: 200 },
      clientX: 100,
      clientY: 200,
      isHitSelected: true,
    };
    return { board, arrow, context };
  }
  it("只框选远离端点的手动内部段仍能选中，包围盒包含该段", () => {
    const { board, arrow } = setup();
    expect(plugin.getBounds(board, arrow).maxY).toBe(200);
    expect(plugin.isElementSelected(board, arrow, selectArea(80, 180, 120, 220))).toBe(true);
  });
  it("只读或锁定时不提供重置，菜单打开后的锁定也不能被旧回调绕过", () => {
    const { board, arrow, context } = setup();
    const reset = plugin
      .getContextMenu(context)
      .find(item => item.key === "reset-orthogonal-route")!;
    board.apply(
      { type: "set_node", path: [0], properties: {}, newProperties: { locked: true } },
      false
    );
    reset.onSelect?.(context);
    expect(board.children[0].waypoints).toEqual(arrow.waypoints);
    expect(
      plugin
        .getContextMenu({ ...context, targetElements: board.children })
        .some(item => item.key === reset.key)
    ).toBe(false);
    board.readonly = true;
    expect(plugin.getContextMenu(context).some(item => item.key === reset.key)).toBe(false);
  });
});

describe("ArrowUtil.getQuadraticControlPoint", () => {
  it("由 midPoint 反推二次贝塞尔控制点", () => {
    const start = { x: 0, y: 0 };
    const end = { x: 100, y: 0 };
    const mid = { x: 50, y: 40 };

    const control = ArrowUtil.getQuadraticControlPoint(start, end, mid);

    // control = 2·mid − 0.5·(start + end) = (100,80) − (50,0) = (50,80)
    expect(control).toEqual({ x: 50, y: 80 });
  });

  it("使曲线在 t=0.5 处经过 midPoint", () => {
    const start = { x: 0, y: 0 };
    const end = { x: 100, y: 0 };
    const mid = { x: 50, y: 40 };
    const control = ArrowUtil.getQuadraticControlPoint(start, end, mid);

    // B(0.5) = 0.25·start + 0.5·control + 0.25·end
    const t = 0.5;
    const pointAtHalf = {
      x: (1 - t) ** 2 * start.x + 2 * (1 - t) * t * control.x + t ** 2 * end.x,
      y: (1 - t) ** 2 * start.y + 2 * (1 - t) * t * control.y + t ** 2 * end.y,
    };

    expect(pointAtHalf).toEqual(mid);
  });
});

describe("ArrowPlugin.getBounds", () => {
  it("无 midPoint 时包围盒仅由端点构成", () => {
    const arrow = createArrow([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ]);

    expect(plugin.getBounds(stubBoard, arrow)).toEqual({
      minX: 0,
      minY: 0,
      maxX: 100,
      maxY: 0,
    });
  });

  it("midPoint 在两端点连线上时不膨胀包围盒", () => {
    const arrow = createArrow(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      { x: 50, y: 0 }
    );

    expect(plugin.getBounds(stubBoard, arrow)).toEqual({
      minX: 0,
      minY: 0,
      maxX: 100,
      maxY: 0,
    });
  });

  it("midPoint 偏离连线时包围盒包含贝塞尔控制点以覆盖弓背", () => {
    // start=(0,0), end=(100,0), midPoint=(50,40) → 控制点=(50,80)
    // 曲线弓背最远点在 t=0.5 处，即 (50,40)；包围盒需覆盖该点
    const arrow = createArrow(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      { x: 50, y: 40 }
    );

    const bounds = plugin.getBounds(stubBoard, arrow);

    // 包围盒必须包含控制点 (50,80)（曲线必落在凸包内）
    expect(bounds).toEqual({ minX: 0, minY: 0, maxX: 100, maxY: 80 });

    // 弓背最远点 (50,40) 必须落入包围盒，否则空间索引预筛选会将其过滤
    expect(50 >= bounds.minX && 50 <= bounds.maxX && 40 >= bounds.minY && 40 <= bounds.maxY).toBe(
      true
    );
  });
});

describe("ArrowPlugin.isElementSelected", () => {
  it("框选罩住弓背但不含端点时应选中弯曲箭头", () => {
    // 端点在 y=0，弓背向下凸到 y=40；框选只覆盖弓背区域
    const arrow = createArrow(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      { x: 50, y: 40 }
    );

    const result = plugin.isElementSelected(stubBoard, arrow, selectArea(30, 20, 70, 50));

    expect(result).toBe(true);
  });

  it("框选与箭头完全不相交时不选中", () => {
    const arrow = createArrow(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      { x: 50, y: 40 }
    );

    const result = plugin.isElementSelected(stubBoard, arrow, selectArea(200, 200, 300, 300));

    expect(result).toBe(false);
  });

  it("直线箭头框选罩住中段时仍可选中（回归保护）", () => {
    // midPoint 在连线上，不应改变原有框选行为
    const arrow = createArrow(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      { x: 50, y: 0 }
    );

    const result = plugin.isElementSelected(stubBoard, arrow, selectArea(30, -5, 70, 5));

    expect(result).toBe(true);
  });
});

describe("倾斜元素绑定的正交线", () => {
  const boards: Board[] = [];
  afterEach(() => boards.splice(0).forEach(board => board.destroy()));
  const setup = () => {
    const source = {
      id: "source",
      type: "tilted",
      x: 0,
      y: 0,
      width: 100,
      height: 40,
      rotation: 30,
    };
    const arrow = createArrow(
      [
        { x: 50 + 50 * Math.cos(Math.PI / 6), y: 45 },
        { x: 50, y: 200 },
      ],
      undefined,
      {
        lineType: EArrowLineType.ORTHOGONAL,
        source: { marker: EMarkerType.None, bindId: source.id, connectId: "right" },
      }
    );
    const board = new Board(
      [source, arrow],
      { minX: 0, minY: 0, width: 800, height: 600, zoom: 1 },
      { selectedElements: [], selectArea: null }
    );
    board.addPlugin({ name: "tilted", getRotation: (_board, element) => element.rotation });
    board.addPlugin(plugin);
    boards.push(board);
    return { board, arrow };
  };

  it("命中和导出的外框、框选均覆盖实际绘制的伸出段", () => {
    const { board, arrow } = setup();
    const path = ArrowUtil.getArrowPath({
      lineType: arrow.lineType,
      points: arrow.points,
      sourceMarker: arrow.source.marker,
      targetMarker: arrow.target.marker,
      sourceConnectId: arrow.source.connectId,
      sourceRotation: 30,
    });
    const vertices = [...path.matchAll(/[ML]\s+([-\d.]+)\s+([-\d.]+)/g)].map(match => ({
      x: Number(match[1]),
      y: Number(match[2]),
    }));
    expect(vertices.length).toBeGreaterThan(0);
    const bounds = plugin.getBounds(board, arrow);
    for (const point of vertices) {
      expect(point.x).toBeGreaterThanOrEqual(bounds.minX);
      expect(point.x).toBeLessThanOrEqual(bounds.maxX);
      expect(point.y).toBeGreaterThanOrEqual(bounds.minY);
      expect(point.y).toBeLessThanOrEqual(bounds.maxY);
    }
    const a = vertices[1],
      b = vertices[2];
    const x = (a.x + b.x) / 2,
      y = (a.y + b.y) / 2;
    expect(plugin.isElementSelected(board, arrow, selectArea(x - 1, y - 1, x + 1, y + 1))).toBe(
      true
    );
  });

  it("绑定元素角度变化或被删除后，几何查询不继续使用旧元素", () => {
    const { board, arrow } = setup();
    const tilted = plugin.getBounds(board, arrow);
    board.apply({
      type: "set_node",
      path: [0],
      properties: { rotation: 30 },
      newProperties: { rotation: 0 },
    });
    expect(plugin.getBounds(board, arrow).maxX).toBeLessThan(tilted.maxX);
    board.apply({ type: "remove_node", path: [0], node: board.children[0] });
    expect(plugin.getBounds(board, arrow).maxX).toBe(
      Math.max(...arrow.points.map(point => point.x))
    );
  });
});
