import {
  EArrowLineType,
  EMarkerType,
  Point,
  GetArrowPathParams,
  CustomOffset,
  type ArrowElement,
  type Board,
  type BoardElement,
  type ElementBounds,
} from "../types";
import { ARROW_SIZE, ARROW_CONNECT_ID } from "../constants";
import { getConnectEdgeOrientation } from "./ConnectPointUtil";
import { rotatePoint } from "./tilt";
import { routeOrthogonalPath, type OrthogonalRouteContext } from "./orthogonalRouter";
import { reconcileManualOrthogonalPath, sanitizeOrthogonalWaypoints } from "./orthogonalWaypoints";

/** 倾斜端点先沿边缘法线伸出的长度（画布坐标） */
const TILTED_EDGE_STUB = 20;
/** 正交线收集障碍物的走廊外扩半径与数量上限，保证大白板拖动流畅 */
const ORTHO_CORRIDOR_PADDING = 320;
const ORTHO_MAX_OBSTACLES = 40;
const NON_OBSTACLE_TYPES = new Set(["arrow", "frame", "column", "handwrite"]);

interface ObstacleEntry {
  id: string;
  bounds: ElementBounds;
  cx: number;
  cy: number;
}

interface BoardOrthogonalCache {
  version: number;
  childrenRef: readonly BoardElement[];
  obstacles?: ObstacleEntry[];
  routePoints: Map<string, Point[]>;
}

const boardOrthogonalCaches = new WeakMap<object, BoardOrthogonalCache>();

const formatOffsetKey = (offset?: CustomOffset) =>
  offset ? `${offset.u.toFixed(4)},${offset.v.toFixed(4)}` : "";

const formatWaypointsKey = (waypoints?: readonly Point[]) =>
  sanitizeOrthogonalWaypoints(waypoints)
    .map(p => `${p.x},${p.y}`)
    .join(";");

const buildOrthogonalRouteKey = (
  arrow: Pick<ArrowElement, "id" | "points" | "source" | "target" | "waypoints">,
  sourceRotation: number,
  targetRotation: number
) => {
  const [p0, p1] = arrow.points;
  return [
    arrow.id,
    p0.x,
    p0.y,
    p1.x,
    p1.y,
    arrow.source.bindId ?? "",
    arrow.source.connectId ?? "",
    formatOffsetKey(arrow.source.customOffset),
    sourceRotation,
    arrow.target.bindId ?? "",
    arrow.target.connectId ?? "",
    formatOffsetKey(arrow.target.customOffset),
    targetRotation,
    formatWaypointsKey(arrow.waypoints),
  ].join("|");
};

/** 连接点所在边的外法线（元素自身方向）；中心或无法判定的自定义点返回 null */
export function getOrthogonalEdgeNormal(
  connectId?: string,
  customOffset?: CustomOffset
): Point | null {
  if (connectId === ARROW_CONNECT_ID.TOP) return { x: 0, y: -1 };
  if (connectId === ARROW_CONNECT_ID.BOTTOM) return { x: 0, y: 1 };
  if (connectId === ARROW_CONNECT_ID.LEFT) return { x: -1, y: 0 };
  if (connectId === ARROW_CONNECT_ID.RIGHT) return { x: 1, y: 0 };
  if (connectId === ARROW_CONNECT_ID.CUSTOM && customOffset) {
    const orientation = getConnectEdgeOrientation(connectId, customOffset);
    if (orientation === "vertical") return { x: 0, y: customOffset.v < 0.5 ? -1 : 1 };
    if (orientation === "horizontal") return { x: customOffset.u < 0.5 ? -1 : 1, y: 0 };
  }
  return null;
}

function extendAlongEdge(
  point: Point,
  connectId: string | undefined,
  customOffset: CustomOffset | undefined,
  rotation: number
): Point {
  const normal = getOrthogonalEdgeNormal(connectId, customOffset);
  if (!normal) return point;
  const direction = rotatePoint(normal, { x: 0, y: 0 }, rotation);
  return {
    x: point.x + direction.x * TILTED_EDGE_STUB,
    y: point.y + direction.y * TILTED_EDGE_STUB,
  };
}

