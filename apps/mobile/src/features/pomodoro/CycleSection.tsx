import { pomoText, pomoValue, usePomodoroI18n } from "./i18n";
// 预设编辑页的「循环」卡：轮数步进；≥ 2 轮时展开每轮休息、最后长休息、阶段结束后的接续方式，
// 以及按真实时长画出的节奏条（专注 accent、休息 ok）。

import { Fragment, type ReactNode } from "react";
import { Minus, Plus } from "lucide-react";
import type { PomodoroCycleSettings } from "../../types";
import { formatFocusDuration } from "./timer";

const MAX_ROUNDS = 12;
const MAX_BREAK = 120;
const BREAK_QUICK = [3, 5, 10, 15];

export function CycleSection({
  value,
  focusMin,
  onChange,
}: {
  value: PomodoroCycleSettings;
  focusMin: number;
  onChange: (patch: Partial<PomodoroCycleSettings>) => void;
}) {
  usePomodoroI18n();

  const cycled = value.rounds > 1;
  const totalMin =
    value.rounds * focusMin + (value.rounds - 1) * value.breakMin + value.longBreakMin;
  const clamp = (next: number, min: number) => Math.min(MAX_BREAK, Math.max(min, next));

  return (
    <section className="rounded-card bg-surface shadow-card mt-3 p-4">
      <Label hint={cycled ? undefined : pomoText("cycle.roundsHint")}>
        {pomoText("cycle.rounds")}
      </Label>
      <Stepper
        value={value.rounds}
        unit={pomoText("cycle.unitRounds")}
        minusLabel={pomoText("cycle.subtractRound")}
        plusLabel={pomoText("cycle.addRound")}
        canMinus={value.rounds > 1}
        canPlus={value.rounds < MAX_ROUNDS}
        onStep={delta =>
          onChange({ rounds: Math.min(MAX_ROUNDS, Math.max(1, value.rounds + delta)) })
        }
      />

      {cycled ? (
        <>
          <div className="mt-4">
            <Label>{pomoText("cycle.breakMin")}</Label>
            <Stepper
              value={value.breakMin}
              unit={pomoText("unit.minutes")}
              minusLabel={pomoText("cycle.subtractMinute")}
              plusLabel={pomoText("cycle.addMinute")}
              canMinus={value.breakMin > 1}
              canPlus={value.breakMin < MAX_BREAK}
              onStep={delta => onChange({ breakMin: clamp(value.breakMin + delta, 1) })}
            />
            <div className="mt-2.5 flex gap-2">
              {BREAK_QUICK.map(minutes => (
                <Chip
                  key={minutes}
                  on={value.breakMin === minutes}
                  onClick={() => onChange({ breakMin: minutes })}
                >
                  {minutes}
                </Chip>
              ))}
            </div>
          </div>

          <div className="mt-4">
            <Label hint={pomoText("cycle.longBreakHint")}>{pomoText("cycle.longBreakMin")}</Label>
            <Stepper
              value={value.longBreakMin}
              unit={pomoText("unit.minutes")}
              minusLabel={pomoText("ui.subtract5Minutes")}
              plusLabel={pomoText("ui.add5Minutes")}
              canMinus={value.longBreakMin > 0}
              canPlus={value.longBreakMin < MAX_BREAK}
              onStep={delta => onChange({ longBreakMin: clamp(value.longBreakMin + delta * 5, 0) })}
            />
          </div>

          <div className="mt-4">
            <Label>{pomoText("cycle.afterPhase")}</Label>
            <div className="flex gap-2">
              <Chip on={value.autoAdvance} onClick={() => onChange({ autoAdvance: true })}>
                {pomoText("cycle.autoAdvance")}
              </Chip>
              <Chip on={!value.autoAdvance} onClick={() => onChange({ autoAdvance: false })}>
                {pomoText("cycle.waitForMe")}
              </Chip>
            </div>
          </div>

          <div className="mt-4">
            <div className="flex h-2 gap-0.5" aria-hidden>
              {Array.from({ length: value.rounds }, (_, i) => (
                <Fragment key={i}>
                  <i className="bg-accent min-w-[3px] rounded-[3px]" style={{ flex: focusMin }} />
                  {i < value.rounds - 1 || value.longBreakMin > 0 ? (
                    <i
                      className="min-w-[3px] rounded-[3px]"
                      style={{
                        flex: i < value.rounds - 1 ? value.breakMin : value.longBreakMin,
                        background: "color-mix(in srgb, var(--tau-ok) 55%, transparent)",
                      }}
                    />
                  ) : null}
                </Fragment>
              ))}
            </div>
            <p className="text-ink-3 mt-2 text-[11px] font-semibold tabular-nums">
              {pomoText("cycle.summary", {
                rounds: pomoValue(value.rounds),
                minutes: pomoValue(focusMin),
                total: pomoValue(formatFocusDuration(totalMin * 60_000)),
              })}
            </p>
          </div>
        </>
      ) : null}
    </section>
  );
}

function Label({ hint, children }: { hint?: string; children: ReactNode }) {
  return (
    <p className="text-ink-3 mb-2.5 text-[11.5px] font-extrabold">
      {children}
      {hint ? <span className="ml-1.5 font-semibold">{hint}</span> : null}
    </p>
  );
}

function Stepper({
  value,
  unit,
  minusLabel,
  plusLabel,
  canMinus,
  canPlus,
  onStep,
}: {
  value: number;
  unit: string;
  minusLabel: string;
  plusLabel: string;
  canMinus: boolean;
  canPlus: boolean;
  onStep: (delta: 1 | -1) => void;
}) {
  const button =
    "bg-page text-ink-1 grid h-11 w-11 place-items-center rounded-[15px] disabled:opacity-40";
  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        aria-label={minusLabel}
        disabled={!canMinus}
        onClick={() => onStep(-1)}
        className={button}
      >
        <Minus size={18} strokeWidth={3} />
      </button>
      <span className="text-ink-1 flex-1 text-center text-[21px] font-extrabold tabular-nums">
        {value}
        <em className="text-ink-3 ml-1 text-[12px] font-bold not-italic">{unit}</em>
      </span>
      <button
        type="button"
        aria-label={plusLabel}
        disabled={!canPlus}
        onClick={() => onStep(1)}
        className={button}
      >
        <Plus size={18} strokeWidth={3} />
      </button>
    </div>
  );
}

function Chip({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`flex-1 rounded-full border-[1.5px] py-2 text-[12px] font-extrabold tabular-nums ${
        on ? "" : "border-line-1 text-ink-2"
      }`}
      style={
        on
          ? {
              borderColor: "var(--tau-accent)",
              color: "var(--tau-accent)",
              background: "var(--tau-accent-soft)",
            }
          : undefined
      }
    >
      {children}
    </button>
  );
}
