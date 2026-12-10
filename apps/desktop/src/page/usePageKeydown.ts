import { useContext, useEffect, useRef } from "react";
import { isEditableTarget } from "@tau/ui";
import { PageViewportContext } from "./viewport";

const BLOCKING_OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

export function hasBlockingOverlay(): boolean {
  return [...document.querySelectorAll<HTMLElement>(BLOCKING_OVERLAY_SELECTOR)].some(
    element => !element.closest('[inert], [hidden], [aria-hidden="true"], [data-open="false"]')
  );
}

/** Activity 交接会同时保留两个 visible 实例，按键派发时必须核对实例和浮层。 */
export function usePageKeydown(handler: (event: KeyboardEvent) => void, enabled = true) {
  const viewport = useContext(PageViewportContext);
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (viewport && (!viewport.active || viewport.element?.hasAttribute("inert"))) return;
      if (isEditableTarget(event.target)) return;
      if (
        event.target instanceof Element &&
        event.target.closest('[contenteditable]:not([contenteditable="false"])')
      )
        return;
      if (hasBlockingOverlay()) return;
      latest.current(event);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, viewport]);
}
