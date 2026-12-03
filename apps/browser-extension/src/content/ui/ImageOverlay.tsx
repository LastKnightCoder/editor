import { useCallback, useEffect, useRef, useState } from "react";
import { NotebookPen, Sparkles } from "lucide-react";
import { hostSupportsCapability } from "../../shared/compat";
import { useActionsI18n } from "../actions.i18n";
import { findContentRoot } from "../page/extract";
import { useCompanion } from "../state/store";
import { useController } from "./context";

const MIN_RENDER_WIDTH = 220;
const MIN_RENDER_HEIGHT = 140;
const MIN_NATURAL_WIDTH = 160;
const MIN_NATURAL_HEIGHT = 100;
const SHOW_DELAY_MS = 260;
const HIDE_DELAY_MS = 180;
const NOISE_CONTAINER =
  "tau-companion, nav, header, footer, aside, [role='navigation'], [role='banner'], [role='contentinfo']";

interface HoveredImage {
  src: string;
  alt: string;
  top: number;
  right: number;
}

function resolveCandidateImage(target: EventTarget | null): HTMLImageElement | null {
  if (!(target instanceof HTMLImageElement)) return null;
  if (target.closest(NOISE_CONTAINER)) return null;
  if (!target.complete) return null;
  if (target.naturalWidth < MIN_NATURAL_WIDTH || target.naturalHeight < MIN_NATURAL_HEIGHT) {
    return null;
  }
  const src = (target.currentSrc || target.src || "").trim();
  if (!src || !/^(?:https?:|data:image\/)/i.test(src)) return null;
  const rect = target.getBoundingClientRect();
  if (rect.width < MIN_RENDER_WIDTH || rect.height < MIN_RENDER_HEIGHT) return null;
  if (!findContentRoot(document).contains(target)) return null;
  if (rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth) {
    return null;
  }
  return target;
}

/**
 * 正文大图轻量悬停胶囊：仅在正文内渲染尺寸 ≥ 220×140 的图片上悬停 260ms 后在右上角出现，
 * 提供「问这张图」与「摘录到笔记」，不遮挡画面中心；开启免打扰或关闭阅读偏好时完全不挂载监听。
 */
export function ImageOverlay() {
  const { t } = useActionsI18n();
  const controller = useController();
  const pageUrl = useCompanion(state => state.pageUrl);
  const enabled = useCompanion(
    state =>
      state.readingPrefs.imageHoverPill &&
      !state.hiddenOnSite &&
      !state.muteSelection &&
      !state.clip.picking
  );
  const [hovered, setHovered] = useState<HoveredImage | null>(null);
  const pillHoveredRef = useRef(false);
  const activeImgRef = useRef<HTMLImageElement | null>(null);
  const pendingImgRef = useRef<HTMLImageElement | null>(null);
  const showTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const dismiss = useCallback(() => {
    clearTimeout(showTimerRef.current);
    clearTimeout(hideTimerRef.current);
    showTimerRef.current = undefined;
    hideTimerRef.current = undefined;
    pillHoveredRef.current = false;
    activeImgRef.current = null;
    pendingImgRef.current = null;
    setHovered(null);
  }, []);

  const scheduleHide = useCallback(() => {
    clearTimeout(showTimerRef.current);
    showTimerRef.current = undefined;
    pendingImgRef.current = null;
    if (!activeImgRef.current || hideTimerRef.current !== undefined) return;
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = undefined;
      if (!pillHoveredRef.current) dismiss();
    }, HIDE_DELAY_MS);
  }, [dismiss]);

  useEffect(() => {
    dismiss();
    if (!enabled) return;

    const onPointerMove = (event: PointerEvent) => {
      if (pillHoveredRef.current) return;
      if (event.target === activeImgRef.current || event.target === pendingImgRef.current) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = undefined;
        return;
      }
      const img = resolveCandidateImage(event.target);
      if (!img) {
        scheduleHide();
        return;
      }
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = undefined;
      clearTimeout(showTimerRef.current);
      pendingImgRef.current = img;
      showTimerRef.current = setTimeout(() => {
        showTimerRef.current = undefined;
        if (pendingImgRef.current !== img) return;
        if (!img.isConnected || !resolveCandidateImage(img)) {
          dismiss();
          return;
        }
        const rect = img.getBoundingClientRect();
        activeImgRef.current = img;
        pendingImgRef.current = null;
        setHovered({
          src: (img.currentSrc || img.src || "").trim(),
          alt: img.alt || img.title || "",
          top: Math.max(8, Math.min(innerHeight - 40, rect.top + 8)),
          right: Math.max(8, Math.min(innerWidth - 160, innerWidth - rect.right + 8)),
        });
      }, SHOW_DELAY_MS);
    };

    const observer = new MutationObserver(records => {
      const active = activeImgRef.current;
      const pending = pendingImgRef.current;
      if (
        (active && !active.isConnected) ||
        (pending && !pending.isConnected) ||
        records.some(
          record =>
            record.type === "attributes" && (record.target === active || record.target === pending)
        )
      )
        dismiss();
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "srcset"],
    });
    document.addEventListener("pointermove", onPointerMove, { passive: true });
    const onVisibilityChange = () => {
      if (document.hidden) dismiss();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    addEventListener("blur", dismiss);
    addEventListener("scroll", dismiss, { passive: true, capture: true });
    addEventListener("resize", dismiss);
    return () => {
      dismiss();
      observer.disconnect();
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      removeEventListener("blur", dismiss);
      removeEventListener("scroll", dismiss, { capture: true });
      removeEventListener("resize", dismiss);
    };
  }, [enabled, pageUrl, dismiss, scheduleHide]);

  const status = useCompanion(state => state.status);
  const canAskImage = status.state !== "ready" || hostSupportsCapability(status, "chat.images");

  if (!enabled || !hovered) return null;
  const canExcerpt = /^https?:\/\//i.test(hovered.src);
  if (!canAskImage && !canExcerpt) return null;

  return (
    <div
      role="toolbar"
      aria-label={t("image.actions")}
      onPointerEnter={() => {
        pillHoveredRef.current = true;
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = undefined;
      }}
      onPointerLeave={() => {
        pillHoveredRef.current = false;
        scheduleHide();
      }}
      className="bg-surface/92 shadow-float animate-tau-pop border-line-1 fixed z-[34] inline-flex items-center gap-0.5 rounded-full border p-0.5 backdrop-blur-sm"
      style={{ top: hovered.top, right: hovered.right }}
    >
      {canAskImage && (
        <button
          type="button"
          onClick={() => {
            const target = hovered;
            dismiss();
            void controller.askImage(target.src, target.alt);
          }}
          className="text-ink-1 hover:bg-hover text-tau-micro inline-flex h-[26px] items-center gap-1 rounded-full px-2 font-medium"
        >
          <Sparkles size={13} strokeWidth={1.85} className="text-accent-text" />
          <span>{t("image.ask")}</span>
        </button>
      )}
      {canExcerpt && (
        <>
          {canAskImage && <span className="bg-line-1 h-3.5 w-px" />}
          <button
            type="button"
            onClick={() => {
              const target = hovered;
              dismiss();
              controller.excerptImage(target.src, target.alt);
            }}
            className="text-ink-2 hover:bg-hover hover:text-ink-1 text-tau-micro inline-flex h-[26px] items-center gap-1 rounded-full px-2"
          >
            <NotebookPen size={13} strokeWidth={1.8} />
            <span>{t("image.excerpt")}</span>
          </button>
        </>
      )}
    </div>
  );
}
