import { parseDateText } from "../../core/textValues";
import { defineFieldModel } from "../../model/field-model";
import type { CellValue, ColumnDef } from "../../types";
import { describeDate } from "./utils/dateUtils";
import type { DatePluginConfig, DateValue } from "./index";

/** 日期列的纯文本：绝对日期（含年份与星期），与当前时间无关；范围用「 → 」连接，开放范围以「起」结尾 */
export function dateText(value: CellValue, column: ColumnDef): string {
  const config = column.config as DatePluginConfig | undefined;
  return describeDate(value as DateValue | null, config ?? {}, Date.now())?.title ?? "";
}

export const dateFieldModel = defineFieldModel<DatePluginConfig>({
  type: "date",
  afterLoad: value => {
    if (value === null || value === undefined) {
      return { start: null, end: null };
    }

    // 早期版本把单个时间戳直接存进单元格，读取时视作同一天的范围。
    if (typeof value === "number") {
      return { start: value, end: value };
    }

    if (typeof value === "object" && value !== null && "start" in value && "end" in value) {
      const dateValue = value as DateValue;
      return {
        start: typeof dateValue.start === "number" ? dateValue.start : null,
        end: typeof dateValue.end === "number" ? dateValue.end : null,
      };
    }

    return { start: null, end: null };
  },
  valueType: "date",
  toText: dateText,
  toScalar: value => {
    const start = (value as DateValue | null)?.start;
    return typeof start === "number" && Number.isFinite(start) ? start : null;
  },
  fromText: (text, column) => {
    const parsed = parseDateText(text);
    if (!parsed) return undefined;
    // 不含时间的列只保留日期，带时间的文本落到当天零点
    const day = new Date(parsed.time);
    const start = column.config?.showTime
      ? parsed.time
      : new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
    return { start, end: null };
  },
});
