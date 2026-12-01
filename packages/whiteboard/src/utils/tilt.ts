import type { ElementBounds } from "../types/board";
import type { Point } from "../types/point";
import type { BBox } from "../types/resize";

/** 作者元素倾斜声明的上限（度）；超出的是旋转而不是倾斜，交给将来的通用旋转。 */
export const MAX_TILT = 30;

/** 元素当前倾斜角（度）：未声明 tilt 时恒为 0，越界按声明上限截断。 */
export function tiltOf(node: Readonly<Record<string, unknown>>, max: number | undefined): number {
  if (!max || typeof node.rotation !== "number" || !Number.isFinite(node.rotation)) return 0;
  return Math.max(-max, Math.min(max, node.rotation));
}

export const boxCenter = (box: BBox): Point => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
});

export function rotatePoint(point: Point, center: Point, degrees: number): Point {
  const radians = (degrees * Math.PI) / 180,
    cos = Math.cos(radians),
    sin = Math.sin(radians);
  const dx = point.x - center.x,
    dy = point.y - center.y;
  return { x: center.x + dx * cos - dy * sin, y: center.y + dx * sin + dy * cos };
}

/** 绕中心倾斜后的外接矩形，供框选、视口裁剪与组选框使用。 */
export function tiltedBounds(box: BBox, degrees: number): ElementBounds {
  const center = boxCenter(box);
  const corners = [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x, y: box.y + box.height },
    { x: box.x + box.width, y: box.y + box.height },
  ].map(point => rotatePoint(point, center, degrees));
  const xs = corners.map(point => point.x),
    ys = corners.map(point => point.y);
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  };
}

/** 点是否落在倾斜后的矩形内：把点转回元素自身方向再按轴对齐判断。 */
export function hitTilted(box: BBox, degrees: number, point: Point): boolean {
  const local = rotatePoint(point, boxCenter(box), -degrees);
  return (
    local.x >= box.x &&
    local.x <= box.x + box.width &&
    local.y >= box.y &&
    local.y <= box.y + box.height
  );
}

/**
 * 缩放后的框平移补偿：resize 在元素自身方向上算出新框时，固定点 anchor 的局部坐标不变，
 * 但新框中心变了，绕新中心倾斜会让 anchor 在画布上漂移；平移新框抵消这段漂移。
 */
export function keepAnchor(origin: BBox, next: BBox, anchor: Point, degrees: number): BBox {
  const before = rotatePoint(anchor, boxCenter(origin), degrees);
  const after = rotatePoint(anchor, boxCenter(next), degrees);
  return { ...next, x: next.x + before.x - after.x, y: next.y + before.y - after.y };
}

/** 五档预设：0 与 ±max 的三分之一、三分之二，取整到度。 */
export function tiltPresets(max: number): number[] {
  const near = Math.round(max / 3),
    far = Math.round((max * 2) / 3);
  return [...new Set([-far, -near, 0, near, far])];
}

/** 「随手一点」：幅度落在 max 的四分之一到一半之间，方向随机，避免贴着 0 或顶到上限。 */
export function randomTilt(max: number, random: () => number = Math.random): number {
  const low = Math.max(1, Math.round(max / 4)),
    high = Math.max(low, Math.round(max / 2));
  const magnitude = low + Math.floor(random() * (high - low + 1));
  return random() < 0.5 ? -magnitude : magnitude;
}