export class ArrowUtil {
  static getOrthogonalStubFlags(
    arrow: Pick<ArrowElement, "source" | "target">,
    rotations: { sourceRotation: number; targetRotation: number }
  ) {
    return {
      hasTiltedStart:
        rotations.sourceRotation !== 0 &&
        !!getOrthogonalEdgeNormal(arrow.source.connectId, arrow.source.customOffset),
      hasTiltedEnd:
        rotations.targetRotation !== 0 &&
        !!getOrthogonalEdgeNormal(arrow.target.connectId, arrow.target.customOffset),
    };
  }
  private static getBoardOrthogonalCache(
    board: Pick<Board, "children" | "getBounds" | "capabilityService"> & {
      getElementVersion?: () => number;
    }
  ): BoardOrthogonalCache {
    const version = typeof board.getElementVersion === "function" ? board.getElementVersion() : -1;
    const cached = boardOrthogonalCaches.get(board);
    if (cached && cached.version === version && cached.childrenRef === board.children) {
      return cached;
    }

    const next: BoardOrthogonalCache = {
      version,
      childrenRef: board.children,
      routePoints: new Map(),
    };
    boardOrthogonalCaches.set(board, next);
    return next;
  }

  private static getOrthogonalObstacles(
    board: Pick<Board, "children" | "getBounds" | "capabilityService"> & {
      getElementVersion?: () => number;
    }
  ): ObstacleEntry[] {
    const cache = this.getBoardOrthogonalCache(board);
    if (cache.obstacles) return cache.obstacles;
    const obstacles: ObstacleEntry[] = [];
    const visit = (nodes: readonly BoardElement[]) => {
      for (const node of nodes) {
        if (Array.isArray(node.children) && node.children.length > 0) {
          const visibleChildren = board.capabilityService.getVisibleChildren(node, node.children);
          if (visibleChildren.length > 0) visit(visibleChildren);
        }
        if (NON_OBSTACLE_TYPES.has(node.type)) continue;
        const bounds = board.getBounds(node);
        if (!bounds) continue;
        obstacles.push({
          id: node.id,
          bounds,
          cx: (bounds.minX + bounds.maxX) / 2,
          cy: (bounds.minY + bounds.maxY) / 2,
        });
      }
    };

    visit(board.children);
    cache.obstacles = obstacles;
    return obstacles;
  }

  /** 收集正交线避障所需的起止元素与走廊内非容器障碍包围盒（按画布元素版本缓存障碍索引） */
  static getOrthogonalRouteContext(
    board: Pick<Board, "children" | "getBounds" | "capabilityService"> & {
      getElementVersion?: () => number;
    },
    find: (id: string) => BoardElement | null | undefined,
    arrow: Pick<ArrowElement, "id" | "points" | "source" | "target">
  ): OrthogonalRouteContext {
    const sourceEl = arrow.source.bindId ? find(arrow.source.bindId) : null;
    const targetEl = arrow.target.bindId ? find(arrow.target.bindId) : null;
    const sourceBounds = sourceEl ? board.getBounds(sourceEl) : null;
    const targetBounds = targetEl ? board.getBounds(targetEl) : null;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of arrow.points) {
      minX = Math.min(minX, pt.x);
      minY = Math.min(minY, pt.y);
      maxX = Math.max(maxX, pt.x);
      maxY = Math.max(maxY, pt.y);
    }
    for (const b of [sourceBounds, targetBounds]) {
      if (!b) continue;
      minX = Math.min(minX, b.minX);
      minY = Math.min(minY, b.minY);
      maxX = Math.max(maxX, b.maxX);
      maxY = Math.max(maxY, b.maxY);
    }
    if (!Number.isFinite(minX)) {
      return { sourceBounds, targetBounds, obstacles: [] };
    }

    const searchMinX = minX - ORTHO_CORRIDOR_PADDING;
    const searchMinY = minY - ORTHO_CORRIDOR_PADDING;
    const searchMaxX = maxX + ORTHO_CORRIDOR_PADDING;
    const searchMaxY = maxY + ORTHO_CORRIDOR_PADDING;
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;

    const candidates: Array<{ bounds: ElementBounds; dist: number }> = [];
    const excludedIds = new Set<string>([arrow.id]);
    if (arrow.source.bindId) excludedIds.add(arrow.source.bindId);
    if (arrow.target.bindId) excludedIds.add(arrow.target.bindId);

