import { useMemo, useState } from "react";
import { buildDueForecast } from "@tau/shared/flashcard-analytics";
import type { Flashcard } from "@/types";
import { Segmented, cn } from "@tau/ui";
import { monthDay, weekday } from "../format";
import { flashcardsDisplayContext, flashcardsTranslator, useFlashcardsI18n } from "../i18n";

type Horizon = 7 | 30 | 90;

export function ForecastChart({
  values,
  cards,
  dayCutoffHour = 4,
  now,
}: {
  values?: number[];
  cards?: Flashcard[];
  dayCutoffHour?: number;
  now: number;
}) {
  useFlashcardsI18n();
  const [horizon, setHorizon] = useState<Horizon>(7);
  const ctx = flashcardsDisplayContext();

  const buckets = useMemo(() => {
    const raw = cards
      ? buildDueForecast(cards, now, horizon, dayCutoffHour)
      : (values ?? [0, 0, 0, 0, 0, 0, 0]);
    return raw.map((count, dayIndex) => ({
      dayIndex,
      dayStartMs: now + dayIndex * 86_400_000,
      count,
    }));
  }, [cards, values, now, horizon, dayCutoffHour]);

  const counts = buckets.map(b => b.count);
  const max = Math.max(1, ...counts);
  const total = counts.reduce((sum, n) => sum + n, 0);
  const avg = (total / Math.max(1, counts.length)).toFixed(1);
  const peak = Math.max(0, ...counts);

  return (
    <div className="flex flex-col gap-2">
      {cards && (
        <div className="flex items-center justify-between gap-2">
          <Segmented
            size="sm"
            label={flashcardsTranslator.t("forecast.title")}
            value={String(horizon)}
            onValueChange={(v: string) => setHorizon(Number(v) as Horizon)}
          >
            <Segmented.Item value="7" label={flashcardsTranslator.t("forecast.days7")} />
            <Segmented.Item value="30" label={flashcardsTranslator.t("forecast.days30")} />
            <Segmented.Item value="90" label={flashcardsTranslator.t("forecast.days90")} />
          </Segmented>
          <span className="text-ink-3 text-[11px] tabular-nums">
            {flashcardsTranslator.t("forecast.summary", { avg, peak })}
          </span>
        </div>
      )}

      {buckets.length <= 7 ? (
        <>
          <div className="grid h-16 grid-cols-7 items-end gap-2">
            {buckets.map((b, i) => (
              <div
                key={b.dayIndex}
                className="flex h-full flex-col items-center justify-end gap-[3px]"
              >
                <span className="text-ink-2 text-[10.5px] tabular-nums">{b.count}</span>
                <i
                  className={cn(
                    "block w-full max-w-[22px] rounded-[4px_4px_2px_2px]",
                    i === 0 ? "bg-accent" : "bg-track"
                  )}
                  style={{ height: Math.max(3, (b.count / max) * 44) }}
                />
              </div>
            ))}
          </div>
          <div className="text-ink-3 grid grid-cols-7 gap-2 text-center text-[10.5px]">
            {buckets.map((b, i) => (
              <span key={b.dayIndex} className={cn(i === 0 && "text-accent-text font-semibold")}>
                {i === 0
                  ? flashcardsTranslator.t("ui.today2")
                  : weekday(b.dayStartMs, ctx.locale, "narrow")}
              </span>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="flex h-16 items-end gap-[2px]">
            {buckets.map((b, i) => (
              <i
                key={b.dayIndex}
                title={`${monthDay(b.dayStartMs, ctx.locale)}: ${b.count}`}
                className={cn(
                  "block min-w-0 flex-1 rounded-t-[2px] transition-opacity hover:opacity-80",
                  i === 0 ? "bg-accent" : b.count > 0 ? "bg-accent/45" : "bg-track"
                )}
                style={{ height: Math.max(2, (b.count / max) * 58) }}
              />
            ))}
          </div>
          <div className="text-ink-3 flex justify-between text-[10.5px] tabular-nums">
            <span className="text-accent-text font-medium">
              {flashcardsTranslator.t("ui.today2")}
            </span>
            <span>{monthDay(buckets[Math.floor(buckets.length / 2)].dayStartMs, ctx.locale)}</span>
            <span>{monthDay(buckets[buckets.length - 1].dayStartMs, ctx.locale)}</span>
          </div>
        </>
      )}
    </div>
  );
}
