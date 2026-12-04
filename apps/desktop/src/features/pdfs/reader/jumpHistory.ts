/**
 * PDF 内链跳转历史栈、目标区域裁剪与外链协议校验（纯函数模块，无 React 依赖）。
 */

import type { PageDestination } from "@embedpdf/engine";

export interface JumpLocation {
  pageIndex: number;
  pageNumber: number;
  y: number;
  x?: number;
  viewRotation?: 0 | 90 | 180 | 270;
  section?: string;
}

export interface JumpHistoryState {
  readonly entries: readonly JumpLocation[];
  readonly cursor: number;
}

export const EMPTY_JUMP_HISTORY: JumpHistoryState = {
  entries: [],
  cursor: -1,
};

const MAX_JUMP_HISTORY = 30;
/** 同页内位移小于该 PDF 点数时视为同屏微调，不入跳转栈 */
const SAME_PAGE_MIN_DELTA_PT = 40;

export function pushJump(
  state: JumpHistoryState,
  origin: JumpLocation,
  destination: JumpLocation,
  maxEntries = MAX_JUMP_HISTORY
): JumpHistoryState {
  if (
    origin.pageIndex === destination.pageIndex &&
    origin.viewRotation === destination.viewRotation &&
    Math.hypot((origin.x ?? 0) - (destination.x ?? 0), origin.y - destination.y) <
      SAME_PAGE_MIN_DELTA_PT
  ) {
    return state;
  }

  let next: JumpLocation[];
  if (state.entries.length === 0 || state.cursor < 0) {
    next = [origin, destination];
  } else {
    next = state.entries.slice(0, state.cursor + 1);
    next[state.cursor] = origin;
    next.push(destination);
  }

  if (next.length > maxEntries) {
    next = next.slice(next.length - maxEntries);
  }
  return {
    entries: next,
    cursor: next.length - 1,
  };
}

export function canGoBack(state: JumpHistoryState): boolean {
  return state.cursor > 0 && state.cursor < state.entries.length;
}

export function canGoForward(state: JumpHistoryState): boolean {
  return state.cursor >= 0 && state.cursor < state.entries.length - 1;
}

export function previousJump(state: JumpHistoryState): JumpLocation | null {
  return canGoBack(state) ? state.entries[state.cursor - 1] : null;
}

export function nextJump(state: JumpHistoryState): JumpLocation | null {
  return canGoForward(state) ? state.entries[state.cursor + 1] : null;
}

export function stepBack(
  state: JumpHistoryState,
  currentLocation?: JumpLocation
): { state: JumpHistoryState; target: JumpLocation | null } {
  if (!canGoBack(state)) return { state, target: null };
  const entries = [...state.entries];
  if (currentLocation) {
    entries[state.cursor] = currentLocation;
  }
  const cursor = state.cursor - 1;
  return {
    state: { entries, cursor },
    target: entries[cursor],
  };
}

export function stepForward(
  state: JumpHistoryState,
  currentLocation?: JumpLocation
): { state: JumpHistoryState; target: JumpLocation | null } {
  if (!canGoForward(state)) return { state, target: null };
  const entries = [...state.entries];
  if (currentLocation) {
    entries[state.cursor] = currentLocation;
  }
  const cursor = state.cursor + 1;
  return {
    state: { entries, cursor },
    target: entries[cursor],
  };
}

/** 从 v3 PageDestination 提取用于定位与落地提示的 PDF 点坐标（top-left 原点） */
export function destinationPoint(dest: PageDestination): { x: number; y: number } {
  switch (dest.kind) {
    case "xyz":
      return { x: Math.max(0, dest.x ?? 0), y: Math.max(0, dest.y ?? 0) };
    case "fitH":
    case "fitBH":
      return { x: 0, y: Math.max(0, dest.y ?? 0) };
    case "fitV":
    case "fitBV":
      return { x: Math.max(0, dest.x ?? 0), y: 0 };
    case "fitR":
      return { x: Math.max(0, dest.x), y: Math.max(0, dest.y) };
    default:
      return { x: 0, y: 0 };
  }
}

export interface PreviewCropResult {
  rect: { x: number; y: number; width: number; height: number };
  /** 目标行在裁剪框高度中的相对位置 [0, 1]，用于左侧定位竖标对齐 */
  indicatorFraction: number;
}

/**
 * 计算内链悬停预读卡的真实 PDF 裁剪框（PDF 点坐标）：
 * - 宽度取整页宽，保证参考文献、长公式与图表标题不被左右裁断；
 * - 高度取约 0.44 倍页宽（美标页约 270pt），目标行上方留 ~28pt 余白，自动夹紧页首/页底。
 */
export function computePreviewCropRect(
  dest: PageDestination,
  pageSize: { width: number; height: number },
  previewSize: { width: number; height: number }
): PreviewCropResult {
  const width = Math.max(1, pageSize.width);
  const pageHeight = Math.max(1, pageSize.height);
  const anchorY = Math.min(pageHeight, destinationPoint(dest).y);

  const preferredHeight =
    dest.kind === "fitR" && dest.height > 40
      ? Math.max(dest.height + 56, Math.round(width * 0.36))
      : Math.round(width * 0.44);
  const cropHeight = Math.min(
    pageHeight,
    (width * previewSize.height) / previewSize.width,
    Math.max(180, Math.min(360, preferredHeight))
  );
  const headroom = Math.min(28, cropHeight * 0.2);
  const cropY = Math.max(0, Math.min(pageHeight - cropHeight, anchorY - headroom));
  const indicatorFraction = Math.max(0, Math.min(1, (anchorY - cropY) / cropHeight));

  return {
    rect: { x: 0, y: cropY, width, height: cropHeight },
    indicatorFraction,
  };
}

export type ClassifiedLinkUri =
  | { kind: "web"; uri: string; host: string; displayPath: string }
  | { kind: "external"; uri: string; host: string; displayPath: string }
  | { kind: "blocked"; uri: string };

/** 校验 PDF 外链协议：http/https 走右栏（Ctrl+点走外部浏览器），mailto 走外部，其余危险协议一律拦截 */
export function classifyLinkUri(rawUri: string): ClassifiedLinkUri {
  const trimmed = rawUri.trim();
  if (!trimmed) return { kind: "blocked", uri: trimmed };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { kind: "blocked", uri: trimmed };
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol === "http:" || protocol === "https:") {
    const rawPath = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
    const displayPath = rawPath.length > 36 ? `${rawPath.slice(0, 35)}…` : rawPath;
    return { kind: "web", uri: trimmed, host: parsed.host, displayPath };
  }
  if (protocol === "mailto:") {
    const address = trimmed.slice("mailto:".length).split("?")[0] || trimmed;
    return { kind: "external", uri: trimmed, host: address, displayPath: "" };
  }
  return { kind: "blocked", uri: trimmed };
}
