/** 循环番茄的轮次刻度，按桌面端 features/pomodoro/components/CycleBits.tsx 重建 */
import { cn } from "@tau/ui";

/** 轮次刻度：已完成实心、当前一格按进度填、未到空槽 */
export function RoundTicks({
  rounds,
  done,
  progress,
  className,
}: {
  rounds: number;
  done: number;
  /** 当前专注轮进度 0–1；休息中传 undefined */
  progress?: number;
  className?: string;
}) {
  return (
    <span
      role="img"
      aria-label={`${done} / ${rounds} 轮已完成`}
      className={cn("inline-flex flex-none gap-[3px] align-middle", className)}
    >
      {Array.from({ length: rounds }, (_, index) => (
        <i key={index} className="bg-track relative h-1 w-3.5 overflow-hidden rounded-[2px]">
          {(index < done || (index === done && progress !== undefined)) && (
            <i
              className="bg-accent absolute inset-y-0 left-0 rounded-[2px] transition-[width] duration-100 ease-linear"
              style={{ width: index < done ? "100%" : `${(progress ?? 0) * 100}%` }}
            />
          )}
        </i>
      ))}
    </span>
  );
}
