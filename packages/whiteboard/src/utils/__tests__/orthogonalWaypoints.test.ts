import { afterEach, describe, expect, it, vi } from "vitest";
import EventEmitter from "eventemitter3";
import { prepareWhiteboardContract } from "@tau/db-schema/content-contracts";

vi.mock("../../components/ArrowElementComponent", () => ({
  default: () => null,
}));

import { createRemovalFixture } from "../../collaboration/__tests__/removal-fixture";
import { ArrowPlugin } from "../../plugins/ArrowPlugin";
import { CopyPastePlugin } from "../../plugins/CopyPastePlugin";
import { ArrowElement, BoardElement, EArrowLineType, EMarkerType, Point } from "../../types";
import { ArrowUtil } from "../ArrowUtil";
import { projectArrow } from "../ArrowProjection";
import { ArrowConnectTracker } from "../ArrowConnectTracker";
import Board from "../../Board";
import { createStandardWhiteboardExtensions } from "../../extensions/builtins";
import { createWhiteboardBinding } from "../../collaboration/binding";
import {
  buildCoMovedArrowWaypointOps,
  collectCoMovedArrowSnapshots,
  dragOrthogonalSegment,
  getDraggableOrthogonalSegments,
  reconcileManualOrthogonalPath,
} from "../orthogonalWaypoints";

const assertStrictlyOrthogonal = (points: readonly Point[]) => {
  expect(points.length).toBeGreaterThanOrEqual(2);
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const isAxisAligned = Math.abs(a.x - b.x) <= 0.5 || Math.abs(a.y - b.y) <= 0.5;
    expect(isAxisAligned).toBe(true);
  }
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups
    .splice(0)
    .reverse()
    .forEach(dispose => dispose());
});

