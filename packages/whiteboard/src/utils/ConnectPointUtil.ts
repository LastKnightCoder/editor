import { ArrowElement, BoardElement, CustomOffset, Point } from "../types";
import { rotatePoint } from "./tilt";
import {
  ARROW_CONNECT_ID,
  ARROW_CUSTOM_CONNECT_MIN_WORLD,
  ARROW_CUSTOM_CONNECT_PROXIMITY,
} from "../constants";

export type ConnectEdgeOrientation = "vertical" | "horizontal";

export interface CustomConnectCandidate {
  point: Point;
  customOffset: CustomOffset;
  distance: number;
}

export interface ElementCustomConnectCandidate extends CustomConnectCandidate {
  element: BoardElement & {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

const EPSILON = 1e-6;
const RECT_CONNECT_OFFSETS: Readonly<Partial<Record<string, CustomOffset>>> = {
  [ARROW_CONNECT_ID.LEFT]: { u: 0, v: 0.5 },
  [ARROW_CONNECT_ID.RIGHT]: { u: 1, v: 0.5 },
  [ARROW_CONNECT_ID.TOP]: { u: 0.5, v: 0 },
  [ARROW_CONNECT_ID.BOTTOM]: { u: 0.5, v: 1 },
  [ARROW_CONNECT_ID.CENTER]: { u: 0.5, v: 0.5 },
};

/** 矩形连接点的纯几何计算，画布绑定与离线示意图共用。 */
export function getRectConnectPoint(
  box: BoardElement,
  connectId?: string,
  customOffset?: CustomOffset,
  rotation = 0
): Point | null {
  const { x, y, width, height } = box;
  if (![x, y, width, height].every(Number.isFinite)) return null;
  const offset =
    connectId === ARROW_CONNECT_ID.CUSTOM ? customOffset : RECT_CONNECT_OFFSETS[connectId ?? ""];
  if (!offset || !Number.isFinite(offset.u) || !Number.isFinite(offset.v)) return null;
  const point = { x: x + offset.u * width, y: y + offset.v * height };
  return rotation ? rotatePoint(point, { x: x + width / 2, y: y + height / 2 }, rotation) : point;
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

const hasBBox = (
  element: BoardElement
): element is BoardElement & {
  x: number;
  y: number;
  width: number;
  height: number;
} => {
  return (
    typeof element.x === "number" &&
    typeof element.y === "number" &&
    typeof element.width === "number" &&
    typeof element.height === "number"
  );
};

/**
 * 计算"图形中心 → 鼠标"射线与图形 bbox 边缘的交点，作为自定义连接点候选。
 *
 * 采用 bbox slab 求交（与现有 5 个固定点同样基于 bbox 的模型一致）：
 * - 鼠标在 bbox 外时，交点为朝向鼠标一侧的近边点；
 * - 鼠标在 bbox 内时，交点为鼠标所在方位的边点（鼠标位于中心与该边点之间）。
 * 距离阈值过滤掉"鼠标深入图形内部"的情况——此时不吸附，保留为自由端点。
 */
export const getCustomConnectCandidate = (
  element: BoardElement & {
    x: number;
    y: number;
    width: number;
    height: number;
  },
  rawMousePoint: Point,
  zoom: number,
  /** 元素倾斜角（度）：在元素自身方向上求边缘交点，结果再转回画布 */
  rotation = 0
): CustomConnectCandidate | null => {
  const { x, y, width, height } = element;
  if (width <= 0 || height <= 0) return null;
  const cx = x + 0.5 * width;
  const cy = y + 0.5 * height;
  const center = { x: cx, y: cy };
  const mousePoint = rotation ? rotatePoint(rawMousePoint, center, -rotation) : rawMousePoint;
  const dx = mousePoint.x - cx;
  const dy = mousePoint.y - cy;

  // 鼠标恰在中心，无法确定方向
  if (Math.abs(dx) <= EPSILON && Math.abs(dy) <= EPSILON) return null;

  const halfW = 0.5 * width;
  const halfH = 0.5 * height;
  const tx = Math.abs(dx) > EPSILON ? halfW / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > EPSILON ? halfH / Math.abs(dy) : Infinity;
  const t = Math.min(tx, ty);

  const exitX = cx + t * dx;
  const exitY = cy + t * dy;

  const local: Point = {
    x: Math.max(x, Math.min(x + width, exitX)),
    y: Math.max(y, Math.min(y + height, exitY)),
  };

  const customOffset: CustomOffset = {
    u: clamp01((local.x - x) / width),
    v: clamp01((local.y - y) / height),
  };

  // 旋转不改变距离，在局部坐标里量即可
  const distance = Math.hypot(local.x - mousePoint.x, local.y - mousePoint.y);
  const point = rotation ? rotatePoint(local, center, rotation) : local;
  // 阈值取屏幕像素换算值与外扩框下限的较大者，避免外扩命中却被阈值拒绝
  const threshold = Math.max(ARROW_CUSTOM_CONNECT_PROXIMITY / zoom, ARROW_CUSTOM_CONNECT_MIN_WORLD);
  if (distance > threshold) return null;

  return { point, customOffset, distance };
};

export const getNearestCustomConnectCandidate = (
  elements: BoardElement[],
  mousePoint: Point,
  zoom: number,
  rotationOf: (element: BoardElement) => number = () => 0
): ElementCustomConnectCandidate | null => {
  let nearest: ElementCustomConnectCandidate | null = null;

  const visit = (items: BoardElement[]) => {
    for (const element of items) {
      if (element.type !== "arrow" && hasBBox(element)) {
        const candidate = getCustomConnectCandidate(element, mousePoint, zoom, rotationOf(element));
        if (candidate && (!nearest || candidate.distance < nearest.distance)) {
          nearest = {
            ...candidate,
            element,
          };
        }
      }

      if (Array.isArray(element.children) && element.children.length > 0) {
        visit(element.children);
      }
    }
  };

  visit(elements);
  return nearest;
};

/**
 * 判断端点是否"落在图形 bbox 内部"（需要提升渲染层级避免被图形遮挡）。
 *
 * - center：始终为内部点（位于 bbox 中心）；
 * - custom：当 u、v 均严格处于 (0,1) 开区间时为内部点（非矩形几何图形的边缘交点可能落在 bbox 内）；
 * - top/bottom/left/right：位于 bbox 边界，不算内部。
 * 仅依赖 ArrowBound 自身字段，无需绑定图形几何，便于在排序/导出等遍历中直接调用。
 */
export const isInteriorConnectBound = (bound?: {
  connectId?: string;
  customOffset?: CustomOffset;
}): boolean => {
  if (!bound?.connectId) return false;
  if (bound.connectId === ARROW_CONNECT_ID.CENTER) return true;
  if (bound.connectId === ARROW_CONNECT_ID.CUSTOM && bound.customOffset) {
    const { u, v } = bound.customOffset;
    return u > EPSILON && u < 1 - EPSILON && v > EPSILON && v < 1 - EPSILON;
  }
  return false;
};

export const isInteriorConnectElement = (element: BoardElement): boolean => {
  if (element.type !== "arrow") return false;
  const arrow = element as ArrowElement;
  return isInteriorConnectBound(arrow.source) || isInteriorConnectBound(arrow.target);
};

/**
 * 根据连接点所在边缘的法线方向，决定正交线先走水平还是垂直。
 * - top/bottom 边（法线垂直）→ 先垂直；
 * - left/right 边（法线水平）→ 先水平；
 * - custom 内部点或无法判定 → 返回 null，由调用方回退到距离启发式。
 */
export const getConnectEdgeOrientation = (
  connectId?: string,
  customOffset?: CustomOffset
): ConnectEdgeOrientation | null => {
  if (!connectId) return null;
  if (connectId === ARROW_CONNECT_ID.TOP || connectId === ARROW_CONNECT_ID.BOTTOM) {
    return "vertical";
  }
  if (connectId === ARROW_CONNECT_ID.LEFT || connectId === ARROW_CONNECT_ID.RIGHT) {
    return "horizontal";
  }
  if (connectId === ARROW_CONNECT_ID.CUSTOM && customOffset) {
    const { u, v } = customOffset;
    // 矩形自定义点恰在 bbox 边界上：上下边→垂直，左右边→水平；
    // 非矩形几何图形的边缘交点可能严格落在 bbox 内部 → 回退 null 由距离启发式处理。
    if (v <= EPSILON || v >= 1 - EPSILON) return "vertical";
    if (u <= EPSILON || u >= 1 - EPSILON) return "horizontal";
    return null;
  }
  return null;
};

export default {
  getCustomConnectCandidate,
  getNearestCustomConnectCandidate,
  isInteriorConnectBound,
  isInteriorConnectElement,
  getConnectEdgeOrientation,
};
