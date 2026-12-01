import type { ElementBounds } from "../types/board";
import type { Point } from "../types/point";
import type { BBox } from "../types/resize";

/** 作者元素倾斜声明的上限（度）；内置元素的任意角度旋转见 builtinRotation。 */
export const MAX_TILT = 30;

/** 元素当前倾斜角（度）：未声明 tilt 时恒为 0，越界按声明上限截断。 */
export function tiltOf(node: Readonly<Record<string, unknown>>, max: number | undefined): number {
  if (!max || typeof node.rotation !== "number" || !Number.isFinite(node.rotation)) return 0;
  return Math.max(-max, Math.min(max, node.rotation));
}

/** 支持任意角度旋转的内置元素类型；画框、分栏、导图节点与连线不旋转 */
export const ROTATABLE_TYPES: ReadonlySet<string> = new Set([
  "geometry",
  "richtext",
  "image",
  "handwrite",
  "document",
  "video",
  "webview",
  "whiteboard",
  "excerpt",
  "audio",
]);

/** 角度归一到 (-180, 180]，便于显示与比较 */
export function normalizeDegrees(degrees: number): number {
  const value = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return value === -180 ? 180 : value;
}

/** 内置元素当前的旋转角（度，绕中心）；不可旋转的类型与非法值恒为 0 */
export function builtinRotation(node: Readonly<Record<string, unknown>>): number {
  if (typeof node.type !== "string" || !ROTATABLE_TYPES.has(node.type)) return 0;
  const value = node.rotation;
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return normalizeDegrees(value);
}

/** 支持翻转的内置类型：形状只镜像轮廓（文字不镜像）、图片镜像画面、手写镜像笔迹 */
export const FLIPPABLE_TYPES: ReadonlySet<string> = new Set(["geometry", "image", "handwrite"]);

/** 元素当前的镜像系数；不支持翻转的类型恒为 1 */
export function flipScale(node: Readonly<Record<string, unknown>>): { x: 1 | -1; y: 1 | -1 } {
  if (typeof node.type !== "string" || !FLIPPABLE_TYPES.has(node.type)) return { x: 1, y: 1 };
  return { x: node.flipX === true ? -1 : 1, y: node.flipY === true ? -1 : 1 };
}

/** 绕框中心镜像的 SVG transform；未翻转时为 undefined */
export function flipTransform(
  node: Readonly<Record<string, unknown>>,
  box: BBox
): string | undefined {
  const scale = flipScale(node);
  if (scale.x === 1 && scale.y === 1) return undefined;
  const { x, y } = boxCenter(box);
  return `translate(${x} ${y}) scale(${scale.x} ${scale.y}) translate(${-x} ${-y})`;
}

/** 把点按元素的翻转镜像回去（命中判断用） */
export function unflipPoint(
  node: Readonly<Record<string, unknown>>,
  box: BBox,
  point: Point
): Point {
  const scale = flipScale(node);
  const center = boxCenter(box);
  return {
    x: scale.x === 1 ? point.x : 2 * center.x - point.x,
    y: scale.y === 1 ? point.y : 2 * center.y - point.y,
  };
}

/** 旋转手势的角度吸附：按住 ⇧ 按 15° 步进，否则在 0° / 90° / 180° / 270° 附近 4° 内轻吸附 */
export function snapRotation(degrees: number, stepped: boolean): number {
  if (stepped) return Math.round(degrees / 15) * 15;
  const right = Math.round(degrees / 90) * 90;
  return Math.abs(degrees - right) < 4 ? right : degrees;
}

/** 绕 pivot 转 delta 度：元素中心随之转动，自身角度累加 */
export function rotateBoxAround<T extends BBox & { rotation?: unknown }>(
  box: T,
  pivot: Point,
  delta: number,
  current: number
): T & { rotation: number } {
  const center = boxCenter(box);
  const next = rotatePoint(center, pivot, delta);
  return {
    ...box,
    x: box.x + next.x - center.x,
    y: box.y + next.y - center.y,
    rotation: normalizeDegrees(current + delta),
  };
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

/** 平移新框，让缩放前后的对应锚点在画布上重合。 */
export function keepAnchor(
  origin: BBox,
  next: BBox,
  anchor: Point,
  nextAnchor: Point,
  degrees: number
): BBox {
  const before = rotatePoint(anchor, boxCenter(origin), degrees);
  const after = rotatePoint(nextAnchor, boxCenter(next), degrees);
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
