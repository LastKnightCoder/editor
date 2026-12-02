import React, { useRef } from "react";
import { Checkbox, Input, Select } from "@tau/ui";
import type {
  CellPlugin,
  ColumnCellValue,
  ColumnDef,
  FieldConfigPanelComponent,
  RowData,
} from "../../types";
import { useDatabaseI18n, type DatabaseMessageKey } from "../../i18n";
import type { NumberColumnConfig } from "./model";
import {
  CURRENCIES,
  DEFAULT_CURRENCY,
  currencyOf,
  formatNumber,
  inputToPercent,
  type NumberFormat,
} from "./utils/numberUtils";

/** 面板草稿：rescalePercent 只在弹窗里存在，保存时由 validateNumberConfig 去掉 */
export type NumberConfigDraft = NumberColumnConfig & { rescalePercent?: boolean };

const labelClass = "text-tau-meta font-medium text-ink-2";
const FORMATS: NumberFormat[] = ["number", "currency", "percent"];
const PRECISIONS = [0, 1, 2, 3, 4];
const PREVIEW_ROWS = 4;
const PREVIEW_SAMPLES = [1234.5, 0.25, -80];

const columnNumbers = (rows: RowData[], columnId: string | undefined) =>
  columnId
    ? rows.flatMap(row => {
        const value = row[columnId];
        return typeof value === "number" ? [{ rowId: row.id, value }] : [];
      })
    : [];

/** 数字列改成百分比时，已有值是否要按「80 → 0.8」换算：只对原本不是百分比、且有大于 1 的值的数字列提示 */
function rescaleCandidates(column: ColumnDef | null, rows: RowData[]) {
  if (column?.type !== "number") return null;
  if ((column.config as NumberColumnConfig | undefined)?.format === "percent") return null;
  const values = columnNumbers(rows, column.id);
  const overOne = values.filter(item => Math.abs(item.value) > 1);
  return overOne.length ? { values, overOne } : null;
}

const sampleText = (format: NumberFormat, currency: string | undefined) =>
  format === "currency"
    ? formatNumber(1234.5, { format, currency, precision: 2, thousandSeparator: true })
    : format === "percent"
      ? formatNumber(0.125, { format })
      : formatNumber(1234.5, { thousandSeparator: true });
