import { parseStarText } from "../../core/textValues";
import type { CellValue } from "../../types";
import { defineFieldModel } from "../../model/field-model";

export interface StarConfig {
  max?: number; // 默认 5
  step?: 0.5 | 1; // 默认 0.5
}

const clamp = (val: number, min: number, max: number) => Math.min(max, Math.max(min, val));

export const normalizeStar = (value: CellValue, config?: StarConfig) => {
  const max = Math.max(0, Number(config?.max ?? 5) || 5);
  const step = (config?.step ?? 0.5) === 1 ? 1 : 0.5;
  if (value === null || value === undefined || value === "") return 0;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return 0;
  const rounded = step === 0.5 ? Math.round(num * 2) / 2 : Math.round(num);
  return clamp(rounded, 0, max);
};

export const starFieldModel = defineFieldModel<StarConfig>({
  type: "star",
  afterLoad: normalizeStar,
  valueType: "number",
  // 0 星即未评分，不参与平均，也不产出文本
  toText: value => (typeof value === "number" && value > 0 ? String(value) : ""),
  toScalar: value => (typeof value === "number" && value > 0 ? value : null),
  fromText: (text, column) =>
    parseStarText(text, column.config?.max ?? 5, column.config?.step ?? 0.5),
});
