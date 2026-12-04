import { parseProgressText } from "../../core/textValues";
import { defineFieldModel } from "../../model/field-model";
import type { CellValue } from "../../types";
import type { ProgressValue } from "./types";

const ratioOf = (value: CellValue): number | null => {
  const progress = value as ProgressValue | null;
  return progress && progress.target > 0 ? progress.current / progress.target : null;
};

/** 进度比率（0~1）的百分比文本，单元格与汇总共用同一口径 */
export const formatProgressRatio = (ratio: number): string => `${Math.round(ratio * 100)}%`;

export const progressFieldModel = defineFieldModel<null>({
  type: "progress",
  afterLoad: (value: CellValue) => {
    if (typeof value === "string") {
      const num = parseFloat(value);
      return Number.isFinite(num) ? { current: num, target: 100 } : { current: 0, target: 100 };
    }
    if (typeof value === "number") {
      return { current: Number.isFinite(value) ? value : 0, target: 100 };
    }
    if (value && typeof value === "object" && "current" in value && "target" in value) {
      const current = Number(value.current);
      const target = Number(value.target);
      return {
        current: Number.isFinite(current) ? Math.max(0, current) : 0,
        target: Number.isFinite(target) ? Math.max(0.01, target || 100) : 100,
      };
    }
    return { current: 0, target: 100 };
  },
  valueType: "number",
  toText: value => {
    const ratio = ratioOf(value);
    return ratio === null ? "" : formatProgressRatio(ratio);
  },
  toScalar: ratioOf,
  fromText: text => parseProgressText(text),
});
