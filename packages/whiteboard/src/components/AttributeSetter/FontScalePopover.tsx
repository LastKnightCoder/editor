import { useContext, useMemo, type ComponentProps } from "react";
import { produce } from "immer";
import { NumberInput, Popover, Tooltip, cn, type TooltipPlacement } from "@tau/ui";
import { useAttributeI18n, type AttributeTranslate } from "../../attributes-i18n";
import { AttrBarContext, stopCanvasEvents } from "../../chrome";
import { useBoard } from "../../hooks";
import type { BoardElement } from "../../types";
import {
  FONT_SCALE_DEFAULT,
  FONT_SCALE_MAX_PERCENT,
  FONT_SCALE_MIN_PERCENT,
  FONT_SCALE_PRESETS,
  FONT_SCALE_STEP_PERCENT,
  buildFontScaleOps,
  fontScaleToPercent,
  getFontScaleTargets,
  percentToFontScale,
  resolveFontScale,
  type FontScalePresetKey,
} from "../../utils/fontScale";

const PRESET_LABEL_KEYS: Record<FontScalePresetKey, Parameters<AttributeTranslate>[0]> = {
  sm: "attributes.small",
  md: "attributes.standard",
  lg: "attributes.large",
  xl: "attributes.fontScale.xl",
};

function clampPercent(value: number): number {
  return Math.max(FONT_SCALE_MIN_PERCENT, Math.min(FONT_SCALE_MAX_PERCENT, Math.round(value)));
}

function commonPercent(elements: readonly BoardElement[]): number | null {
  if (elements.length === 0) return null;
  const first = fontScaleToPercent(resolveFontScale(elements[0]));
  return elements.every(el => fontScaleToPercent(resolveFontScale(el)) === first) ? first : null;
}

interface FontScaleTriggerProps extends ComponentProps<"button"> {
  label: string;
  percent: number | null;
  customized: boolean;
  tooltipPlacement: TooltipPlacement;
}

/** 透传 Popover 注入的 ref 与触发事件到 button，展开时隐藏悬停提示 */
function FontScaleTrigger({
  label,
  percent,
  customized,
  tooltipPlacement,
  ref,
  className,
  ...rest
}: FontScaleTriggerProps) {
  const expanded = rest["aria-expanded"] === true;
  return (
    <Tooltip content={label} placement={tooltipPlacement} arrow={false} disabled={expanded}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={customized}
        {...rest}
        ref={ref}
        className={cn(
          "text-ink-2 relative inline-flex h-[30px] flex-none cursor-pointer items-center gap-1 rounded-[8px] px-2 text-[12px] font-medium tabular-nums",
          "ease-tau-out transition-[background-color,color] duration-150",
          "hover:bg-hover hover:text-ink-1 aria-expanded:bg-press aria-expanded:text-ink-1",
          customized &&
            !expanded &&
            "bg-accent-soft text-accent-text hover:bg-accent-soft hover:text-accent-text",
          className
        )}
      >
        <span aria-hidden className="text-[11px] opacity-70">
          A
        </span>
        <span>{percent === null ? "—" : `${percent}%`}</span>
      </button>
    </Tooltip>
  );
}

interface FontScaleStripPopoverProps {
  label: string;
  /** null 表示多选混排态 */
  percent: number | null;
  /** 是否有任意目标非默认字号（用于触发器高亮） */
  customized: boolean;
  onSelectPercent: (percent: number) => void;
}

