import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@tau/ui";

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** 悬停停留多久才出气泡：指针只是路过进度条时不闪一下；拖动时立即显示 */
export const TOOLTIP_HOVER_DELAY_MS = 400;
/** 悬停在分段边界上时的气泡延迟：仍能滤掉快速划过，停住即显章节 */
export const BREAK_TOOLTIP_DELAY_MS = 120;
/** 默认吸附半径（像素）：让窄分割点有足够点击宽容度 */
export const DEFAULT_BREAK_SNAP_PX = 8;
/** 按下后横向移动超过该距离即视为连续拖动，解除点击吸附以保留任意秒微调 */
const DRAG_UNLOCK_PX = 4;

/**
 * 检查指针是否落在某个分段边界的吸附半径内；命中多个时取最近边界，未命中返回 null。
 */
export function findSnappedBreak(
  rawValue: number,
  trackWidth: number,
  breaks: readonly number[] | undefined,
  snapPx: number
): number | null {
  if (!breaks?.length || trackWidth <= 0 || snapPx <= 0) {
    return null;
  }
  const pointerPx = clamp(rawValue) * trackWidth;
  let closest: number | null = null;
  let minDist = snapPx;
  for (const rawBreak of breaks) {
    const at = clamp(rawBreak);
    const dist = Math.abs(pointerPx - at * trackWidth);
    if (dist <= minDist) {
      minDist = dist;
      closest = at;
    }
  }
  return closest;
}

interface ScrubberOptions {
  /** 拖动中的预览回调，只更新视觉不落媒体元素 */
  onScrub?: (value: number) => void;
  /** 点击 / 松手定档回调 */
  onCommit: (value: number) => void;
  /** 气泡显示期间的指针位置（气泡收起时为 null），供帧预览按需取帧 */
  onPointerValue?: (value: number | null) => void;
  /** 分段边界（0 - 1），悬停与点击在吸附半径内精确落到边界 */
  breaks?: readonly number[];
  /** 分段边界吸附半径（像素），默认 DEFAULT_BREAK_SNAP_PX */
  snapPx?: number;
}

/**
 * 横向拖动定位的交互内核（进度条、波形共用）：按下即拖、松手定档，
 * 悬停停留 TOOLTIP_HOVER_DELAY_MS 后才揭示气泡，拖动时立即揭示。
 * 提供 breaks 时，悬停与轻点在吸附半径内精确落到分段边界，拖动超过阈值后解除吸附。
 */
