import type { ElementBounds, Point } from "../types";

export interface OrthogonalRouteContext {
  sourceBounds?: ElementBounds | null;
  targetBounds?: ElementBounds | null;
  obstacles?: readonly ElementBounds[];
}

export interface OrthogonalRouteRequest {
  startPoint: Point;
  endPoint: Point;
  /** 起点端口外法线（轴对齐单位向量）；自由端点或倾斜端传 null */
  sourceNormal: Point | null;
  /** 终点端口外法线（轴对齐单位向量）；自由端点或倾斜端传 null */
  targetNormal: Point | null;
  /** 无障碍快路径与兜底折线（由原轴对齐规则生成） */
  fallbackPoints: Point[];
  context?: OrthogonalRouteContext;
}

const DEFAULT_STUB = 20;
const ROUTE_MARGIN = 16;
const OBSTACLE_CLEARANCE = 8;
const OUTER_CORRIDOR = 28;
const TURN_PENALTY = 80;
const ENTRY_MISMATCH_PENALTY = 24;
const EPS = 0.5;
const MAX_EXPANSIONS = 6000;

function padRect(rect: ElementBounds, pad: number): ElementBounds {
  return {
    minX: rect.minX - pad,
    minY: rect.minY - pad,
    maxX: rect.maxX + pad,
    maxY: rect.maxY + pad,
  };
}

function pointInsideRect(point: Point, rect: ElementBounds, eps = EPS): boolean {
  return (
    point.x > rect.minX + eps &&
    point.x < rect.maxX - eps &&
    point.y > rect.minY + eps &&
    point.y < rect.maxY - eps
  );
}

/** 轴对齐线段是否穿过矩形内部（贴边不视为穿透） */
function segmentIntersectsRect(a: Point, b: Point, rect: ElementBounds, eps = EPS): boolean {
  if (Math.abs(a.y - b.y) <= eps) {
    const y = (a.y + b.y) / 2;
    if (y <= rect.minY + eps || y >= rect.maxY - eps) return false;
    const lo = Math.min(a.x, b.x);
    const hi = Math.max(a.x, b.x);
    return hi > rect.minX + eps && lo < rect.maxX - eps;
  }
  if (Math.abs(a.x - b.x) <= eps) {
    const x = (a.x + b.x) / 2;
    if (x <= rect.minX + eps || x >= rect.maxX - eps) return false;
    const lo = Math.min(a.y, b.y);
    const hi = Math.max(a.y, b.y);
    return hi > rect.minY + eps && lo < rect.maxY - eps;
  }
  // 非轴对齐段（如倾斜端伸出段）仅做包围盒粗检
  const loX = Math.min(a.x, b.x);
  const hiX = Math.max(a.x, b.x);
  const loY = Math.min(a.y, b.y);
  const hiY = Math.max(a.y, b.y);
  return (
    hiX > rect.minX + eps && loX < rect.maxX - eps && hiY > rect.minY + eps && loY < rect.maxY - eps
  );
}

function pathIntersectsAny(points: readonly Point[], rects: readonly ElementBounds[]): boolean {
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (Math.abs(a.x - b.x) <= EPS && Math.abs(a.y - b.y) <= EPS) continue;
    for (const rect of rects) {
      if (segmentIntersectsRect(a, b, rect)) return true;
    }
  }
  return false;
}

/** 合并共线与极近冗余点 */
export function simplifyOrthogonalPoints(points: readonly Point[], epsilon = EPS): Point[] {
  const deduped: Point[] = [];
  for (const pt of points) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.abs(prev.x - pt.x) > epsilon || Math.abs(prev.y - pt.y) > epsilon) {
      deduped.push({ x: pt.x, y: pt.y });
    }
  }
  if (deduped.length <= 2) return deduped;

  const result: Point[] = [deduped[0]];
  for (let i = 1; i < deduped.length - 1; i++) {
    const prev = result[result.length - 1];
    const curr = deduped[i];
    const next = deduped[i + 1];
    const sameX = Math.abs(prev.x - curr.x) <= epsilon && Math.abs(curr.x - next.x) <= epsilon;
    const sameY = Math.abs(prev.y - curr.y) <= epsilon && Math.abs(curr.y - next.y) <= epsilon;
    if (!sameX && !sameY) {
      result.push(curr);
    }
  }
  result.push(deduped[deduped.length - 1]);
  return result;
}

