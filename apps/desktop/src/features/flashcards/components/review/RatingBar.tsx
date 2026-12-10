import { flashcardsTranslator, flashcardsDisplayContext, useFlashcardsI18n } from "../../i18n";
import { formatSpan } from "../../format";
import {
  DEFAULT_FLASHCARD_SCHEDULE,
  type FlashcardScheduleConfig,
} from "@tau/shared/flashcard-schedule";
import type { Flashcard, FlashcardReviewRating } from "@/types";
import { cn } from "@tau/ui";
import { RATINGS, previewSchedule } from "../../model";

import { RATING_HOVER, RATING_RING, RATING_TEXT } from "../../reviewStyles";

export function RatingBar({
  card,
  schedule = DEFAULT_FLASHCARD_SCHEDULE,
  practiceOnly = false,
  suggestion,
  busy,
  onRate,
}: {
  card: Flashcard;
  schedule?: FlashcardScheduleConfig;
  practiceOnly?: boolean;
  suggestion: FlashcardReviewRating | null;
  busy: boolean;
  onRate(rating: FlashcardReviewRating): void;
}) {
  useFlashcardsI18n();
  const ctx = flashcardsDisplayContext();
  return (
    <div className="grid grid-cols-4 gap-2">
      {RATINGS.map(r => {
        const outcome = practiceOnly ? null : previewSchedule(card, r.value, schedule);
        const subText = practiceOnly
          ? r.value === "hard" || r.value === "struggle"
            ? flashcardsTranslator.t("review.practiceRetry")
            : flashcardsTranslator.t("review.practiceDone")
          : `${flashcardsTranslator.t("review.after", {
              span: formatSpan(outcome!.intervalMs, ctx),
            })}${outcome!.isInSessionStep ? ` · ${flashcardsTranslator.t("review.inSession")}` : ""}`;
        return (
          <button
            key={r.value}
            type="button"
            disabled={busy}
            onClick={() => onRate(r.value)}
            className={cn(
              "bg-surface border-line-1 ease-tau-out relative flex flex-col items-center gap-px rounded-[12px] border px-1.5 pt-[9px] pb-2 outline-none transition-[background,transform] duration-150 focus-visible:shadow-[var(--tau-focus-ring)] active:translate-y-px disabled:opacity-60",
              RATING_HOVER[r.value],
              suggestion === r.value && cn("ring-[1.5px] ring-inset", RATING_RING[r.value])
            )}
          >
            <kbd className="bg-hover text-ink-2 absolute top-[7px] right-2 rounded-[4px] px-1 font-mono text-[10px] leading-4">
              {r.key}
            </kbd>
            <b className={cn("text-[13.5px] font-semibold", RATING_TEXT[r.value])}>
              {flashcardsTranslator.t(r.message)}
            </b>
            <span className="text-ink-2 text-[11.5px] tabular-nums">{subText}</span>
          </button>
        );
      })}
    </div>
  );
}
