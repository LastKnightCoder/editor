import type { ArrowElement, Board, BoardElement, Operation, Point } from "../types";
import { EArrowLineType } from "../types";
import { BoardUtil } from "./BoardUtil";
import { PathUtil } from "./PathUtil";
import { simplifyOrthogonalPoints } from "./orthogonalRouter";

const EPS = 0.5;
const DEFAULT_END_STUB = 20;
const MIN_INTERIOR_HANDLE_SCREEN_LENGTH = 18;
const MIN_END_HANDLE_SCREEN_LENGTH = 28;
const SNAP_SCREEN_THRESHOLD = 6;

export type OrthogonalSegmentOrientation = "horizontal" | "vertical";

export interface DraggableOrthogonalSegment {
  segIndex: number;
  orientation: OrthogonalSegmentOrientation;
  midpoint: Point;
  length: number;
}

export interface ReconcileManualOrthogonalParams {
  startPoint: Point;
  endPoint: Point;
  waypoints: readonly Point[];
  sourceNormal?: Point | null;
  targetNormal?: Point | null;
}

export interface DragOrthogonalSegmentParams {
  basePoints: readonly Point[];
  segIndex: number;
  targetCoord: number;
  hasTiltedStart?: boolean;
  hasTiltedEnd?: boolean;
  sourceNormal?: Point | null;
  targetNormal?: Point | null;
  zoom?: number;
  skipSnap?: boolean;
}

export interface CoMovedArrowSnapshot {
  id: string;
  points: Point[];
  waypoints: Point[];
}

const isFinitePoint = (pt: unknown): pt is Point =>
  !!pt &&
  typeof pt === "object" &&
  typeof (pt as Point).x === "number" &&
  typeof (pt as Point).y === "number" &&
  Number.isFinite((pt as Point).x) &&
  Number.isFinite((pt as Point).y);

const samePoint = (a: Point, b: Point): boolean =>
  Math.abs(a.x - b.x) <= EPS && Math.abs(a.y - b.y) <= EPS;

const manhattan = (a: Point, b: Point): number => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

export function sanitizeOrthogonalWaypoints(value: unknown): Point[] {
  const result: Point[] = [];
  if (!Array.isArray(value)) return result;
  for (const pt of value) {
    if (!isFinitePoint(pt)) continue;
    const prev = result[result.length - 1];
    if (prev && samePoint(prev, pt)) continue;
    result.push({ x: pt.x, y: pt.y });
  }
  return result;
}

export function projectManualWaypoints(
  value: unknown,
  before: readonly Point[],
  after: readonly Point[]
): Point[] {
  const waypoints = sanitizeOrthogonalWaypoints(value);
  if (before.length !== 2 || after.length !== 2) return waypoints;
  const dx = after[0].x - before[0].x,
    dy = after[0].y - before[0].y;
  const endDx = after[1].x - before[1].x,
    endDy = after[1].y - before[1].y;
  if (Math.abs(dx - endDx) > EPS || Math.abs(dy - endDy) > EPS) return waypoints;
  return waypoints.map(point => ({ x: point.x + dx, y: point.y + dy }));
}

function chooseSingleCorner(
  startPoint: Point,
  endPoint: Point,
  corner: Point,
  sourceNormal?: Point | null,
  targetNormal?: Point | null
): Point {
  const hv: Point = { x: endPoint.x, y: startPoint.y };
  const vh: Point = { x: startPoint.x, y: endPoint.y };

  if (Math.abs(corner.y - startPoint.y) <= EPS && Math.abs(corner.x - endPoint.x) <= EPS) {
    return hv;
  }
  if (Math.abs(corner.x - startPoint.x) <= EPS && Math.abs(corner.y - endPoint.y) <= EPS) {
    return vh;
  }
  // 单端移动时优先保持与未动端的共线关系，避免拐角方向翻转
  if (Math.abs(corner.x - endPoint.x) <= EPS || Math.abs(corner.y - startPoint.y) <= EPS) {
    return hv;
  }
  if (Math.abs(corner.y - endPoint.y) <= EPS || Math.abs(corner.x - startPoint.x) <= EPS) {
    return vh;
  }
  if (sourceNormal) {
    if (Math.abs(sourceNormal.x) > 0.5) return hv;
    if (Math.abs(sourceNormal.y) > 0.5) return vh;
  }
  if (targetNormal) {
    if (Math.abs(targetNormal.y) > 0.5) return hv;
    if (Math.abs(targetNormal.x) > 0.5) return vh;
  }
  return manhattan(hv, corner) <= manhattan(vh, corner) ? hv : vh;
}