    const indexedObstacles = this.getOrthogonalObstacles(board);
    for (const entry of indexedObstacles) {
      if (excludedIds.has(entry.id)) continue;
      const { bounds } = entry;
      if (
        bounds.maxX < searchMinX ||
        bounds.minX > searchMaxX ||
        bounds.maxY < searchMinY ||
        bounds.minY > searchMaxY
      ) {
        continue;
      }
      candidates.push({ bounds, dist: Math.hypot(entry.cx - midX, entry.cy - midY) });
    }

    candidates.sort((a, b) => a.dist - b.dist);
    const obstacles = candidates.slice(0, ORTHO_MAX_OBSTACLES).map(item => item.bounds);
    return { sourceBounds, targetBounds, obstacles };
  }

  /** 带版本缓存的两点正交线路径点：同版本内命中测试、包围盒、视口剔除与渲染共用一次路由 */
  static getCachedOrthogonalPoints(
    board: Pick<Board, "children" | "getBounds" | "capabilityService" | "getRotation"> & {
      getElementVersion?: () => number;
    },
    find: (id: string) => BoardElement | null | undefined,
    arrow: Pick<ArrowElement, "id" | "points" | "source" | "target" | "waypoints">
  ): Point[] {
    if (arrow.points.length !== 2) return arrow.points;
    const cache = this.getBoardOrthogonalCache(board);
    const { sourceRotation, targetRotation } = this.getBoundRotations(board, find, arrow);
    const key = buildOrthogonalRouteKey(arrow, sourceRotation, targetRotation);
    const cached = cache.routePoints.get(key);
    if (cached) return cached;

    const waypoints = sanitizeOrthogonalWaypoints(arrow.waypoints);
    const hasManualWaypoints = waypoints.length > 0;
    const routeContext = hasManualWaypoints
      ? undefined
      : this.getOrthogonalRouteContext(board, find, arrow);
    const points = this.getOrthogonalPoints(
      arrow.points[0],
      arrow.points[1],
      arrow.source.connectId,
      arrow.target.connectId,
      arrow.source.customOffset,
      arrow.target.customOffset,
      sourceRotation,
      targetRotation,
      routeContext,
      waypoints
    );
    cache.routePoints.set(key, points);
    return points;
  }

  static pointsToPolylinePath(points: readonly Point[]): string {
    return points.reduce((path, point, index) => {
      if (index === 0) return `M ${point.x} ${point.y}`;
      return `${path} L ${point.x} ${point.y}`;
    }, "");
  }

  /** 正交线避障上下文的轻量签名：用于判断走廊内障碍几何是否变化 */
  static getOrthogonalRouteSignature(context?: OrthogonalRouteContext): string {
    if (!context) return "";
    const fmt = (b?: ElementBounds | null) =>
      b
        ? `${Math.round(b.minX)},${Math.round(b.minY)},${Math.round(b.maxX)},${Math.round(b.maxY)}`
        : "";
    const obs = context.obstacles?.map(b => fmt(b)).join(";") ?? "";
    return `${fmt(context.sourceBounds)}|${fmt(context.targetBounds)}|${obs}`;
  }

  /** 箭头两端所绑元素的倾斜角（度），未绑定或未倾斜为 0 */
  static getBoundRotations(
    board: { getRotation(element: BoardElement): number },
    find: (id: string) => BoardElement | null | undefined,
    arrow: Pick<ArrowElement, "source" | "target">
  ): { sourceRotation: number; targetRotation: number } {
    const rotation = (bindId?: string) => {
      const element = bindId ? find(bindId) : null;
      return element ? board.getRotation(element) : 0;
    };
    return {
      sourceRotation: rotation(arrow.source.bindId),
      targetRotation: rotation(arrow.target.bindId),
    };
  }

  static getMiddlePoint = (
    startPoint: Point,
    endPoint: Point,
    forceVertical = false,
    hasStartMarker = false,
    hasEndMarker = false
  ) => {
    // 如果宽度大于高度，取 (startX + 1/4 * w, startY) 和 (startX + 3/4 * w, endY)
    const w = endPoint.x - startPoint.x;
    const h = endPoint.y - startPoint.y;
    if (Math.abs(w) >= Math.abs(h) || forceVertical) {
      return [
        {
          x: startPoint.x + (hasStartMarker ? Math.sign(w) * ARROW_SIZE : 0),
          y: startPoint.y,
        },
        {
          x: startPoint.x + w / 2,
          y: startPoint.y,
        },
        {
          x: startPoint.x + w / 2,
          y: endPoint.y,
        },
        {
          x: endPoint.x - (hasEndMarker ? Math.sign(w) * ARROW_SIZE : 0),
          y: endPoint.y,
        },
      ];
    } else {
      return [
        {
          x: startPoint.x,
          y: startPoint.y + (hasStartMarker ? Math.sign(h) * ARROW_SIZE : 0),
        },
        {
          x: startPoint.x,
          y: startPoint.y + h / 2,
        },
        {
          x: endPoint.x,
          y: startPoint.y + h / 2,
        },
        {
          x: endPoint.x,
          y: endPoint.y - (hasEndMarker ? Math.sign(h) * ARROW_SIZE : 0),
        },
      ];
    }
  };

  /**
   * 正交线路径点。端点所在元素倾斜时（rotation 非 0），先沿倾斜后的边缘法线伸出一小段，
   * 从伸出点开始再按水平/垂直规则走线，使首末段垂直于倾斜的边、箭头正对边缘。
   */
  static getOrthogonalPoints = (
    startPoint: Point,
    endPoint: Point,
    sourceConnectId?: string,
    targetConnectId?: string,
    sourceCustomOffset?: CustomOffset,
    targetCustomOffset?: CustomOffset,
    sourceRotation = 0,
    targetRotation = 0,
    routeContext?: OrthogonalRouteContext,
    waypoints?: readonly Point[]
  ): Point[] => {
    const start = sourceRotation
      ? extendAlongEdge(startPoint, sourceConnectId, sourceCustomOffset, sourceRotation)
      : startPoint;
    const end = targetRotation
      ? extendAlongEdge(endPoint, targetConnectId, targetCustomOffset, targetRotation)
      : endPoint;
    const sourceNormal = sourceRotation
      ? null
      : getOrthogonalEdgeNormal(sourceConnectId, sourceCustomOffset);
    const targetNormal = targetRotation
      ? null
      : getOrthogonalEdgeNormal(targetConnectId, targetCustomOffset);

    let points: Point[];
    const manual = sanitizeOrthogonalWaypoints(waypoints);
    if (manual.length > 0) {
      points = reconcileManualOrthogonalPath({
        startPoint: start,
        endPoint: end,
        waypoints: manual,
        sourceNormal,
        targetNormal,
      });
    } else {
      const axisFallback = ArrowUtil.getAxisOrthogonalPoints(
        start,
        end,
        sourceConnectId,
        targetConnectId,
        sourceCustomOffset,
        targetCustomOffset
      );
      points = routeContext
        ? routeOrthogonalPath({
            startPoint: start,
            endPoint: end,
            sourceNormal,
            targetNormal,
            fallbackPoints: axisFallback,
            context: routeContext,
          })
        : axisFallback;
    }
    if (start !== startPoint) points.unshift({ ...startPoint });
    if (end !== endPoint) points.push({ ...endPoint });
    return points;
  };

  // 计算正交线的路径点（端点所在边均为水平/垂直）
  private static getAxisOrthogonalPoints = (
    startPoint: Point,
    endPoint: Point,
    sourceConnectId?: string,
    targetConnectId?: string,
    sourceCustomOffset?: CustomOffset,
    targetCustomOffset?: CustomOffset
  ): Point[] => {
    const w = endPoint.x - startPoint.x;
    const h = endPoint.y - startPoint.y;
    const points: Point[] = [];

    // 起点
    points.push({
      x: startPoint.x,
      y: startPoint.y,
    });

    // 根据连接点位置决定路径方向
    // 自定义连接点按所在边缘的法线方向决定先水平/先垂直，与 4 方向语义自然延伸
    const sourceOrientation = getConnectEdgeOrientation(sourceConnectId, sourceCustomOffset);
    const targetOrientation = getConnectEdgeOrientation(targetConnectId, targetCustomOffset);

    // 如果有连接点信息，根据连接点类型决定路径方向
    if (sourceConnectId && targetConnectId) {
      // 如果是上下连接（top-bottom或bottom-top），先垂直后水平
      if (
        (sourceConnectId === ARROW_CONNECT_ID.TOP && targetConnectId === ARROW_CONNECT_ID.BOTTOM) ||
        (sourceConnectId === ARROW_CONNECT_ID.BOTTOM && targetConnectId === ARROW_CONNECT_ID.TOP)
      ) {
        // 垂直中点
        const midY = startPoint.y + h / 2;
        points.push({
          x: startPoint.x,
          y: midY,
        });
        points.push({
          x: endPoint.x,
          y: midY,
        });
      }
      // 如果是左右连接（left-right或right-left），先水平后垂直
      else if (
        (sourceConnectId === ARROW_CONNECT_ID.LEFT && targetConnectId === ARROW_CONNECT_ID.RIGHT) ||
        (sourceConnectId === ARROW_CONNECT_ID.RIGHT && targetConnectId === ARROW_CONNECT_ID.LEFT)
      ) {
        // 水平中点
        const midX = startPoint.x + w / 2;
        points.push({
          x: midX,
          y: startPoint.y,
        });
        points.push({
          x: midX,
          y: endPoint.y,
        });
      }
      // 含自定义连接点：按各自边缘法线方向决定首段方向
      else if (sourceOrientation || targetOrientation) {
        // 优先用源端方向；源端无法判定时用目标端
        const firstVertical = (sourceOrientation ?? targetOrientation) === "vertical";
        if (firstVertical) {
          points.push({ x: startPoint.x, y: startPoint.y + h / 2 });
          points.push({ x: endPoint.x, y: startPoint.y + h / 2 });
        } else {
          points.push({ x: startPoint.x + w / 2, y: startPoint.y });
          points.push({ x: startPoint.x + w / 2, y: endPoint.y });
        }
      }
      // 如果是相邻边连接（如top-right, left-bottom等），使用拐角路径
      else {
        // 确定第一段方向基于起点连接位置
        if (
          sourceConnectId === ARROW_CONNECT_ID.TOP ||
          sourceConnectId === ARROW_CONNECT_ID.BOTTOM
        ) {
          // 先垂直移动一段距离
          points.push({
            x: startPoint.x,
            y: startPoint.y + h / 2,
          });
          points.push({
            x: endPoint.x,
            y: startPoint.y + h / 2,
          });
        } else {
          // 先水平移动一段距离
          points.push({
            x: startPoint.x + w / 2,
            y: startPoint.y,
          });
          points.push({
            x: startPoint.x + w / 2,
            y: endPoint.y,
          });
        }
      }
    } else {
      // 没有连接点信息时，根据距离决定路径
      if (Math.abs(w) > Math.abs(h)) {
        // 水平方向距离更大，先水平移动，再垂直移动
        points.push({
          x: startPoint.x + w / 2,
          y: startPoint.y,
        });
        points.push({
          x: startPoint.x + w / 2,
          y: endPoint.y,
        });
      } else {
        // 垂直方向距离更大，先垂直移动，再水平移动
        points.push({
          x: startPoint.x,
          y: startPoint.y + h / 2,
        });
        points.push({
          x: endPoint.x,
          y: startPoint.y + h / 2,
        });
      }
    }

    // 终点
    points.push({
      x: endPoint.x,
      y: endPoint.y,
    });

    return points;
  };

  // 判断点是否在线段上（或附近）
  static isPointOnLine(p0: Point, p1: Point, point: Point, tolerance = 1): boolean {
    // 计算点到线段的距离
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const lengthSquared = dx * dx + dy * dy;

    if (lengthSquared === 0) {
      // 起点和终点重合
      const dist = Math.sqrt((point.x - p0.x) ** 2 + (point.y - p0.y) ** 2);
      return dist <= tolerance;
    }

    // 计算投影参数 t
    const t = Math.max(
      0,
      Math.min(1, ((point.x - p0.x) * dx + (point.y - p0.y) * dy) / lengthSquared)
    );

    // 计算线段上最近的点
    const nearestX = p0.x + t * dx;
    const nearestY = p0.y + t * dy;

    // 计算距离
    const distance = Math.sqrt((point.x - nearestX) ** 2 + (point.y - nearestY) ** 2);

    return distance <= tolerance;
  }

  // 计算二次贝塞尔曲线的控制点
  // midPoint 是曲线在 t=0.5 处经过的点；由贝塞尔公式 B(0.5)=0.25·start+0.5·control+0.25·end
  // 可得 control = 2·midPoint − 0.5·(start+end)
  static getQuadraticControlPoint(startPoint: Point, endPoint: Point, midPoint: Point): Point {
    return {
      x: 2 * midPoint.x - 0.5 * (startPoint.x + endPoint.x),
      y: 2 * midPoint.y - 0.5 * (startPoint.y + endPoint.y),
    };
  }

  static getArrowPath(arrow: GetArrowPathParams, forceVertical = false): string {
    const { lineType, points, sourceMarker, targetMarker } = arrow;
    if (lineType === EArrowLineType.STRAIGHT) {
      // 如果只有两个点，且有 midPoint，使用分段贝塞尔曲线
      if (points.length === 2 && arrow.midPoint) {
        const startPoint = points[0];
        const endPoint = points[1];
        const midPoint = arrow.midPoint;

        // 判断 midPoint 是否在直线上（或非常接近）
        const isOnLine = this.isPointOnLine(startPoint, endPoint, midPoint, 1); // 容差1像素

        if (isOnLine) {
          // 在直线上，使用直线渲染
          return `M ${startPoint.x} ${startPoint.y} L ${endPoint.x} ${endPoint.y}`;
        } else {
          // 不在直线上，使用二次贝塞尔曲线
          // midPoint 是曲线上的点（用户看到的蓝色圆圈）
          // 需要计算实际的贝塞尔控制点，使曲线在 t=0.5 时通过 midPoint
          const controlPoint = this.getQuadraticControlPoint(startPoint, endPoint, midPoint);
          return `M ${startPoint.x} ${startPoint.y} Q ${controlPoint.x} ${controlPoint.y} ${endPoint.x} ${endPoint.y}`;
        }
      }

      // 原有的多点直线逻辑
      return points.reduce((path, point, index) => {
        if (index === 0) {
          return `M ${point.x} ${point.y}`;
        } else {
          return `${path} L ${point.x} ${point.y}`;
        }
      }, "");
    } else if (lineType === EArrowLineType.CURVE) {
      return points.reduce((acc, point, index) => {
        if (index === 0) {
          return acc + `M ${point.x} ${point.y} `;
        }
        // 三阶贝塞尔曲线
        const middlePoint = this.getMiddlePoint(
          points[index - 1],
          point,
          forceVertical,
          index === 1 && sourceMarker !== EMarkerType.None,
          index === points.length - 1 && targetMarker !== EMarkerType.None
        );
        // 如果 point 是最后一个点，并且 targetMarker 不是 none，线
        return (
          acc +
          `L ${middlePoint[0].x} ${middlePoint[0].y} C ${middlePoint[1].x} ${middlePoint[1].y} ${middlePoint[2].x} ${middlePoint[2].y} ${middlePoint[3].x} ${middlePoint[3].y} L ${point.x} ${point.y} `
        );
      }, "");
    } else if (lineType === EArrowLineType.ORTHOGONAL) {
      // 只有两个点的情况下，计算正交线路径
      if (points.length === 2) {
        const orthogonalPoints = this.getOrthogonalPoints(
          points[0],
          points[1],
          arrow.sourceConnectId,
          arrow.targetConnectId,
          arrow.sourceCustomOffset,
          arrow.targetCustomOffset,
          arrow.sourceRotation,
          arrow.targetRotation,
          arrow.routeContext,
          arrow.waypoints
        );

        return orthogonalPoints.reduce((path, point, index) => {
          if (index === 0) {
            return `M ${point.x} ${point.y}`;
          } else {
            return `${path} L ${point.x} ${point.y}`;
          }
        }, "");
      }

      // 多个点的情况，直接连接
      return points.reduce((path, point, index) => {
        if (index === 0) {
          return `M ${point.x} ${point.y}`;
        } else {
          return `${path} L ${point.x} ${point.y}`;
        }
      }, "");
    }

    return "";
  }
}