function computeStubLength(
  point: Point,
  normal: Point | null,
  otherBounds: ElementBounds | null | undefined
): number {
  if (!normal) return 0;
  let stub = DEFAULT_STUB;
  if (otherBounds) {
    if (normal.x > 0 && otherBounds.minX >= point.x) {
      stub = Math.min(stub, Math.max(4, (otherBounds.minX - point.x) / 2));
    } else if (normal.x < 0 && otherBounds.maxX <= point.x) {
      stub = Math.min(stub, Math.max(4, (point.x - otherBounds.maxX) / 2));
    } else if (normal.y > 0 && otherBounds.minY >= point.y) {
      stub = Math.min(stub, Math.max(4, (otherBounds.minY - point.y) / 2));
    } else if (normal.y < 0 && otherBounds.maxY <= point.y) {
      stub = Math.min(stub, Math.max(4, (point.y - otherBounds.maxY) / 2));
    }
  }
  return stub;
}

function isFastPathValid(
  points: readonly Point[],
  sourceNormal: Point | null,
  targetNormal: Point | null,
  blockedRects: readonly ElementBounds[]
): boolean {
  if (points.length < 2) return false;
  // 校验首段不逆着源端口外法线折回元素内部
  if (sourceNormal) {
    let firstSeg: Point | null = null;
    for (let i = 1; i < points.length; i++) {
      const dx = points[i].x - points[0].x;
      const dy = points[i].y - points[0].y;
      if (Math.abs(dx) > EPS || Math.abs(dy) > EPS) {
        firstSeg = { x: dx, y: dy };
        break;
      }
    }
    if (firstSeg && firstSeg.x * sourceNormal.x + firstSeg.y * sourceNormal.y < -EPS) {
      return false;
    }
  }
  // 校验末段不逆着目标端口外法线穿透进入
  if (targetNormal) {
    const last = points[points.length - 1];
    let lastSeg: Point | null = null;
    for (let i = points.length - 2; i >= 0; i--) {
      const dx = last.x - points[i].x;
      const dy = last.y - points[i].y;
      if (Math.abs(dx) > EPS || Math.abs(dy) > EPS) {
        lastSeg = { x: dx, y: dy };
        break;
      }
    }
    // 进入目标端口的向量应与 targetNormal 相反（点积 <= 0）
    if (lastSeg && lastSeg.x * targetNormal.x + lastSeg.y * targetNormal.y > EPS) {
      return false;
    }
  }
  return !pathIntersectsAny(points, blockedRects);
}

function dedupeSorted(values: number[], required: number[]): number[] {
  const all = [...values, ...required].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of all) {
    if (!Number.isFinite(v)) continue;
    const prev = out[out.length - 1];
    if (prev === undefined || Math.abs(v - prev) > 1) {
      out.push(v);
    } else if (required.some(r => Math.abs(r - v) < 1e-6)) {
      out[out.length - 1] = v;
    }
  }
  return out;
}

interface HeapNode {
  state: number;
  f: number;
}

class MinHeap {
  private readonly items: HeapNode[] = [];

  get size() {
    return this.items.length;
  }

  push(node: HeapNode) {
    this.items.push(node);
    let idx = this.items.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.items[parent].f <= this.items[idx].f) break;
      [this.items[parent], this.items[idx]] = [this.items[idx], this.items[parent]];
      idx = parent;
    }
  }

  pop(): HeapNode | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      let idx = 0;
      const len = this.items.length;
      while (true) {
        const left = idx * 2 + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && this.items[left].f < this.items[smallest].f) smallest = left;
        if (right < len && this.items[right].f < this.items[smallest].f) smallest = right;
        if (smallest === idx) break;
        [this.items[smallest], this.items[idx]] = [this.items[idx], this.items[smallest]];
        idx = smallest;
      }
    }
    return top;
  }
}

/**
 * 稀疏 Hanan 正交网格 + A* 避障路由：
 * 1. 无碰撞且顺向时直接走对称 Z 型快路径；
 * 2. 存在自穿或中间障碍时，沿起止元素与障碍外扩线构造稀疏正交网格，
 *    以「曼哈顿距离 + 拐弯惩罚」搜出最短且最少拐弯的无碰撞正交路径。
 */
