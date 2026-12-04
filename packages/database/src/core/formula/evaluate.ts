import { formulaFailure } from "./diagnostic";
import { evaluateFormulaCall } from "./functions";
import type { Expr, FormulaContext, FormulaResult, Scalar } from "./types";

const ok = (value: Scalar): FormulaResult => ({ ok: true, value });
const finite = (value: number): Scalar => (Number.isFinite(value) ? value : null);

/**
 * 对单行求值。调用前须经 validateExpr；这里仍对运行期数据保持防御：
 * 空值参与四则得空、比较时空值只与空值相等、拼接时空值为空串、除 0 报错。
 */
export function evaluateExpr(
  expr: Expr,
  row: Record<string, unknown>,
  ctx: FormulaContext
): FormulaResult {
  const evaluateNode = (node: Expr): FormulaResult => {
    switch (node.kind) {
      case "literal":
        return ok(node.value);
      case "column": {
        const ref = ctx.resolveColumn(node.columnId);
        if (ref === undefined) return formulaFailure("missing-column", "formula.error.deleted");
        if (ref === null) return formulaFailure("type", "formula.error.unusable");
        return ok(ref.read(row));
      }
      case "aggregate": {
        if (!ctx.aggregate) return formulaFailure("bad-ref", "formula.error.aggregateScope");
        return ctx.aggregate(node.columnId, node.op);
      }
      case "binary": {
        const left = visit(node.left);
        if (!left.ok) return left;
        const right = visit(node.right);
        if (!right.ok) return right;
        const a = left.value;
        const b = right.value;
        if (typeof a !== "number" || typeof b !== "number") return ok(null);
        switch (node.op) {
          case "+":
            return ok(finite(a + b));
          case "-":
            return ok(finite(a - b));
          case "*":
            return ok(finite(a * b));
          case "/":
            if (b === 0) return formulaFailure("div0", "formula.error.div0");
            return ok(finite(a / b));
        }
        return ok(null);
      }
      case "compare": {
        const left = visit(node.left);
        if (!left.ok) return left;
        const right = visit(node.right);
        if (!right.ok) return right;
        const a = left.value;
        const b = right.value;
        if (node.op === "==") return ok(a === b);
        if (node.op === "!=") return ok(a !== b);
        if (a === null || b === null) return ok(false);
        if (node.op === "contains") return ok(String(a).includes(String(b)));
        switch (node.op) {
          case ">":
            return ok(a > b);
          case ">=":
            return ok(a >= b);
          case "<":
            return ok(a < b);
          case "<=":
            return ok(a <= b);
        }
        return ok(false);
      }
      case "logic": {
        for (const operand of node.operands) {
          const result = visit(operand);
          if (!result.ok) return result;
          const truthy = result.value === true;
          if (node.op === "and" && !truthy) return ok(false);
          if (node.op === "or" && truthy) return ok(true);
        }
        return ok(node.op === "and");
      }
      case "not": {
        const result = visit(node.operand);
        if (!result.ok) return result;
        return ok(result.value !== true);
      }
      case "empty": {
        const result = visit(node.operand);
        if (!result.ok) return result;
        return ok(result.value === null || result.value === "");
      }
      case "if": {
        const test = visit(node.test);
        if (!test.ok) return test;
        return visit(test.value === true ? node.then : node.else);
      }
      case "concat": {
        let text = "";
        for (const part of node.parts) {
          const result = visit(part);
          if (!result.ok) return result;
          if (result.value !== null) {
            const part = String(result.value);
            ctx.budget?.checkString(text.length + part.length);
            text += part;
          }
        }
        return ok(text);
      }
      case "call": {
        if (node.fn === "coalesce") {
          for (const arg of node.args) {
            const result = visit(arg);
            if (!result.ok || (result.value !== null && result.value !== "")) return result;
          }
          return ok(null);
        }
        const evaluatedArgs: Scalar[] = [];
        for (const arg of node.args) {
          const result = visit(arg);
          if (!result.ok) return result;
          evaluatedArgs.push(result.value);
        }
        return evaluateFormulaCall(node.fn, evaluatedArgs, undefined, ctx.budget);
      }
    }
  };
  function visit(node: Expr): FormulaResult {
    ctx.budget?.consume();
    const result = evaluateNode(node);
    if (result.ok && typeof result.value === "string") {
      ctx.budget?.checkString(result.value.length);
      ctx.budget?.consumeText(result.value);
    }
    return result;
  }
  return visit(expr);
}
