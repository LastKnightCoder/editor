/**
 * EmbedPDF v3 引擎协议 ↔ Tau 自有存储格式（StoredPdfAnnotation）的纯函数双向适配层。
 * - 不依赖 React 与引擎运行时实例；
 * - 保持 SQLite annotation_payload 的存量 JSON 契约不变（含 custom.text / contents / 历史未映射字段 / 全部 16 种混合模式）；
 * - 双向坐标均为 top-left 原点、y 轴向下的 PDF point，无需翻转 y 轴。
 */

import {
  EHighlightColor,
  PDF_ANNOTATION_SUBTYPE,
  PDF_BLEND_MODE,
  type PdfAnnotation,
  type PdfOriginRect,
  type StoredPdfAnnotation,
} from "@/types";
import { COLOR_SPECS, annotationColor, isEngineAnnotation } from "./annotationModel";

export interface EnginePageRef {
  readonly kind: "objectNumber";
  readonly objectNumber: number;
}

export type EngineAnnotationRef =
  | { readonly kind: "objectNumber"; readonly page: EnginePageRef; readonly objectNumber: number }
  | { readonly kind: "baseIndex"; readonly page: EnginePageRef; readonly baseIndex: number };

export interface EnginePagePoint {
  readonly x: number;
  readonly y: number;
}

export interface EnginePageBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface EnginePageQuad {
  readonly upperLeft: EnginePagePoint;
  readonly upperRight: EnginePagePoint;
  readonly lowerLeft: EnginePagePoint;
  readonly lowerRight: EnginePagePoint;
}

export interface EnginePageInfo {
  readonly ref: EnginePageRef;
  readonly index: number;
  readonly size: { readonly width: number; readonly height: number };
}

export type EngineMarkupSubtype = "highlight" | "underline" | "squiggly" | "strikeout";

export type EngineBlendMode =
  | "normal"
  | "multiply"
  | "screen"
  | "overlay"
  | "darken"
  | "lighten"
  | "color-dodge"
  | "color-burn"
  | "hard-light"
  | "soft-light"
  | "difference"
  | "exclusion"
  | "hue"
  | "saturation"
  | "color"
  | "luminosity";

interface EngineMarkupBase {
  readonly quadPoints: EnginePageQuad[];
  readonly rect: EnginePageBox;
  readonly color: string;
  readonly opacity: number;
  readonly richText: null;
  readonly ref: EngineAnnotationRef;
  readonly page: EnginePageRef;
  readonly hasAppearance: boolean;
  readonly appearanceState: null;
  readonly structurePosition: null;
  readonly nm: string | null;
  readonly contents: string | null;
  readonly subject: null;
  readonly blendMode: EngineBlendMode;
  readonly invisible: boolean;
  readonly hidden: boolean;
  readonly print: boolean;
  readonly noZoom: boolean;
  readonly noRotate: boolean;
  readonly noView: boolean;
  readonly readOnly: boolean;
  readonly locked: boolean;
  readonly toggleNoView: boolean;
  readonly lockedContents: boolean;
  readonly reply: null;
  readonly popup: null;
  readonly groupId: null;
  readonly author: string | null;
  readonly createdAt: string | null;
  readonly modifiedAt: string | null;
  readonly userId: null;
  readonly createdBy: null;
  readonly modifiedBy: null;
  readonly importedBy: null;
  readonly actions: null;
}

export interface EngineHighlightAnnotation extends EngineMarkupBase {
  readonly subtype: "highlight";
}

export interface EngineUnderlineAnnotation extends EngineMarkupBase {
  readonly subtype: "underline";
}

export interface EngineSquigglyAnnotation extends EngineMarkupBase {
  readonly subtype: "squiggly";
}

export interface EngineStrikeoutAnnotation extends EngineMarkupBase {
  readonly subtype: "strikeout";
  readonly intent: "strikeout-text-edit" | null;
}

export type EngineMarkupAnnotation =
  | EngineHighlightAnnotation
  | EngineUnderlineAnnotation
  | EngineSquigglyAnnotation
  | EngineStrikeoutAnnotation;

export interface EngineBundlePage {
  readonly page: EnginePageRef;
  readonly position: number;
  readonly size: { readonly width: number; readonly height: number };
}

export interface EngineAnnotationBundle {
  readonly format: "embedpdf/annotations";
  readonly version: 1;
  readonly pages: EngineBundlePage[];
  readonly items: Array<{
    readonly data: EngineMarkupAnnotation;
    readonly resources: Record<string, never>;
  }>;
  readonly resources: Record<string, never>;
}

