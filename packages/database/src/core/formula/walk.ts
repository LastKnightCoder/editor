import { MAX_DEPTH, type Expr } from "./types";

/** 存储表达式在校验前也会用于依赖排序和订阅时钟。 */
export function someFormulaNode(
  expr: Expr | null | undefined,
  matches: (node: Expr) => boolean,
  depth = 0
): boolean {
  if (depth > MAX_DEPTH || !expr || typeof expr !== "object") return false;
  if (matches(expr)) return true;
  const visit = (child: Expr) => someFormulaNode(child, matches, depth + 1);
  switch (expr.kind) {
    case "binary":
    case "compare":
      return visit(expr.left) || visit(expr.right);
    case "if":
      return visit(expr.test) || visit(expr.then) || visit(expr.else);
    case "not":
    case "empty":
      return visit(expr.operand);
    case "call":
      return Array.isArray(expr.args) && expr.args.some(visit);
    case "concat":
      return Array.isArray(expr.parts) && expr.parts.some(visit);
    case "logic":
      return Array.isArray(expr.operands) && expr.operands.some(visit);
    default:
      return false;
  }
}
