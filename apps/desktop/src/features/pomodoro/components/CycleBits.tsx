import { pomoText, pomoValue } from "../i18n";
/**
 * 循环番茄的轮次刻度：播放器、小窗、沉浸窗共用。
 */

import { cn } from "@tau/ui";

/** 轮次刻度：已完成实心、当前一格按进度填、未到空槽 */
export function RoundTicks({
  rounds,
  done,
  progress,
  resting,
  className,
}: {
  rounds: number;
  done: number;
  /** 当前专注轮进度 0–1；休息中传 undefined */
  progress?: number;
  resting?: boolean;
  className?: string;
}) {
  return (
    <span
      role="img"
      aria-label={pomoText("cycle.doneOf", {
        round: pomoValue(done),
        rounds: pomoValue(rounds),
      })}
      className={cn("inline-flex flex-none gap-[3px] align-middle", className)}
    >
      {Array.from({ length: rounds }, (_, i) => (
        <i key={i} className="bg-track relative h-1 w-3.5 overflow-hidden rounded-[2px]">
          {(i < done || (i === done && progress !== undefined)) && (
            <i
              className={cn(
                "absolute inset-y-0 left-0 rounded-[2px] transition-[width] duration-1000 ease-linear",
                resting && i === done ? "bg-ok" : "bg-accent"
              )}
              style={{ width: i < done ? "100%" : `${(progress ?? 0) * 100}%` }}
            />
          )}
        </i>
      ))}
    </span>
  );
}
