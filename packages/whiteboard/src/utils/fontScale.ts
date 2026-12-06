import type { CSSProperties } from "react";
import type Board from "../Board";
import type { BoardElement, Operation } from "../types";
import { isElementLocked } from "./ElementEditUtil";
import PathUtil from "./PathUtil";

export const FONT_SCALE_DEFAULT = 1;
export const FONT_SCALE_MIN = 0.6;
export const FONT_SCALE_MAX = 4;
export const FONT_SCALE_MIN_PERCENT = 60;
export const FONT_SCALE_MAX_PERCENT = 400;
export const FONT_SCALE_STEP_PERCENT = 10;

export const FONT_SCALE_PRESETS = [
  { key: "sm", scale: 0.75, percent: 75 },
  { key: "md", scale: 1, percent: 100 },
  { key: "lg", scale: 1.35, percent: 135 },
  { key: "xl", scale: 2, percent: 200 },
] as const;

export type FontScalePresetKey = (typeof FONT_SCALE_PRESETS)[number]["key"];

const FONT_SCALABLE_TYPES = new Set(["richtext", "geometry", "arrow"]);

export function supportsFontScale(type: string): boolean {
  return FONT_SCALABLE_TYPES.has(type);
}

/** 归一化字号倍率：钳制到有效区间，100%（默认）归为 undefined，不写入冗余字段 */
export function normalizeFontScale(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const clamped = Math.round(Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, raw)) * 100) / 100;
  return clamped === FONT_SCALE_DEFAULT ? undefined : clamped;
}

export function resolveFontScale(element: BoardElement | { fontScale?: unknown }): number {
  return normalizeFontScale(element.fontScale) ?? FONT_SCALE_DEFAULT;
}

export function fontScaleToPercent(scale: number): number {
  return Math.round(scale * 100);
}

export function percentToFontScale(percent: number): number | undefined {
  if (!Number.isFinite(percent)) return undefined;
  return normalizeFontScale(percent / 100);
}

/** 相对画布继承的全局正文字号缩放；默认倍率返回 undefined，不产生多余内联样式 */
export function fontScaleStyle(scale: number): CSSProperties | undefined {
  const normalized = normalizeFontScale(scale);
  return normalized === undefined ? undefined : { fontSize: `${normalized}em` };
}

/** 多选字号的作用对象：去重并剔除锁定或不支持字号的元素 */
export function getFontScaleTargets(elements: readonly BoardElement[]): BoardElement[] {
  const byId = new Map<string, BoardElement>();
  elements.forEach(el => {
    if (!isElementLocked(el) && supportsFontScale(el.type)) {
      byId.set(el.id, el);
    }
  });
  return [...byId.values()];
}

/** 生成批量修改 fontScale 的 set_node 操作，单次 board.apply 记为一步撤销 */
export function buildFontScaleOps(
  board: Board,
  targets: readonly BoardElement[],
  rawScale: number | undefined
): Operation[] {
  const next = rawScale === undefined ? undefined : normalizeFontScale(rawScale);
  const ops: Operation[] = [];
  targets.forEach(target => {
    const path = PathUtil.getPathByElement(board, target);
    const current = path && PathUtil.getElementByPath(board, path);
    if (!path || !current || isElementLocked(current) || !supportsFontScale(current.type)) return;
    if (normalizeFontScale(current.fontScale) === next) return;
    ops.push({
      type: "set_node",
      path,
      properties: { fontScale: current.fontScale },
      newProperties: { fontScale: next },
    });
  });
  return ops;
}