export interface EngineMarkupPatch {
  subtype?: EngineMarkupSubtype;
  color?: string;
  opacity?: number;
  blendMode?: EngineBlendMode;
  contents?: string | null;
  quadPoints?: EnginePageQuad[];
}

export interface EngineMarkupSnapshot {
  readonly subtype: EngineMarkupSubtype;
  readonly rect: EnginePageBox;
  readonly quadPoints: EnginePageQuad[];
  readonly color: string;
  readonly opacity: number;
  readonly nm: string | null;
  readonly contents: string | null;
  readonly blendMode?: string;
  readonly author?: string | null;
  readonly createdAt?: string | null;
  readonly modifiedAt?: string | null;
}

const STORED_TO_ENGINE_SUBTYPE: Partial<Record<number, EngineMarkupSubtype>> = {
  [PDF_ANNOTATION_SUBTYPE.HIGHLIGHT]: "highlight",
  [PDF_ANNOTATION_SUBTYPE.UNDERLINE]: "underline",
  [PDF_ANNOTATION_SUBTYPE.SQUIGGLY]: "squiggly",
  [PDF_ANNOTATION_SUBTYPE.STRIKEOUT]: "strikeout",
};

const ENGINE_TO_STORED_SUBTYPE: Record<EngineMarkupSubtype, number> = {
  highlight: PDF_ANNOTATION_SUBTYPE.HIGHLIGHT,
  underline: PDF_ANNOTATION_SUBTYPE.UNDERLINE,
  squiggly: PDF_ANNOTATION_SUBTYPE.SQUIGGLY,
  strikeout: PDF_ANNOTATION_SUBTYPE.STRIKEOUT,
};

const STORED_TO_ENGINE_BLEND_MODE: Record<number, EngineBlendMode> = {
  [PDF_BLEND_MODE.Normal]: "normal",
  [PDF_BLEND_MODE.Multiply]: "multiply",
  [PDF_BLEND_MODE.Screen]: "screen",
  [PDF_BLEND_MODE.Overlay]: "overlay",
  [PDF_BLEND_MODE.Darken]: "darken",
  [PDF_BLEND_MODE.Lighten]: "lighten",
  [PDF_BLEND_MODE.ColorDodge]: "color-dodge",
  [PDF_BLEND_MODE.ColorBurn]: "color-burn",
  [PDF_BLEND_MODE.HardLight]: "hard-light",
  [PDF_BLEND_MODE.SoftLight]: "soft-light",
  [PDF_BLEND_MODE.Difference]: "difference",
  [PDF_BLEND_MODE.Exclusion]: "exclusion",
  [PDF_BLEND_MODE.Hue]: "hue",
  [PDF_BLEND_MODE.Saturation]: "saturation",
  [PDF_BLEND_MODE.Color]: "color",
  [PDF_BLEND_MODE.Luminosity]: "luminosity",
};

const ENGINE_TO_STORED_BLEND_MODE: Record<EngineBlendMode, number> = {
  normal: PDF_BLEND_MODE.Normal,
  multiply: PDF_BLEND_MODE.Multiply,
  screen: PDF_BLEND_MODE.Screen,
  overlay: PDF_BLEND_MODE.Overlay,
  darken: PDF_BLEND_MODE.Darken,
  lighten: PDF_BLEND_MODE.Lighten,
  "color-dodge": PDF_BLEND_MODE.ColorDodge,
  "color-burn": PDF_BLEND_MODE.ColorBurn,
  "hard-light": PDF_BLEND_MODE.HardLight,
  "soft-light": PDF_BLEND_MODE.SoftLight,
  difference: PDF_BLEND_MODE.Difference,
  exclusion: PDF_BLEND_MODE.Exclusion,
  hue: PDF_BLEND_MODE.Hue,
  saturation: PDF_BLEND_MODE.Saturation,
  color: PDF_BLEND_MODE.Color,
  luminosity: PDF_BLEND_MODE.Luminosity,
};

export function toEngineSubtype(type: number): EngineMarkupSubtype | null {
  return STORED_TO_ENGINE_SUBTYPE[type] ?? null;
}

export function toStoredSubtype(subtype: EngineMarkupSubtype): number {
  return ENGINE_TO_STORED_SUBTYPE[subtype];
}

function defaultEngineBlendMode(subtype: EngineMarkupSubtype): EngineBlendMode {
  return subtype === "highlight" ? "multiply" : "normal";
}