function FontScaleStripPopover({
  label,
  percent,
  customized,
  onSelectPercent,
}: FontScaleStripPopoverProps) {
  const { t } = useAttributeI18n();
  const { side, getAvoid } = useContext(AttrBarContext);
  const baseForStep = percent ?? fontScaleToPercent(FONT_SCALE_DEFAULT);

  return (
    <Popover
      placement={side}
      avoid={getAvoid}
      arrow={false}
      className="p-0"
      trigger={
        <FontScaleTrigger
          label={label}
          percent={percent}
          customized={customized}
          tooltipPlacement={side}
        />
      }
    >
      <div {...stopCanvasEvents} className="flex items-center gap-0.5 p-1">
        {FONT_SCALE_PRESETS.map(preset => {
          const active = percent === preset.percent;
          return (
            <button
              key={preset.key}
              type="button"
              aria-pressed={active}
              onClick={() => onSelectPercent(preset.percent)}
              className={cn(
                "text-ink-2 ease-tau-out h-[30px] cursor-pointer rounded-[8px] px-2.5 text-[12px] whitespace-nowrap transition-[background-color,color] duration-150",
                "hover:bg-hover hover:text-ink-1",
                active &&
                  "bg-accent-soft text-accent-text hover:bg-accent-soft hover:text-accent-text font-medium"
              )}
            >
              {t(PRESET_LABEL_KEYS[preset.key])}
            </button>
          );
        })}
        <span aria-hidden className="size-1.5 flex-none" />
        <span className="bg-hover inline-flex h-[24px] items-center rounded-[7px]">
          <button
            type="button"
            aria-label={t("attributes.decrease", { label: t("attributes.fontSize") })}
            disabled={percent !== null && percent <= FONT_SCALE_MIN_PERCENT}
            onClick={() => onSelectPercent(clampPercent(baseForStep - FONT_SCALE_STEP_PERCENT))}
            className="text-ink-2 hover:text-ink-1 flex h-full w-5 cursor-pointer items-center justify-center text-[13px] disabled:pointer-events-none disabled:opacity-35"
          >
            −
          </button>
          <NumberInput
            variant="bare"
            size="sm"
            value={percent}
            placeholder={percent === null ? "—" : undefined}
            aria-label={t("attributes.fontSize")}
            onValueChange={value => {
              if (value != null) onSelectPercent(clampPercent(value));
            }}
            wrapperClassName="w-[34px]"
            className="text-ink-1 text-center text-[12px] font-medium tabular-nums"
          />
          <span className="text-ink-3 pr-0.5 text-[11px]">%</span>
          <button
            type="button"
            aria-label={t("attributes.increase", { label: t("attributes.fontSize") })}
            disabled={percent !== null && percent >= FONT_SCALE_MAX_PERCENT}
            onClick={() => onSelectPercent(clampPercent(baseForStep + FONT_SCALE_STEP_PERCENT))}
            className="text-ink-2 hover:text-ink-1 flex h-full w-5 cursor-pointer items-center justify-center text-[13px] disabled:pointer-events-none disabled:opacity-35"
          >
            +
          </button>
        </span>
      </div>
    </Popover>
  );
}

export interface FontScalePopoverProps<T extends BoardElement & { fontScale?: number }> {
  element: T;
  onChange: (element: T) => void;
}

export function FontScalePopover<T extends BoardElement & { fontScale?: number }>({
  element,
  onChange,
}: FontScalePopoverProps<T>) {
  const { t } = useAttributeI18n();
  const scale = resolveFontScale(element);
  const percent = fontScaleToPercent(scale);

  return (
    <FontScaleStripPopover
      label={t("attributes.fontSize")}
      percent={percent}
      customized={scale !== FONT_SCALE_DEFAULT}
      onSelectPercent={nextPercent => {
        const nextScale = percentToFontScale(nextPercent);
        if (nextScale === element.fontScale) return;
        onChange(
          produce(element, draft => {
            if (nextScale === undefined) delete draft.fontScale;
            else draft.fontScale = nextScale;
          })
        );
      }}
    />
  );
}

/** 多选批量「字号」：只改未锁定文字类元素的 fontScale，单次 apply 进一条撤销 */
export function MultiFontScalePopover({ elements }: { elements: BoardElement[] }) {
  const { t } = useAttributeI18n();
  const board = useBoard();
  const targets = useMemo(() => getFontScaleTargets(elements), [elements]);

  if (targets.length === 0) return null;

  const percent = commonPercent(targets);
  const customized =
    percent === null || targets.some(el => resolveFontScale(el) !== FONT_SCALE_DEFAULT);

  return (
    <FontScaleStripPopover
      label={t("attributes.fontSize.multiple", { count: targets.length })}
      percent={percent}
      customized={customized}
      onSelectPercent={nextPercent => {
        const ops = buildFontScaleOps(board, targets, percentToFontScale(nextPercent));
        if (ops.length > 0) board.apply(ops);
      }}
    />
  );
}
