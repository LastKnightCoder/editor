/**
 * 闪卡调度设置 Dialog：支持「全局默认」与按卡组独立覆写。
 * 涵盖每日新卡/复习上限、新旧顺序、学习日切点、学习/重学步、FSRS-6 期望保留率（含实时负荷与间隔预览）、Fuzz 与最大间隔。
 */

import { useEffect, useMemo, useState } from "react";
import {
  DEFAULT_FLASHCARD_SCHEDULE,
  estimateWorkloadDeltaPercent,
  extractDeckScheduleOverride,
  formatStepsInput,
  normalizeScheduleConfig,
  parseStepsInput,
  scheduleCardReview,
  type FlashcardLeechAction,
  type FlashcardQueueOrder,
  type FlashcardScheduleConfig,
} from "@tau/shared/flashcard-schedule";
import type { FlashcardDeck } from "@/types";
import { Button, Dialog, DialogBody, Input, Segmented, Switch, cn, toast } from "@tau/ui";
import { SlidersHorizontal } from "lucide-react";
import { flattenDeckTree } from "../deckTree";
import { flashcardsDisplayContext, flashcardsTranslator, useFlashcardsI18n } from "../i18n";
import { formatSpan } from "../format";
import { DAY_MS } from "../model";
import type { FlashcardMutations } from "../queries";
import { DeckMark } from "./FlashcardBits";

const CUTOFF_OPTIONS = [0, 3, 4, 5, 6] as const;
const TTS_RATE_OPTIONS = [0.8, 1, 1.25, 1.5] as const;