export function useScrubber({
  onScrub,
  onCommit,
  onPointerValue,
  breaks,
  snapPx = DEFAULT_BREAK_SNAP_PX,
}: ScrubberOptions) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [dragValue, setDragValue] = useState(0);
  const [hovering, setHovering] = useState(false);
  const [hoverRevealed, setHoverRevealed] = useState(false);
  const [hoverValue, setHoverValue] = useState(0);
  const [snappedBreak, setSnappedBreak] = useState<number | null>(null);

  const hoveringRef = useRef(false);
  const draggingRef = useRef(false);
  const hoverRevealedRef = useRef(false);
  const hoverValueRef = useRef(0);
  const snappedBreakRef = useRef<number | null>(null);
  const hoverTimerRef = useRef<number | undefined>(undefined);
  const revealForBreakRef = useRef(false);
  const downClientXRef = useRef(0);
  const downSnappedRef = useRef<number | null>(null);
  const dragMovedRef = useRef(false);

  useEffect(() => () => window.clearTimeout(hoverTimerRef.current), []);

  const readTrack = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) {
      return { raw: 0, width: 0, rect };
    }
    return {
      raw: clamp((clientX - rect.left) / rect.width),
      width: rect.width,
      rect,
    };
  };

  const resolveHover = (clientX: number) => {
    const { raw, width } = readTrack(clientX);
    const snapped = findSnappedBreak(raw, width, breaks, snapPx);
    return { raw, snapped, next: snapped ?? raw };
  };

  const updateSnapped = (next: number | null) => {
    if (snappedBreakRef.current !== next) {
      snappedBreakRef.current = next;
      setSnappedBreak(next);
    }
  };

  const scheduleReveal = (forBreak: boolean) => {
    window.clearTimeout(hoverTimerRef.current);
    revealForBreakRef.current = forBreak;
    hoverTimerRef.current = window.setTimeout(
      () => {
        hoverRevealedRef.current = true;
        setHoverRevealed(true);
        onPointerValue?.(hoverValueRef.current);
      },
      forBreak ? BREAK_TOOLTIP_DELAY_MS : TOOLTIP_HOVER_DELAY_MS
    );
  };

  const handlers = {
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return;
      }
      event.currentTarget.setPointerCapture(event.pointerId);
      const { snapped, next } = resolveHover(event.clientX);
      downClientXRef.current = event.clientX;
      downSnappedRef.current = snapped;
      dragMovedRef.current = false;
      draggingRef.current = true;
      setDragging(true);
      setDragValue(next);
      updateSnapped(snapped);
      onScrub?.(next);
      onPointerValue?.(next);
    },
    onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => {
      if (!draggingRef.current) {
        const { snapped, next } = resolveHover(event.clientX);
        hoverValueRef.current = next;
        setHoverValue(next);
        const snappedChanged = snapped !== snappedBreakRef.current;
        if (snappedChanged) {
          updateSnapped(snapped);
          if (hoveringRef.current && !hoverRevealedRef.current) {
            if (snapped != null && !revealForBreakRef.current) {
              scheduleReveal(true);
            } else if (snapped == null && revealForBreakRef.current) {
              scheduleReveal(false);
            }
          }
        }
        if (hoverRevealedRef.current) {
          onPointerValue?.(next);
        }
        return;
      }

      if (
        !dragMovedRef.current &&
        Math.abs(event.clientX - downClientXRef.current) > DRAG_UNLOCK_PX
      ) {
        dragMovedRef.current = true;
      }

      if (!dragMovedRef.current && downSnappedRef.current != null) {
        // 轻点吸附期间的微小手抖不破坏落点
        return;
      }

      const { raw } = readTrack(event.clientX);
      updateSnapped(null);
      onPointerValue?.(raw);
      setDragValue(raw);
      onScrub?.(raw);
    },
    onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => {
      if (!draggingRef.current) {
        return;
      }
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      const { raw, width, rect } = readTrack(event.clientX);
      const commitValue =
        !dragMovedRef.current && downSnappedRef.current != null ? downSnappedRef.current : raw;

      downSnappedRef.current = null;
      dragMovedRef.current = false;
      draggingRef.current = false;
      setDragging(false);

      const inside =
        rect != null &&
        rect.width > 0 &&
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
      if (hoveringRef.current && inside) {
        const snapped = findSnappedBreak(raw, width, breaks, snapPx);
        const nextHover = snapped ?? raw;
        hoverValueRef.current = nextHover;
        setHoverValue(nextHover);
        updateSnapped(snapped);
      } else {
        updateSnapped(null);
      }

      onCommit(commitValue);
    },
    onPointerCancel: () => {
      downSnappedRef.current = null;
      dragMovedRef.current = false;
      draggingRef.current = false;
      setDragging(false);
      updateSnapped(null);
    },
    onPointerEnter: (event: React.PointerEvent<HTMLDivElement>) => {
      hoveringRef.current = true;
      setHovering(true);
      const { snapped, next } = resolveHover(event.clientX);
      hoverValueRef.current = next;
      setHoverValue(next);
      updateSnapped(snapped);
      scheduleReveal(snapped != null);
    },
    onPointerLeave: () => {
      hoveringRef.current = false;
      setHovering(false);
      window.clearTimeout(hoverTimerRef.current);
      revealForBreakRef.current = false;
      hoverRevealedRef.current = false;
      setHoverRevealed(false);
      if (!draggingRef.current) {
        updateSnapped(null);
        onPointerValue?.(null);
      }
    },
  };

  return {
    trackRef,
    handlers,
    dragging,
    hovering,
    /** 当前吸附命中的分段边界（0 - 1），未命中为 null */
    snappedBreak,
    /** 显示用的进度：拖动中跟随指针，否则取外部值 */
    shownValue: (value: number) => (dragging ? dragValue : clamp(value)),
    /** 指针所在位置（拖动 / 悬停） */
    pointerValue: clamp(dragging ? dragValue : hoverValue),
    /** 气泡是否揭示（悬停停留足够久或正在拖动） */
    revealed: hoverRevealed || dragging,
  };
}

/** 进度气泡：按实际宽度夹在轨道两端之内，避免被外层圆角容器裁掉 */
export function ScrubTooltip({
  value,
  className,
  children,
}: {
  value: number;
  className?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [halfWidth, setHalfWidth] = useState(0);
  useLayoutEffect(() => {
    if (ref.current) {
      setHalfWidth(ref.current.offsetWidth / 2);
    }
  }, [value, children]);
  return (
    <div
      ref={ref}
      className={cn(
        "bg-ink-1 text-ink-inverse rounded-tau-sm shadow-float pointer-events-none absolute bottom-full z-30 mb-2.5 -translate-x-1/2 whitespace-nowrap p-1",
        className
      )}
      style={{
        left: `clamp(${halfWidth}px, ${value * 100}%, calc(100% - ${halfWidth}px))`,
      }}
    >
      {children}
    </div>
  );
}
