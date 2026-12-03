import { useMemo, useState } from "react";
import { cn } from "../cn";
import { useUiI18n } from "../i18n";
import { ChartEmptyState, ChartLoadingSkeleton } from "./ChartFrame";
import { defaultNumberFormat, useChartTheme, withAlpha } from "./theme";

export interface CalendarHeatmapDatum {
  /** YYYY-MM-DD */
  date: string;
  value: number;
}

export interface CalendarHeatmapProps {
  data: readonly CalendarHeatmapDatum[];
  /** 向前展示的周数（默认 20 周；不传 startDate 时生效） */
  weeks?: number;
  /** 结束日期（默认今天） */
  endDate?: Date;
  unit?: string;
  cellSize?: number;
  cellGap?: number;
  showLegend?: boolean;
  loading?: boolean;
  emptyText?: string;
  valueFormatter?: (value: number) => string;
  className?: string;
  onDayClick?: (datum: CalendarHeatmapDatum) => void;
}

function toDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDays(base: Date, delta: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + delta);
}

/**
 * 纯 React SVG 日历热力图：
 * - 5 阶色板从当前主题 --tau-accent 派生，9 套主题 × 明暗自动适配
 * - 支持悬停不透明提示卡与点击某天回调下钻
 */
export function CalendarHeatmap({
  data,
  weeks = 20,
  endDate,
  unit = "",
  cellSize = 16,
  cellGap = 4,
  showLegend = true,
  loading = false,
  emptyText,
  valueFormatter = defaultNumberFormat,
  className,
  onDayClick,
}: CalendarHeatmapProps) {
  const palette = useChartTheme();
  const { t, locale } = useUiI18n();
  const [hovered, setHovered] = useState<{
    date: string;
    value: number;
    x: number;
    y: number;
  } | null>(null);

  const { cells, weekCount, maxValue } = useMemo(() => {
    const valueMap = new Map<string, number>();
    let maxVal = 0;
    for (const item of data) {
      if (!item.date || !Number.isFinite(item.value)) continue;
      const next = (valueMap.get(item.date) ?? 0) + item.value;
      valueMap.set(item.date, next);
      if (next > maxVal) maxVal = next;
    }

    const end = endDate
      ? new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate())
      : new Date();
    const totalDays = Math.max(7, weeks * 7);
    // 对齐起始日到周日，保证行序（日..六）一致
    const rawStart = addDays(end, -(totalDays - 1));
    const alignedStart = addDays(rawStart, -rawStart.getDay());

    const list: { date: string; month: number; dow: number; weekIndex: number; value: number }[] =
      [];
    let cursor = alignedStart;
    let index = 0;
    while (cursor <= end) {
      const key = toDayKey(cursor);
      list.push({
        date: key,
        month: cursor.getMonth() + 1,
        dow: cursor.getDay(),
        weekIndex: Math.floor(index / 7),
        value: valueMap.get(key) ?? 0,
      });
      cursor = addDays(cursor, 1);
      index++;
    }
    return {
      cells: list,
      weekCount: Math.max(1, Math.ceil(list.length / 7)),
      maxValue: maxVal,
    };
  }, [data, weeks, endDate]);

  if (loading) return <ChartLoadingSkeleton className={className} />;
  if (!cells.length) return <ChartEmptyState title={emptyText} className={className} />;

  const levelColors = [
    withAlpha(palette.track, palette.mode === "dark" ? 0.65 : 0.72),
    withAlpha(palette.accent, palette.mode === "dark" ? 0.28 : 0.22),
    withAlpha(palette.accent, palette.mode === "dark" ? 0.5 : 0.45),
    withAlpha(palette.accent, palette.mode === "dark" ? 0.76 : 0.72),
    palette.accent,
  ] as const;

  const levelOf = (value: number): number => {
    if (value <= 0 || maxValue <= 0) return 0;
    const ratio = value / maxValue;
    if (ratio <= 0.25) return 1;
    if (ratio <= 0.5) return 2;
    if (ratio <= 0.75) return 3;
    return 4;
  };

  const padL = 28;
  const padT = 22;
  const svgWidth = padL + weekCount * (cellSize + cellGap) + 6;
  const svgHeight = padT + 7 * (cellSize + cellGap) + 6;
  const radius = Math.max(2.5, Math.round(cellSize * 0.2));

  const monthFmt = new Intl.DateTimeFormat(locale, { month: "short" });
  const weekdayFmt = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
  const weekdayRows = [1, 3, 5]; // 周一、周三、周五

  const monthMarkers: { weekIndex: number; label: string }[] = [];
  let prevMonth = -1;
  for (const cell of cells) {
    if (cell.dow === 0 && cell.month !== prevMonth) {
      monthMarkers.push({
        weekIndex: cell.weekIndex,
        label: monthFmt.format(new Date(2026, cell.month - 1, 1)),
      });
      prevMonth = cell.month;
    }
  }

  return (
    <div className={cn("relative flex w-full flex-col gap-2", className)}>
      <div className="w-full overflow-x-auto">
        <svg
          role="img"
          aria-label="Calendar heatmap"
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="block h-auto w-full"
          style={{ maxWidth: `${svgWidth}px` }}
          onMouseLeave={() => setHovered(null)}
        >
          {weekdayRows.map(dow => (
            <text
              key={dow}
              x={padL - 8}
              y={padT + dow * (cellSize + cellGap) + cellSize * 0.74}
              textAnchor="end"
              fill={palette.ink3}
              fontSize="10.5"
            >
              {weekdayFmt.format(new Date(2026, 0, 4 + dow))}
            </text>
          ))}

          {monthMarkers.map(marker => (
            <text
              key={`${marker.weekIndex}-${marker.label}`}
              x={padL + marker.weekIndex * (cellSize + cellGap)}
              y={padT - 7}
              fill={palette.ink3}
              fontSize="10.5"
            >
              {marker.label}
            </text>
          ))}

          {cells.map(cell => {
            const x = padL + cell.weekIndex * (cellSize + cellGap);
            const y = padT + cell.dow * (cellSize + cellGap);
            const lvl = levelOf(cell.value);
            return (
              <rect
                key={cell.date}
                x={x}
                y={y}
                width={cellSize}
                height={cellSize}
                rx={radius}
                fill={levelColors[lvl]}
                className={cn(
                  "transition-[stroke] duration-100",
                  onDayClick ? "cursor-pointer" : "cursor-default"
                )}
                stroke={hovered?.date === cell.date ? palette.ink1 : "transparent"}
                strokeWidth={hovered?.date === cell.date ? 1.5 : 0}
                onMouseEnter={() => setHovered({ date: cell.date, value: cell.value, x, y })}
                onClick={() => onDayClick?.({ date: cell.date, value: cell.value })}
              >
                <title>
                  {cell.date}: {valueFormatter(cell.value)}
                  {unit ? ` ${unit}` : ""}
                </title>
              </rect>
            );
          })}
        </svg>
      </div>

      {showLegend && (
        <div className="text-ink-3 flex items-center justify-between text-[11px]">
          <span className="tabular-nums">
            {hovered
              ? `${hovered.date} · ${valueFormatter(hovered.value)}${unit ? ` ${unit}` : ""}`
              : ""}
          </span>
          <span className="inline-flex items-center gap-1">
            <span>{t("heatmap.less")}</span>
            {levelColors.map((color, idx) => (
              <span
                key={idx}
                aria-hidden="true"
                className="inline-block size-2.5 rounded-[2px]"
                style={{ backgroundColor: color }}
              />
            ))}
            <span>{t("heatmap.more")}</span>
          </span>
        </div>
      )}
    </div>
  );
}