/** 保证任意相邻两点轴对齐；非正交脏数据补插一个直角拐点 */
function ensureOrthogonalPolyline(points: readonly Point[], preferVerticalFirst: boolean): Point[] {
  if (points.length <= 1) return points.map(p => ({ x: p.x, y: p.y }));
  const out: Point[] = [{ x: points[0].x, y: points[0].y }];
  for (let i = 1; i < points.length; i++) {
    const prev = out[out.length - 1];
    const curr = points[i];
    if (prev.x !== curr.x && prev.y !== curr.y) {
      out.push(preferVerticalFirst ? { x: prev.x, y: curr.y } : { x: curr.x, y: prev.y });
    }
    out.push({ x: curr.x, y: curr.y });
  }
  return out;
}

/**
 * 将持久化手动拐点与当前起终点正交重对齐：
 * 保持内部手动段坐标不变，只伸缩首末两段以适应绑定节点移动。
 */
export function reconcileManualOrthogonalPath(params: ReconcileManualOrthogonalParams): Point[] {
  const { startPoint, endPoint, waypoints, sourceNormal, targetNormal } = params;
  const clean = sanitizeOrthogonalWaypoints(waypoints);
  if (clean.length === 0) {
    return simplifyOrthogonalPoints(
      ensureOrthogonalPolyline([startPoint, endPoint], !!sourceNormal?.y),
      0
    );
  }

  if (clean.length === 1) {
    const corner = chooseSingleCorner(startPoint, endPoint, clean[0], sourceNormal, targetNormal);
    return simplifyOrthogonalPoints([startPoint, corner, endPoint], 0);
  }

  // 在修改首末拐点前先判定原首末内部段方向，避免 k=2 且首端对齐到 w[1] 后丢失原方向
  const firstVertical = Math.abs(clean[0].x - clean[1].x) <= EPS;
  const firstHorizontal = !firstVertical && Math.abs(clean[0].y - clean[1].y) <= EPS;
  const lastIdx = clean.length - 1;
  const lastVertical = Math.abs(clean[lastIdx - 1].x - clean[lastIdx].x) <= EPS;
  const lastHorizontal = !lastVertical && Math.abs(clean[lastIdx - 1].y - clean[lastIdx].y) <= EPS;

  const adjusted = clean.map(p => ({ x: p.x, y: p.y }));
  if (firstVertical) {
    adjusted[0] = { x: adjusted[0].x, y: startPoint.y };
  } else if (firstHorizontal) {
    adjusted[0] = { x: startPoint.x, y: adjusted[0].y };
  }

  if (lastVertical) {
    adjusted[lastIdx] = { x: adjusted[lastIdx].x, y: endPoint.y };
  } else if (lastHorizontal) {
    adjusted[lastIdx] = { x: endPoint.x, y: adjusted[lastIdx].y };
  }

  const preferVerticalFirst = !!sourceNormal && Math.abs(sourceNormal.y) > 0.5;
  const orthogonal = ensureOrthogonalPolyline(
    [startPoint, ...adjusted, endPoint],
    preferVerticalFirst
  );
  return simplifyOrthogonalPoints(orthogonal, 0);
}

/** 提取可拖拽的轴对齐段（排除倾斜端伸出桩及屏幕尺寸过短的段） */
export function getDraggableOrthogonalSegments(
  fullPoints: readonly Point[],
  options: {
    hasTiltedStart?: boolean;
    hasTiltedEnd?: boolean;
    zoom?: number;
  } = {}
): DraggableOrthogonalSegment[] {
  const axisStartIdx = options.hasTiltedStart ? 1 : 0;
  const axisEndIdx = fullPoints.length - 1 - (options.hasTiltedEnd ? 1 : 0);
  if (axisEndIdx <= axisStartIdx) return [];

  const scale = validZoom(options.zoom);
  const minInteriorLen = MIN_INTERIOR_HANDLE_SCREEN_LENGTH / scale;
  const minEndLen = MIN_END_HANDLE_SCREEN_LENGTH / scale;
  const segments: DraggableOrthogonalSegment[] = [];

  for (let i = axisStartIdx; i < axisEndIdx; i++) {
    const a = fullPoints[i];
    const b = fullPoints[i + 1];
    const isHorizontal = Math.abs(a.y - b.y) <= EPS;
    const isVertical = !isHorizontal && Math.abs(a.x - b.x) <= EPS;
    if (!isHorizontal && !isVertical) continue;

    const length = isHorizontal ? Math.abs(b.x - a.x) : Math.abs(b.y - a.y);
    const touchesEndpoint = i === axisStartIdx || i + 1 === axisEndIdx;
    const minLen = touchesEndpoint ? minEndLen : minInteriorLen;
    if (length < minLen) continue;

    segments.push({
      segIndex: i,
      orientation: isHorizontal ? "horizontal" : "vertical",
      midpoint: {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
      },
      length,
    });
  }

  return segments;
}