export function toEngineBlendMode(
  subtype: EngineMarkupSubtype,
  blendMode?: number
): EngineBlendMode {
  if (
    typeof blendMode === "number" &&
    Object.prototype.hasOwnProperty.call(STORED_TO_ENGINE_BLEND_MODE, blendMode)
  ) {
    return STORED_TO_ENGINE_BLEND_MODE[blendMode];
  }
  return defaultEngineBlendMode(subtype);
}

export function toStoredBlendMode(blendMode?: string): number | null {
  if (
    typeof blendMode === "string" &&
    Object.prototype.hasOwnProperty.call(ENGINE_TO_STORED_BLEND_MODE, blendMode)
  ) {
    return ENGINE_TO_STORED_BLEND_MODE[blendMode as EngineBlendMode];
  }
  return null;
}

function isKnownStoredBlendMode(blendMode: unknown): blendMode is number {
  return (
    typeof blendMode === "number" &&
    Object.prototype.hasOwnProperty.call(STORED_TO_ENGINE_BLEND_MODE, blendMode)
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isValidOriginRect(rect?: PdfOriginRect | null): rect is PdfOriginRect {
  return Boolean(
    rect &&
    rect.origin &&
    rect.size &&
    isFiniteNumber(rect.origin.x) &&
    isFiniteNumber(rect.origin.y) &&
    isFiniteNumber(rect.size.width) &&
    isFiniteNumber(rect.size.height) &&
    rect.size.width > 0 &&
    rect.size.height > 0
  );
}

export function originRectToBox(rect: PdfOriginRect): EnginePageBox {
  return {
    x: rect.origin.x,
    y: rect.origin.y,
    width: rect.size.width,
    height: rect.size.height,
  };
}

export function boxToOriginRect(box: EnginePageBox): PdfOriginRect {
  return {
    origin: { x: box.x, y: box.y },
    size: { width: box.width, height: box.height },
  };
}

export function rectToQuad(rect: PdfOriginRect): EnginePageQuad {
  const x1 = rect.origin.x;
  const y1 = rect.origin.y;
  const x2 = x1 + rect.size.width;
  const y2 = y1 + rect.size.height;
  return {
    upperLeft: { x: x1, y: y1 },
    upperRight: { x: x2, y: y1 },
    lowerLeft: { x: x1, y: y2 },
    lowerRight: { x: x2, y: y2 },
  };
}

export function quadToRect(quad: EnginePageQuad): PdfOriginRect {
  const xs = [quad.upperLeft.x, quad.upperRight.x, quad.lowerLeft.x, quad.lowerRight.x];
  const ys = [quad.upperLeft.y, quad.upperRight.y, quad.lowerLeft.y, quad.lowerRight.y];
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);
  return {
    origin: { x: minX, y: minY },
    size: { width: maxX - minX, height: maxY - minY },
  };
}

function boundingBoxOfRects(rects: readonly PdfOriginRect[]): EnginePageBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.origin.x);
    minY = Math.min(minY, r.origin.y);
    maxX = Math.max(maxX, r.origin.x + r.size.width);
    maxY = Math.max(maxY, r.origin.y + r.size.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function toIsoDate(value?: Date | string | number | null): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function resolveQuadsAndBox(
  stored: StoredPdfAnnotation
): { rect: EnginePageBox; quadPoints: EnginePageQuad[] } | null {
  const quads = (stored.quadPoints ?? []).filter(quad => {
    const points = [quad.upperLeft, quad.upperRight, quad.lowerRight, quad.lowerLeft];
    return (
      points.every(point => point && Number.isFinite(point.x) && Number.isFinite(point.y)) &&
      Math.abs(
        points.reduce((area, point, index) => {
          const next = points[(index + 1) % points.length];
          return area + point.x * next.y - next.x * point.y;
        }, 0)
      ) > 0
    );
  });
  if (quads.length) {
    return {
      rect: isValidOriginRect(stored.rect)
        ? originRectToBox(stored.rect)
        : boundingBoxOfRects(quads.map(quadToRect)),
      quadPoints: structuredClone(quads),
    };
  }
  const validSegments = (stored.segmentRects ?? []).filter(isValidOriginRect);
  const hasRect = isValidOriginRect(stored.rect);
  if (validSegments.length > 0) {
    return {
      rect: hasRect ? originRectToBox(stored.rect) : boundingBoxOfRects(validSegments),
      quadPoints: validSegments.map(rectToQuad),
    };
  }
  if (hasRect) {
    return {
      rect: originRectToBox(stored.rect),
      quadPoints: [rectToQuad(stored.rect)],
    };
  }
  return null;
}

function isPdfAnnotationRecord(
  target: PdfAnnotation | StoredPdfAnnotation
): target is PdfAnnotation {
  return "pdfId" in target && "annotation" in target;
}

/** 导入引擎与回滚补丁共用的颜色解析：优先标注自身 color，其次记录级 color，缺省为黄 */
export function resolveAnnotationHexColor(target: PdfAnnotation | StoredPdfAnnotation): string {
  if (isPdfAnnotationRecord(target)) {
    return target.annotation.color || COLOR_SPECS[annotationColor(target)].pdfHex;
  }
  return target.color || COLOR_SPECS[EHighlightColor.Yellow].pdfHex;
}

/** 写入引擎 /Contents 时的文本解析：保留非空原始 contents，否则回退到非空 custom.text */
function resolveEngineContents(stored: StoredPdfAnnotation): string | null {
  if (stored.nativeSourceKey) return stored.contents || null;
  if (typeof stored.contents === "string" && stored.contents.trim().length > 0) {
    return stored.contents;
  }
  const customText = stored.custom?.text;
  if (typeof customText === "string" && customText.trim().length > 0) {
    return customText;
  }
  return null;
}

/**
 * 将 DB 存量文本标注打包为 v3 `AnnotationBundle`，用于 `annotation.import(bundle, { history: false, attribution: 'restore' })`。
 * 非文本标注（区域/页边）、页码越界或无有效几何的记录会被安全跳过。
 */
export function toAnnotationBundle(
  records: readonly PdfAnnotation[],
  pages: readonly EnginePageInfo[]
): EngineAnnotationBundle {
  const pageByIndex = new Map<number, EnginePageInfo>();
  for (const page of pages) {
    pageByIndex.set(page.index, page);
  }

  const usedPages = new Map<number, EngineBundlePage>();
  const staged: Array<{ pageIndex: number; data: EngineMarkupAnnotation }> = [];
  let nextObjNum = 1;

  for (const record of records) {
    if (!isEngineAnnotation(record)) continue;
    const stored = record.annotation;
    const subtype = toEngineSubtype(stored.type);
    if (!subtype) continue;

    const pageInfo = pageByIndex.get(stored.pageIndex);
    if (!pageInfo) continue;

    const geometry = resolveQuadsAndBox(stored);
    if (!geometry) continue;

    if (!usedPages.has(pageInfo.index)) {
      usedPages.set(pageInfo.index, {
        page: pageInfo.ref,
        position: pageInfo.index,
        size: { width: pageInfo.size.width, height: pageInfo.size.height },
      });
    }

    const base: EngineMarkupBase = {
      quadPoints: geometry.quadPoints,
      rect: geometry.rect,
      color: resolveAnnotationHexColor(record),
      opacity: isFiniteNumber(stored.opacity) ? stored.opacity : 1,
      richText: null,
      ref: { kind: "objectNumber", page: pageInfo.ref, objectNumber: nextObjNum++ },
      page: pageInfo.ref,
      hasAppearance: false,
      appearanceState: null,
      structurePosition: null,
      nm: stored.id || null,
      contents: resolveEngineContents(stored),
      subject: null,
      blendMode: toEngineBlendMode(subtype, stored.blendMode),
      invisible: false,
      hidden: false,
      print: true,
      noZoom: false,
      noRotate: false,
      noView: false,
      readOnly: false,
      locked: false,
      toggleNoView: false,
      lockedContents: false,
      reply: null,
      popup: null,
      groupId: null,
      author: typeof stored.author === "string" ? stored.author : null,
      createdAt: toIsoDate(stored.created) ?? toIsoDate(record.createTime),
      modifiedAt: toIsoDate(stored.modified) ?? toIsoDate(record.updateTime),
      userId: null,
      createdBy: null,
      modifiedBy: null,
      importedBy: null,
      actions: null,
    };

    const data: EngineMarkupAnnotation =
      subtype === "strikeout"
        ? { ...base, subtype: "strikeout", intent: null }
        : { ...base, subtype };

    staged.push({ pageIndex: pageInfo.index, data });
  }

  staged.sort((a, b) => a.pageIndex - b.pageIndex);

  return {
    format: "embedpdf/annotations",
    version: 1,
    pages: Array.from(usedPages.values()).sort((a, b) => a.position - b.position),
    items: staged.map(entry => ({ data: entry.data, resources: {} })),
    resources: {},
  };
}

function normalizeQuote(text?: string | null): string {
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
}

function resolveMergedBlendMode(
  existing: StoredPdfAnnotation | null,
  annot: EngineMarkupSnapshot
): number | undefined {
  const mapped = toStoredBlendMode(annot.blendMode);
  if (mapped === null) {
    return existing?.blendMode;
  }

  // 旧记录携带未知数值编码，且引擎返回的仍是默认回退值时，不静默覆盖原值
  if (existing && existing.blendMode !== undefined && !isKnownStoredBlendMode(existing.blendMode)) {
    const existingSubtype = toEngineSubtype(existing.type);
    if (existingSubtype && annot.blendMode === defaultEngineBlendMode(existingSubtype)) {
      return existing.blendMode;
    }
  }

  if (mapped === PDF_BLEND_MODE.Normal && annot.subtype !== "highlight") {
    // 原本就是显式 Normal(0) 的旧下划线/删除线/波浪线保留 0；新建或从高亮切换过来则省略该字段
    return existing?.blendMode === PDF_BLEND_MODE.Normal ? PDF_BLEND_MODE.Normal : undefined;
  }

  return mapped;
}

/**
 * 将 v3 引擎标注写回 Tau 存储格式。
 * - 更新存量记录（`existing !== null`）：无损保留原 `contents`、`custom`（含 `custom.text` 原始空白/换行）、`created` 及未映射字段；仅在显式传入 `fallbackText` 时更新摘录。
 * - 新建记录（`existing === null`）：把选区原文同步写入 `custom.text` 与 `contents`。
 */
export function mergeEngineAnnotation(
  existing: StoredPdfAnnotation | null,
  annot: EngineMarkupSnapshot,
  pageIndex: number,
  fallbackText?: string
): StoredPdfAnnotation {
  const segmentRects =
    annot.quadPoints.length > 0 ? annot.quadPoints.map(quadToRect) : existing?.segmentRects;

  const nextBlendMode = resolveMergedBlendMode(existing, annot);

  const next: StoredPdfAnnotation = {
    ...(existing ?? {}),
    id: existing?.id || annot.nm || "",
    type: toStoredSubtype(annot.subtype),
    pageIndex,
    rect: boxToOriginRect(annot.rect),
    color: annot.color,
    opacity: annot.opacity,
    created: existing?.created ?? annot.createdAt ?? new Date().toISOString(),
    modified: annot.modifiedAt ?? new Date().toISOString(),
  };

  if (existing) {
    // 更新已有记录：保留原始 contents 与 custom；仅当显式传入 fallbackText 时才替换摘录
    if (typeof fallbackText === "string") {
      const explicitQuote = normalizeQuote(fallbackText);
      next.custom = { ...(existing.custom ?? {}), text: explicitQuote };
    } else if (existing.custom) {
      next.custom = { ...existing.custom };
    }
  } else {
    const quote = normalizeQuote(fallbackText) || normalizeQuote(annot.contents);
    next.contents = quote;
    if (quote) {
      next.custom = { text: quote };
    }
  }

  if (segmentRects && segmentRects.length > 0) {
    next.segmentRects = segmentRects;
    if (annot.quadPoints.length) next.quadPoints = structuredClone(annot.quadPoints);
  } else {
    delete next.segmentRects;
  }

  if (nextBlendMode !== undefined) {
    next.blendMode = nextBlendMode;
  } else {
    delete next.blendMode;
  }

  if (typeof annot.author === "string") {
    next.author = annot.author;
  }

  return next;
}

/** 从存储记录（或 StoredPdfAnnotation）构造引擎更新补丁，与导入共用完整的默认值解析 */
export function toEnginePatch(target: PdfAnnotation | StoredPdfAnnotation): EngineMarkupPatch {
  const stored = isPdfAnnotationRecord(target) ? target.annotation : target;
  const subtype = toEngineSubtype(stored.type) ?? "highlight";
  const geometry = resolveQuadsAndBox(stored);
  return {
    subtype,
    color: resolveAnnotationHexColor(target),
    opacity: isFiniteNumber(stored.opacity) ? stored.opacity : 1,
    blendMode: toEngineBlendMode(subtype, stored.blendMode),
    contents: resolveEngineContents(stored),
    ...(geometry ? { quadPoints: geometry.quadPoints } : {}),
  };
}
