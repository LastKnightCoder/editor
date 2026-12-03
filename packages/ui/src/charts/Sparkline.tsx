import { cn } from "../cn";
import { useChartTheme, withAlpha } from "./theme";

export interface SparklineProps {
  data: readonly number[];
  variant?: "line" | "bar";
  color?: string;
  width?: number;
  height?: number;
  showArea?: boolean;
  className?: string;
}

/** 纯 SVG 迷你走势图（零 ECharts 开销，适合嵌入 MetricCard 与列表行） */
export function Sparkline({
  data,
  variant = "line",
  color,
  width = 96,
  height = 32,
  showArea = true,
  className,
}: SparklineProps) {
  const palette = useChartTheme();
  const valid = data.filter(v => Number.isFinite(v));
  if (!valid.length) return null;

  const strokeColor = color ?? palette.accent;
  let min = Infinity;
  let max = -Infinity;
  for (const value of valid) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  const span = max - min || 1;

  if (variant === "bar") {
    const gap = Math.min(2, width / (2 * valid.length));
    const barW = (width - gap * (valid.length - 1)) / valid.length;
    return (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className={cn("block shrink-0 overflow-visible", className)}
        aria-hidden="true"
      >
        {valid.map((v, i) => {
          const norm = max === min ? 0.6 : (v - Math.min(0, min)) / (max - Math.min(0, min) || 1);
          const h = Math.max(2, norm * (height - 4));
          return (
            <rect
              key={i}
              x={i * (barW + gap)}
              y={height - h}
              width={barW}
              height={h}
              rx={1.5}
              fill={i === valid.length - 1 ? strokeColor : withAlpha(strokeColor, 0.42)}
            />
          );
        })}
      </svg>
    );
  }

  const pts = valid.map((v, i) => {
    const x = valid.length === 1 ? width / 2 : 3 + ((width - 6) * i) / (valid.length - 1);
    const y = height - 4 - ((v - min) / span) * (height - 8);
    return [x, y] as const;
  });
  const linePath = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x} ${y}`).join(" ");
  const areaPath =
    pts.length > 1
      ? `${linePath} L ${pts[pts.length - 1][0]} ${height} L ${pts[0][0]} ${height} Z`
      : "";
  const last = pts[pts.length - 1];

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn("block shrink-0 overflow-visible", className)}
      aria-hidden="true"
    >
      {showArea && areaPath && <path d={areaPath} fill={withAlpha(strokeColor, 0.14)} />}
      <path
        d={linePath}
        fill="none"
        stroke={strokeColor}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={last[0]} cy={last[1]} r="2.8" fill={strokeColor} />
    </svg>
  );
}
