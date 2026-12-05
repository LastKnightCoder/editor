/**
 * 右侧辅助栏的空间计算：打开后正文太窄时先收起侧栏换空间，
 * 仍不够才退化为覆盖浮层——任何窗口宽度下正文都不会被挤到不可读。
 */

import { ASSIST_MAX_W, ASSIST_MIN_W, SIDEBAR_COLLAPSED_W } from "./shellStore";

/** 侧栏拖宽热区宽度（AppShell 网格第二列） */
const RESIZER_W = 4;
/** 辅助栏与窗口右 / 下缘的间距（同页面底部留白 pb-[18px]） */
const ASSIST_GUTTER = 18;
/** 并排时正文最小宽度（约一列正文阅读宽 + 页边距）：低于此值先收起侧栏 */
const MAIN_MIN_BESIDE = 720;
/** 收起侧栏后仍低于此值：改为覆盖浮层，不再挤压正文 */
const MAIN_MIN_OVERLAY = 560;
/** 宽分屏视图（如白板）并排时左侧正文的最小保底宽度 */
const WIDE_MAIN_MIN_OVERLAY = 440;

export interface AssistWidthInput {
  windowWidth: number;
  assistWidth: number;
  wideAssistWidth: number | null;
  defaultWidthRatio?: number;
  maxWidthRatio?: number;
}

export interface ResolvedAssistWidth {
  width: number;
  minWidth: number;
  maxWidth: number;
  isWide: boolean;
}

/** 按当前辅助栏视图是否声明宽分屏占比计算有效栏宽与拖拽上限；常规视图与宽分屏视图互不覆盖 */
export function resolveAssistWidth({
  windowWidth,
  assistWidth,
  wideAssistWidth,
  defaultWidthRatio,
  maxWidthRatio,
}: AssistWidthInput): ResolvedAssistWidth {
  if (!defaultWidthRatio && !maxWidthRatio) {
    return {
      width: Math.min(ASSIST_MAX_W, Math.max(ASSIST_MIN_W, Math.round(assistWidth))),
      minWidth: ASSIST_MIN_W,
      maxWidth: ASSIST_MAX_W,
      isWide: false,
    };
  }
  const maxWidth = Math.max(
    ASSIST_MAX_W,
    Math.round(windowWidth * (maxWidthRatio ?? Math.max(defaultWidthRatio ?? 0.5, 0.6)))
  );
  const defaultWidth = Math.round(windowWidth * (defaultWidthRatio ?? 0.5));
  const raw = wideAssistWidth ?? defaultWidth;
  return {
    width: Math.min(maxWidth, Math.max(ASSIST_MIN_W, Math.round(raw))),
    minWidth: ASSIST_MIN_W,
    maxWidth,
    isWide: true,
  };
}

export interface AssistLayoutInput {
  windowWidth: number;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  assistWidth: number;
  /** 宽分屏视图可降低并排所需的左侧正文最小宽度 */
  isWide?: boolean;
}

export interface AssistLayout {
  mode: "beside" | "overlay";
  /** 需要为辅助栏自动收起侧栏 */
  collapseSidebar: boolean;
  /** 裁决后的正文可用宽度（覆盖浮层时为不含辅助栏的整宽） */
  mainWidth: number;
}

export function resolveAssistLayout({
  windowWidth,
  sidebarWidth,
  sidebarCollapsed,
  assistWidth,
  isWide = false,
}: AssistLayoutInput): AssistLayout {
  const rest = (sidebar: number) => windowWidth - sidebar - RESIZER_W;
  const beside = (sidebar: number) => rest(sidebar) - assistWidth - ASSIST_GUTTER;
  const minOverlay = isWide ? WIDE_MAIN_MIN_OVERLAY : MAIN_MIN_OVERLAY;

  const current = sidebarCollapsed ? SIDEBAR_COLLAPSED_W : sidebarWidth;
  if (beside(current) >= MAIN_MIN_BESIDE) {
    return {
      mode: "beside",
      collapseSidebar: false,
      mainWidth: beside(current),
    };
  }
  if (beside(SIDEBAR_COLLAPSED_W) >= minOverlay) {
    return {
      mode: "beside",
      collapseSidebar: !sidebarCollapsed,
      mainWidth: beside(SIDEBAR_COLLAPSED_W),
    };
  }
  // 收起也不够：覆盖浮层不挤正文，侧栏保持用户原状
  return { mode: "overlay", collapseSidebar: false, mainWidth: rest(current) };
}
