/**
 * 主窗口全局前进 / 后退导航：
 * - 键盘 Alt+←/→（编辑上下文与输入法组合让位）
 * - 鼠标侧键（button 3 = 后退、button 4 = 前进，capture 拦截并阻止 Chromium 默认历史跳转）
 * - Electron 主进程 app-command（Windows / Linux 侧键与多媒体键），与 DOM mouseup 跨源去重
 */

import { useEffect } from "react";
import { isEditableTarget } from "@tau/ui";
import { on, off } from "@/electron";
import type { Navigator } from "@/page/PageProvider";
import { useSearchStore } from "@/features/search/searchStore";
import { useSettingsStore } from "./settingsStore";
import { useShortcutsStore } from "./shortcutsStore";
import { useShellStore } from "./shellStore";

export const WINDOW_HISTORY_NAVIGATE_CHANNEL = "window-history-navigate";

type HistoryDirection = "back" | "forward";
type SideInputSource = "mouse" | "app-command";

// Windows/Linux 单次侧键点击可能同时触发 DOM mouseup 与主进程 app-command；
// 仅跨源去重，避免误杀用户主动快速连按两次侧键。
const CROSS_SOURCE_DEDUPE_MS = 120;

function hasBlockingOverlay(): boolean {
  if (
    useSettingsStore.getState().open ||
    useShortcutsStore.getState().open ||
    useSearchStore.getState().open
  )
    return true;
  return document.querySelector('[aria-modal="true"]:not([inert])') !== null;
}

function directionOfMouseButton(button: number): HistoryDirection | null {
  if (button === 3) return "back";
  if (button === 4) return "forward";
  return null;
}

export function useHistoryNavigation(navigator: Navigator) {
  useEffect(() => {
    let lastSideEvent: {
      source: SideInputSource;
      direction: HistoryDirection;
      at: number;
    } | null = null;

    const runNavigation = (direction: HistoryDirection) => {
      if (direction === "back") {
        const shell = useShellStore.getState();
        if (shell.assistExpanded) shell.setAssistExpanded(false);
        else navigator.back();
      } else {
        navigator.forward();
      }
    };

    const triggerSideNavigation = (direction: HistoryDirection, source: SideInputSource) => {
      const now = performance.now();
      if (
        lastSideEvent &&
        lastSideEvent.source !== source &&
        lastSideEvent.direction === direction &&
        now - lastSideEvent.at < CROSS_SOURCE_DEDUPE_MS
      ) {
        lastSideEvent = null;
        return;
      }
      lastSideEvent = { source, direction, at: now };
      if (hasBlockingOverlay()) return;
      runNavigation(direction);
    };

    const onKeydown = (e: KeyboardEvent) => {
      if (!e.altKey || e.isComposing || isEditableTarget(e.target)) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        runNavigation("back");
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        runNavigation("forward");
      }
    };

    const onMouseDownOrAuxClick = (e: MouseEvent) => {
      if (directionOfMouseButton(e.button)) e.preventDefault();
    };

    const onMouseUp = (e: MouseEvent) => {
      const direction = directionOfMouseButton(e.button);
      if (!direction) return;
      e.preventDefault();
      triggerSideNavigation(direction, "mouse");
    };

    const onAppCommand = (_event: unknown, direction: unknown) => {
      if (direction !== "back" && direction !== "forward") return;
      // 焦点在右栏网页 webview 内时让位给网页自身历史
      if (document.activeElement?.tagName === "WEBVIEW") return;
      triggerSideNavigation(direction, "app-command");
    };

    window.addEventListener("keydown", onKeydown);
    window.addEventListener("mousedown", onMouseDownOrAuxClick, true);
    window.addEventListener("auxclick", onMouseDownOrAuxClick, true);
    window.addEventListener("mouseup", onMouseUp, true);
    on(WINDOW_HISTORY_NAVIGATE_CHANNEL, onAppCommand);

    return () => {
      window.removeEventListener("keydown", onKeydown);
      window.removeEventListener("mousedown", onMouseDownOrAuxClick, true);
      window.removeEventListener("auxclick", onMouseDownOrAuxClick, true);
      window.removeEventListener("mouseup", onMouseUp, true);
      off(WINDOW_HISTORY_NAVIGATE_CHANNEL, onAppCommand);
    };
  }, [navigator]);
}
