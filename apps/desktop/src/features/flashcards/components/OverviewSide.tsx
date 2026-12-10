import { flashcardsTranslator, flashcardsCount, useFlashcardsI18n } from "../i18n";
import type {
  Flashcard,
  FlashcardRetentionStats,
  FlashcardReviewDayStats,
  FlashcardReviewStats,
  FlashcardScheduleConfig,
} from "@/types";
import { cn } from "@tau/ui";
import { RATINGS } from "../model";

import { RATING_BG } from "../reviewStyles";
import { Block } from "./Block";
import { DesktopReviewHeatmap } from "./DesktopReviewHeatmap";
import { ForecastChart } from "./ForecastChart";
import { LeechDiagnosisBlock } from "./LeechDiagnosisBlock";
import { TrueRetentionBlock } from "./TrueRetentionBlock";

export function OverviewSide({
  reviewStats,
  retentionStats,
  dailyStats,
  cards,
  leechIds,
  schedule,
  forecast,
  now,
  onEditCard,
  onRescheduleCard,
  onDrillLeeches,
  onAiDiagnose,
}: {
  reviewStats: FlashcardReviewStats | null;
  retentionStats: FlashcardRetentionStats | null;
  dailyStats: FlashcardReviewDayStats[];
  cards: Flashcard[];
  leechIds: ReadonlySet<number>;
  schedule: FlashcardScheduleConfig;
  forecast: number[];
  now: number;
  onEditCard(card: Flashcard): void;
  onRescheduleCard?(card: Flashcard): void;
  onDrillLeeches(): void;
  onAiDiagnose?(): void;
}) {
  useFlashcardsI18n();
  const total = reviewStats?.total ?? 0;
  const remembered = reviewStats ? reviewStats.ratings.normal + reviewStats.ratings.easy : 0;
  return (
    <div className="flex flex-col gap-[22px] px-5 pt-[18px] pb-5">
      <TrueRetentionBlock stats={retentionStats} desiredRetention={schedule.desiredRetention} />
      {dailyStats.length > 0 && <DesktopReviewHeatmap stats={dailyStats} />}
      <Block
        title={flashcardsTranslator.t("ui.last7Days2")}
        meta={flashcardsCount("count.ratings", total)}
      >
        {total > 0 && reviewStats ? (
          <>
            <div className="text-ink-2 text-[13px]">
              <b className="text-ink-1 mr-1 text-[18px] font-semibold tabular-nums">
                {Math.round((remembered / total) * 100)}%
              </b>
              {flashcardsTranslator.t("ui.rememberedRememberedEasy")}
            </div>
            <div className="mt-2.5 flex h-2 gap-[1.5px] overflow-hidden rounded-full">
              {RATINGS.map(r => (
                <i
                  key={r.value}
                  className={cn("block h-full", RATING_BG[r.value])}
                  style={{ width: `${(reviewStats.ratings[r.value] / total) * 100}%` }}
                />
              ))}
            </div>
            <div className="text-ink-2 mt-2 grid grid-cols-4 gap-1 text-[11px]">
              {RATINGS.map(r => (
                <span key={r.value} className="inline-flex items-center gap-1.5">
                  <i className={cn("size-2 rounded-[2.5px]", RATING_BG[r.value])} />
                  {flashcardsTranslator.t(r.message)}
                  <span className="text-ink-3 tabular-nums">{reviewStats.ratings[r.value]}</span>
                </span>
              ))}
            </div>
          </>
        ) : (
          <p className="text-ink-3 text-[12px]">
            {flashcardsTranslator.t("ui.noReviewsOverTheLast7Days")}
          </p>
        )}
      </Block>
      <Block title={flashcardsTranslator.t("forecast.title")}>
        <ForecastChart
          values={forecast}
          cards={cards}
          dayCutoffHour={schedule.dayCutoffHour}
          now={now}
        />
      </Block>
      <LeechDiagnosisBlock
        cards={cards}
        leechIds={leechIds}
        now={now}
        onEditCard={onEditCard}
        onRescheduleCard={onRescheduleCard}
        onDrillLeeches={onDrillLeeches}
        onAiDiagnose={onAiDiagnose}
      />
    </div>
  );
}
