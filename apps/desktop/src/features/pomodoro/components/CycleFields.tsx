import { pomoText, pomoValue, usePomodoroI18n, pomoFormat } from "../i18n";
/**
 * 预设编辑里的「循环」段：轮数步进；≥ 2 轮时展开每轮休息、最后长休息、接续方式，
 * 以及按真实时长画出的节奏条（专注 accent、休息 ok）与总时长 / 预计结束。
 */

import { Fragment, type ReactNode } from "react";
import { Minus, Plus } from "lucide-react";
import { IconButton, NumberInput, cn } from "@tau/ui";
import type { PomodoroCycleSettings } from "@/types";
import { MINUTE_MS, formatHM } from "../model";

const MAX_ROUNDS = 12;
const MAX_BREAK = 120;
const BREAK_QUICK = [3, 5, 10, 15];

export function CycleFields({
  value,
  focusMin,
  onChange,
}: {
  value: PomodoroCycleSettings;
  focusMin: number;
  onChange(patch: Partial<PomodoroCycleSettings>): void;
}) {
  usePomodoroI18n();

  const cycled = value.rounds > 1;
  const totalMin =
    value.rounds * focusMin + (value.rounds - 1) * value.breakMin + value.longBreakMin;

  return (
    <>
      <div className="bg-line-2 -mx-4 h-px" />
      <Field
        label={pomoText("cycle.rounds")}
        hint={cycled ? undefined : pomoText("cycle.roundsHint")}
      >
        <Stepper
          value={value.rounds}
          min={1}
          max={MAX_ROUNDS}
          step={1}
          unit={pomoText("cycle.unitRounds")}
          label={pomoText("cycle.rounds")}
          minusLabel={pomoText("cycle.subtractRound")}
          plusLabel={pomoText("cycle.addRound")}
          onChange={rounds => onChange({ rounds })}
        />
      </Field>
      {cycled && (
        <>
          <Field label={pomoText("cycle.breakMin")}>
            <Stepper
              value={value.breakMin}
              min={1}
              max={MAX_BREAK}
              step={1}
              unit={pomoText("unit.minutes")}
              label={pomoText("cycle.breakMin")}
              minusLabel={pomoText("cycle.subtractMinute")}
              plusLabel={pomoText("cycle.addMinute")}
              onChange={breakMin => onChange({ breakMin })}
            />
            <div className="mt-2 flex flex-wrap gap-1">
              {BREAK_QUICK.map(minutes => (
                <QuickChip
                  key={minutes}
                  on={value.breakMin === minutes}
                  onClick={() => onChange({ breakMin: minutes })}
                >
                  {minutes}
                </QuickChip>
              ))}
            </div>
          </Field>
          <Field label={pomoText("cycle.longBreakMin")} hint={pomoText("cycle.longBreakHint")}>
            <Stepper
              value={value.longBreakMin}
              min={0}
              max={MAX_BREAK}
              step={5}
              unit={pomoText("unit.minutes")}
              label={pomoText("cycle.longBreakMin")}
              minusLabel={pomoText("ui.subtract5Minutes")}
              plusLabel={pomoText("ui.add5Minutes")}
              onChange={longBreakMin => onChange({ longBreakMin })}
            />
          </Field>
          <Field label={pomoText("cycle.afterPhase")}>
            <div className="flex gap-1">
              <PairButton on={value.autoAdvance} onClick={() => onChange({ autoAdvance: true })}>
                {pomoText("cycle.autoAdvance")}
              </PairButton>
              <PairButton on={!value.autoAdvance} onClick={() => onChange({ autoAdvance: false })}>
                {pomoText("cycle.waitForMe")}
              </PairButton>
            </div>
          </Field>
          <div>
            <div className="flex h-2 gap-0.5" aria-hidden>
              {Array.from({ length: value.rounds }, (_, i) => (
                <Fragment key={i}>
                  <i className="bg-accent min-w-[3px] rounded-[3px]" style={{ flex: focusMin }} />
                  {(i < value.rounds - 1 || value.longBreakMin > 0) && (
                    <i
                      className="bg-ok/55 min-w-[3px] rounded-[3px]"
                      style={{ flex: i < value.rounds - 1 ? value.breakMin : value.longBreakMin }}
                    />
                  )}
                </Fragment>
              ))}
            </div>
            <div className="text-tau-sm mt-1.5 flex justify-between gap-2 tabular-nums">
              <span className="text-ink-2">
                {pomoText("cycle.summary", {
                  rounds: pomoValue(value.rounds),
                  minutes: pomoValue(focusMin),
                  total: pomoValue(pomoFormat.durationDetail(totalMin * MINUTE_MS)),
                })}
              </span>
              <span className="text-ink-3 truncate">
                {pomoText("cycle.endsAround", {
                  time: pomoValue(formatHM(Date.now() + totalMin * MINUTE_MS)),
                })}
              </span>
            </div>
          </div>
        </>
      )}
    </>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <div className="text-ink-2 text-tau-sm mb-1.5 font-medium">
        {label}
        {hint && <span className="text-ink-3 ml-1.5 font-normal">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

function Stepper({
  value,
  min,
  max,
  step,
  unit,
  label,
  minusLabel,
  plusLabel,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  label: string;
  minusLabel: string;
  plusLabel: string;
  onChange(value: number): void;
}) {
  const set = (next: number) => onChange(Math.min(max, Math.max(min, next)));
  return (
    <div className="flex items-center gap-1.5">
      <IconButton
        aria-label={minusLabel}
        className="size-7"
        disabled={value <= min}
        onClick={() => set(value - step)}
      >
        <Minus className="size-[15px]" strokeWidth={1.75} />
      </IconButton>
      <NumberInput
        size="sm"
        className="w-16 text-center tabular-nums"
        value={value}
        onValueChange={next => set(next ?? min)}
        aria-label={label}
      />
      <span className="text-ink-2 text-tau-meta">{unit}</span>
      <IconButton
        aria-label={plusLabel}
        className="size-7"
        disabled={value >= max}
        onClick={() => set(value + step)}
      >
        <Plus className="size-[15px]" strokeWidth={1.75} />
      </IconButton>
    </div>
  );
}

function QuickChip({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "text-tau-sm h-6 rounded-[7px] px-2 tabular-nums transition-colors duration-150",
        on
          ? "bg-accent-soft text-accent-text font-medium"
          : "bg-hover text-ink-2 hover:bg-press hover:text-ink-1"
      )}
    >
      {children}
    </button>
  );
}

function PairButton({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "text-tau-meta h-7 rounded-[8px] px-2.5 transition-[background,color,border-color] duration-150",
        on
          ? "bg-accent-soft text-accent-text font-medium"
          : "border-line-1 text-ink-2 hover:border-ink-3 hover:text-ink-1 border"
      )}
    >
      {children}
    </button>
  );
}
