import React from "react";
import type { CellFilterDefinition, CellPlugin, CellValue, ColumnDef } from "../../types";
import { isFormulaCell, type Scalar, type ValueType } from "../../core/formula";
import TextEditor from "../TextPlugin/components/Editor";
import NumberEditor from "../NumberPlugin/components/Editor";
import DatePlugin from "../DatePlugin";

/**
 * 派生标量字段（公式、引用）共用的筛选、排序与筛选值输入：
 * 派生值形如 { value, error? }，按结果值类型工作。
 */
export const derivedScalarOf = (value: CellValue): Scalar =>
  isFormulaCell(value) ? value.value : null;
const isEmpty = (value: Scalar) => value === null || value === "";

type ScalarEditor = NonNullable<CellPlugin<unknown>["Editor"]>;

/** 只在筛选面板里输入比较值；派生单元格本身不可编辑 */
export const createScalarFilterEditor =
  (valueTypeOf: (column: ColumnDef) => ValueType | undefined): ScalarEditor =>
  props => {
    const output = valueTypeOf(props.column);
    if (output === "number") return <NumberEditor {...props} />;
    if (output === "date" && DatePlugin.Editor) return <DatePlugin.Editor {...props} />;
    return <TextEditor {...props} />;
  };

const rule = (
  operator: string,
  test: (cell: Scalar, filterValue: CellValue) => boolean,
  requiresValue = true
): CellFilterDefinition<unknown> => ({
  operator,
  label: operator,
  requiresValue,
  filter: (filterValue, row, column) => test(derivedScalarOf(row[column.id]), filterValue),
});

const emptyRules = [rule("为空", isEmpty, false), rule("不为空", cell => !isEmpty(cell), false)];
const numberIs =
  (test: (a: number, b: number) => boolean) => (cell: Scalar, filterValue: CellValue) =>
    typeof cell === "number" && typeof filterValue === "number" && test(cell, filterValue);
const dateIs =
  (test: (a: number, b: number) => boolean) => (cell: Scalar, filterValue: CellValue) => {
    const start = (filterValue as { start?: unknown } | null)?.start;
    return typeof cell === "number" && typeof start === "number" && test(cell, start);
  };
const textOf = (value: CellValue) => (typeof value === "string" ? value.trim() : "");

export const SCALAR_FILTERS: Record<ValueType, CellFilterDefinition<unknown>[]> = {
  number: [
    rule(
      "等于",
      numberIs((a, b) => a === b)
    ),
    rule(
      "不等于",
      numberIs((a, b) => a !== b)
    ),
    rule(
      "大于",
      numberIs((a, b) => a > b)
    ),
    rule(
      "小于",
      numberIs((a, b) => a < b)
    ),
    rule(
      "大于等于",
      numberIs((a, b) => a >= b)
    ),
    rule(
      "小于等于",
      numberIs((a, b) => a <= b)
    ),
    ...emptyRules,
  ],
  text: [
    rule("包含", (cell, value) => typeof cell === "string" && cell.includes(textOf(value))),
    rule("不包含", (cell, value) => typeof cell !== "string" || !cell.includes(textOf(value))),
    rule("等于", (cell, value) => cell === textOf(value)),
    ...emptyRules,
  ],
  boolean: [rule("是", cell => cell === true, false), rule("否", cell => cell !== true, false)],
  date: [
    rule(
      "不早于",
      dateIs((a, b) => a >= b)
    ),
    rule(
      "不晚于",
      dateIs((a, b) => a <= b)
    ),
    ...emptyRules,
  ],
};

/** 空值排在最后，与方向无关 */
export function compareScalars(a: Scalar, b: Scalar, direction: "asc" | "desc"): number {
  if (isEmpty(a) || isEmpty(b)) return isEmpty(a) === isEmpty(b) ? 0 : isEmpty(a) ? 1 : -1;
  const sign = direction === "asc" ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return (a - b) * sign;
  if (typeof a === "boolean" && typeof b === "boolean") return (Number(a) - Number(b)) * sign;
  return String(a).localeCompare(String(b), "zh-CN") * sign;
}
