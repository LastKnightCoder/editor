/**
 * 日程的三种展示形态（日/周/月视图共用，取代各视图里复制的内联色块）：
 * - AllDayBar：全天 / 跨天 / 标记（截止、周期打卡）= 数据色软底条，文字取数据色偏墨，跨行续接处去圆角；
 *   定时标记带时刻，已完成的标记整体变淡；
 * - TimedChip：月视图单日定时 = 透明底 + 色点 + mono 时间；
 * - TimedBlock：时间网格块 = 左缘 3px 色条 + 账本底色（记录实心、计划空心描边、进行中在现在处切开）；
 *   收进来的番茄画成块内右侧的专注竖条；可编辑的块带拖动（块体平移、下边缘改时长）。
 * 位置由调用方（布局算法）通过 style 给出，这里只管皮。
 */

import type { CSSProperties, DragEvent, MouseEvent, PointerEvent } from "react";
import { cn } from "@tau/ui";
import { formatTime } from "@/utils/calendar";
import type { Calendar, CalendarEvent } from "@/types";
import { PLAN_OUTLINE, TONE, TONE_SOFT_BG, eventToneStyle, ledgerFill } from "../eventTone";
import { eventEndMinutes, spanPercent, type FocusSpan, type LedgerPhase } from "../ledger";
import { EventTitle, type EventDecor } from "./EventTitle";
import { EventLocation } from "./EventLocation";

interface ChipProps {
  event: CalendarEvent;
  calendars: Calendar[];
  decor: EventDecor;
  /** 参数为被点元素（速览浮层的锚点） */
  onClick: (anchor: HTMLElement) => void;
  style?: CSSProperties;
  className?: string;
  draggable?: boolean;
  onDragStart?: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd?: (e: DragEvent<HTMLDivElement>) => void;
}

const stop = (e: MouseEvent) => e.stopPropagation();

const TONE_TEXT = "text-[color-mix(in_srgb,var(--cal)_78%,var(--tau-ink-1))]";

export function AllDayBar({
  event,
  calendars,
  decor,
  onClick,
  style,
  className,
  draggable,
  onDragStart,
  onDragEnd,
  continuesLeft,
  continuesRight,
}: ChipProps & { continuesLeft?: boolean; continuesRight?: boolean }) {
  const markerTime = event.allDay ? null : event.startTime;
  return (
    <div
      title={event.title}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={e => {
        e.stopPropagation();
        onClick(e.currentTarget);
      }}
      onMouseDown={stop}
      style={{ ...eventToneStyle(event, calendars), ...style }}
      className={cn(
        "flex h-5 cursor-pointer items-center rounded-[6px] px-[7px] text-[11.5px] font-medium",
        "transition-[filter] duration-[160ms] hover:brightness-[0.97]",
        TONE,
        TONE_SOFT_BG,
        TONE_TEXT,
        continuesLeft && "rounded-l-none",
        continuesRight && "rounded-r-none",
        decor.source?.isCompleted && "opacity-55",
        className
      )}
    >
      {markerTime !== null && (
        <span className="font-tau-mono mr-1.5 shrink-0 text-[10.5px] tabular-nums opacity-80">
          {formatTime(markerTime)}
        </span>
      )}
      <EventTitle event={event} decor={decor} />
    </div>
  );
}

export function TimedChip({
  event,
  calendars,
  decor,
  onClick,
  style,
  className,
  draggable,
  onDragStart,
  onDragEnd,
}: ChipProps) {
  return (
    <div
      title={event.title}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={e => {
        e.stopPropagation();
        onClick(e.currentTarget);
      }}
      onMouseDown={stop}
      style={{ ...eventToneStyle(event, calendars), ...style }}
      className={cn(
        "hover:bg-hover @container flex h-5 cursor-pointer items-center gap-1.5 rounded-[6px] px-1.5 text-[12px]",
        TONE,
        className
      )}
    >
      <i className="size-1.5 shrink-0 rounded-full bg-[var(--cal)]" />
      {event.startTime !== null && (
        // 窄格优先保标题：宽度不足 112px 时隐去时间
        <span className="text-ink-3 font-tau-mono hidden shrink-0 text-[11px] tabular-nums @[112px]:inline">
          {formatTime(event.startTime)}
        </span>
      )}
      <EventTitle event={event} decor={decor} />
    </div>
  );
}

