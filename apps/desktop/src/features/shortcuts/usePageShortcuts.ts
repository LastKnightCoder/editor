import { useEffect, useRef } from "react";
import { isEditableTarget } from "@tau/ui";
import { usePage } from "@/page/PageProvider";

const BLOCKING_OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

export function hasBlockingOverlay(): boolean {
  return [...document.querySelectorAll<HTMLElement>(BLOCKING_OVERLAY_SELECTOR)].some(
    element => !element.closest('[inert], [hidden], [aria-hidden="true"], [data-open="false"]')
  );
}

/**
 * 页面级单键快捷键守卫：
 * 仅在对应页面处于栈顶、无修饰键、未在输入法组词、焦点不在可编辑控件、且无模态弹窗/菜单展开时派发。
 */
export function usePageShortcuts(
  pageKey: string,
  handler: (event: KeyboardEvent) => void,
  enabled = true
) {
  const { navigator } = usePage();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (navigator.current()?.key !== pageKey) return;
      if (isEditableTarget(event.target)) return;
      if (
        event.target instanceof Element &&
        event.target.closest('[contenteditable]:not([contenteditable="false"])')
      )
        return;
      if (hasBlockingOverlay()) return;
      handlerRef.current(event);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, navigator, pageKey]);
}