function snapCoordinate(candidates: readonly number[], target: number, threshold: number): number {
  let best = target;
  let bestDist = threshold;
  for (const candidate of candidates) {
    const dist = Math.abs(candidate - target);
    if (dist <= bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

function validZoom(zoom = 1): number {
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

function shouldKeepPortStub(
  normal: Point | null | undefined,
  isHorizontal: boolean,
  outwardDir: number
): boolean {
  if (!normal || outwardDir === 0) return false;
  return isHorizontal ? normal.x * outwardDir > 0.5 : normal.y * outwardDir > 0.5;
}

/**
 * 基于 pointerdown 时的路径快照计算拖动单条轴对齐段后的内部 waypoints。
 * 始终从 basePoints 推导，确保拖动首/末段时只拆一次肘部且拖回原位可无损折叠。
 */
export function dragOrthogonalSegment(params: DragOrthogonalSegmentParams): Point[] | undefined {
  const {
    basePoints,
    segIndex,
    targetCoord,
    hasTiltedStart = false,
    hasTiltedEnd = false,
    sourceNormal,
    targetNormal,
    zoom = 1,
    skipSnap = false,
  } = params;

  const axisStartIdx = hasTiltedStart ? 1 : 0;
  const axisEndIdx = basePoints.length - 1 - (hasTiltedEnd ? 1 : 0);
  const axisPoints = basePoints.slice(axisStartIdx, axisEndIdx + 1).map(p => ({ x: p.x, y: p.y }));
  const localIdx = segIndex - axisStartIdx;
  if (localIdx < 0 || localIdx >= axisPoints.length - 1) {
    const fallback = simplifyOrthogonalPoints(axisPoints, 0).slice(1, -1);
    return fallback.length > 0 ? fallback : undefined;
  }

  const a = axisPoints[localIdx];
  const b = axisPoints[localIdx + 1];
  const isHorizontal = Math.abs(a.y - b.y) <= EPS;
  const isVertical = !isHorizontal && Math.abs(a.x - b.x) <= EPS;
  if (!isHorizontal && !isVertical) {
    const fallback = simplifyOrthogonalPoints(axisPoints, 0).slice(1, -1);
    return fallback.length > 0 ? fallback : undefined;
  }

  const baseCoord = isHorizontal ? a.y : a.x;
  const snapThreshold = SNAP_SCREEN_THRESHOLD / validZoom(zoom);
  const coord = skipSnap
    ? targetCoord
    : snapCoordinate(
        axisPoints.map(p => (isHorizontal ? p.y : p.x)),
        targetCoord,
        snapThreshold
      );

  if (Math.abs(coord - baseCoord) <= EPS) {
    const unchanged = simplifyOrthogonalPoints(axisPoints, 0).slice(1, -1);
    return unchanged.length > 0 ? unchanged : undefined;
  }

  const touchesStart = localIdx === 0;
  const touchesEnd = localIdx + 1 === axisPoints.length - 1;
  let nextAxisPoints: Point[];

  if (!touchesStart && !touchesEnd) {
    nextAxisPoints = axisPoints.map((p, idx) => {
      if (idx !== localIdx && idx !== localIdx + 1) return p;
      return isHorizontal ? { x: p.x, y: coord } : { x: coord, y: p.y };
    });
  } else {
    const delta = isHorizontal ? b.x - a.x : b.y - a.y;
    const dir = Math.sign(delta);
    const segLen = Math.abs(delta);
    const startStub = touchesStart && shouldKeepPortStub(sourceNormal, isHorizontal, dir);
    const endStub = touchesEnd && shouldKeepPortStub(targetNormal, isHorizontal, -dir);
    const stubLen =
      startStub && endStub
        ? Math.min(DEFAULT_END_STUB, segLen / 3)
        : Math.min(DEFAULT_END_STUB, segLen / 2);

    const middle: Point[] = [];
    if (!touchesStart) {
      middle.push(isHorizontal ? { x: a.x, y: coord } : { x: coord, y: a.y });
    } else if (startStub && stubLen > EPS) {
      const stubPoint = isHorizontal
        ? { x: a.x + dir * stubLen, y: a.y }
        : { x: a.x, y: a.y + dir * stubLen };
      middle.push(
        a,
        stubPoint,
        isHorizontal ? { x: stubPoint.x, y: coord } : { x: coord, y: stubPoint.y }
      );
    } else {
      middle.push(a, isHorizontal ? { x: a.x, y: coord } : { x: coord, y: a.y });
    }

    if (!touchesEnd) {
      middle.push(isHorizontal ? { x: b.x, y: coord } : { x: coord, y: b.y });
    } else if (endStub && stubLen > EPS) {
      const stubPoint = isHorizontal
        ? { x: b.x - dir * stubLen, y: b.y }
        : { x: b.x, y: b.y - dir * stubLen };
      middle.push(
        isHorizontal ? { x: stubPoint.x, y: coord } : { x: coord, y: stubPoint.y },
        stubPoint,
        b
      );
    } else {
      middle.push(isHorizontal ? { x: b.x, y: coord } : { x: coord, y: b.y }, b);
    }

    nextAxisPoints = [
      ...axisPoints.slice(0, localIdx),
      ...middle,
      ...axisPoints.slice(localIdx + 2),
    ];
  }

  const simplified = simplifyOrthogonalPoints(nextAxisPoints, 0);
  const interior = simplified.slice(1, -1);
  return interior.length > 0 ? interior : undefined;
}

/** 收集两端均随本次移动集合整体平移的手动拐点正交箭头快照 */
export function collectCoMovedArrowSnapshots(
  board: Board,
  movedRoots: readonly BoardElement[]
): CoMovedArrowSnapshot[] {
  if (movedRoots.length === 0) return [];
  const movedIds = new Set<string>();
  const collectIds = (node: BoardElement) => {
    movedIds.add(node.id);
    node.children?.forEach(collectIds);
  };
  movedRoots.forEach(collectIds);

  const snapshots: CoMovedArrowSnapshot[] = [];
  BoardUtil.dfs(board, node => {
    if (node.type !== "arrow") return;
    const arrow = node as ArrowElement;
    if (
      arrow.lineType !== EArrowLineType.ORTHOGONAL ||
      !Array.isArray(arrow.waypoints) ||
      arrow.waypoints.length === 0
    ) {
      return;
    }
    const sourceId = arrow.source?.bindId;
    const targetId = arrow.target?.bindId;
    if (!sourceId || !targetId || !movedIds.has(sourceId) || !movedIds.has(targetId)) return;
    const waypoints = sanitizeOrthogonalWaypoints(arrow.waypoints);
    if (waypoints.length === 0) return;
    snapshots.push({
      id: arrow.id,
      points: arrow.points.map(p => ({ x: p.x, y: p.y })),
      waypoints,
    });
  });

  return snapshots;
}

/** 为两端同步平移的手动拐点正交箭头生成持久化平移操作 */
export function buildCoMovedArrowWaypointOps(
  board: Board,
  snapshots: readonly CoMovedArrowSnapshot[],
  dx: number,
  dy: number
): Operation[] {
  if (snapshots.length === 0 || (dx === 0 && dy === 0)) return [];
  const ops: Operation[] = [];
  for (const snapshot of snapshots) {
    const current = BoardUtil.getElementById(board, snapshot.id);
    if (!current || current.type !== "arrow") continue;
    const path = PathUtil.getPathByElement(board, current);
    if (!path) continue;
    ops.push({
      type: "set_node",
      path,
      properties: {
        points: snapshot.points,
        waypoints: snapshot.waypoints,
      },
      newProperties: {
        points: snapshot.points.map(p => ({ x: p.x + dx, y: p.y + dy })),
        waypoints: snapshot.waypoints.map(p => ({ x: p.x + dx, y: p.y + dy })),
      },
    });
  }
  return ops;
}