export function TimedBlock({
  event,
  calendars,
  decor,
  onClick,
  style,
  className,
  compact,
  phase,
  focus,
  focusTone,
  drag,
}: ChipProps & {
  compact?: boolean;
  phase: LedgerPhase;
  focus?: FocusSpan[];
  /** 专注条色（番茄钟日历） */
  focusTone?: CSSProperties;
  /** 可拖动（用户日历日程）：块体平移、上/下边缘改起止时间；dragging = 正在被拖 */
  drag?: {
    onMove(e: PointerEvent): void;
    onResizeStart?(e: PointerEvent): void;
    onResize(e: PointerEvent): void;
    dragging: boolean;
  };
}) {
  const fill = ledgerFill(phase);
  const planned = phase.kind !== "record";
  const range =
    event.startTime !== null
      ? `${formatTime(event.startTime)}${event.endTime !== null ? ` – ${formatTime(event.endTime)}` : ""}`
      : "";
  return (
    <div
      title={event.title}
      onClick={e => {
        e.stopPropagation();
        onClick(e.currentTarget);
      }}
      onMouseDown={stop}
      onPointerDown={drag?.onMove}
      style={{
        ...eventToneStyle(event, calendars),
        ...fill.style,
        // 计划 / 进行中的描边：用 outline 而非 box-shadow，不与悬停阴影互相覆盖
        ...(planned && { outline: `1px solid ${PLAN_OUTLINE}`, outlineOffset: -1 }),
        ...style,
      }}
      className={cn(
        "absolute cursor-pointer overflow-hidden rounded-[7px] py-1 pl-[9px] pr-1.5",
        "hover:shadow-lift text-[12px] leading-[1.35] transition-shadow duration-[160ms]",
        "before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-[var(--cal)]",
        TONE,
        fill.className,
        phase.kind === "plan" && "before:opacity-50",
        drag && "touch-none",
        drag?.dragging && "shadow-lift z-40 cursor-grabbing opacity-90",
        className
      )}
    >
      {compact ? (
        <div className="flex min-w-0 items-baseline gap-1.5">
          <EventTitle event={event} decor={decor} className="font-medium" />
          <span className="text-ink-2 font-tau-mono shrink-0 text-[10.5px]">
            {range.split(" – ")[0]}
          </span>
        </div>
      ) : (
        <>
          <EventTitle event={event} decor={decor} className="font-medium" />
          <div className="text-ink-2 font-tau-mono text-[10.5px] tabular-nums">{range}</div>
          {/* 短于 45 分钟的块放不下第三行，地点留给悬停与详情 */}
          {eventEndMinutes(event) - (event.startTime ?? 0) >= 45 && (
            <EventLocation event={event} className="text-ink-2 text-[11px]" />
          )}
        </>
      )}
      {drag?.onResizeStart && (
        <div
          aria-hidden
          data-resize-edge="start"
          onPointerDown={e => {
            e.stopPropagation();
            drag.onResizeStart?.(e);
          }}
          className="absolute inset-x-0 top-0 h-1.5 cursor-ns-resize"
        />
      )}
      {drag && (
        <div
          aria-hidden
          data-resize-edge="end"
          onPointerDown={e => {
            e.stopPropagation();
            drag.onResize(e);
          }}
          className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize"
        />
      )}
      {focus && focus.length > 0 && (
        <div style={focusTone} className={cn("absolute inset-y-0 right-[3px] w-1", TONE)}>
          {focus.map(span => {
            const { offset, size } = spanPercent(
              span,
              event.startTime ?? 0,
              eventEndMinutes(event)
            );
            return (
              <i
                key={span.start}
                className="absolute inset-x-0 rounded-full bg-[var(--cal)]"
                style={{ top: `${offset}%`, height: `${size}%` }}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
