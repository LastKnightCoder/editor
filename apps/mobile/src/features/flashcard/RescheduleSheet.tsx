// 移动端手动改期 BottomSheet（支持单卡或批量改期 + 撤销）

import { useEffect, useState } from "react";
import { BottomSheet } from "../../components/BottomSheet";
import { toast } from "../../components/toast";
import * as tauri from "../../services/tauri";
import { flashcardCount, flashcardTranslator, useFlashcardI18n } from "./i18n";
import { invalidateFlashcardQueries } from "./queries";
import type { Flashcard } from "./types";

const QUICK_DAYS = [0, 1, 3, 7, 14, 30] as const;

export function RescheduleSheet({
  cardIds,
  onClose,
  onDone,
  onUndo,
  onError,
}: {
  cardIds: number[] | null;
  onClose: () => void;
  onDone?: (cards: Flashcard[]) => void;
  onUndo?: (cards: Flashcard[]) => void;
  onError?: (error: unknown, fallback: string) => void;
}) {
  useFlashcardI18n();
  const open = cardIds !== null && cardIds.length > 0;
  const [days, setDays] = useState(3);
  const [syncStability, setSyncStability] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDays(3);
    setSyncStability(false);
  }, [open]);

  const apply = async () => {
    if (!cardIds?.length || saving) return;
    const clampedDays = Math.max(0, Math.min(36500, Math.round(Number(days) || 0)));
    setSaving(true);
    try {
      const res = await tauri.flashcardRescheduleCards({
        cardIds,
        days: clampedDays,
        syncStability,
      });
      invalidateFlashcardQueries();
      toast({
        type: "success",
        text: flashcardCount("reschedule.success", res.cards.length),
        duration: 4500,
        action: {
          label: flashcardTranslator.t("ui.undo"),
          onClick: () => {
            void tauri
              .flashcardRestoreRescheduled(res.previous)
              .then(cards => {
                invalidateFlashcardQueries();
                onUndo?.(cards);
              })
              .catch(err =>
                onError
                  ? onError(err, flashcardTranslator.t("ui.couldNotUndo"))
                  : toast({ type: "error", text: flashcardTranslator.t("ui.couldNotUndo") })
              );
          },
        },
      });
      onDone?.(res.cards);
      onClose();
    } catch (error) {
      if (onError) onError(error, flashcardTranslator.t("reschedule.failed"));
      else toast({ type: "error", text: flashcardTranslator.t("reschedule.failed") });
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      dismissible={!saving}
      title={flashcardTranslator.t("reschedule.title")}
      onClose={onClose}
    >
      <div className="flex flex-col gap-4 px-5 pb-7">
        <div>
          <div className="text-ink-2 mb-2 text-[12px] font-extrabold">
            {flashcardTranslator.t("reschedule.daysLabel")}
          </div>
          <div className="mb-2.5 flex flex-wrap gap-2">
            {QUICK_DAYS.map(preset => (
              <button
                key={preset}
                type="button"
                onClick={() => setDays(preset)}
                className={`rounded-[11px] px-3 py-1.5 text-[12.5px] font-extrabold tabular-nums ${
                  days === preset ? "bg-accent text-ink-inverse" : "bg-page text-ink-2"
                }`}
              >
                {preset === 0
                  ? flashcardTranslator.t("reschedule.today")
                  : flashcardTranslator.t("reschedule.days", { amount: preset })}
              </button>
            ))}
          </div>
          <input
            type="number"
            min={0}
            max={36500}
            value={days}
            onChange={event => setDays(Math.max(0, Number(event.target.value) || 0))}
            className="input-base w-full px-3.5 py-2.5 font-semibold"
          />
        </div>

        <label className="bg-page flex items-center justify-between rounded-[14px] px-3.5 py-3">
          <span className="text-ink-1 text-[13px] font-bold">
            {flashcardTranslator.t("reschedule.syncStability")}
          </span>
          <input
            type="checkbox"
            checked={syncStability}
            onChange={event => setSyncStability(event.target.checked)}
            className="h-4 w-4 accent-[var(--tau-accent)]"
          />
        </label>

        <button
          type="button"
          disabled={saving}
          onClick={() => void apply()}
          className="shadow-lift text-ink-inverse rounded-[17px] py-[14px] text-[15px] font-extrabold disabled:opacity-60"
          style={{ background: "var(--tau-accent)" }}
        >
          {saving ? flashcardTranslator.t("ui.saving") : flashcardTranslator.t("ui.save")}
        </button>
      </div>
    </BottomSheet>
  );
}
