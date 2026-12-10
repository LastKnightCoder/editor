/**
 * 手动改期 Dialog（支持单卡或批量改期）：
 * 快捷天数（今天 / 1 / 3 / 7 / 14 / 30 天）+ 自定义天数输入 + 可选同步记忆稳定性，操作后提供 Toast 撤销。
 */

import { useEffect, useState } from "react";
import { Button, Dialog, DialogBody, Input, Switch, cn, toast } from "@tau/ui";
import { CalendarClock } from "lucide-react";
import { flashcardsCount, flashcardsTranslator, useFlashcardsI18n } from "../i18n";
import type { FlashcardMutations } from "../queries";

const QUICK_DAYS = [0, 1, 3, 7, 14, 30] as const;

export function RescheduleDialog({
  cardIds,
  mutations,
  onClose,
  onDone,
}: {
  cardIds: number[] | null;
  mutations: Pick<FlashcardMutations, "rescheduleCards" | "restoreRescheduled">;
  onClose(): void;
  onDone?(): void;
}) {
  useFlashcardsI18n();
  const [days, setDays] = useState(3);
  const [syncStability, setSyncStability] = useState(false);
  const [saving, setSaving] = useState(false);

  const open = cardIds !== null && cardIds.length > 0;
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
      const res = await mutations.rescheduleCards({
        cardIds,
        days: clampedDays,
        syncStability,
      });
      toast.success(flashcardsCount("reschedule.success", res.cards.length), {
        action: {
          label: flashcardsTranslator.t("ui.undo"),
          onClick: () => {
            void mutations.restoreRescheduled(res.previous).catch(() => {
              toast.error(flashcardsTranslator.t("ui.couldNotUndo"));
            });
          },
        },
      });
      onDone?.();
      onClose();
    } catch {
      toast.error(flashcardsTranslator.t("reschedule.failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onClose()}
      title={flashcardsTranslator.t("reschedule.title")}
      subtitle={flashcardsTranslator.t("reschedule.subtitle")}
      icon={<CalendarClock />}
      width={420}
      locked={saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {flashcardsTranslator.t("ui.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void apply()} loading={saving}>
            {flashcardsTranslator.t("ui.apply")}
          </Button>
        </>
      }
    >
      <DialogBody>
        <div className="flex flex-col gap-4">
          {cardIds && cardIds.length > 1 && (
            <div className="bg-page text-ink-2 rounded-[9px] px-3 py-2 text-[12px] font-medium tabular-nums">
              {flashcardsCount("reschedule.selectedCount", cardIds.length)}
            </div>
          )}

          <div className="flex flex-col gap-2">
            <span className="text-ink-2 text-[12px] font-medium">
              {flashcardsTranslator.t("reschedule.daysLabel")}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_DAYS.map(preset => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setDays(preset)}
                  className={cn(
                    "ease-tau-out rounded-[8px] border px-2.5 py-1 text-[12px] font-medium tabular-nums transition-colors",
                    days === preset
                      ? "border-accent bg-selected text-accent-text"
                      : "border-line-1 bg-page text-ink-2 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  {preset === 0
                    ? flashcardsTranslator.t("reschedule.today")
                    : flashcardsTranslator.t("reschedule.days", { amount: preset })}
                </button>
              ))}
            </div>
            <Input
              type="number"
              min={0}
              max={36500}
              value={String(days)}
              onChange={e => setDays(Math.max(0, Number(e.target.value) || 0))}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void apply();
                }
              }}
            />
          </div>

          <div className="flex flex-col gap-1">
            <Switch
              size="sm"
              checked={syncStability}
              onCheckedChange={setSyncStability}
              label={flashcardsTranslator.t("reschedule.syncStability")}
            />
            <span className="text-ink-3 text-[11px] leading-[1.45]">
              {flashcardsTranslator.t("reschedule.syncStabilityHint")}
            </span>
          </div>
        </div>
      </DialogBody>
    </Dialog>
  );
}