describe("reconcileManualOrthogonalPath", () => {
  it("所有内部点无效时仍保留有限的正交起终点路径", () => {
    const path = reconcileManualOrthogonalPath({
      startPoint: { x: 0, y: 0 },
      endPoint: { x: 200, y: 100 },
      waypoints: [null, {}, { x: Infinity, y: 0 }] as unknown as Point[],
    });
    assertStrictlyOrthogonal(path);
    expect(path[0]).toEqual({ x: 0, y: 0 });
    expect(path.at(-1)).toEqual({ x: 200, y: 100 });
    expect(path.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });

  it("近共线脏点的简化不会累计误差生成斜段", () => {
    const path = reconcileManualOrthogonalPath({
      startPoint: { x: 0, y: 0 },
      endPoint: { x: 200, y: 200 },
      waypoints: [
        { x: 0.4, y: 50 },
        { x: 0.8, y: 100 },
        { x: 1.2, y: 150 },
      ],
    });
    for (let i = 1; i < path.length; i++) {
      expect(path[i].x === path[i - 1].x || path[i].y === path[i - 1].y).toBe(true);
    }
  });
  it("L 形单拐点在单端移动时保留既有拐角方向，两端均漂移时遵从端口法线", () => {
    // 原路径 (0,0) -> (200,0) -> (200,100)，起点下移到 (0,40) 后应保持先横后纵
    const startMoved = reconcileManualOrthogonalPath({
      startPoint: { x: 0, y: 40 },
      endPoint: { x: 200, y: 100 },
      waypoints: [{ x: 200, y: 0 }],
    });
    expect(startMoved).toEqual([
      { x: 0, y: 40 },
      { x: 200, y: 40 },
      { x: 200, y: 100 },
    ]);

    // 两端均漂移时，按 sourceNormal=(0,1)（垂直出边）选择先纵后横
    const bothMoved = reconcileManualOrthogonalPath({
      startPoint: { x: 30, y: 50 },
      endPoint: { x: 260, y: 180 },
      waypoints: [{ x: 200, y: 0 }],
      sourceNormal: { x: 0, y: 1 },
    });
    expect(bothMoved).toEqual([
      { x: 30, y: 50 },
      { x: 30, y: 180 },
      { x: 260, y: 180 },
    ]);
  });

  it("Z 形双拐点在起点垂直对齐到第二个拐点时仍保持严格正交且不退化为斜线", () => {
    // 回归防护：k=2 且 startPoint.y === w[1].y 时，更新 w[0] 不应误导末段方向判定
    const path = reconcileManualOrthogonalPath({
      startPoint: { x: 0, y: 100 },
      endPoint: { x: 200, y: 140 },
      waypoints: [
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ],
    });
    expect(path).toEqual([
      { x: 0, y: 100 },
      { x: 100, y: 100 },
      { x: 100, y: 140 },
      { x: 200, y: 140 },
    ]);
    assertStrictlyOrthogonal(path);
  });

  it("外部脏数据（非正交或重复拐点）仍被兜底修整为严格正交折线", () => {
    const path = reconcileManualOrthogonalPath({
      startPoint: { x: 0, y: 0 },
      endPoint: { x: 200, y: 120 },
      waypoints: [
        { x: 60, y: 30 },
        { x: 60, y: 30 },
        { x: 140, y: 90 },
      ],
    });
    assertStrictlyOrthogonal(path);
    expect(path[0]).toEqual({ x: 0, y: 0 });
    expect(path[path.length - 1]).toEqual({ x: 200, y: 120 });
  });
});

describe("dragOrthogonalSegment 与 getDraggableOrthogonalSegments", () => {
  it("倾斜中心绑定没有出口桩，真实首末段仍可拖动", () => {
    const arrow = {
      source: { marker: EMarkerType.None, connectId: "center" },
      target: { marker: EMarkerType.Arrow, connectId: "center" },
    };
    const points = ArrowUtil.getOrthogonalPoints(
      { x: 0, y: 0 },
      { x: 200, y: 100 },
      "center",
      "center",
      undefined,
      undefined,
      30,
      30
    );
    const flags = ArrowUtil.getOrthogonalStubFlags(arrow, {
      sourceRotation: 30,
      targetRotation: 30,
    });
    const segments = getDraggableOrthogonalSegments(points, flags);
    expect(segments.some(segment => segment.segIndex === 0)).toBe(true);
    expect(segments.some(segment => segment.segIndex === points.length - 2)).toBe(true);
  });
  it.each([0.2, 1, 4])("缩放 %s 时吸附范围保持六个屏幕像素，Alt 可绕过", zoom => {
    const basePoints = [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
    ];
    const targetCoord = 5.5 / zoom;
    expect(dragOrthogonalSegment({ basePoints, segIndex: 0, targetCoord, zoom })).toBeUndefined();
    const unsnapped = dragOrthogonalSegment({
      basePoints,
      segIndex: 0,
      targetCoord,
      zoom,
      skipSnap: true,
    });
    expect(unsnapped?.map(p => p.y)).toEqual([targetCoord, targetCoord]);
    expect(
      getDraggableOrthogonalSegments(
        [
          { x: 0, y: 0 },
          { x: 25 / zoom, y: 0 },
        ],
        { zoom }
      )
    ).toEqual([]);
  });
  it("拖动内部段直接平移顶点，吸附到相邻段后自动折叠多余拐弯，skipSnap 可绕过吸附", () => {
    // U 形：(0,0) -> (100,0) -> (100,80) -> (200,80) -> (200,0) -> (300,0)
    const basePoints: Point[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 80 },
      { x: 200, y: 80 },
      { x: 200, y: 0 },
      { x: 300, y: 0 },
    ];

    // 拖动底边 y=80 到 y=120：无新增拐点
    const moved = dragOrthogonalSegment({
      basePoints,
      segIndex: 2,
      targetCoord: 120,
      zoom: 1,
    });
    expect(moved).toEqual([
      { x: 100, y: 0 },
      { x: 100, y: 120 },
      { x: 200, y: 120 },
      { x: 200, y: 0 },
    ]);

    // 拖近 y=4（在 6px 吸附阈值内对齐到 y=0）：折叠成直线，waypoints 归零为 undefined
    const collapsed = dragOrthogonalSegment({
      basePoints,
      segIndex: 2,
      targetCoord: 4,
      zoom: 1,
    });
    expect(collapsed).toBeUndefined();

    // skipSnap=true（按住 Alt）保留 4px 偏移不吸附
    const unsnapped = dragOrthogonalSegment({
      basePoints,
      segIndex: 2,
      targetCoord: 4,
      zoom: 1,
      skipSnap: true,
    });
    expect(unsnapped).toEqual([
      { x: 100, y: 0 },
      { x: 100, y: 4 },
      { x: 200, y: 4 },
      { x: 200, y: 0 },
    ]);
  });

  it("拖动 0 拐点直线：绑定端口保留出口桩，自由端点直接拐，拖回原位归零", () => {
    const straight: Point[] = [
      { x: 0, y: 100 },
      { x: 200, y: 100 },
    ];

    const boundDetour = dragOrthogonalSegment({
      basePoints: straight,
      segIndex: 0,
      targetCoord: 160,
      sourceNormal: { x: 1, y: 0 },
      targetNormal: { x: -1, y: 0 },
    });
    expect(boundDetour).toEqual([
      { x: 20, y: 100 },
      { x: 20, y: 160 },
      { x: 180, y: 160 },
      { x: 180, y: 100 },
    ]);

    const freeDetour = dragOrthogonalSegment({
      basePoints: straight,
      segIndex: 0,
      targetCoord: 160,
    });
    expect(freeDetour).toEqual([
      { x: 0, y: 160 },
      { x: 200, y: 160 },
    ]);

    // 拖回 y=103（阈值内）吸附回原直线并清空 waypoints
    expect(
      dragOrthogonalSegment({
        basePoints: straight,
        segIndex: 0,
        targetCoord: 103,
      })
    ).toBeUndefined();
  });

  it("回折首段方向与端口外法线相反时不反向插入侵入节点的出口桩", () => {
    // 起点在 (220, 0) 右侧端口法线 (+1, 0)，但首段向左连到 (100, 0)
    const backtracking: Point[] = [
      { x: 220, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 20, y: 100 },
    ];
    const waypoints = dragOrthogonalSegment({
      basePoints: backtracking,
      segIndex: 0,
      targetCoord: 50,
      sourceNormal: { x: 1, y: 0 },
    });
    // 若错误插入桩点会产生 x=200 < 220；不插桩则直接从 x=220 拐向 y=50
    expect(waypoints).toEqual([
      { x: 220, y: 50 },
      { x: 100, y: 50 },
      { x: 100, y: 100 },
    ]);
  });

  it("倾斜端伸出桩与过短段不生成拖拽手柄", () => {
    const withTiltedStart: Point[] = [
      { x: 0, y: 0 }, // 倾斜桩起点（到下一点非轴对齐）
      { x: 14, y: 14 }, // 轴对齐起点
      { x: 24, y: 14 }, // 10px 极短段（< 28px）
      { x: 24, y: 120 }, // 106px 可拖垂直段
      { x: 160, y: 120 }, // 136px 可拖水平末段
    ];
    const segments = getDraggableOrthogonalSegments(withTiltedStart, {
      hasTiltedStart: true,
      zoom: 1,
    });
    expect(segments.map(s => [s.segIndex, s.orientation])).toEqual([
      [2, "vertical"],
      [3, "horizontal"],
    ]);
  });
});

