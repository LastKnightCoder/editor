import React, { memo, useEffect, useState } from "react";
import { CalendarDays, ChevronDown, History, SlidersHorizontal } from "lucide-react";
import { Menu, cn } from "@tau/ui";
import type { CellFilterValueEditorProps } from "../../../types";
import {
  QUICK_ROLLING_DATE_OPTIONS,
  RELATIVE_DATE_PRESETS,
  formatDateFilterPreview,
  isQuickRollingDateValue,
  isRelativeDateFilterValue,
  localDayKey,
  startOfLocalDay,
  type RelativeDateDirection,
  type RelativeDateFilterValue,
  type RelativeDatePreset,
  type RelativeDateUnit,
} from "../../../core/dateFilter";
import { useLocalDay } from "../../../hooks/useLocalDay";
import { useDatabaseI18n, type DatabaseT } from "../../../i18n";

function extractExactTimestamp(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (
    value &&
    typeof value === "object" &&
    "start" in value &&
    typeof (value as { start: unknown }).start === "number" &&
    Number.isFinite((value as { start: number }).start)
  ) {
    return (value as { start: number }).start;
  }
  return null;
}

function parseYmdToLocalTimestamp(ymd: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return startOfLocalDay(date);
}

function presetLabel(t: DatabaseT, preset: RelativeDatePreset): string {
  return t(`filter.date.preset.${preset}`);
}

function rollingLabel(
  t: DatabaseT,
  direction: RelativeDateDirection,
  amount: number,
  unit: RelativeDateUnit
): string {
  const dirKey = direction === "past" ? "filter.date.dir.past" : "filter.date.dir.next";
  const unitKey =
    unit === "day"
      ? "filter.date.unit.day"
      : unit === "week"
        ? "filter.date.unit.week"
        : "filter.date.unit.month";
  return t("filter.date.rollingSummary", {
    direction: t(dirKey),
    amount,
    unit: t(unitKey),
  });
}

/**
 * 日期筛选值控件：保持 28px 严格单行，通过轻下拉切换快捷相对日期、自定义滚动窗口与指定日期。
 */
