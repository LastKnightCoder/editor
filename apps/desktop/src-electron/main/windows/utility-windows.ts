import { screen, type BrowserWindow } from "electron";
import { isAppQuitting } from "../app-quit-state";
import {
  createWindow,
  hideAuxiliaryWindow,
  quitIfNoVisibleWindow,
  revealWindow,
} from "./create-window";
import { findWindow, focusExisting, registerWindow } from "./window-registry";
import { hasRememberedBounds, initialBounds, rememberBounds } from "./window-state";

/** 零散的工具窗口：快捷卡片、反馈 */

const QUICK_CARD_KEY = "quick-card";
const QUICK_TODO_KEY = "quick-todo";
const QUICK_TODO_SIZE = { width: 560, height: 184 };
const QUICK_TODO_MIN_HEIGHT = 184;
const QUICK_TODO_MAX_HEIGHT = 420;
const FEEDBACK_KEY = "feedback";
const FEEDBACK_SIZE = { width: 440, height: 640 };

/** 快捷卡片窗口：打开即新建一张卡片；单例，再次唤起聚焦已有窗口（不重复建卡） */
export function createQuickCardWindow() {
  if (focusExisting(QUICK_CARD_KEY)) return;
  const win = createWindow({
    route: "/quick-card",
    // 尺寸同卡片编辑窗口
    ...initialBounds(QUICK_CARD_KEY, { width: 560, height: 680 }, []),
    minWidth: 480,
    minHeight: 400,
    alwaysOnTop: true,
  });
  registerWindow(QUICK_CARD_KEY, win);
  rememberBounds(QUICK_CARD_KEY, win);
}

export const findFeedbackWindow = () => findWindow(FEEDBACK_KEY);

/** 首次打开贴在发起窗口右侧内缘，避免整块挡住正在复现问题的区域中央 */
function besideAnchor(anchor: BrowserWindow) {
  const box = anchor.getBounds();
  const area = screen.getDisplayMatching(box).workArea;
  const { width, height } = FEEDBACK_SIZE;
  return {
    width,
    height,
    x: Math.max(area.x, Math.min(box.x + box.width - width - 24, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(box.y + 56, area.y + area.height - height)),
  };
}

/** 关闭请求交由渲染端确认，退出时才销毁。 */
function ensureFeedbackWindow(): BrowserWindow {
  const existing = findFeedbackWindow();
  if (existing) return existing;
  const win = createWindow({
    document: "auxiliary",
    route: "/feedback",
    role: "utility",
    ...initialBounds(FEEDBACK_KEY, FEEDBACK_SIZE, []),
    minWidth: 400,
    minHeight: 520,
    alwaysOnTop: true,
    show: false,
    devTools: false,
  });
  registerWindow(FEEDBACK_KEY, win);
  win.on("close", event => {
    if (isAppQuitting()) return;
    event.preventDefault();
    win.webContents.send("app-feedback:close-requested");
  });
  win.once("show", () => rememberBounds(FEEDBACK_KEY, win, "hide"));
  return win;
}

/** 首次显示时才确定锚点位置，后续直接唤起同一窗口 */
export function showFeedbackWindow(anchor: BrowserWindow | null): BrowserWindow {
  const win = ensureFeedbackWindow();
  if (anchor && !anchor.isDestroyed() && !hasRememberedBounds(FEEDBACK_KEY) && !win.isVisible())
    win.setBounds(besideAnchor(anchor));
  revealWindow(win);
  return win;
}

export function hideFeedbackWindow() {
  const win = findFeedbackWindow();
  if (!win) return;
  hideAuxiliaryWindow(win);
  quitIfNoVisibleWindow();
}

function quickTodoBounds() {
  const cursor = screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(cursor).workArea;
  const { width, height } = QUICK_TODO_SIZE;
  return {
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + area.height * 0.26),
  };
}

/** 全局快录待办辅助窗（Cmd/Ctrl+Alt+T）：常驻隐藏零冷启动，居中偏上弹出，失焦或提交即隐 */
function ensureQuickTodoWindow(): BrowserWindow {
  const existing = findWindow(QUICK_TODO_KEY);
  if (existing) return existing;
  const win = createWindow({
    route: "/quick-todo",
    role: "utility",
    ...quickTodoBounds(),
    minWidth: 480,
    minHeight: 150,
    resizable: false,
    alwaysOnTop: true,
    show: false,
    devTools: false,
  });
  registerWindow(QUICK_TODO_KEY, win);
  win.on("close", event => {
    if (isAppQuitting()) return;
    event.preventDefault();
    hideAuxiliaryWindow(win);
  });
  win.on("blur", () => {
    if (isAppQuitting() || !win.isVisible()) return;
    hideAuxiliaryWindow(win);
  });
  return win;
}

export function showQuickTodoWindow(): BrowserWindow {
  const win = ensureQuickTodoWindow();
  if (!win.isVisible()) {
    win.setBounds({ ...quickTodoBounds(), height: win.getBounds().height });
  }
  revealWindow(win);
  win.webContents.send("quick-todo:focus");
  return win;
}

export function resizeQuickTodoWindow(height: number) {
  const win = findWindow(QUICK_TODO_KEY);
  if (!win || win.isDestroyed()) return;
  const clamped = Math.max(
    QUICK_TODO_MIN_HEIGHT,
    Math.min(QUICK_TODO_MAX_HEIGHT, Math.round(height))
  );
  const bounds = win.getBounds();
  if (bounds.height === clamped) return;
  win.setBounds({ ...bounds, height: clamped });
}

export function hideQuickTodoWindow() {
  const win = findWindow(QUICK_TODO_KEY);
  if (!win) return;
  hideAuxiliaryWindow(win);
  quitIfNoVisibleWindow();
}
