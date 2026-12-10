/**
 * 桌面概况抽屉 · 半年复习热力图（对齐移动端 ReviewHeatmap 口径）。
 */

import { useMemo, useState } from "react";
import type { FlashcardReviewDayStats } from "@/types";
import { cn } from "@tau/ui";
import { monthDay } from "../format";
import { flashcardsDisplayContext, flashcardsTranslator, useFlashcardsI18n } from "../i18n";
import { Block } from "./Block";

function levelClass(count: number): string {
  if (count <= 0) return "bg-track/60";
  if (count < 5) return "bg-accent/25";
  if (count < 15) return "bg-accent/50";
  if (count < 30) return "bg-accent/75";
  return "bg-accent";
}

function streaksOf(stats: FlashcardReviewDayStats[]): { current: number; best: number } {
  const active = stats.map(d => d.count > 0);
  let best = 0;
  let run = 0;
  for (const ok of active) {
    run = ok ? run + 1 : 0;
    best = Math.max(best, run);
  }
  const todayActive = active.length > 0 && active[active.length - 1];
  const start = todayActive ? active.length - 1 : active.length - 2;
  let current = 0;
  for (let i = start; i >= 0 && active[i]; i--) current += 1;
  return { current, best };
}

export function DesktopReviewHeatmap({ stats }: { stats: FlashcardReviewDayStats[] }) {
  useFlashcardsI18n();
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const streaks = useMemo(() => streaksOf(stats), [stats]);

  const columns = useMemo(() => {
    if (stats.length === 0) return [];
    const firstDow = (new Date(stats[0].dayStart).getDay() + 6) % 7;
    const cols: Array<Array<FlashcardReviewDayStats | null>> = [];
    let cur: Array<FlashcardReviewDayStats | null> = Array.from({ length: firstDow }, () => null);
    for (const day of stats) {
      const dow = (new Date(day.dayStart).getDay() + 6) % 7;
      if (dow === 0 && cur.length > 0) {
        cols.push(cur);
        cur = [];
      }
      cur[dow] = day;
    }
    if (cur.length > 0) cols.push(cur);
    return cols;
  }, [stats]);

  const selected = useMemo(
    () =>
      stats.find(d => d.dayStart === selectedDay) ??
      (stats.length > 0 ? stats[stats.length - 1] : null),
    [stats, selectedDay]
  );

  return (
    <Block
      title={flashcardsTranslator.t("ui.reviewHeatmap")}
      meta={flashcardsTranslator.t("heatmap.streak", {
        current: streaks.current,
        best: streaks.best,
      })}
    >
      <div className="flex gap-[2.5px] overflow-x-auto py-0.5">
        {columns.map((col, ci) => (
          <div key={ci} className="flex flex-col gap-[2.5px]">
            {Array.from({ length: 7 }, (_, row) => {
              const day = col[row] ?? null;
              if (!day) return <span key={row} className="size-[8.5px]" />;
              const active = selected?.dayStart === day.dayStart;
              return (
                <button
                  key={row}
                  type="button"
                  title={flashcardsTranslator.t("heatmap.dayDetail", {
                    date: monthDay(day.dayStart, flashcardsDisplayContext().locale),
                    count: day.count,
                    good: day.normal + day.easy,
                    again: day.hard,
                  })}
                  onClick={() => setSelectedDay(day.dayStart)}
                  className={cn(
                    "size-[8.5px] rounded-[2px] transition-opacity",
                    levelClass(day.count),
                    active && "ring-accent ring-1 ring-offset-1"
                  )}
                />
              );
            })}
          </div>
        ))}
      </div>
      {selected && (
        <div className="bg-page text-ink-2 mt-2 rounded-[8px] px-2.5 py-1.5 text-[11.5px] tabular-nums">
          {flashcardsTranslator.t("heatmap.dayDetail", {
            date: monthDay(selected.dayStart, flashcardsDisplayContext().locale),
            count: selected.count,
            good: selected.normal + selected.easy,
            again: selected.hard,
          })}
        </div>
      )}
    </Block>
  );
}
