import { useEffect, useRef, type RefObject } from "react";
import { isEditableTarget } from "@tau/ui";
import { isMac } from "@/platform";
import { hasBlockingOverlay } from "@/page/usePageKeydown";

const INTERACTIVE_TARGET_SELECTOR =
  'button, a[href], summary, [role="button"], [role="tab"], [role="slider"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="radio"], [role="option"], [role="combobox"], [role="treeitem"]';

const isMediaVisible = (element: HTMLMediaElement | null): element is HTMLMediaElement =>
  !!element &&
  element.isConnected &&
  !element.closest('[inert], [hidden], [aria-hidden="true"]') &&
  element.getClientRects().length > 0 &&
  getComputedStyle(element).visibility !== "hidden";

const isEditableElement = (target: EventTarget | null) =>
  isEditableTarget(target) ||
  (target instanceof Element &&
    !!target.closest('[contenteditable]:not([contenteditable="false"])'));

const toggleMediaPlay = (media: HTMLMediaElement) => {
  if (media.paused) {
    void media.play().catch(() => undefined);
  } else {
    media.pause();
  }
};

export interface MediaPageShortcutsOptions {
  getMedia: () => HTMLMediaElement | null;
  /** 限定响应范围（如白板抽屉里的视频笔记），避免抢占画布快捷键 */
  scopeRef?: RefObject<HTMLElement | null>;
  /** 是否响应无修饰单键（空格 / K），默认开启 */
  singleKey?: boolean;
  /** 是否响应组合键（Mod+Shift+P 切换播放暂停 / Mod+Shift+L 播放），默认开启 */
  comboKey?: boolean;
  enabled?: boolean;
}

/**
 * 视频页 / 预览页的页面级播放快捷键兜底：
 * - 非输入、非交互控件焦点时，空格 / K 直接切换播放与暂停（补齐焦点不在播放器上时的操作）
 * - 任意焦点（含编辑中）下，Mod+Shift+P 切换播放/暂停，Mod+Shift+L 开始播放
 * 播放器或编辑器已消费的事件（defaultPrevented）自动跳过，不重复触发。
 */
export function useMediaPageShortcuts({
  getMedia,
  scopeRef,
  singleKey = true,
  comboKey = true,
  enabled = true,
}: MediaPageShortcutsOptions) {
  const optionsRef = useRef({ getMedia, scopeRef, singleKey, comboKey });
  optionsRef.current = { getMedia, scopeRef, singleKey, comboKey };

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const { getMedia, scopeRef, singleKey, comboKey } = optionsRef.current;
      const media = getMedia();
      if (!isMediaVisible(media)) return;
      if (hasBlockingOverlay()) return;

      const target = event.target;
      if (scopeRef) {
        const scope = scopeRef.current;
        if (!scope || !(target instanceof Node) || !scope.contains(target)) return;
      }

      const hasMod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;

      if (comboKey && hasMod && event.shiftKey && !event.altKey) {
        const lower = event.key.toLowerCase();
        if (event.code === "KeyP" || lower === "p") {
          event.preventDefault();
          if (!event.repeat) toggleMediaPlay(media);
          return;
        }
        if (event.code === "KeyL" || lower === "l") {
          event.preventDefault();
          if (!event.repeat) void media.play().catch(() => undefined);
          return;
        }
      }

      if (!singleKey) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key !== " " && event.key !== "k" && event.key !== "K") return;
      if (isEditableElement(target)) return;
      if (target instanceof Element && target.closest(INTERACTIVE_TARGET_SELECTOR)) return;

      event.preventDefault();
      if (!event.repeat) {
        toggleMediaPlay(media);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
