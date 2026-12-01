import { parseNumberText } from "../../core/textValues";
import { defineFieldModel } from "../../model/field-model";
import type { CellValue, ColumnDef } from "../../types";
import { formatNumber, type NumberFormatConfig } from "./utils/numberUtils";

export type NumberColumnConfig = NumberFormatConfig;

/** 数字列的展示文本：按列的格式（数字 / 货币 / 百分比）显示，未配置小数位时整数不带小数、其他保留两位 */
export function numberText(value: CellValue, column: ColumnDef): string {
  if (typeof value !== "number") return "";
  return formatNumber(value, (column.config ?? {}) as NumberColumnConfig);
}

export const numberFieldModel = defineFieldModel<NumberColumnConfig>({
  type: "number",
  valueType: "number",
  toText: numberText,
  fromText: text => parseNumberText(text),
});