describe("端点绑定与手动路径", () => {
  it("同一节点的 customOffset 换边会清空路径，自由端移动则保留", () => {
    const bus = new EventEmitter();
    let point = { x: 0, y: 50 };
    const tracker = new ArrowConnectTracker(bus, {
      isMoved: () => true,
      currentPoint: () => point,
      zoom: () => 1,
    });
    const detach = tracker.attach();
    const arrow: ArrowElement = {
      id: "edge",
      type: "arrow",
      lineType: EArrowLineType.ORTHOGONAL,
      lineWidth: 2,
      source: {
        marker: EMarkerType.None,
        bindId: "node",
        connectId: "custom",
        customOffset: { u: 1, v: 0.5 },
      },
      target: { marker: EMarkerType.Arrow },
      points: [
        { x: 100, y: 50 },
        { x: 300, y: 150 },
      ],
      waypoints: [
        { x: 200, y: 50 },
        { x: 200, y: 150 },
      ],
    };
    tracker.setAltMode(true);
    bus.emit("tau.arrow.add-closing-elements", {
      element: { id: "node", type: "geometry", x: 0, y: 0, width: 100, height: 100 },
      connectPoints: [],
    });
    const rebound = tracker.getUpdateArrowElement(arrow, point, 0);
    expect(rebound.source.customOffset).toEqual({ u: 0, v: 0.5 });
    expect(rebound.waypoints).toBeUndefined();
    bus.emit("tau.arrow.move-end");
    point = { x: 350, y: 180 };
    expect(tracker.getUpdateArrowElement(arrow, point, 1).waypoints).toEqual(arrow.waypoints);
    detach();
  });

  it("先解绑再回到原端口不会复活旧路径", () => {
    const bus = new EventEmitter();
    let point = { x: 170, y: 200 };
    const tracker = new ArrowConnectTracker(bus, {
      isMoved: () => true,
      currentPoint: () => point,
      zoom: () => 1,
    });
    const detach = tracker.attach();
    const arrow: ArrowElement = {
      id: "edge",
      type: "arrow",
      lineType: EArrowLineType.ORTHOGONAL,
      lineWidth: 2,
      source: { marker: EMarkerType.None, bindId: "node", connectId: "right" },
      target: { marker: EMarkerType.Arrow },
      points: [
        { x: 100, y: 50 },
        { x: 300, y: 150 },
      ],
      waypoints: [
        { x: 200, y: 50 },
        { x: 200, y: 150 },
      ],
    };
    const detached = tracker.getUpdateArrowElement(arrow, point, 0);
    expect(detached.waypoints).toBeUndefined();
    point = { x: 100, y: 50 };
    bus.emit("tau.arrow.add-closing-elements", {
      element: { id: "node" },
      connectPoints: [{ connectId: "right", point }],
    });
    const rebound = tracker.getUpdateArrowElement(detached, point, 0);
    expect(rebound.source).toEqual(arrow.source);
    expect(rebound.waypoints).toBeUndefined();
    detach();
  });
});

