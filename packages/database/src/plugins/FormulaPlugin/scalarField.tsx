import type { CellFilterDefinition, CellPlugin, CellValue, ColumnDef } from "../../types";
import { isFormulaCell, type Scalar, type ValueType } from "../../core/formula";
import {
  DEFAULT_RELATIVE_DATE_VALUE,
  matchDateTimestamp,
  type DateCompareOp,
} from "../../core/dateFilter";
import TextEditor from "../TextPlugin/components/Editor";
import NumberEditor from "../NumberPlugin/components/Editor";
import DatePlugin from "../DatePlugin";
import DateFilterValueEditor from "../DatePlugin/components/DateFilterValueEditor";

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
const dateRule = (operator: string, op: DateCompareOp): CellFilterDefinition<unknown> => ({
  operator,
  label: operator,
  labelKey: `filter.date.operator.${op}`,
  requiresValue: true,
  getInitialValue: () => DEFAULT_RELATIVE_DATE_VALUE,
  ValueEditor: DateFilterValueEditor,
  filter: (filterValue, row, column) => {
    const cell = derivedScalarOf(row[column.id]);
    return typeof cell === "number" && matchDateTimestamp(cell, op, filterValue);
  },
});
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
    dateRule("是", "is"),
    dateRule("早于", "before"),
    dateRule("晚于", "after"),
    dateRule("不早于", "onOrAfter"),
    dateRule("不晚于", "onOrBefore"),
    ...emptyRules.map(definition => ({
      ...definition,
      labelKey:
        definition.operator === "为空"
          ? ("filter.date.operator.empty" as const)
          : ("filter.date.operator.notEmpty" as const),
    })),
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