const DateFilterValueEditor: React.FC<CellFilterValueEditorProps<unknown>> = memo(
  ({ operator, value, onChange }) => {
    const { t } = useDatabaseI18n();
    const isRel = isRelativeDateFilterValue(value);
    const exactTs = !isRel ? extractExactTimestamp(value) : null;
    const isExactMode = !isRel && value !== null && exactTs !== null;

    // 当用户显式点击「自定义范围…」时锁定分段编辑态，直到切回其他预设
    const [customUnlocked, setCustomUnlocked] = useState(
      () => isRel && !("preset" in value) && !isQuickRollingDateValue(value)
    );
    const isCustomMode =
      isRel && !("preset" in value) && (customUnlocked || !isQuickRollingDateValue(value));

    const localDay = useLocalDay();
    const now = new Date(localDay);
    const preview = formatDateFilterPreview(value, operator, now);
    const amount = isRel && !("preset" in value) ? value.amount : null;
    const [amountDraft, setAmountDraft] = useState(() => String(amount ?? ""));
    useEffect(() => setAmountDraft(String(amount ?? "")), [amount]);

    const exactYmd = exactTs !== null ? localDayKey(new Date(exactTs)) : localDayKey(now);

    const selectPreset = (preset: RelativeDatePreset) => {
      setCustomUnlocked(false);
      onChange({ kind: "relative", preset } satisfies RelativeDateFilterValue);
    };

    const selectQuickRolling = (
      direction: RelativeDateDirection,
      amount: number,
      unit: RelativeDateUnit
    ) => {
      setCustomUnlocked(false);
      onChange({ kind: "relative", direction, amount, unit } satisfies RelativeDateFilterValue);
    };

    const selectCustomRolling = () => {
      setCustomUnlocked(true);
      if (isRel && !("preset" in value)) {
        onChange({ ...value });
        return;
      }
      onChange({
        kind: "relative",
        direction: "past",
        amount: 14,
        unit: "day",
      } satisfies RelativeDateFilterValue);
    };

    const selectExactMode = () => {
      setCustomUnlocked(false);
      const ts = exactTs ?? startOfLocalDay(new Date());
      onChange({ start: ts, end: ts });
    };

    const renderMenuItems = () => (
      <>
        <Menu.Group>{t("filter.date.groupRelative")}</Menu.Group>
        {RELATIVE_DATE_PRESETS.map(preset => {
          const itemValue: RelativeDateFilterValue = { kind: "relative", preset };
          const active = isRel && "preset" in value && value.preset === preset;
          const rangeText = formatDateFilterPreview(itemValue, undefined, now);
          return (
            <Menu.Item
              key={preset}
              onSelect={() => selectPreset(preset)}
              className={cn(active && "bg-accent-soft text-accent-text font-medium")}
            >
              <span className="flex w-full items-center gap-2">
                <History
                  className={cn("size-[13px] shrink-0", active ? "text-accent-text" : "text-ink-3")}
                  strokeWidth={1.75}
                />
                <span className="truncate">{presetLabel(t, preset)}</span>
                <span
                  className={cn(
                    "ml-auto pl-3 font-mono text-[11px] tabular-nums",
                    active ? "text-accent-text/85" : "text-ink-3"
                  )}
                >
                  {rangeText}
                </span>
              </span>
            </Menu.Item>
          );
        })}
        <Menu.Separator />
        <Menu.Group>{t("filter.date.groupRolling")}</Menu.Group>
        {QUICK_ROLLING_DATE_OPTIONS.map(opt => {
          const itemValue: RelativeDateFilterValue = { kind: "relative", ...opt };
          const active =
            isRel &&
            !isCustomMode &&
            !("preset" in value) &&
            value.direction === opt.direction &&
            value.amount === opt.amount &&
            value.unit === opt.unit;
          const rangeText = formatDateFilterPreview(itemValue, undefined, now);
          return (
            <Menu.Item
              key={`${opt.direction}-${opt.amount}-${opt.unit}`}
              onSelect={() => selectQuickRolling(opt.direction, opt.amount, opt.unit)}
              className={cn(active && "bg-accent-soft text-accent-text font-medium")}
            >
              <span className="flex w-full items-center gap-2">
                <History
                  className={cn("size-[13px] shrink-0", active ? "text-accent-text" : "text-ink-3")}
                  strokeWidth={1.75}
                />
                <span className="truncate">
                  {rollingLabel(t, opt.direction, opt.amount, opt.unit)}
                </span>
                <span
                  className={cn(
                    "ml-auto pl-3 font-mono text-[11px] tabular-nums",
                    active ? "text-accent-text/85" : "text-ink-3"
                  )}
                >
                  {rangeText}
                </span>
              </span>
            </Menu.Item>
          );
        })}
        <Menu.Item
          onSelect={selectCustomRolling}
          className={cn(isCustomMode && "bg-accent-soft text-accent-text font-medium")}
        >
          <span className="flex w-full items-center gap-2">
            <SlidersHorizontal
              className={cn(
                "size-[13px] shrink-0",
                isCustomMode ? "text-accent-text" : "text-ink-3"
              )}
              strokeWidth={1.75}
            />
            <span>{t("filter.date.customRolling")}</span>
          </span>
        </Menu.Item>
        <Menu.Separator />
        <Menu.Item
          onSelect={selectExactMode}
          className={cn(isExactMode && "bg-accent-soft text-accent-text font-medium")}
        >
          <span className="flex w-full items-center gap-2">
            <CalendarDays
              className={cn(
                "size-[13px] shrink-0",
                isExactMode ? "text-accent-text" : "text-ink-3"
              )}
              strokeWidth={1.75}
            />
            <span>{t("filter.date.exactDate")}</span>
          </span>
        </Menu.Item>
      </>
    );

    // 形态 2：自定义滚动范围（一体分段单行框）
    if (isCustomMode && isRel && !("preset" in value)) {
      const updateRolling = (
        patch: Partial<{
          direction: RelativeDateDirection;
          amount: number;
          unit: RelativeDateUnit;
        }>
      ) => {
        onChange({
          kind: "relative",
          direction: patch.direction ?? value.direction,
          amount: Math.min(999, Math.max(1, Math.floor(patch.amount ?? value.amount))),
          unit: patch.unit ?? value.unit,
        } satisfies RelativeDateFilterValue);
      };

      const commitAmount = () => {
        const parsed = Number(amountDraft);
        const next =
          amountDraft.trim() && Number.isFinite(parsed)
            ? Math.min(999, Math.max(1, Math.floor(parsed)))
            : value.amount;
        setAmountDraft(String(next));
        updateRolling({ amount: next });
      };

      return (
        <div
          title={
            preview
              ? `${rollingLabel(t, value.direction, value.amount, value.unit)} · ${preview}`
              : undefined
          }
          className="bg-surface ring-line-1 hover:ring-ink-3 focus-within:ring-accent flex h-7 w-full items-center overflow-hidden rounded-[7px] ring-1 ring-inset focus-within:ring-[1.5px]"
        >
          <span className="text-accent-text grid h-full w-6 shrink-0 place-items-center">
            <History className="size-3" strokeWidth={1.75} />
          </span>
          <select
            aria-label={t("filter.date.directionAria")}
            value={value.direction}
            onChange={event =>
              updateRolling({ direction: event.target.value as RelativeDateDirection })
            }
            className="text-ink-1 h-full cursor-pointer bg-transparent pr-1 text-[12px] outline-none"
          >
            <option value="past">{t("filter.date.dir.past")}</option>
            <option value="next">{t("filter.date.dir.next")}</option>
          </select>
          <span className="bg-line-1 h-3.5 w-px shrink-0" aria-hidden="true" />
          <input
            aria-label={t("filter.date.amountAria")}
            type="number"
            min={1}
            max={999}
            value={amountDraft}
            onChange={event => setAmountDraft(event.target.value)}
            onBlur={commitAmount}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                commitAmount();
              }
            }}
            className="text-ink-1 h-full w-10 bg-transparent text-center font-mono text-[12px] tabular-nums outline-none"
          />
          <span className="bg-line-1 h-3.5 w-px shrink-0" aria-hidden="true" />
          <select
            aria-label={t("filter.date.unitAria")}
            value={value.unit}
            onChange={event => updateRolling({ unit: event.target.value as RelativeDateUnit })}
            className="text-ink-1 h-full cursor-pointer bg-transparent px-1 text-[12px] outline-none"
          >
            <option value="day">{t("filter.date.unit.day")}</option>
            <option value="week">{t("filter.date.unit.week")}</option>
            <option value="month">{t("filter.date.unit.month")}</option>
          </select>
          {preview && (
            <span className="text-ink-3 ml-auto truncate pr-1.5 font-mono text-[10.5px] tabular-nums">
              {preview}
            </span>
          )}
          <Menu
            align="end"
            className="max-h-[320px] min-w-[232px] overflow-y-auto"
            trigger={
              <button
                type="button"
                aria-label={t("filter.date.switchMode")}
                className="border-line-2 text-ink-3 hover:bg-hover hover:text-ink-1 grid h-full w-6 shrink-0 cursor-pointer place-items-center border-l transition-colors"
              >
                <ChevronDown className="size-3" strokeWidth={2} />
              </button>
            }
          >
            {renderMenuItems()}
          </Menu>
        </div>
      );
    }

    // 形态 3：指定日期（一体单行框：左侧日期输入 + 右侧切回相对日期）
    if (isExactMode) {
      return (
        <div className="bg-surface ring-line-1 hover:ring-ink-3 focus-within:ring-accent flex h-7 w-full items-center overflow-hidden rounded-[7px] ring-1 ring-inset focus-within:ring-[1.5px]">
          <input
            aria-label={t("filter.date.exactDate")}
            type="date"
            value={exactYmd}
            onChange={event => {
              const ts = parseYmdToLocalTimestamp(event.target.value);
              if (ts !== null) onChange({ start: ts, end: ts });
            }}
            className="text-ink-1 h-full min-w-0 flex-1 bg-transparent px-2 font-mono text-[12px] tabular-nums outline-none"
          />
          <Menu
            align="end"
            className="max-h-[320px] min-w-[232px] overflow-y-auto"
            trigger={
              <button
                type="button"
                aria-label={t("filter.date.switchMode")}
                className="border-line-2 text-ink-3 hover:bg-hover hover:text-ink-1 grid h-full w-6 shrink-0 cursor-pointer place-items-center border-l transition-colors"
              >
                <ChevronDown className="size-3" strokeWidth={2} />
              </button>
            }
          >
            {renderMenuItems()}
          </Menu>
        </div>
      );
    }

    // 形态 1：快捷相对预设 / 快捷滚动窗口（单行按钮 + 右侧淡墨起止日期）
    const summary = isRel
      ? "preset" in value
        ? presetLabel(t, value.preset)
        : rollingLabel(t, value.direction, value.amount, value.unit)
      : t("filter.date.placeholder");

    return (
      <Menu
        align="end"
        className="max-h-[320px] min-w-[232px] overflow-y-auto"
        trigger={
          <button
            type="button"
            className="bg-surface ring-line-1 hover:ring-ink-3 flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-left text-[12.5px] ring-1 transition-shadow ring-inset"
          >
            {isRel ? (
              <History className="text-accent-text size-[13px] shrink-0" strokeWidth={1.75} />
            ) : (
              <CalendarDays className="text-ink-3 size-[13px] shrink-0" strokeWidth={1.75} />
            )}
            <span className={cn("truncate", isRel ? "text-ink-1" : "text-ink-3")}>{summary}</span>
            {isRel && preview && (
              <span className="text-ink-3 ml-auto shrink-0 font-mono text-[11px] tabular-nums">
                {preview}
              </span>
            )}
            <ChevronDown
              className={cn("text-ink-3 size-3 shrink-0 opacity-60", !isRel && "ml-auto")}
              strokeWidth={2}
            />
          </button>
        }
      >
        {renderMenuItems()}
      </Menu>
    );
  }
);

DateFilterValueEditor.displayName = "DateFilterValueEditor";

export default DateFilterValueEditor;