export function ScheduleSettingsDialog({
  open,
  initialDeckId,
  decks,
  globalSchedule,
  mutations,
  onClose,
}: {
  open: boolean;
  initialDeckId: number | null;
  decks: FlashcardDeck[];
  globalSchedule: FlashcardScheduleConfig;
  mutations: Pick<FlashcardMutations, "saveSchedule" | "updateDeck">;
  onClose(): void;
}) {
  useFlashcardsI18n();
  const [scope, setScope] = useState<number | null>(initialDeckId);
  const [overrideEnabled, setOverrideEnabled] = useState(false);
  const [draft, setDraft] = useState<FlashcardScheduleConfig>(globalSchedule);
  const [learningInput, setLearningInput] = useState("");
  const [relearnInput, setRelearnInput] = useState("");
  const [saving, setSaving] = useState(false);

  const loadScope = (nextScope: number | null) => {
    setScope(nextScope);
    if (nextScope == null) {
      setOverrideEnabled(true);
      setDraft(globalSchedule);
      setLearningInput(formatStepsInput(globalSchedule.learningStepsMinutes));
      setRelearnInput(formatStepsInput(globalSchedule.relearnStepsMinutes));
      return;
    }
    const deck = decks.find(d => d.id === nextScope);
    const override = extractDeckScheduleOverride(deck?.meta);
    const merged = normalizeScheduleConfig({ ...globalSchedule, ...(override ?? {}) });
    setOverrideEnabled(override !== null);
    setDraft(merged);
    setLearningInput(formatStepsInput(merged.learningStepsMinutes));
    setRelearnInput(formatStepsInput(merged.relearnStepsMinutes));
  };

  useEffect(() => {
    if (!open) return;
    loadScope(initialDeckId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialDeckId]);

  const effective = useMemo<FlashcardScheduleConfig>(() => {
    if (scope != null && !overrideEnabled) return globalSchedule;
    return normalizeScheduleConfig({
      ...draft,
      learningStepsMinutes: parseStepsInput(learningInput),
      relearnStepsMinutes: parseStepsInput(relearnInput),
    });
  }, [scope, overrideEnabled, globalSchedule, draft, learningInput, relearnInput]);

  const preview = useMemo(() => {
    const now = Date.now();
    const ctx = flashcardsDisplayContext();
    const newGood = scheduleCardReview(
      {
        id: 0,
        status: "new",
        reviewCount: 0,
        memoryStability: null,
        memoryDifficulty: null,
        lastReviewTime: null,
      },
      "normal",
      now,
      { ...effective, enableFuzz: false }
    );
    const revGood = scheduleCardReview(
      {
        id: 0,
        status: "review",
        reviewCount: 4,
        memoryStability: 10,
        memoryDifficulty: 5,
        lastReviewTime: now - 10 * DAY_MS,
      },
      "normal",
      now,
      { ...effective, enableFuzz: false }
    );
    const delta = estimateWorkloadDeltaPercent(effective.desiredRetention);
    const workloadText =
      delta === 0
        ? flashcardsTranslator.t("schedule.workloadBaseline")
        : delta > 0
          ? flashcardsTranslator.t("schedule.workloadPlus", { percent: delta })
          : flashcardsTranslator.t("schedule.workloadMinus", { percent: Math.abs(delta) });
    return {
      newGood: formatSpan(newGood.intervalMs, ctx),
      revGood: formatSpan(revGood.intervalMs, ctx),
      workloadText,
    };
  }, [effective]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const normalized = normalizeScheduleConfig({
        ...draft,
        learningStepsMinutes: parseStepsInput(learningInput),
        relearnStepsMinutes: parseStepsInput(relearnInput),
      });
      if (scope == null) {
        await mutations.saveSchedule(normalized);
      } else {
        const deck = decks.find(d => d.id === scope);
        if (deck) {
          const prevMeta =
            deck.meta && typeof deck.meta === "object" && !Array.isArray(deck.meta)
              ? { ...deck.meta }
              : {};
          if (overrideEnabled) {
            prevMeta.schedule = normalized;
          } else {
            delete prevMeta.schedule;
          }
          await mutations.updateDeck({
            id: deck.id,
            meta: Object.keys(prevMeta).length > 0 ? prevMeta : null,
          });
        }
      }
      toast.success(flashcardsTranslator.t("ui.scheduleSaved"));
      onClose();
    } catch {
      toast.error(flashcardsTranslator.t("ui.couldNotSave"));
    } finally {
      setSaving(false);
    }
  };

  const disabledFields = scope != null && !overrideEnabled;

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onClose()}
      title={flashcardsTranslator.t("ui.scheduleSettings")}
      subtitle={flashcardsTranslator.t("ui.scheduleSettingsSubtitle")}
      icon={<SlidersHorizontal />}
      width={620}
      locked={saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {flashcardsTranslator.t("ui.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void save()} loading={saving}>
            {flashcardsTranslator.t("ui.save")}
          </Button>
        </>
      }
    >
      <DialogBody>
        <div className="flex flex-col gap-5">
          {/* 作用域：全局默认 / 指定卡组 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5">
              <button
                type="button"
                onClick={() => loadScope(null)}
                className={cn(
                  "ease-tau-out inline-flex h-7 shrink-0 items-center rounded-[8px] px-2.5 text-[12px] font-medium transition-colors",
                  scope === null
                    ? "bg-selected text-accent-text"
                    : "bg-page text-ink-2 hover:bg-hover hover:text-ink-1"
                )}
              >
                {flashcardsTranslator.t("ui.globalDefault")}
              </button>
              {flattenDeckTree(decks).map(({ deck, path }) => (
                <button
                  key={deck.id}
                  type="button"
                  onClick={() => loadScope(deck.id)}
                  className={cn(
                    "ease-tau-out inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[8px] px-2.5 text-[12px] font-medium transition-colors",
                    scope === deck.id
                      ? "bg-selected text-accent-text"
                      : "bg-page text-ink-2 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  <DeckMark deck={deck} size="xs" />
                  <span className="max-w-[160px] truncate">{path}</span>
                </button>
              ))}
            </div>
            {scope != null && (
              <Switch
                size="sm"
                checked={overrideEnabled}
                onCheckedChange={setOverrideEnabled}
                label={flashcardsTranslator.t("ui.overrideDeckSchedule")}
              />
            )}
          </div>

          <div
            className={cn(
              "flex flex-col gap-5",
              disabledFields && "pointer-events-none opacity-50"
            )}
          >
            {/* 1. 每日限额与学习日 */}
            <section className="flex flex-col gap-3">
              <h4 className="text-ink-1 text-[13px] font-semibold">
                {flashcardsTranslator.t("ui.dailyLimitsSection")}
              </h4>
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1.5">
                  <span className="text-ink-2 text-[12px]">
                    {flashcardsTranslator.t("ui.dailyNewLimit")}
                  </span>
                  <Input
                    type="number"
                    min={0}
                    max={500}
                    value={String(effective.dailyNewLimit)}
                    onChange={e =>
                      setDraft(d => ({
                        ...d,
                        dailyNewLimit: Number(e.target.value) || 0,
                      }))
                    }
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-ink-2 text-[12px]">
                    {flashcardsTranslator.t("ui.dailyReviewLimit")}
                  </span>
                  <Input
                    type="number"
                    min={10}
                    max={2000}
                    value={String(effective.dailyReviewLimit)}
                    onChange={e =>
                      setDraft(d => ({
                        ...d,
                        dailyReviewLimit: Number(e.target.value) || 10,
                      }))
                    }
                  />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <span className="text-ink-2 text-[12px]">
                    {flashcardsTranslator.t("ui.queueOrder")}
                  </span>
                  <Segmented
                    size="sm"
                    label={flashcardsTranslator.t("ui.queueOrder")}
                    value={effective.queueOrder}
                    onValueChange={(v: FlashcardQueueOrder) =>
                      setDraft(d => ({ ...d, queueOrder: v }))
                    }
                  >
                    <Segmented.Item
                      value="review-first"
                      label={flashcardsTranslator.t("ui.review")}
                    />
                    <Segmented.Item value="mix" label="Mix" />
                    <Segmented.Item value="new-first" label={flashcardsTranslator.t("ui.new")} />
                  </Segmented>
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="text-ink-2 text-[12px]">
                    {flashcardsTranslator.t("ui.dayCutoffHour")}
                  </span>
                  <Segmented
                    size="sm"
                    label={flashcardsTranslator.t("ui.dayCutoffHour")}
                    value={String(effective.dayCutoffHour)}
                    onValueChange={(v: string) =>
                      setDraft(d => ({ ...d, dayCutoffHour: Number(v) }))
                    }
                  >
                    {CUTOFF_OPTIONS.map(h => (
                      <Segmented.Item
                        key={h}
                        value={String(h)}
                        label={`${String(h).padStart(2, "0")}:00`}
                      />
                    ))}
                  </Segmented>
                </div>
              </div>
            </section>

            {/* 2. 学习步骤 */}
            <section className="flex flex-col gap-3">
              <h4 className="text-ink-1 text-[13px] font-semibold">
                {flashcardsTranslator.t("ui.learningStepsSection")}
              </h4>
              <div className="grid grid-cols-3 gap-3">
                <label className="flex flex-col gap-1.5">
                  <span className="text-ink-2 text-[12px]">
                    {flashcardsTranslator.t("ui.learningSteps")}
                  </span>
                  <Input
                    value={learningInput}
                    onChange={e => setLearningInput(e.target.value)}
                    placeholder={flashcardsTranslator.t("ui.stepsPlaceholder")}
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-ink-2 text-[12px]">
                    {flashcardsTranslator.t("ui.relearnSteps")}
                  </span>
                  <Input
                    value={relearnInput}
                    onChange={e => setRelearnInput(e.target.value)}
                    placeholder="10m"
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-ink-2 text-[12px]">
                    {flashcardsTranslator.t("ui.learnAheadMinutes")}
                  </span>
                  <Input
                    type="number"
                    min={0}
                    max={60}
                    value={String(effective.learnAheadMinutes)}
                    onChange={e =>
                      setDraft(d => ({
                        ...d,
                        learnAheadMinutes: Number(e.target.value) || 0,
                      }))
                    }
                  />
                </label>
              </div>
            </section>

            {/* 3. FSRS-6 */}
            <section className="flex flex-col gap-3">
              <h4 className="text-ink-1 text-[13px] font-semibold">
                {flashcardsTranslator.t("ui.fsrsSection")}
              </h4>
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="text-ink-2">
                    {flashcardsTranslator.t("ui.desiredRetention")}
                  </span>
                  <span className="text-ink-2 tabular-nums">
                    <b className="text-accent-text mr-1.5 font-semibold">
                      {Math.round(effective.desiredRetention * 100)}%
                    </b>
                    {preview.workloadText}
                  </span>
                </div>
                <input
                  type="range"
                  min={0.75}
                  max={0.97}
                  step={0.01}
                  value={effective.desiredRetention}
                  onChange={e =>
                    setDraft(d => ({
                      ...d,
                      desiredRetention: Number(e.target.value),
                    }))
                  }
                  className="h-1.5 w-full cursor-pointer accent-[var(--tau-accent)]"
                />
                <div className="bg-page text-ink-2 rounded-[10px] px-3 py-2 text-[12px] tabular-nums">
                  {flashcardsTranslator.t("schedule.preview", {
                    newGood: preview.newGood,
                    revGood: preview.revGood,
                  })}
                </div>
              </div>
              <div className="grid grid-cols-2 items-start gap-3">
                <div className="flex flex-col gap-1 pt-1">
                  <Switch
                    size="sm"
                    checked={effective.enableFuzz}
                    onCheckedChange={val => setDraft(d => ({ ...d, enableFuzz: val }))}
                    label={flashcardsTranslator.t("ui.enableFuzz")}
                  />
                  <span className="text-ink-3 text-[11px]">
                    {flashcardsTranslator.t("ui.enableFuzzHint")}
                  </span>
                </div>
                <label className="flex flex-col gap-1.5">
                  <span className="text-ink-2 text-[12px]">
                    {flashcardsTranslator.t("ui.maxIntervalDays")}
                  </span>
                  <Input
                    type="number"
                    min={30}
                    max={36500}
                    value={String(effective.maxIntervalDays)}
                    onChange={e =>
                      setDraft(d => ({
                        ...d,
                        maxIntervalDays:
                          Number(e.target.value) || DEFAULT_FLASHCARD_SCHEDULE.maxIntervalDays,
                      }))
                    }
                  />
                </label>
              </div>
            </section>

            {/* 4. 易忘卡（Leech）诊断 */}
            <section className="flex flex-col gap-3">
              <h4 className="text-ink-1 text-[13px] font-semibold">
                {flashcardsTranslator.t("ui.leechSection")}
              </h4>
              <div className="grid grid-cols-2 items-start gap-3">
                <label className="flex flex-col gap-1.5">
                  <span className="text-ink-2 text-[12px]">
                    {flashcardsTranslator.t("ui.leechThreshold")}
                  </span>
                  <Input
                    type="number"
                    min={0}
                    max={99}
                    value={String(effective.leechThreshold)}
                    onChange={e =>
                      setDraft(d => ({
                        ...d,
                        leechThreshold: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                  />
                  <span className="text-ink-3 text-[11px]">
                    {flashcardsTranslator.t("ui.leechThresholdHint")}
                  </span>
                </label>
                <div className="flex flex-col gap-1.5">
                  <span className="text-ink-2 text-[12px]">
                    {flashcardsTranslator.t("ui.leechAction")}
                  </span>
                  <Segmented
                    size="sm"
                    label={flashcardsTranslator.t("ui.leechAction")}
                    value={effective.leechAction}
                    onValueChange={(v: FlashcardLeechAction) =>
                      setDraft(d => ({ ...d, leechAction: v }))
                    }
                  >
                    <Segmented.Item
                      value="tag"
                      label={flashcardsTranslator.t("ui.leechActionTag")}
                    />
                    <Segmented.Item
                      value="suspend"
                      label={flashcardsTranslator.t("ui.leechActionSuspend")}
                    />
                  </Segmented>
                </div>
              </div>
            </section>

            {/* 5. 同源卡与语音朗读 */}
            <section className="flex flex-col gap-3">
              <h4 className="text-ink-1 text-[13px] font-semibold">
                {flashcardsTranslator.t("schedule.siblingsAndTtsSection")}
              </h4>
              <div className="flex flex-col gap-1">
                <Switch
                  size="sm"
                  checked={effective.burySiblings}
                  onCheckedChange={val => setDraft(d => ({ ...d, burySiblings: val }))}
                  label={flashcardsTranslator.t("schedule.burySiblings")}
                />
                <span className="text-ink-3 text-[11px]">
                  {flashcardsTranslator.t("schedule.burySiblingsHint")}
                </span>
              </div>
              <div className="grid grid-cols-2 items-center gap-3">
                <Switch
                  size="sm"
                  checked={effective.ttsAutoPlayFront}
                  onCheckedChange={val => setDraft(d => ({ ...d, ttsAutoPlayFront: val }))}
                  label={flashcardsTranslator.t("tts.autoPlayFront")}
                />
                <Switch
                  size="sm"
                  checked={effective.ttsAutoPlayBack}
                  onCheckedChange={val => setDraft(d => ({ ...d, ttsAutoPlayBack: val }))}
                  label={flashcardsTranslator.t("tts.autoPlayBack")}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <span className="text-ink-2 text-[12px]">{flashcardsTranslator.t("tts.rate")}</span>
                <Segmented
                  size="sm"
                  label={flashcardsTranslator.t("tts.rate")}
                  value={String(effective.ttsRate)}
                  onValueChange={(v: string) => setDraft(d => ({ ...d, ttsRate: Number(v) || 1 }))}
                  className="self-start"
                >
                  {TTS_RATE_OPTIONS.map(rate => (
                    <Segmented.Item key={rate} value={String(rate)} label={`${rate}x`} />
                  ))}
                </Segmented>
              </div>
            </section>
          </div>
        </div>
      </DialogBody>
    </Dialog>
  );
}
