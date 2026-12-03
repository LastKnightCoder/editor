import { cn } from "../cn";
import { defaultNumberFormat, useChartTheme } from "./theme";

export interface GaugeChartProps {
  value: number;
  min?: number;
  max?: number;
  label?: string;
  unit?: string;
  color?: string;
  size?: number;
  valueFormatter?: (value: number) => string;
  className?: string;
}

function describeArc(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number
): string {
  const x1 = cx + r * Math.cos(startAngle);
  const y1 = cy + r * Math.sin(startAngle);
  const x2 = cx + r * Math.cos(endAngle);
  const y2 = cy + r * Math.sin(endAngle);
  const large = endAngle - startAngle > Math.PI ? 1 : 0;
  return `M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2}`;
}

/** 纯 SVG 暖纸半圆目标仪表盘 */
export function GaugeChart({
  value,
  min = 0,
  max = 100,
  label,
  unit = "%",
  color,
  size = 180,
  valueFormatter = defaultNumberFormat,
  className,
}: GaugeChartProps) {
  const palette = useChartTheme();
  const ratio = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  const w = size;
  const h = Math.round(size * 0.64);
  const cx = w / 2;
  const cy = h - 16;
  const r = Math.max(24, w * 0.4);
  const strokeW = Math.max(8, Math.round(size * 0.068));
  const arcColor = color ?? palette.accent;

  const trackPath = describeArc(cx, cy, r, Math.PI, Math.PI * 2);
  const valueEnd = Math.PI + Math.PI * Math.max(0.001, ratio);
  const valuePath = ratio > 0 ? describeArc(cx, cy, r, Math.PI, valueEnd) : null;

  return (
    <svg
      role="img"
      aria-label={
        label ? `${label}: ${valueFormatter(value)}${unit}` : `${valueFormatter(value)}${unit}`
      }
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      className={cn("block overflow-visible", className)}
    >
      <path
        d={trackPath}
        fill="none"
        stroke={palette.track}
        strokeWidth={strokeW}
        strokeLinecap="round"
      />
      {valuePath && (
        <path
          d={valuePath}
          fill="none"
          stroke={arcColor}
          strokeWidth={strokeW}
          strokeLinecap="round"
        />
      )}
      <text
        x={cx}
        y={cy - 10}
        textAnchor="middle"
        fill={palette.ink1}
        fontSize={Math.round(size * 0.14)}
        fontWeight={600}
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        {valueFormatter(value)}
        {unit}
      </text>
      {label && (
        <text x={cx} y={cy + 8} textAnchor="middle" fill={palette.ink3} fontSize="11">
          {label}
        </text>
      )}
    </svg>
  );
}

export interface ProgressRingItem {
  key: string;
  label: string;
  /** 0..1 或自定义 value/max */
  value: number;
  max?: number;
  color?: string;
}

export interface ProgressRingsProps {
  items: readonly ProgressRingItem[];
  size?: number;
  showLegend?: boolean;
  className?: string;
}

/** 纯 SVG 多环目标达成率（适合 OKR / 习惯 / 番茄多目标同屏展示） */
export function ProgressRings({
  items,
  size = 148,
  showLegend = true,
  className,
}: ProgressRingsProps) {
  const palette = useChartTheme();
  const visible = items.slice(0, 4);
  if (!visible.length) return null;

  const cx = size / 2;
  const cy = size / 2;
  const strokeW = 8;
  const gap = 5;
  const outerR = size / 2 - strokeW;

  return (
    <div className={cn("inline-flex items-center gap-5", className)}>
      <svg
        role="img"
        aria-label="Progress rings"
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="block shrink-0"
      >
        {visible.map((item, idx) => {
          const r = outerR - idx * (strokeW + gap);
          if (r <= 6) return null;
          const max = item.max ?? 1;
          const ratio = max > 0 ? Math.max(0, Math.min(1, item.value / max)) : 0;
          const circumference = 2 * Math.PI * r;
          const color = item.color ?? palette.series[idx % palette.series.length];
          return (
            <g key={item.key}>
              <circle
                cx={cx}
                cy={cy}
                r={r}
                fill="none"
                stroke={palette.track}
                strokeWidth={strokeW}
              />
              <circle
                cx={cx}
                cy={cy}
                r={r}
                fill="none"
                stroke={color}
                strokeWidth={strokeW}
                strokeLinecap="round"
                strokeDasharray={`${circumference * ratio} ${circumference}`}
                transform={`rotate(-90 ${cx} ${cy})`}
              >
                <title>
                  {item.label}: {Math.round(ratio * 100)}%
                </title>
              </circle>
            </g>
          );
        })}
      </svg>

      {showLegend && (
        <div className="flex flex-col gap-2">
          {visible.map((item, idx) => {
            const max = item.max ?? 1;
            const pct = max > 0 ? Math.round(Math.max(0, Math.min(1, item.value / max)) * 100) : 0;
            const color = item.color ?? palette.series[idx % palette.series.length];
            return (
              <div key={item.key} className="flex items-center gap-2 text-[12px]">
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-[2px]"
                  style={{ backgroundColor: color }}
                />
                <span className="text-ink-2">{item.label}</span>
                <span className="text-ink-1 ml-auto font-medium tabular-nums">{pct}%</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
