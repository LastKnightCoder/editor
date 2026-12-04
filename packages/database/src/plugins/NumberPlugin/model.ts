import { parseNumberText } from "../../core/textValues";
import { defineFieldModel } from "../../model/field-model";
import type { CellValue, ColumnDef } from "../../types";
import { formatNumber, parseNumber, type NumberFormatConfig } from "./utils/numberUtils";

export type NumberColumnConfig = NumberFormatConfig;

/** 数字列的展示文本：按列的格式（数字 / 货币 / 百分比）显示，未配置小数位时整数不带小数、其他保留两位 */
export function numberText(value: CellValue, column: ColumnDef): string {
  if (typeof value !== "number") return "";
  return formatNumber(value, (column.config ?? {}) as NumberColumnConfig);
}

export const numberFieldModel = defineFieldModel<NumberColumnConfig>({
  type: "number",
  afterLoad: value => (value == null ? null : parseNumber(value as string | number)),
  valueType: "number",
  toText: numberText,
  // 表格软件里的百分比会以「80%」复制出来，按百分比存的小数读回；不带 % 的数字原样存
  fromText: text => {
    const value = text.trim();
    if (!value.endsWith("%")) return parseNumberText(value);
    const percent = parseNumberText(value.slice(0, -1));
    return percent === undefined ? undefined : Number((percent / 100).toPrecision(15));
  },
});