/** 数字列的格式配置：数字 / 货币 / 百分比，小数位、千分位、币种与单位，下方用本列真实值预览 */
const NumberConfigPanel: FieldConfigPanelComponent<NumberConfigDraft> = ({
  config,
  onChange,
  column,
  rows,
}) => {
  const { t } = useDatabaseI18n();
  const draft = config ?? {};
  const format = draft.format ?? "number";
  // 小数位没被用户改过时跟着格式与币种走（货币 2 位、日元 0 位）
  const precisionTouched = useRef(false);
  const update = (patch: Partial<NumberConfigDraft>) => onChange({ ...draft, ...patch });

  const selectFormat = (next: NumberFormat) => {
    if (next === format) return;
    const patch: Partial<NumberConfigDraft> = { format: next };
    if (next === "currency") {
      patch.currency = draft.currency ?? DEFAULT_CURRENCY;
      patch.thousandSeparator = true;
    }
    if (!precisionTouched.current)
      patch.precision =
        next === "currency" ? currencyOf(patch.currency ?? draft.currency).precision : undefined;
    update(patch);
  };

  const rescale = format === "percent" ? rescaleCandidates(column, rows) : null;
  const rescaleOn = rescale !== null && draft.rescalePercent !== false;
  const own = columnNumbers(rows, column?.type === "number" ? column.id : undefined);
  const preview = own.length ? own.slice(0, PREVIEW_ROWS).map(item => item.value) : PREVIEW_SAMPLES;

  const precisionOptions = [
    { value: "auto", label: t("plugin.number.precision.auto") },
    ...PRECISIONS.map(digits => ({
      value: String(digits),
      label:
        digits === 0
          ? t("plugin.number.precision.integer")
          : t("plugin.number.precision.digits", { count: digits }),
    })),
  ];
  const precisionRow = (
    <OptionRow label={t("plugin.number.precision")}>
      <Select
        value={draft.precision === undefined ? "auto" : String(draft.precision)}
        onValueChange={value => {
          precisionTouched.current = true;
          update({ precision: value === "auto" ? undefined : Number(value) });
        }}
        options={precisionOptions}
        className="w-36"
      />
    </OptionRow>
  );
  const thousandRow = (
    <Checkbox
      checked={!!draft.thousandSeparator}
      onChange={() => update({ thousandSeparator: !draft.thousandSeparator })}
      label={
        <span className="text-tau-body text-ink-1">
          {t("plugin.number.thousandSeparator")}
          <span className="text-tau-sm text-ink-3 ml-2">
            {t("plugin.number.thousandSeparatorHint")}
          </span>
        </span>
      }
    />
  );
  const unitBefore = !!draft.prefix && !draft.suffix;
  const unit = (unitBefore ? draft.prefix : draft.suffix) ?? "";
  const setUnit = (text: string, before: boolean) =>
    update({
      prefix: before && text ? text : undefined,
      suffix: !before && text ? text : undefined,
    });

  return (
    <div className="border-line-1 flex flex-col gap-3 border-t pt-4">
      <div className="flex flex-col gap-1.5">
        <span className={labelClass}>{t("plugin.number.format")}</span>
        <div className="grid grid-cols-3 gap-2">
          {FORMATS.map(item => (
            <button
              key={item}
              type="button"
              aria-pressed={format === item}
              onClick={() => selectFormat(item)}
              className="border-line-1 rounded-tau-md hover:border-ink-3 aria-pressed:border-accent aria-pressed:ring-accent flex flex-col items-start gap-0.5 border px-3 py-2 text-left aria-pressed:ring-1"
            >
              <span
                className={`text-tau-sm ${format === item ? "text-accent-text font-medium" : "text-ink-2"}`}
              >
                {t(`plugin.number.format.${item}`)}
              </span>
              <span className="text-tau-body text-ink-1 tabular-nums">
                {sampleText(item, draft.currency)}
              </span>
            </button>
          ))}
        </div>
      </div>

      {format === "currency" && (
        <OptionRow label={t("plugin.number.currency")}>
          <Select
            value={draft.currency ?? DEFAULT_CURRENCY}
            onValueChange={code =>
              update({
                currency: code,
                ...(precisionTouched.current ? {} : { precision: currencyOf(code).precision }),
              })
            }
            options={CURRENCIES.map(item => ({
              value: item.code,
              label: `${t(`plugin.number.currency.${item.code}` as DatabaseMessageKey)} ${item.symbol}`,
            }))}
            className="w-36"
          />
        </OptionRow>
      )}
      {precisionRow}
      {format !== "percent" && thousandRow}
      {format === "number" && (
        <OptionRow label={t("plugin.number.unit")} hint={t("plugin.number.unitHint")}>
          <div className="flex items-center gap-2">
            <Input
              value={unit}
              onChange={event => setUnit(event.target.value, unitBefore)}
              placeholder={t("plugin.number.unitPlaceholder")}
              className="w-24"
            />
            <Select
              value={unitBefore ? "before" : "after"}
              onValueChange={value => setUnit(unit, value === "before")}
              options={[
                { value: "before", label: t("plugin.number.unitPosition.before") },
                { value: "after", label: t("plugin.number.unitPosition.after") },
              ]}
              className="w-28"
            />
          </div>
        </OptionRow>
      )}
      {rescale && (
        <div className="bg-warn-soft text-tau-sm text-ink-2 rounded-tau-sm flex flex-col gap-2 px-3 py-2">
          <span>
            {t("plugin.number.rescaleHint", {
              count: rescale.overOne.length,
              example: rescale.overOne[0].value,
              shown: formatNumber(rescale.overOne[0].value, { format: "percent", precision: 0 }),
            })}
          </span>
          <Checkbox
            checked={rescaleOn}
            onChange={() => update({ rescalePercent: !rescaleOn })}
            label={
              <span className="text-tau-sm text-ink-1">
                {t("plugin.number.rescale")}
                <span className="text-ink-3 ml-2">
                  {t("plugin.number.rescaleDetail", { count: rescale.values.length })}
                </span>
              </span>
            }
          />
        </div>
      )}

      <div className="border-line-1 rounded-tau-md border px-3 py-1.5">
        <div className="text-tau-micro text-ink-3 flex justify-between py-0.5">
          <span>
            {own.length
              ? t("plugin.number.previewRows", { count: preview.length })
              : t("plugin.number.previewSample")}
          </span>
          <span>{t("plugin.number.previewShown")}</span>
        </div>
        {preview.map((value, index) => {
          const stored = rescaleOn ? inputToPercent(value) : value;
          return (
            <div
              key={index}
              className="text-tau-body flex h-6 items-center justify-between tabular-nums"
            >
              <span className="text-ink-3">{value}</span>
              <span className={stored < 0 ? "text-danger" : "text-ink-1"}>
                {formatNumber(stored, toConfig(draft))}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

const OptionRow: React.FC<{ label: string; hint?: string; children: React.ReactNode }> = ({
  label,
  hint,
  children,
}) => (
  <div className="flex items-center gap-3">
    <span className="text-tau-body text-ink-1 flex-1">
      {label}
      {hint && <span className="text-tau-sm text-ink-3 block">{hint}</span>}
    </span>
    {children}
  </div>
);

function toConfig(draft: NumberConfigDraft): NumberColumnConfig {
  const config = { ...draft };
  delete config.rescalePercent;
  return config;
}

/** 保存：去掉草稿字段；改成百分比且勾选了换算时，把本列已有值一并除以 100 */
export const validateNumberConfig: NonNullable<CellPlugin<NumberConfigDraft>["validateConfig"]> = (
  draft,
  { column, rows }
) => {
  const config = toConfig(draft ?? {});
  const rescale = config.format === "percent" ? rescaleCandidates(column, rows) : null;
  const cellValues: ColumnCellValue[] | undefined =
    rescale && draft?.rescalePercent !== false
      ? rescale.values.map(item => ({ rowId: item.rowId, value: inputToPercent(item.value) }))
      : undefined;
  return { ok: true, config, cellValues };
};

NumberConfigPanel.dialogWidth = 440;

export default NumberConfigPanel;
