// 移动端复习计划设置（BottomSheet）：与桌面端共用 workspace_preferences 中的全局调度配置。
// 不使用原生 <select>，日切点与易忘卡规则采用触控 pill 控件。

import { useEffect, useRef, useState } from "react";
import {
  estimateWorkloadDeltaPercent,
  formatStepsInput,
  parseStepsInput,
  type FlashcardLeechAction,
  type FlashcardScheduleConfig,
} from "@tau/shared/flashcard-schedule";
import { BottomSheet } from "../../components/BottomSheet";
import { toast } from "../../components/toast";
import * as tauri from "../../services/tauri";
import { flashcardTranslator, useFlashcardI18n } from "./i18n";
import { invalidateFlashcardQueries } from "./queries";

const inputClass = "input-base w-full px-3.5 py-2.5 font-semibold placeholder:font-medium";
const CUTOFF_HOURS = [0, 2, 3, 4, 5, 6, 8, 10, 12] as const;
const TTS_RATES = [0.8, 1, 1.25, 1.5] as const;

type ScheduleSettingsSheetProps = {
  open: boolean;
  schedule: FlashcardScheduleConfig;
  onClose: () => void;
  onError: (error: unknown, fallback: string) => void;
};

export function ScheduleSettingsSheet({
  open,
  schedule,
  onClose,
  onError,
}: ScheduleSettingsSheetProps) {
  useFlashcardI18n();
  const [dailyNewLimit, setDailyNewLimit] = useState(schedule.dailyNewLimit);
  const [dailyReviewLimit, setDailyReviewLimit] = useState(schedule.dailyReviewLimit);
  const [desiredRetention, setDesiredRetention] = useState(schedule.desiredRetention);
  const [learningSteps, setLearningSteps] = useState(
    formatStepsInput(schedule.learningStepsMinutes)
  );
  const [relearningSteps, setRelearningSteps] = useState(
    formatStepsInput(schedule.relearnStepsMinutes)
  );
  const [dayCutoffHour, setDayCutoffHour] = useState(schedule.dayCutoffHour);
  const [enableFuzz, setEnableFuzz] = useState(schedule.enableFuzz);
  const [leechThreshold, setLeechThreshold] = useState(schedule.leechThreshold);
  const [leechAction, setLeechAction] = useState<FlashcardLeechAction>(schedule.leechAction);
  const [burySiblings, setBurySiblings] = useState(schedule.burySiblings);
  const [ttsAutoPlayFront, setTtsAutoPlayFront] = useState(schedule.ttsAutoPlayFront);
  const [ttsAutoPlayBack, setTtsAutoPlayBack] = useState(schedule.ttsAutoPlayBack);
  const [ttsRate, setTtsRate] = useState(schedule.ttsRate);
  const [saving, setSaving] = useState(false);

  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setDailyNewLimit(schedule.dailyNewLimit);
      setDailyReviewLimit(schedule.dailyReviewLimit);
      setDesiredRetention(schedule.desiredRetention);
      setLearningSteps(formatStepsInput(schedule.learningStepsMinutes));
      setRelearningSteps(formatStepsInput(schedule.relearnStepsMinutes));
      setDayCutoffHour(schedule.dayCutoffHour);
      setEnableFuzz(schedule.enableFuzz);
      setLeechThreshold(schedule.leechThreshold);
      setLeechAction(schedule.leechAction);
      setBurySiblings(schedule.burySiblings);
      setTtsAutoPlayFront(schedule.ttsAutoPlayFront);
      setTtsAutoPlayBack(schedule.ttsAutoPlayBack);
      setTtsRate(schedule.ttsRate);
    }
    wasOpenRef.current = open;
  }, [open, schedule]);

  const workloadDelta = estimateWorkloadDeltaPercent(desiredRetention);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await tauri.flashcardSaveSchedule({
        dailyNewLimit: Math.max(0, Math.min(999, Math.round(dailyNewLimit))),
        dailyReviewLimit: Math.max(1, Math.min(9999, Math.round(dailyReviewLimit))),
        desiredRetention,
        learningStepsMinutes: parseStepsInput(learningSteps),
        relearnStepsMinutes: parseStepsInput(relearningSteps),
        dayCutoffHour: Math.max(0, Math.min(12, Math.round(dayCutoffHour))),
        enableFuzz,
        leechThreshold: Math.max(0, Math.min(99, Math.round(leechThreshold))),
        leechAction,
        burySiblings,
        ttsAutoPlayFront,
        ttsAutoPlayBack,
        ttsRate,
      });
      invalidateFlashcardQueries();
      toast({ type: "success", text: flashcardTranslator.t("ui.scheduleSaved") });
      onClose();
    } catch (error) {
      onError(error, flashcardTranslator.t("ui.couldNotSaveSchedule"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      dismissible={!saving}
      title={flashcardTranslator.t("ui.scheduleSettings")}
      onClose={onClose}
    >
      <div className="flex max-h-[75vh] flex-col gap-4 overflow-y-auto px-5 pb-7">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
              {flashcardTranslator.t("ui.dailyNewLimit")}
            </div>
            <input
              type="number"
              min={0}
              max={999}
              value={dailyNewLimit}
              onChange={event => setDailyNewLimit(Number(event.target.value) || 0)}
              className={inputClass}
            />
          </div>
          <div>
            <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
              {flashcardTranslator.t("ui.dailyReviewLimit")}
            </div>
            <input
              type="number"
              min={1}
              max={9999}
              value={dailyReviewLimit}
              onChange={event => setDailyReviewLimit(Number(event.target.value) || 1)}
              className={inputClass}
            />
          </div>
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-ink-2 text-[12px] font-extrabold">
              {flashcardTranslator.t("ui.desiredRetention")}
            </span>
            <span className="text-accent text-[13px] font-extrabold tabular-nums">
              {Math.round(desiredRetention * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={75}
            max={97}
            step={1}
            value={Math.round(desiredRetention * 100)}
            onChange={event => setDesiredRetention(Number(event.target.value) / 100)}
            className="w-full accent-[var(--tau-accent)]"
          />
          <div className="text-ink-3 mt-1 text-[11px] font-semibold">
            {workloadDelta === 0
              ? flashcardTranslator.t("schedule.workloadBaseline")
              : workloadDelta > 0
                ? flashcardTranslator.t("schedule.workloadMore", { percent: workloadDelta })
                : flashcardTranslator.t("schedule.workloadLess", {
                    percent: Math.abs(workloadDelta),
                  })}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
              {flashcardTranslator.t("ui.learningSteps")}
            </div>
            <input
              value={learningSteps}
              placeholder="1, 10"
              onChange={event => setLearningSteps(event.target.value)}
              className={inputClass}
            />
          </div>
          <div>
            <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
              {flashcardTranslator.t("ui.relearningSteps")}
            </div>
            <input
              value={relearningSteps}
              placeholder="10"
              onChange={event => setRelearningSteps(event.target.value)}
              className={inputClass}
            />
          </div>
        </div>

        {/* 学习日切点：横向自定义 pill 组，替代原生 select */}
        <div>
          <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
            {flashcardTranslator.t("ui.dayCutoffHour")}
          </div>
          <div className="flex gap-1.5 overflow-x-auto pb-0.5" style={{ scrollbarWidth: "none" }}>
            {CUTOFF_HOURS.map(hour => {
              const active = dayCutoffHour === hour;
              return (
                <button
                  key={hour}
                  type="button"
                  onClick={() => setDayCutoffHour(hour)}
                  className={`flex-none rounded-[11px] px-3 py-1.5 text-[12.5px] font-extrabold tabular-nums transition-colors ${
                    active ? "bg-accent text-ink-inverse" : "bg-page text-ink-2 active:bg-hover"
                  }`}
                >
                  {`${String(hour).padStart(2, "0")}:00`}
                </button>
              );
            })}
          </div>
        </div>

        {/* 易忘卡阈值与处理动作 */}
        <div className="grid grid-cols-2 items-end gap-3">
          <div>
            <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
              {flashcardTranslator.t("ui.leechThreshold")}
            </div>
            <input
              type="number"
              min={0}
              max={99}
              value={leechThreshold}
              onChange={event => setLeechThreshold(Math.max(0, Number(event.target.value) || 0))}
              className={inputClass}
            />
          </div>
          <div>
            <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
              {flashcardTranslator.t("ui.leechAction")}
            </div>
            <div className="bg-page grid grid-cols-2 gap-1 rounded-[12px] p-1">
              {(["tag", "suspend"] as const).map(act => (
                <button
                  key={act}
                  type="button"
                  onClick={() => setLeechAction(act)}
                  className={`rounded-[9px] py-2 text-[11.5px] font-extrabold transition-colors ${
                    leechAction === act ? "bg-surface text-accent shadow-card" : "text-ink-2"
                  }`}
                >
                  {flashcardTranslator.t(
                    act === "tag" ? "ui.leechActionTag" : "ui.leechActionSuspend"
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>

        <label className="border-line-1 bg-surface flex items-center justify-between rounded-[14px] border px-3.5 py-3">
          <span className="text-ink-1 text-[13px] font-bold">
            {flashcardTranslator.t("ui.enableFuzz")}
          </span>
          <input
            type="checkbox"
            checked={enableFuzz}
            onChange={event => setEnableFuzz(event.target.checked)}
            className="h-4 w-4 accent-[var(--tau-accent)]"
          />
        </label>

        <label className="border-line-1 bg-surface flex items-center justify-between rounded-[14px] border px-3.5 py-3">
          <span className="text-ink-1 text-[13px] font-bold">
            {flashcardTranslator.t("schedule.burySiblings")}
          </span>
          <input
            type="checkbox"
            checked={burySiblings}
            onChange={event => setBurySiblings(event.target.checked)}
            className="h-4 w-4 accent-[var(--tau-accent)]"
          />
        </label>

        <div className="border-line-1 bg-surface flex flex-col gap-3 rounded-[14px] border p-3.5">
          <div className="text-ink-2 text-[12px] font-extrabold">
            {flashcardTranslator.t("tts.section")}
          </div>
          <label className="flex items-center justify-between">
            <span className="text-ink-1 text-[13px] font-bold">
              {flashcardTranslator.t("tts.autoPlayFront")}
            </span>
            <input
              type="checkbox"
              checked={ttsAutoPlayFront}
              onChange={event => setTtsAutoPlayFront(event.target.checked)}
              className="h-4 w-4 accent-[var(--tau-accent)]"
            />
          </label>
          <label className="flex items-center justify-between">
            <span className="text-ink-1 text-[13px] font-bold">
              {flashcardTranslator.t("tts.autoPlayBack")}
            </span>
            <input
              type="checkbox"
              checked={ttsAutoPlayBack}
              onChange={event => setTtsAutoPlayBack(event.target.checked)}
              className="h-4 w-4 accent-[var(--tau-accent)]"
            />
          </label>
          <div>
            <div className="text-ink-2 mb-1.5 text-[11.5px] font-extrabold">
              {flashcardTranslator.t("tts.rate")}
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {TTS_RATES.map(rate => {
                const active = Math.abs(ttsRate - rate) < 0.05;
                return (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => setTtsRate(rate)}
                    className={`rounded-[10px] border py-1.5 text-[12px] font-extrabold tabular-nums transition-colors ${
                      active
                        ? "border-accent bg-accent-soft text-accent"
                        : "border-line-1 bg-surface text-ink-2"
                    }`}
                  >
                    {rate}x
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={saving}
          onClick={() => void save()}
          className="shadow-lift text-ink-inverse rounded-[17px] py-[14px] text-[15px] font-extrabold disabled:opacity-60"
          style={{ background: "var(--tau-accent)" }}
        >
          {saving ? flashcardTranslator.t("ui.saving") : flashcardTranslator.t("ui.save")}
        </button>
      </div>
    </BottomSheet>
  );
}
