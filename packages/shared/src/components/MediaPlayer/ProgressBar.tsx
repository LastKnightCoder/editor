import React, { useMemo } from "react";
import { cn } from "@tau/ui";
import { type MediaTone, mediaToneTrack } from "./MediaControls";
import { DEFAULT_BREAK_SNAP_PX, ScrubTooltip, useScrubber } from "./useScrubber";

export { BREAK_TOOLTIP_DELAY_MS, TOOLTIP_HOVER_DELAY_MS } from "./useScrubber";

interface ProgressBarProps {
  /** 当前值，0 - 1 */
  value: number;
  /** 已缓冲比例，0 - 1，不传则不显示缓冲层 */
  buffered?: number;
  /** 拖动中的预览回调，只更新视觉不落媒体元素 */
  onScrub?: (value: number) => void;
  /** 点击 / 松手定档回调 */
  onCommit: (value: number) => void;
  /** 气泡显示期间的指针位置（气泡收起时为 null），供帧预览按需取帧 */
  onPointerValue?: (value: number | null) => void;
  /** 悬停气泡内容（时间 / 帧预览），不传则无气泡 */
  renderTooltip?: (value: number) => React.ReactNode;
  tone?: MediaTone;
  /** 轨道直角：进度条横贯容器边缘（如贴在画面与底栏的接缝上）时使用 */
  square?: boolean;
  /** 触屏：拖动圆点常显、触控区加高 */
  touch?: boolean;
  /** 分段边界（0 - 1，不含两端），在轨道上切出细缝并在悬停/轻点时吸附 */
  breaks?: number[];
  className?: string;
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const TOUCH_BREAK_SNAP_PX = 12;

/** 分段细缝取所在容器的底色：常态底栏是纸面，全屏胶囊是深墨 */
const BREAK_CLASS: Record<MediaTone, string> = {
  surface: "bg-surface",
  float: "bg-ink-1",
};

const BUFFER_CLASS: Record<MediaTone, string> = {
  surface: "bg-accent-soft",
  float: "bg-ink-inverse/20",
};

const SEGMENT_HOVER_CLASS: Record<MediaTone, string> = {
  surface: "bg-ink-1/12",
  float: "bg-ink-inverse/20",
};

const CURSOR_LINE_CLASS: Record<MediaTone, string> = {
  surface: "bg-ink-2/55",
  float: "bg-ink-inverse/70",
};

const BREAK_DOT_CLASS: Record<MediaTone, { idle: string; snapped: string }> = {
  surface: {
    idle: "bg-surface shadow-[inset_0_0_0_1.5px_var(--tau-ink-3)]",
    snapped: "bg-surface shadow-[inset_0_0_0_2px_var(--tau-accent),var(--tau-focus-ring)]",
  },
  float: {
    idle: "bg-ink-1 shadow-[inset_0_0_0_1.5px_rgba(255,255,255,0.5)]",
    snapped:
      "bg-ink-1 shadow-[inset_0_0_0_2px_var(--tau-ink-inverse),0_0_0_3px_rgba(255,255,255,0.24)]",
  },
};

const ProgressBar = ({
  value,
  buffered,
  onScrub,
  onCommit,
  onPointerValue,
  renderTooltip,
  tone = "surface",
  square = false,
  touch = false,
  breaks,
  className,
}: ProgressBarProps) => {
  const sortedBreaks = useMemo(
    () =>
      breaks?.length ? Array.from(new Set(breaks.map(clamp))).sort((a, b) => a - b) : undefined,
    [breaks]
  );

  const scrubber = useScrubber({
    onScrub,
    onCommit,
    onPointerValue,
    breaks: sortedBreaks,
    snapPx: touch ? TOUCH_BREAK_SNAP_PX : DEFAULT_BREAK_SNAP_PX,
  });
  const { dragging, hovering, snappedBreak } = scrubber;
  const shown = scrubber.shownValue(value);
  const colors = mediaToneTrack(tone);
  const interactive = hovering || dragging;

  const activeSegment = useMemo(() => {
    if (!sortedBreaks?.length || !interactive) {
      return null;
    }
    let start = 0;
    let end = 1;
    for (const at of sortedBreaks) {
      if (at <= scrubber.pointerValue + 1e-9) {
        start = at;
      } else {
        end = at;
        break;
      }
    }
    return { start, end };
  }, [sortedBreaks, interactive, scrubber.pointerValue]);

  return (
    <div
      ref={scrubber.trackRef}
      data-media-progress=""
      className={cn(
        "group/slider relative flex cursor-pointer touch-none select-none items-center",
        touch ? "h-8" : "h-4",
        className
      )}
      {...scrubber.handlers}
    >
      <div
        className={cn(
          "pointer-events-none absolute inset-x-0 h-1 overflow-hidden transition-[height] duration-200 group-hover/slider:h-1.5",
          !square && "rounded-full",
          dragging && "h-1.5",
          colors.track
        )}
      >
        {buffered != null && buffered > 0 && (
          <div
            className={cn("absolute inset-y-0 left-0", BUFFER_CLASS[tone])}
            style={{ width: `${clamp(Math.max(buffered, shown)) * 100}%` }}
          />
        )}
        <div
          className={cn("absolute inset-y-0 left-0", !square && "rounded-full", colors.fill)}
          style={{ width: `${shown * 100}%` }}
        />
        {activeSegment && (
          <div
            aria-hidden
            className={cn(
              "absolute inset-y-0 transition-colors duration-150",
              SEGMENT_HOVER_CLASS[tone]
            )}
            style={{
              left: `${activeSegment.start * 100}%`,
              width: `${(activeSegment.end - activeSegment.start) * 100}%`,
            }}
          />
        )}
        {sortedBreaks?.map(at => (
          <div
            key={at}
            className={cn("absolute inset-y-0 w-0.5 -translate-x-1/2", BREAK_CLASS[tone])}
            style={{ left: `${at * 100}%` }}
          />
        ))}
      </div>
      {hovering && !dragging && snappedBreak == null && (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute z-[1] h-2.5 w-0.5 -translate-x-1/2 rounded-full",
            CURSOR_LINE_CLASS[tone]
          )}
          style={{ left: `${scrubber.pointerValue * 100}%` }}
        />
      )}
      {sortedBreaks?.map(at => {
        const snapped = snappedBreak != null && Math.abs(snappedBreak - at) < 1e-9;
        return (
          <span
            key={at}
            aria-hidden
            data-break-snapped={snapped ? "true" : undefined}
            className={cn(
              "pointer-events-none absolute size-[9px] -translate-x-1/2 rounded-full transition-[opacity,box-shadow,background-color] duration-150",
              snapped ? "z-[4]" : "z-[2]",
              interactive ? "opacity-100" : "opacity-0",
              snapped ? BREAK_DOT_CLASS[tone].snapped : BREAK_DOT_CLASS[tone].idle
            )}
            style={{ left: `${at * 100}%` }}
          />
        );
      })}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute z-[3] size-3 rounded-full shadow-[0_1px_3px_rgba(0,0,0,0.3)] transition-transform duration-150",
          dragging
            ? "scale-110"
            : touch
              ? "scale-100"
              : "scale-0 group-hover/slider:scale-100 group-focus-visible/slider:scale-100",
          colors.knob
        )}
        style={{ left: `calc(${shown * 100}% - 6px)` }}
      />
      {renderTooltip && scrubber.revealed && (
        <ScrubTooltip value={scrubber.pointerValue}>
          {renderTooltip(scrubber.pointerValue)}
        </ScrubTooltip>
      )}
    </div>
  );
};

export default ProgressBar;
