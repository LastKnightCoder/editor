import type { FormulaBudget } from "./budget";
import { formulaFailure as fail } from "./diagnostic";
import { someFormulaNode } from "./walk";
import { aggregatesFor } from "./aggregate";
import { validateFormulaCall } from "./functions";
import {
  MAX_DEPTH,
  type Expr,
  type FormulaContext,
  type FormulaResult,
  type FormulaScope,
  type ValueType,
} from "./types";

/** null 表示类型未定（字面量 null），可与任何类型配对 */
type InferredType = ValueType | null;

const BINARY_OPS = new Set(["+", "-", "*", "/"]);
const COMPARE_OPS = new Set([">", ">=", "<", "<=", "==", "!=", "contains"]);
const ORDER_OPS = new Set([">", ">=", "<", "<="]);
const pass = (value: InferredType) => ({ ok: true, value }) as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const compatible = (a: InferredType, b: InferredType) => a === null || b === null || a === b;
/** 日期常量以毫秒数存储，日期与数字常量可以比较 */
const dateWithStamp = (a: InferredType, b: InferredType) =>
  (a === "date" && b === "number") || (a === "number" && b === "date");

/**
 * 校验任意输入是否为合法表达式并推导结果类型。
 * 入参为 unknown：AI 产出与旧版本数据都必须经此才能求值。
 */
export function validateExpr(
  input: unknown,
  ctx: FormulaContext,
  scope: FormulaScope = "row"
): FormulaResult<InferredType> {
  const visit = (node: unknown, depth: number): FormulaResult<InferredType> => {
    ctx.budget?.consume();
    if (depth > MAX_DEPTH) return fail("depth", "formula.error.depth", { max: MAX_DEPTH });
    if (!isRecord(node)) return fail("bad-ref", "formula.check.incomplete");

    switch (node.kind) {
      case "literal": {
        const { value } = node;
        if (value === null) return pass(null);
        if (typeof value === "number")
          return Number.isFinite(value)
            ? pass("number")
            : fail("bad-ref", "formula.error.invalidNumber");
        if (typeof value === "string") return pass("text");
        if (typeof value === "boolean") return pass("boolean");
        return fail("bad-ref", "formula.check.incomplete");
      }
      case "column": {
        if (typeof node.columnId !== "string") return fail("bad-ref", "formula.check.incomplete");
        if (scope !== "row") return fail("bad-ref", "formula.error.footerRef");
        const ref = ctx.resolveColumn(node.columnId);
        if (ref === undefined) return fail("missing-column", "formula.error.deleted");
        if (ref === null) return fail("type", "formula.error.unusable");
        return pass(ref.valueType);
      }
      case "aggregate": {
        if (typeof node.columnId !== "string" || typeof node.op !== "string")
          return fail("bad-ref", "formula.check.incomplete");
        if (scope !== "footer") return fail("bad-ref", "formula.error.aggregateScope");
        const ref = ctx.resolveColumn(node.columnId);
        if (ref === undefined) return fail("missing-column", "formula.error.deleted");
        if (!(aggregatesFor(ref?.valueType ?? null) as string[]).includes(node.op))
          return fail("type", "formula.error.countOnly");
        return pass("number");
      }
      case "binary": {
        if (typeof node.op !== "string" || !BINARY_OPS.has(node.op))
          return fail("bad-ref", "formula.check.incomplete");
        const sides = visitPair(node.left, node.right, depth);
        if (!sides.ok) return sides;
        const [left, right] = sides.value;
        if (!compatible(left, "number") || !compatible(right, "number"))
          return fail("type", "formula.error.binaryType", { op: node.op });
        return pass("number");
      }
      case "compare": {
        if (typeof node.op !== "string" || !COMPARE_OPS.has(node.op))
          return fail("bad-ref", "formula.check.incomplete");
        const sides = visitPair(node.left, node.right, depth);
        if (!sides.ok) return sides;
        const [left, right] = sides.value;
        if (node.op === "contains") {
          if (!compatible(left, "text") || !compatible(right, "text"))
            return fail("type", "formula.error.containsText");
        } else if (
          left !== null &&
          right !== null &&
          left !== right &&
          !dateWithStamp(left, right)
        ) {
          return fail("type", "formula.error.compareType");
        } else if (ORDER_OPS.has(node.op) && (left === "boolean" || right === "boolean")) {
          return fail("type", "formula.error.booleanOrder");
        }
        return pass("boolean");
      }
      case "logic": {
        if ((node.op !== "and" && node.op !== "or") || !Array.isArray(node.operands))
          return fail("bad-ref", "formula.check.incomplete");
        if (node.operands.length < 2) return fail("bad-ref", "formula.error.logicCount");
        for (const operand of node.operands) {
          const result = visit(operand, depth + 1);
          if (!result.ok) return result;
          if (!compatible(result.value, "boolean")) return fail("type", "formula.error.condition");
        }
        return pass("boolean");
      }
      case "not":
      case "empty": {
        const result = visit(node.operand, depth + 1);
        if (!result.ok) return result;
        if (node.kind === "not" && !compatible(result.value, "boolean"))
          return fail("type", "formula.error.condition");
        return pass("boolean");
      }
      case "if": {
        const test = visit(node.test, depth + 1);
        if (!test.ok) return test;
        if (!compatible(test.value, "boolean")) return fail("type", "formula.error.condition");
        const branches = visitPair(node.then, node.else, depth);
        if (!branches.ok) return branches;
        const [then, otherwise] = branches.value;
        if (!compatible(then, otherwise)) return fail("type", "formula.error.ifType");
        return pass(then ?? otherwise);
      }
      case "concat": {
        if (!Array.isArray(node.parts) || node.parts.length === 0)
          return fail("bad-ref", "formula.check.incomplete");
        for (const part of node.parts) {
          const result = visit(part, depth + 1);
          if (!result.ok) return result;
        }
        return pass("text");
      }
      case "call": {
        if (typeof node.fn !== "string" || !Array.isArray(node.args))
          return fail("bad-ref", "formula.check.incomplete");
        const argTypes: InferredType[] = [];
        for (const arg of node.args) {
          const result = visit(arg, depth + 1);
          if (!result.ok) return result;
          argTypes.push(result.value);
        }
        return validateFormulaCall(node.fn, argTypes, node.args);
      }
      default:
        return fail("bad-ref", "formula.check.incomplete");
    }
  };

  const visitPair = (
    a: unknown,
    b: unknown,
    depth: number
  ): FormulaResult<[InferredType, InferredType]> => {
    const left = visit(a, depth + 1);
    if (!left.ok) return left;
    const right = visit(b, depth + 1);
    if (!right.ok) return right;
    return { ok: true, value: [left.value, right.value] };
  };

  return visit(input, 0);
}

/** 校验并要求结果类型确定（整棵树只有空值时无法决定结果怎么显示） */
export function validateFormula(
  input: unknown,
  ctx: FormulaContext,
  scope: FormulaScope = "row"
): FormulaResult<ValueType> {
  const result = validateExpr(input, ctx, scope);
  if (!result.ok) return result;
  if (result.value === null) return fail("type", "formula.error.alwaysNull");
  return { ok: true, value: result.value };
}

/** 表达式直接引用的列 */
export function referencedColumns(expr: Expr, budget?: FormulaBudget): string[] {
  const ids = new Set<string>();
  someFormulaNode(expr, node => {
    budget?.consume();
    if (node.kind === "column" || node.kind === "aggregate") ids.add(node.columnId);
    return false;
  });
  return [...ids];
}
