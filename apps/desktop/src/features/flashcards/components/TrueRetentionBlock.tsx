import { useState } from "react";
import {
  MIN_RETENTION_SAMPLE,
  type FlashcardRetentionStats,
  type RetentionBucket,
} from "@tau/shared/flashcard-analytics";
import { Segmented, cn } from "@tau/ui";
import { flashcardsTranslator, useFlashcardsI18n } from "../i18n";
import { Block } from "./Block";

type WindowKey = "7d" | "30d" | "all";

export function TrueRetentionBlock({
  stats,
  desiredRetention,
}: {
  stats: FlashcardRetentionStats | null;
  desiredRetention: number;
}) {
  useFlashcardsI18n();
  const [win, setWin] = useState<WindowKey>("30d");
  const targetPct = Math.round(desiredRetention * 100);
  const current = stats?.[win];

  return (
    <Block
      title={flashcardsTranslator.t("retention.title")}
      meta={flashcardsTranslator.t("retention.target", { percent: targetPct })}
    >
      <div className="mb-2.5">
        <Segmented
          size="sm"
          label={flashcardsTranslator.t("retention.title")}
          value={win}
          onValueChange={(v: WindowKey) => setWin(v)}
        >
          <Segmented.Item value="7d" label={flashcardsTranslator.t("retention.d7")} />
          <Segmented.Item value="30d" label={flashcardsTranslator.t("retention.d30")} />
          <Segmented.Item value="all" label={flashcardsTranslator.t("retention.all")} />
        </Segmented>
      </div>

      {!current || current.total.total < MIN_RETENTION_SAMPLE ? (
        <p className="text-ink-3 text-[12px] leading-[1.5]">
          {flashcardsTranslator.t("retention.insufficient")}
          {current && current.total.total > 0 && (
            <span className="ml-1 tabular-nums">
              (
              {flashcardsTranslator.t("retention.sampleCount", {
                pass: current.total.pass,
                total: current.total.total,
              })}
              )
            </span>
          )}
        </p>
      ) : (
        <div className="flex flex-col gap-2.5">
          {(() => {
            const headlineRate =
              current.mature.total >= MIN_RETENTION_SAMPLE && current.mature.rate != null
                ? current.mature.rate
                : current.total.rate;
            const delta = headlineRate != null ? headlineRate - targetPct : null;
            return (
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  <span className="text-ink-1 text-[22px] font-semibold tabular-nums">
                    {headlineRate != null ? `${headlineRate}%` : "—"}
                  </span>
                  {delta != null && (
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-[10.5px] font-medium tabular-nums",
                        delta >= -2 ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn"
                      )}
                    >
                      {delta === 0
                        ? flashcardsTranslator.t("retention.deltaOnTarget")
                        : delta > 0
                          ? flashcardsTranslator.t("retention.deltaAbove", { diff: delta })
                          : flashcardsTranslator.t("retention.deltaBelow", {
                              diff: Math.abs(delta),
                            })}
                    </span>
                  )}
                </div>
                <span className="text-ink-3 text-[11.5px] tabular-nums">
                  {flashcardsTranslator.t("retention.sampleCount", {
                    pass: current.total.pass,
                    total: current.total.total,
                  })}
                </span>
              </div>
            );
          })()}
          <RetentionRow
            label={flashcardsTranslator.t("retention.young")}
            bucket={current.young}
            targetPct={targetPct}
          />
          <RetentionRow
            label={flashcardsTranslator.t("retention.mature")}
            bucket={current.mature}
            targetPct={targetPct}
          />
          <p className="text-ink-3 text-[11px] leading-[1.45]">
            {flashcardsTranslator.t("retention.footnote")}
          </p>
        </div>
      )}
    </Block>
  );
}

function RetentionRow({
  label,
  bucket,
  targetPct,
}: {
  label: string;
  bucket: RetentionBucket;
  targetPct: number;
}) {
  const pct = bucket.rate ?? 0;
  const belowTarget = bucket.rate != null && bucket.rate < targetPct - 5;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[11.5px]">
        <span className="text-ink-2">{label}</span>
        <span className="text-ink-2 tabular-nums">
          <b className={cn("font-semibold", belowTarget ? "text-warn" : "text-ink-1")}>
            {bucket.rate != null ? `${bucket.rate}%` : "—"}
          </b>
          <span className="text-ink-3 ml-1.5">
            ({bucket.pass}/{bucket.total})
          </span>
        </span>
      </div>
      <div className="bg-track relative h-1.5 overflow-hidden rounded-full">
        {bucket.rate != null && (
          <i
            className={cn(
              "block h-full rounded-full transition-[width]",
              belowTarget ? "bg-warn" : "bg-ok"
            )}
            style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
          />
        )}
        <i
          className="bg-ink-1/45 absolute inset-y-0 w-[1.5px]"
          style={{ left: `${Math.min(99, Math.max(1, targetPct))}%` }}
        />
      </div>
    </div>
  );
}
