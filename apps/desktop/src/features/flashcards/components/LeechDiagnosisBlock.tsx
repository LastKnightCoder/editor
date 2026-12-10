import { useMemo } from "react";
import { extractCardSrs, isCardBuried } from "@tau/shared/flashcard-schedule";
import type { Flashcard } from "@/types";
import { Button, IconButton } from "@tau/ui";
import { CalendarClock, Flame, Pencil, Sparkles } from "lucide-react";
import { flashcardsDisplayContext, flashcardsTranslator, useFlashcardsI18n } from "../i18n";
import { promptSummary } from "../summaries";
import { Block } from "./Block";

export function LeechDiagnosisBlock({
  cards,
  leechIds,
  now,
  onEditCard,
  onRescheduleCard,
  onDrillLeeches,
  onAiDiagnose,
}: {
  cards: Flashcard[];
  leechIds: ReadonlySet<number>;
  now: number;
  onEditCard(card: Flashcard): void;
  onRescheduleCard?(card: Flashcard): void;
  onDrillLeeches(): void;
  onAiDiagnose?(): void;
}) {
  useFlashcardsI18n();
  const ctx = flashcardsDisplayContext();

  const leeches = useMemo(
    () =>
      cards
        .filter(c => leechIds.has(c.id))
        .sort((a, b) => extractCardSrs(b.data).lapses - extractCardSrs(a.data).lapses),
    [cards, leechIds]
  );
  const drillableCount = leeches.filter(
    c => c.status !== "suspended" && !isCardBuried(c, now)
  ).length;

  return (
    <Block
      title={flashcardsTranslator.t("leech.diagnosisTitle")}
      meta={leeches.length > 0 ? String(leeches.length) : undefined}
    >
      {leeches.length === 0 ? (
        <p className="text-ink-3 text-[12px]">{flashcardsTranslator.t("leech.noneFound")}</p>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            {leeches.slice(0, 5).map(card => {
              const lapses = extractCardSrs(card.data).lapses;
              return (
                <div
                  key={card.id}
                  className="hover:bg-hover ease-tau-out group flex items-center gap-1.5 rounded-[8px] px-2 py-1.5 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => onEditCard(card)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <Flame size={12} className="text-danger shrink-0" />
                    <span className="text-ink-1 min-w-0 flex-1 truncate text-[12px]">
                      {promptSummary(card, ctx)}
                    </span>
                    <span className="text-danger shrink-0 text-[11px] font-medium tabular-nums">
                      {lapses}×
                    </span>
                  </button>
                  {onRescheduleCard && (
                    <IconButton
                      aria-label={flashcardsTranslator.t("ui.reschedule")}
                      title={flashcardsTranslator.t("ui.reschedule")}
                      onClick={() => onRescheduleCard(card)}
                      className="size-6 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                    >
                      <CalendarClock size={12} strokeWidth={1.75} />
                    </IconButton>
                  )}
                  <IconButton
                    aria-label={flashcardsTranslator.t("ui.edit")}
                    title={flashcardsTranslator.t("ui.edit")}
                    onClick={() => onEditCard(card)}
                    className="size-6 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <Pencil size={12} strokeWidth={1.75} />
                  </IconButton>
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {onAiDiagnose && (
              <Button size="sm" variant="primary" icon={Sparkles} onClick={onAiDiagnose}>
                {flashcardsTranslator.t("diagnosis.button")}
              </Button>
            )}
            {drillableCount > 0 && (
              <Button size="sm" variant="secondary" onClick={onDrillLeeches}>
                {flashcardsTranslator.t("leech.drillButton", { amount: drillableCount })}
              </Button>
            )}
          </div>
        </div>
      )}
    </Block>
  );
}
