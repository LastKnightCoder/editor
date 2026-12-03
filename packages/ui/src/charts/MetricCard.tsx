import type { ReactNode } from "react";
import { cn } from "../cn";
import { Sparkline } from "./Sparkline";
import { defaultNumberFormat } from "./theme";

export interface MetricCardDelta {
  value: string;
  tone?: "positive" | "negative" | "neutral";
}

export interface MetricCardProgress {
  value: number;
  target: number;
  label?: string;
}

export interface MetricCardProps {
  label: ReactNode;
  value: number | string;
  unit?: string;
  delta?: MetricCardDelta;
  sparkline?: readonly number[];
  sparklineVariant?: "line" | "bar";
  sparklineColor?: string;
  progress?: MetricCardProgress;
  valueFormatter?: (value: number) => string;
  /** 无描边卡片壳（铺在纸面容器内部时使用） */
  bare?: boolean;
  className?: string;
}

const DELTA_CLASS: Record<NonNullable<MetricCardDelta["tone"]>, string> = {
  positive: "bg-ok-soft text-ok",
  negative: "bg-danger-soft text-danger",
  neutral: "bg-hover text-ink-2",
};

/** 暖纸单值指标卡：使用纸面 --tau-bg-surface + 细描边分层，不压暗底色 */
export function MetricCard({
  label,
  value,
  unit,
  delta,
  sparkline,
  sparklineVariant = "line",
  sparklineColor,
  progress,
  valueFormatter = defaultNumberFormat,
  bare = false,
  className,
}: MetricCardProps) {
  const displayValue = typeof value === "number" ? valueFormatter(value) : value;
  const pct =
    progress && progress.target > 0
      ? Math.max(0, Math.min(100, Math.round((progress.value / progress.target) * 100)))
      : null;

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-2.5",
        !bare && "bg-surface border-line-1 rounded-[12px] border px-4 py-3.5",
        className
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-ink-2 truncate text-[12px]">{label}</span>
        {delta && (
          <span
            className={cn(
              "inline-flex shrink-0 items-center rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium tabular-nums",
              DELTA_CLASS[delta.tone ?? "neutral"]
            )}
          >
            {delta.value}
          </span>
        )}
      </div>

      <div className="flex items-end justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-1">
          <span className="text-ink-1 truncate text-[26px] leading-tight font-semibold tracking-tight tabular-nums">
            {displayValue}
          </span>
          {unit && <span className="text-ink-3 shrink-0 text-[12px]">{unit}</span>}
        </div>
        {sparkline && sparkline.length > 0 && (
          <Sparkline
            data={sparkline}
            variant={sparklineVariant}
            color={sparklineColor}
            width={92}
            height={30}
          />
        )}
      </div>

      {progress && pct !== null && (
        <div className="flex flex-col gap-1">
          <div className="text-ink-3 flex items-center justify-between text-[11px] tabular-nums">
            <span>{progress.label ?? ""}</span>
            <span>{pct}%</span>
          </div>
          <div className="bg-track h-1.5 w-full overflow-hidden rounded-full">
            <div
              className="bg-accent h-full rounded-full transition-[width] duration-200"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