describe("正交手动拐点与缓存、投影及协作持久化的端到端契约", () => {
  it("旧客户端沿用同一 contractId，忽略内部拐点且编辑其他属性不会丢失新字段", async () => {
    const f = await createRemovalFixture();
    cleanups.push(f.dispose);
    const legacy = await prepareWhiteboardContract("host.whiteboard", {
      type: "arrow",
      dataVersion: 1,
      structure: { text: "richtext", canBeContained: false },
    });
    expect(f.schema.types.arrow.contractId).toBe(legacy.id);
    const waypoints = [
      { x: 0, y: 200 },
      { x: 200, y: 200 },
    ];
    f.insert({
      id: "compatible",
      type: "arrow",
      lineType: EArrowLineType.ORTHOGONAL,
      lineWidth: 2,
      source: { marker: EMarkerType.None },
      target: { marker: EMarkerType.Arrow },
      points: [
        { x: 0, y: 0 },
        { x: 200, y: 100 },
      ],
      waypoints,
    });
    const board = new Board([], f.board.viewPort, { selectArea: null, selectedElements: [] });
    board.installExtensions(createStandardWhiteboardExtensions());
    const binding = createWhiteboardBinding(f.model, {
      pageId: "page",
      preparedContracts: f.schema.prepared,
      types: {
        ...f.schema.types,
        arrow: {
          ...f.schema.types.arrow,
          dataProperties: f.schema.types.arrow.dataProperties?.filter(key => key !== "waypoints"),
        },
      },
    });
    cleanups.push(() => board.destroy());
    board.attachDocument(binding);
    const arrow = board.children[0] as ArrowElement;
    expect(arrow.contractId).toBe((f.board.children[0] as ArrowElement).contractId);
    expect(arrow.waypoints).toBeUndefined();
    expect(
      ArrowUtil.getCachedOrthogonalPoints(board, () => undefined, arrow).every(
        point => point.y <= 100
      )
    ).toBe(true);
    board.apply({
      type: "set_node",
      path: [0],
      properties: { lineWidth: 2 },
      newProperties: { lineWidth: 3 },
    });
    expect((f.board.children[0] as ArrowElement).waypoints).toEqual(waypoints);
    expect((f.board.children[0] as ArrowElement).points).toEqual(arrow.points);
  });
  it("手动路由不读取障碍包围盒，脏内部点也不阻断缓存与投影", async () => {
    const f = await createRemovalFixture();
    cleanups.push(f.dispose);
    f.insert({
      id: "obstacle",
      type: "geometry",
      geometryType: "rectangle",
      x: 50,
      y: 0,
      width: 50,
      height: 50,
    });
    const arrow: ArrowElement = {
      id: "dirty",
      type: "arrow",
      lineType: EArrowLineType.ORTHOGONAL,
      source: { marker: EMarkerType.None },
      target: { marker: EMarkerType.Arrow },
      lineWidth: 2,
      points: [
        { x: 0, y: 0 },
        { x: 200, y: 100 },
      ],
      waypoints: [null, { x: 100, y: 0 }, { x: 100, y: 100 }] as unknown as Point[],
    };
    const bounds = vi.spyOn(f.board, "getBounds");
    const path = ArrowUtil.getCachedOrthogonalPoints(f.board, () => undefined, arrow);
    assertStrictlyOrthogonal(path);
    expect(bounds).not.toHaveBeenCalled();
    const projected = projectArrow(f.board, arrow, () => undefined) as ArrowElement;
    expect(projected.points).toEqual(arrow.points);
  });
  it("有手动拐点时跳过障碍避障并更新包围盒与自由移动结果", async () => {
    const f = await createRemovalFixture();
    cleanups.push(f.dispose);

    // 放一个障碍物挡在 (0,0)-(200,0) 正中间，验证手动拐点不会触发绕障
    f.insert({
      id: "blocker",
      type: "geometry",
      geometryType: "rectangle",
      x: 80,
      y: -30,
      width: 40,
      height: 100,
    });
    const manualArrow: ArrowElement = {
      id: "arrow-manual",
      type: "arrow",
      lineType: EArrowLineType.ORTHOGONAL,
      source: { marker: EMarkerType.None },
      target: { marker: EMarkerType.Arrow },
      lineWidth: 2,
      points: [
        { x: 0, y: 0 },
        { x: 200, y: 0 },
      ],
      waypoints: [
        { x: 0, y: 120 },
        { x: 200, y: 120 },
      ],
    };
    f.insert(manualArrow);

    const arrow = f.board.children.find(el => el.id === "arrow-manual") as ArrowElement;
    const pts = ArrowUtil.getCachedOrthogonalPoints(
      f.board,
      id => f.board.children.find(el => el.id === id),
      arrow
    );
    expect(pts).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 120 },
      { x: 200, y: 120 },
      { x: 200, y: 0 },
    ]);

    const plugin = new ArrowPlugin();
    expect(plugin.getBounds(f.board, arrow)).toEqual({
      minX: 0,
      minY: 0,
      maxX: 200,
      maxY: 120,
    });

    const moved = plugin.moveElement(f.board, arrow, 30, -20);
    expect(moved?.waypoints).toEqual([
      { x: 30, y: 100 },
      { x: 230, y: 100 },
    ]);
  });

  it("协作文档中 waypoints 支持写入、撤销、重置清空、整体同移与副本平移", async () => {
    const f = await createRemovalFixture();
    cleanups.push(f.dispose);

    const rect = (id: string, x: number): BoardElement => ({
      id,
      type: "geometry",
      geometryType: "rectangle",
      x,
      y: 0,
      width: 100,
      height: 60,
    });
    f.insert(rect("a", 0));
    f.insert(rect("b", 220));
    f.insert({
      id: "edge",
      type: "arrow",
      lineType: EArrowLineType.ORTHOGONAL,
      source: { marker: EMarkerType.None, bindId: "a", connectId: "right" },
      target: { marker: EMarkerType.Arrow, bindId: "b", connectId: "left" },
      lineWidth: 2,
      points: [
        { x: 100, y: 30 },
        { x: 220, y: 30 },
      ],
    });

    // 1) 通过手势写入 waypoints（单条撤销项）
    const edgePath = [2];
    const waypoints: Point[] = [
      { x: 120, y: 30 },
      { x: 120, y: 110 },
      { x: 200, y: 110 },
      { x: 200, y: 30 },
    ];
    f.binding.beginGesture();
    f.board.apply(
      {
        type: "set_node",
        path: edgePath,
        properties: { waypoints: undefined },
        newProperties: { waypoints },
      },
      false
    );
    f.binding.endGesture(true);
    expect((f.board.children[2] as ArrowElement).waypoints).toEqual(waypoints);

    // 2) 撤销后 waypoints 恢复 undefined，重做后还原
    f.binding.undo();
    expect((f.board.children[2] as ArrowElement).waypoints).toBeUndefined();
    f.binding.redo();
    expect((f.board.children[2] as ArrowElement).waypoints).toEqual(waypoints);

    // 3) 绑定双端同移预览与落点提交：刚性平移 waypoints 且不发生二次叠加
    const snapshots = collectCoMovedArrowSnapshots(f.board, [
      f.board.children[0],
      f.board.children[1],
    ]);
    expect(snapshots).toHaveLength(1);
    const shiftedNodeA = { ...f.board.children[0], x: 50, y: 40 };
    const shiftedNodeB = { ...f.board.children[1], x: 270, y: 40 };
    const previewEdge = projectArrow(
      f.board,
      f.board.children[2],
      id => (id === "a" ? shiftedNodeA : id === "b" ? shiftedNodeB : undefined),
      [shiftedNodeA, shiftedNodeB, f.board.children[2]]
    ) as ArrowElement;
    expect(previewEdge.waypoints).toEqual(waypoints.map(p => ({ x: p.x + 50, y: p.y + 40 })));

    const coMovedOps = buildCoMovedArrowWaypointOps(f.board, snapshots, 50, 40);
    f.board.apply(
      [
        {
          type: "set_node",
          path: [0],
          properties: { x: 0, y: 0 },
          newProperties: { x: 50, y: 40 },
        },
        {
          type: "set_node",
          path: [1],
          properties: { x: 220, y: 0 },
          newProperties: { x: 270, y: 40 },
        },
        ...coMovedOps,
      ],
      true
    );
    expect((f.board.children[2] as ArrowElement).waypoints).toEqual(
      waypoints.map(p => ({ x: p.x + 50, y: p.y + 40 }))
    );

    // 4) 复制绑定双端与连线：副本同步平移 waypoints
    await new CopyPastePlugin().duplicate(f.board, [f.board.children[0], f.board.children[1]]);
    const copiedArrow = f.board.selection.selectedElements.find(
      el => el.type === "arrow"
    ) as ArrowElement;
    expect(copiedArrow.waypoints).toEqual(
      waypoints.map(p => ({ x: p.x + 50 + 16, y: p.y + 40 + 16 }))
    );

    // 5) 重置自动路由（waypoints: undefined）从协作数据层彻底 unset
    const latestEdge = f.board.children.find(el => el.id === "edge") as ArrowElement;
    const latestIndex = f.board.children.findIndex(el => el.id === "edge");
    f.board.apply(
      {
        type: "set_node",
        path: [latestIndex],
        properties: { waypoints: latestEdge.waypoints },
        newProperties: { waypoints: undefined },
      },
      true
    );
    expect((f.board.children[latestIndex] as ArrowElement).waypoints).toBeUndefined();
    const stored = f.model.read().pages[0].children.find(node => node.id === "edge");
    if (!stored) throw new Error("重置删除了箭头身份");
    expect(Object.hasOwn(stored.data, "waypoints")).toBe(false);
  });
});