export function routeOrthogonalPath(request: OrthogonalRouteRequest): Point[] {
  const { startPoint, endPoint, sourceNormal, targetNormal, fallbackPoints, context } = request;
  if (!context) return fallbackPoints;

  const { sourceBounds, targetBounds, obstacles = [] } = context;
  if (!sourceBounds && !targetBounds && obstacles.length === 0) {
    return fallbackPoints;
  }

  const startStubLen = computeStubLength(startPoint, sourceNormal, targetBounds);
  const endStubLen = computeStubLength(endPoint, targetNormal, sourceBounds);
  const startStub: Point = sourceNormal
    ? {
        x: startPoint.x + sourceNormal.x * startStubLen,
        y: startPoint.y + sourceNormal.y * startStubLen,
      }
    : startPoint;
  const endStub: Point = targetNormal
    ? {
        x: endPoint.x + targetNormal.x * endStubLen,
        y: endPoint.y + targetNormal.y * endStubLen,
      }
    : endPoint;

  // 组装碰撞矩形：起止元素用本体（允许端口贴边、禁止穿透内部）；中间障碍优先用外扩边距，
  // 若伸出点本身落进边距则退回本体，若起终点本身被障碍包含则跳过以免死锁
  const blockedRects: ElementBounds[] = [];
  if (sourceBounds) blockedRects.push(sourceBounds);
  if (targetBounds) blockedRects.push(targetBounds);
  for (const obs of obstacles) {
    if (
      pointInsideRect(startPoint, obs) ||
      pointInsideRect(endPoint, obs) ||
      pointInsideRect(startStub, obs) ||
      pointInsideRect(endStub, obs)
    ) {
      continue;
    }
    const padded = padRect(obs, OBSTACLE_CLEARANCE);
    if (pointInsideRect(startStub, padded) || pointInsideRect(endStub, padded)) {
      blockedRects.push(obs);
    } else {
      blockedRects.push(padded);
    }
  }

  // 快路径：原 Z 型折线不逆端口且不穿任何矩形时直接采用
  if (isFastPathValid(fallbackPoints, sourceNormal, targetNormal, blockedRects)) {
    return fallbackPoints;
  }

  // 收集稀疏 Hanan 网格的 X/Y 坐标
  const rawXs: number[] = [(startStub.x + endStub.x) / 2];
  const rawYs: number[] = [(startStub.y + endStub.y) / 2];
  let minX = Math.min(startPoint.x, endPoint.x, startStub.x, endStub.x);
  let maxX = Math.max(startPoint.x, endPoint.x, startStub.x, endStub.x);
  let minY = Math.min(startPoint.y, endPoint.y, startStub.y, endStub.y);
  let maxY = Math.max(startPoint.y, endPoint.y, startStub.y, endStub.y);

  const allBoxes = [
    ...(sourceBounds ? [sourceBounds] : []),
    ...(targetBounds ? [targetBounds] : []),
    ...obstacles,
  ];
  for (const box of allBoxes) {
    rawXs.push(box.minX - ROUTE_MARGIN, box.maxX + ROUTE_MARGIN);
    rawYs.push(box.minY - ROUTE_MARGIN, box.maxY + ROUTE_MARGIN);
    minX = Math.min(minX, box.minX);
    maxX = Math.max(maxX, box.maxX);
    minY = Math.min(minY, box.minY);
    maxY = Math.max(maxY, box.maxY);
  }
  rawXs.push(minX - OUTER_CORRIDOR, maxX + OUTER_CORRIDOR);
  rawYs.push(minY - OUTER_CORRIDOR, maxY + OUTER_CORRIDOR);

  const requiredXs = [startStub.x, endStub.x];
  const requiredYs = [startStub.y, endStub.y];
  const baseXs = dedupeSorted(rawXs, requiredXs);
  const baseYs = dedupeSorted(rawYs, requiredYs);

  // 为相邻障碍间的走廊补中线，让绕行路径自然走在卡片正中
  const midXs: number[] = [];
  for (let i = 0; i < baseXs.length - 1; i++) {
    if (baseXs[i + 1] - baseXs[i] > ROUTE_MARGIN * 1.5) {
      midXs.push((baseXs[i] + baseXs[i + 1]) / 2);
    }
  }
  const midYs: number[] = [];
  for (let i = 0; i < baseYs.length - 1; i++) {
    if (baseYs[i + 1] - baseYs[i] > ROUTE_MARGIN * 1.5) {
      midYs.push((baseYs[i] + baseYs[i + 1]) / 2);
    }
  }

  const xs = dedupeSorted([...baseXs, ...midXs], requiredXs);
  const ys = dedupeSorted([...baseYs, ...midYs], requiredYs);

  const findNearestIndex = (arr: number[], value: number) => {
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < arr.length; i++) {
      const d = Math.abs(arr[i] - value);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  };

  const sx = findNearestIndex(xs, startStub.x);
  const sy = findNearestIndex(ys, startStub.y);
  const tx = findNearestIndex(xs, endStub.x);
  const ty = findNearestIndex(ys, endStub.y);

  const cols = xs.length;
  const rows = ys.length;
  // 状态编码：((iy * cols + ix) * 3 + dir)，dir: 0=初始, 1=水平, 2=垂直
  const totalStates = cols * rows * 3;
  const gScore = new Float64Array(totalStates);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(totalStates);
  cameFrom.fill(-1);
  const closed = new Uint8Array(totalStates);

  const startDir = sourceNormal ? (sourceNormal.x !== 0 ? 1 : 2) : 0;
  const targetDir = targetNormal ? (targetNormal.x !== 0 ? 1 : 2) : 0;
  const encode = (ix: number, iy: number, dir: number) => (iy * cols + ix) * 3 + dir;

  const startState = encode(sx, sy, startDir);
  gScore[startState] = 0;
  const open = new MinHeap();
  open.push({
    state: startState,
    f: Math.abs(xs[sx] - xs[tx]) + Math.abs(ys[sy] - ys[ty]),
  });

  // 缓存网格单步边碰撞检查，避免重复扫描障碍列表
  const hEdgeOk = new Int8Array(rows * Math.max(1, cols - 1));
  const vEdgeOk = new Int8Array(Math.max(1, rows - 1) * cols);

  const isHorizontalEdgeFree = (iy: number, ix: number): boolean => {
    const key = iy * (cols - 1) + ix;
    if (hEdgeOk[key] !== 0) return hEdgeOk[key] === 1;
    const a = { x: xs[ix], y: ys[iy] };
    const b = { x: xs[ix + 1], y: ys[iy] };
    const free = !blockedRects.some(rect => segmentIntersectsRect(a, b, rect));
    hEdgeOk[key] = free ? 1 : -1;
    return free;
  };

  const isVerticalEdgeFree = (ix: number, iy: number): boolean => {
    const key = iy * cols + ix;
    if (vEdgeOk[key] !== 0) return vEdgeOk[key] === 1;
    const a = { x: xs[ix], y: ys[iy] };
    const b = { x: xs[ix], y: ys[iy + 1] };
    const free = !blockedRects.some(rect => segmentIntersectsRect(a, b, rect));
    vEdgeOk[key] = free ? 1 : -1;
    return free;
  };

  const DIRS: ReadonlyArray<readonly [number, number, number]> = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 2],
    [0, -1, 2],
  ];

  let goalState = -1;
  let expansions = 0;

  while (open.size > 0 && expansions < MAX_EXPANSIONS) {
    const current = open.pop()!;
    if (closed[current.state]) continue;
    closed[current.state] = 1;
    expansions++;

    const dir = current.state % 3;
    const cell = (current.state - dir) / 3;
    const ix = cell % cols;
    const iy = (cell - ix) / cols;

    if (ix === tx && iy === ty) {
      goalState = current.state;
      break;
    }

    const baseG = gScore[current.state];
    const atStart = ix === sx && iy === sy && current.state === startState;

    for (const [dx, dy, nextDir] of DIRS) {
      const nx = ix + dx;
      const ny = iy + dy;
      if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;

      // 离开起点的第一步禁止直接沿端口反方向倒退回源元素
      if (atStart && sourceNormal && dx * sourceNormal.x + dy * sourceNormal.y < 0) {
        continue;
      }

      const free =
        dx !== 0
          ? isHorizontalEdgeFree(iy, Math.min(ix, nx))
          : isVerticalEdgeFree(ix, Math.min(iy, ny));
      if (!free) continue;

      const stepDist = dx !== 0 ? Math.abs(xs[nx] - xs[ix]) : Math.abs(ys[ny] - ys[iy]);
      let stepCost = stepDist;
      if (dir !== 0 && dir !== nextDir) stepCost += TURN_PENALTY;
      // 抵达终点时优先顺着目标端口法线进入，减少终点处额外折角
      if (nx === tx && ny === ty && targetDir !== 0 && nextDir !== targetDir) {
        stepCost += ENTRY_MISMATCH_PENALTY;
      }

      const nextState = encode(nx, ny, nextDir);
      if (closed[nextState]) continue;

      const tentativeG = baseG + stepCost;
      if (tentativeG < gScore[nextState]) {
        gScore[nextState] = tentativeG;
        cameFrom[nextState] = current.state;
        const h = Math.abs(xs[nx] - xs[tx]) + Math.abs(ys[ny] - ys[ty]);
        open.push({ state: nextState, f: tentativeG + h });
      }
    }
  }

  if (goalState === -1) {
    return fallbackPoints;
  }

  const gridPath: Point[] = [];
  let cursor = goalState;
  while (cursor !== -1) {
    const dir = cursor % 3;
    const cell = (cursor - dir) / 3;
    const ix = cell % cols;
    const iy = (cell - ix) / cols;
    gridPath.push({ x: xs[ix], y: ys[iy] });
    cursor = cameFrom[cursor];
  }
  gridPath.reverse();

  return simplifyOrthogonalPoints([startPoint, startStub, ...gridPath, endStub, endPoint]);
}
