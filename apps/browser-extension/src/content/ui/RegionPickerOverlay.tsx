/**
 * 剪藏「重选范围」浮层：在 Shadow DOM 内实时绘制光标下方 DOM 块的虚线框，
 * 不修改原网页 DOM；点击确认该区块，Esc 退出选区模式。
 */
import { useEffect, useState } from "react";
import { MousePointerClick } from "lucide-react";
import { useClipI18n } from "../clip.i18n";
import { useCompanion, type Rect, toRect } from "../state/store";
import { useController, useEscLayer } from "./context";

const isPickableElement = (node: EventTarget | null): Element | null => {
  if (!(node instanceof Element)) return null;
  if (node.closest("tau-companion")) return null;
  if (node === document.documentElement || node === document.body) return null;
  return node;
};

export function RegionPickerOverlay() {
  const { t } = useClipI18n();
  const controller = useController();
  const picking = useCompanion(state => state.clip.picking);
  const [hoverRect, setHoverRect] = useState<Rect | null>(null);

  useEscLayer(picking, () => controller.clip.cancelPicking());

  useEffect(() => {
    if (!picking) {
      setHoverRect(null);
      return;
    }

    let hovered: Element | null = null;
    let frame = 0;
    let pointer: { x: number; y: number } | undefined;
    const refresh = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (pointer && typeof document.elementFromPoint === "function")
          hovered = isPickableElement(document.elementFromPoint(pointer.x, pointer.y));
        setHoverRect(hovered?.isConnected ? toRect(hovered.getBoundingClientRect()) : null);
      });
    };
    const onMove = (event: MouseEvent) => {
      if (
        event
          .composedPath()
          .some(node => node instanceof Element && node.tagName === "TAU-COMPANION")
      ) {
        hovered = null;
        setHoverRect(null);
        return;
      }
      pointer = { x: event.clientX, y: event.clientY };
      hovered = isPickableElement(event.target);
      refresh();
    };

    const onClick = (event: MouseEvent) => {
      if (
        event
          .composedPath()
          .some(node => node instanceof Element && node.tagName === "TAU-COMPANION")
      )
        return;
      const el = isPickableElement(event.target);
      event.preventDefault();
      event.stopImmediatePropagation();
      if (el) controller.clip.selectRegion(el);
    };

    const intercept = (event: Event) => {
      if (
        event
          .composedPath()
          .some(node => node instanceof Element && node.tagName === "TAU-COMPANION")
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("pointerdown", intercept, true);
    window.addEventListener("mousedown", intercept, true);
    window.addEventListener("mouseup", intercept, true);
    window.addEventListener("pointerup", intercept, true);
    window.addEventListener("contextmenu", intercept, true);
    window.addEventListener("click", onClick, true);
    document.addEventListener("mousemove", onMove, true);
    window.addEventListener("scroll", refresh, { capture: true, passive: true });
    window.addEventListener("resize", refresh);
    return () => {
      document.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("pointerdown", intercept, true);
      window.removeEventListener("mousedown", intercept, true);
      window.removeEventListener("mouseup", intercept, true);
      window.removeEventListener("pointerup", intercept, true);
      window.removeEventListener("contextmenu", intercept, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("scroll", refresh, true);
      window.removeEventListener("resize", refresh);
      cancelAnimationFrame(frame);
    };
  }, [picking, controller]);

  if (!picking) return null;

  return (
    <>
      <div className="bg-accent text-ink-inverse shadow-float rounded-tau-md text-tau-sm fixed top-3 left-1/2 z-[45] flex -translate-x-1/2 items-center gap-2.5 px-3.5 py-2">
        <MousePointerClick size={14} strokeWidth={2} />
        <span>{t("pick.banner")}</span>
        <button
          type="button"
          onClick={() => controller.clip.cancelPicking()}
          className="rounded-tau-sm bg-white/15 px-2 py-0.5 font-medium hover:bg-white/25"
        >
          {t("pick.exit")}
        </button>
      </div>
      {hoverRect && hoverRect.width > 0 && hoverRect.height > 0 && (
        <div
          aria-hidden
          className="border-accent bg-accent-soft pointer-events-none fixed z-[25] rounded-[6px] border-2 border-dashed transition-all duration-75"
          style={{
            left: hoverRect.left,
            top: hoverRect.top,
            width: hoverRect.width,
            height: hoverRect.height,
          }}
        />
      )}
    </>
  );
}
