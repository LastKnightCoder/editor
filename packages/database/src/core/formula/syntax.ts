import { validateExpr } from "./validate";
import { databaseFallbackT, type DatabaseT } from "../../databaseMessages";
import type { AggregateOp } from "@tau/shared/database-types";
import type { ColumnDef } from "../../types";
import { AGGREGATE_LABELS } from "./aggregate";
import { canonicalFormulaFn, parseIsoDateToLocalMs } from "./functions";
import type { BinaryOp, CompareOp, Expr, FormulaContext, FormulaScope } from "./types";

export type FormulaTokenKind =
  | "column"
  | "string"
  | "number"
  | "ident"
  | "op"
  | "punct"
  | "space"
  | "unknown";

export interface FormulaToken {
  kind: FormulaTokenKind;
  text: string;
  start: number;
  end: number;
  /** string token 解码后的内容，或 column token 去掉方括号后的内容 */
  value?: string;
  /** 未转义 # 在解码后列引用中的位置。 */
  qualifierOffset?: number;
}

export interface FormulaParseError {
  message: string;
  start?: number;
  end?: number;
}

export type FormulaParseResult = { ok: true; expr: Expr } | { ok: false; error: FormulaParseError };

export interface FormulaCursorContext {
  /** 光标是否处于自动补全上下文（输入标识符或 `[` 开头） */
  completion: {
    mode: "any" | "column";
    query: string;
    replaceStart: number;
    replaceEnd: number;
  } | null;
  /** 光标当前所处的函数调用上下文（用于底沿参数提示高亮） */
  activeCall: {
    name: string;
    argIndex: number;
  } | null;
}

const STRING_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" };

const AGG_OPS = new Set<string>(Object.keys(AGGREGATE_LABELS));

/** 词法分析：保留全部空白与起止位置，同时供解析器与编辑器高亮层复用 */
export function tokenizeFormula(source: string): FormulaToken[] {
  const tokens: FormulaToken[] = [];
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];

    // 空白
    if (/\s/.test(ch)) {
      const start = i;
      while (i < len && /\s/.test(source[i])) i += 1;
      tokens.push({ kind: "space", text: source.slice(start, i), start, end: i });
      continue;
    }

    // 列引用：[列名]
    if (ch === "[") {
      const start = i;
      i += 1;
      let val = "";
      let qualifierOffset: number | undefined;
      let closed = false;
      while (i < len) {
        if (source[i] === "\\" && i + 1 < len) {
          val += source[i + 1];
          i += 2;
          continue;
        }
        if (source[i] === "]") {
          i += 1;
          closed = true;
          break;
        }
        if (source[i] === "#") qualifierOffset = val.length;
        val += source[i];
        i += 1;
      }
      tokens.push({
        kind: closed ? "column" : "unknown",
        text: source.slice(start, i),
        start,
        end: i,
        value: val,
        qualifierOffset,
      });
      continue;
    }

    // 字符串字面量："..." 或 '...'
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i += 1;
      let val = "";
      let closed = false;
      while (i < len) {
        if (source[i] === "\\" && i + 1 < len) {
          const next = source[i + 1];
          if (next === "u" && /^[\da-f]{4}$/i.test(source.slice(i + 2, i + 6))) {
            val += String.fromCharCode(parseInt(source.slice(i + 2, i + 6), 16));
            i += 6;
            continue;
          }
          val += STRING_ESCAPES[next] ?? next;
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i += 1;
          closed = true;
          break;
        }
        val += source[i];
        i += 1;
      }
      tokens.push({
        kind: closed ? "string" : "unknown",
        text: source.slice(start, i),
        start,
        end: i,
        value: val,
      });
      continue;
    }

    // 数字字面量
    if (/\d/.test(ch) || (ch === "." && i + 1 < len && /\d/.test(source[i + 1]))) {
      const start = i;
      const number = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
      number.lastIndex = i;
      number.exec(source);
      i = number.lastIndex;
      tokens.push({ kind: "number", text: source.slice(start, i), start, end: i });
      continue;
    }

    // 双字符运算符
    const two = source.slice(i, i + 2);
    if (
      two === ">=" ||
      two === "<=" ||
      two === "==" ||
      two === "!=" ||
      two === "&&" ||
      two === "||"
    ) {
      tokens.push({ kind: "op", text: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }

    // 单字符运算符（兼容全角数学符号 − × ÷）
    if ("+-*/><=!".includes(ch) || ch === "−" || ch === "×" || ch === "÷") {
      const normalized = ch === "−" ? "-" : ch === "×" ? "*" : ch === "÷" ? "/" : ch;
      tokens.push({ kind: "op", text: normalized, start: i, end: i + 1 });
      i += 1;
      continue;
    }

    // 括号与逗号（兼容中文逗号）
    if (ch === "(" || ch === ")" || ch === "," || ch === "，") {
      tokens.push({ kind: "punct", text: ch === "，" ? "," : ch, start: i, end: i + 1 });
      i += 1;
      continue;
    }

    // 标识符（函数名、true/false/null、and/or/not）
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < len && /[A-Za-z0-9_]/.test(source[i])) i += 1;
      tokens.push({ kind: "ident", text: source.slice(start, i), start, end: i });
      continue;
    }

    tokens.push({ kind: "unknown", text: ch, start: i, end: i + 1 });
    i += 1;
  }

  return tokens;
}

class ParseFailure extends Error {
  constructor(
    message: string,
    readonly start?: number,
    readonly end?: number
  ) {
    super(message);
  }
}

/** 格式化列引用标签：同表列重名时附加 #id 消歧 */
export function columnRefText(column: ColumnDef, allColumns: readonly ColumnDef[]): string {
  const duplicated = allColumns.filter(item => item.title === column.title).length > 1;
  const escape = (part: string) => part.replace(/([#\]\\])/g, "\\$1");
  return "[" + escape(column.title) + (duplicated ? "#" + escape(column.id) : "") + "]";
}

function resolveColumnRef(
  token: FormulaToken,
  columns: readonly ColumnDef[]
): ColumnDef | undefined {
  const value = token.value ?? "";
  const hash = token.qualifierOffset;
  if (hash !== undefined) {
    const match = columns.find(
      col => col.title === value.slice(0, hash) && col.id === value.slice(hash + 1)
    );
    if (match) return match;
  }
  return columns.find(col => col.title === value) ?? columns.find(col => col.id === value);
}

/** 解析用户输入的公式字符串为标准 FormulaExpr AST */
export function parseFormula(
  source: string,
  columns: readonly ColumnDef[],
  scope: FormulaScope = "row",
  ctx?: FormulaContext,
  t: DatabaseT = databaseFallbackT
): FormulaParseResult {
  const rawTokens = tokenizeFormula(source);
  const tokens = rawTokens.filter(tok => tok.kind !== "space");
  if (!tokens.length) {
    return { ok: false, error: { message: t("formula.check.selectFirst") } };
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  const matchOp = (...ops: string[]) => {
    const tok = peek();
    if (tok && tok.kind === "op" && ops.includes(tok.text)) {
      pos += 1;
      return tok;
    }
    return null;
  };

  const matchKeyword = (kw: string) => {
    const tok = peek();
    if (tok && tok.kind === "ident" && tok.text.toLowerCase() === kw) {
      pos += 1;
      return tok;
    }
    return null;
  };

  const expectPunct = (ch: string, errMsg: string) => {
    const tok = peek();
    if (tok && tok.kind === "punct" && tok.text === ch) {
      pos += 1;
      return tok;
    }
    throw new ParseFailure(errMsg, tok?.start ?? source.length, tok?.end ?? source.length);
  };

  const parseOr = (): Expr => {
    const operands: Expr[] = [parseAnd()];
    while (matchOp("||") || matchKeyword("or")) {
      operands.push(parseAnd());
    }
    return operands.length === 1 ? operands[0] : { kind: "logic", op: "or", operands };
  };

  const parseAnd = (): Expr => {
    const operands: Expr[] = [parseNot()];
    while (matchOp("&&") || matchKeyword("and")) {
      operands.push(parseNot());
    }
    return operands.length === 1 ? operands[0] : { kind: "logic", op: "and", operands };
  };

  const parseNot = (): Expr => {
    if (matchOp("!") || matchKeyword("not")) {
      return { kind: "not", operand: parseNot() };
    }
    return parseCompare();
  };

  const parseCompare = (): Expr => {
    let left = parseAddSub();
    const tok = peek();
    if (
      tok &&
      tok.kind === "op" &&
      (tok.text === ">" ||
        tok.text === ">=" ||
        tok.text === "<" ||
        tok.text === "<=" ||
        tok.text === "==" ||
        tok.text === "!=" ||
        tok.text === "=")
    ) {
      pos += 1;
      const right = parseAddSub();
      const op: CompareOp = tok.text === "=" ? "==" : (tok.text as CompareOp);
      // 日期列与 "YYYY-MM-DD" 字面量比较时，自动转成毫秒时间戳以兼容引擎比较规则
      const normalized = normalizeDateLiteralComparison(left, right, columns, ctx, scope);
      left = { kind: "compare", op, left: normalized[0], right: normalized[1] };
    }
    return left;
  };

  const parseAddSub = (): Expr => {
    let left = parseMulDiv();
    let opTok: FormulaToken | null;
    while ((opTok = matchOp("+", "-"))) {
      const right = parseMulDiv();
      left = { kind: "binary", op: opTok.text as BinaryOp, left, right };
    }
    return left;
  };

  const parseMulDiv = (): Expr => {
    let left = parseUnary();
    let opTok: FormulaToken | null;
    while ((opTok = matchOp("*", "/"))) {
      const right = parseUnary();
      left = { kind: "binary", op: opTok.text as BinaryOp, left, right };
    }
    return left;
  };

  const parseUnary = (): Expr => {
    if (matchOp("-")) {
      const operand = parseUnary();
      if (operand.kind === "literal" && typeof operand.value === "number") {
        return { kind: "literal", value: -operand.value };
      }
      return { kind: "binary", op: "-", left: { kind: "literal", value: 0 }, right: operand };
    }
    if (matchOp("+")) {
      return parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): Expr => {
    const tok = peek();
    if (!tok) {
      throw new ParseFailure(t("formula.error.incompleteSyntax"), source.length, source.length);
    }

    if (tok.kind === "unknown") {
      if (tok.text.startsWith("[")) {
        throw new ParseFailure(t("formula.error.bracket"), tok.start, tok.end);
      }
      if (tok.text.startsWith('"') || tok.text.startsWith("'")) {
        throw new ParseFailure(t("formula.error.quote"), tok.start, tok.end);
      }
      throw new ParseFailure(t("formula.error.symbol", { token: tok.text }), tok.start, tok.end);
    }

    if (tok.kind === "number") {
      next();
      const num = Number(tok.text);
      if (!Number.isFinite(num))
        throw new ParseFailure(
          t("formula.error.badNumericToken", { token: tok.text }),
          tok.start,
          tok.end
        );
      return { kind: "literal", value: num };
    }

    if (tok.kind === "string") {
      next();
      return { kind: "literal", value: tok.value ?? "" };
    }

    if (tok.kind === "column") {
      next();
      const col = resolveColumnRef(tok, columns);
      if (!col) {
        throw new ParseFailure(
          t("formula.error.missingRef", { token: tok.value ?? "" }),
          tok.start,
          tok.end
        );
      }
      return { kind: "column", columnId: col.id };
    }

    if (tok.kind === "punct" && tok.text === "(") {
      next();
      const inner = parseOr();
      expectPunct(")", t("formula.error.parenthesis"));
      return inner;
    }

    if (tok.kind === "ident") {
      next();
      const lower = tok.text.toLowerCase();
      const afterIdent = peek();

      // 函数调用：ident(...)
      if (afterIdent && afterIdent.kind === "punct" && afterIdent.text === "(") {
        next(); // consume "("
        const args: Expr[] = [];
        if (!(peek()?.kind === "punct" && peek()?.text === ")")) {
          while (true) {
            args.push(parseOr());
            if (peek()?.kind === "punct" && peek()?.text === ",") {
              next();
              continue;
            }
            break;
          }
        }
        expectPunct(")", t("formula.error.callParen", { token: tok.text }));
        return buildCallNode(tok, args, scope, t);
      }

      if (lower === "true") return { kind: "literal", value: true };
      if (lower === "false") return { kind: "literal", value: false };
      if (lower === "null") return { kind: "literal", value: null };

      throw new ParseFailure(
        t("formula.error.identifier", { token: tok.text }),
        tok.start,
        tok.end
      );
    }

    throw new ParseFailure(t("formula.error.unexpected", { token: tok.text }), tok.start, tok.end);
  };

  try {
    const expr = parseOr();
    if (pos < tokens.length) {
      const extra = tokens[pos];
      throw new ParseFailure(
        t("formula.error.trailing", { token: extra.text }),
        extra.start,
        extra.end
      );
    }
    return { ok: true, expr };
  } catch (err) {
    if (err instanceof ParseFailure) {
      return { ok: false, error: { message: err.message, start: err.start, end: err.end } };
    }
    return { ok: false, error: { message: t("formula.error.parse") } };
  }
}

function isDateExpr(
  expr: Expr,
  columns: readonly ColumnDef[],
  ctx?: FormulaContext,
  scope: FormulaScope = "row"
): boolean {
  if (!expr || typeof expr !== "object") return false;
  if (ctx) {
    const inferred = validateExpr(expr, ctx, scope);
    return inferred.ok && inferred.value === "date";
  }
  if (expr.kind === "column") {
    const col = columns.find(c => c.id === expr.columnId);
    if (!col) return false;
    if (col.type === "date") return true;
    if (
      col.type === "formula" &&
      (col.config as { output?: string } | undefined)?.output === "date"
    )
      return true;
    return false;
  }
  if (expr.kind === "if")
    return isDateExpr(expr.then, columns, ctx) || isDateExpr(expr.else, columns, ctx);
  if (expr.kind === "call") {
    if (expr.fn === "coalesce")
      return Array.isArray(expr.args) && expr.args.some(arg => isDateExpr(arg, columns, ctx));
    return expr.fn === "today" || expr.fn === "now" || expr.fn === "dateAdd";
  }
  return false;
}

function normalizeDateLiteralComparison(
  left: Expr,
  right: Expr,
  columns: readonly ColumnDef[],
  ctx: FormulaContext | undefined,
  scope: FormulaScope
): [Expr, Expr] {
  const convert = (node: Expr): Expr => {
    if (node.kind === "literal" && typeof node.value === "string") {
      const ms = parseIsoDateToLocalMs(node.value);
      if (ms !== null) return { kind: "literal", value: ms };
    }
    return node;
  };
  if (isDateExpr(left, columns, ctx, scope)) return [left, convert(right)];
  if (isDateExpr(right, columns, ctx, scope)) return [convert(left), right];
  return [left, right];
}

function buildCallNode(tok: FormulaToken, args: Expr[], scope: FormulaScope, t: DatabaseT): Expr {
  const name = tok.text;
  const lower = name.toLowerCase();

  // 表尾聚合函数：sum([列]) / avg([列]) / min([列]) / max([列]) / countAll([列]) 等
  if (scope === "footer" && AGG_OPS.has(name) && args.length === 1 && args[0].kind === "column") {
    return { kind: "aggregate", op: name as AggregateOp, columnId: args[0].columnId };
  }

  if (lower === "if") {
    if (args.length < 2 || args.length > 3) {
      throw new ParseFailure(
        t("formula.error.arityRange", { fn: name, min: 2, max: 3 }),
        tok.start,
        tok.end
      );
    }
    return {
      kind: "if",
      test: args[0],
      then: args[1],
      else: args[2] ?? { kind: "literal", value: null },
    };
  }

  if (lower === "empty") {
    if (args.length !== 1)
      throw new ParseFailure(t("formula.error.arity", { fn: name, count: 1 }), tok.start, tok.end);
    return { kind: "empty", operand: args[0] };
  }

  if (lower === "not") {
    if (args.length !== 1)
      throw new ParseFailure(t("formula.error.arity", { fn: name, count: 1 }), tok.start, tok.end);
    return { kind: "not", operand: args[0] };
  }

  if (lower === "and" || lower === "or") {
    if (args.length < 2)
      throw new ParseFailure(
        t("formula.error.minArgs", { fn: name, count: 2 }),
        tok.start,
        tok.end
      );
    return { kind: "logic", op: lower, operands: args };
  }

  if (lower === "concat") {
    if (args.length < 1)
      throw new ParseFailure(
        t("formula.error.minArgs", { fn: name, count: 1 }),
        tok.start,
        tok.end
      );
    return { kind: "concat", parts: args };
  }

  if (lower === "contains") {
    if (args.length !== 2)
      throw new ParseFailure(t("formula.error.arity", { fn: name, count: 2 }), tok.start, tok.end);
    return { kind: "compare", op: "contains", left: args[0], right: args[1] };
  }

  // 允许大小写不敏感匹配内置函数名（如 datediff -> dateDiff）
  const canonical = canonicalFormulaFn(name);
  if (canonical) {
    return { kind: "call", fn: canonical, args };
  }

  if (AGG_OPS.has(name)) {
    throw new ParseFailure(
      scope === "footer"
        ? t("formula.error.aggregateArg", { token: name })
        : t("formula.error.aggregateScope"),
      tok.start,
      tok.end
    );
  }

  throw new ParseFailure(t("formula.error.unknownFn", { fn: name }), tok.start, tok.end);
}

/* ───────── AST → 可读表达式源码（无损反编译，兼容全部历史公式） ───────── */

const PRECEDENCE: Record<string, number> = {
  or: 1,
  and: 2,
  not: 3,
  compare: 4,
  "+": 5,
  "-": 5,
  "*": 6,
  "/": 6,
  atom: 7,
};

function exprPrecedence(expr: Expr): number {
  switch (expr?.kind) {
    case "logic":
      return PRECEDENCE[expr.op];
    case "not":
      return PRECEDENCE.not;
    case "compare":
      return expr.op === "contains" ? PRECEDENCE.atom : PRECEDENCE.compare;
    case "binary":
      return PRECEDENCE[expr.op];
    default:
      return PRECEDENCE.atom;
  }
}

function escapeString(value: string): string {
  return JSON.stringify(value);
}

function formatDateMsIfMidnight(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const date = [y, m, day].join("-");
  return parseIsoDateToLocalMs(date) === ms ? JSON.stringify(date) : String(ms);
}

/** 将任意 FormulaExpr 还原为人类可读的公式表达式源码 */
export function exprToSource(
  expr: Expr,
  columns: readonly ColumnDef[],
  ctx?: FormulaContext
): string {
  const colText = (columnId: string) => {
    const col = columns.find(c => c.id === columnId);
    return col ? columnRefText(col, columns) : `[${columnId}]`;
  };

  const wrap = (child: Expr, parentPrec: number, strict = false) => {
    const text = visit(child);
    const childPrec = exprPrecedence(child);
    return (strict ? childPrec <= parentPrec : childPrec < parentPrec) ? `(${text})` : text;
  };

  const visit = (node: Expr): string => {
    switch (node?.kind) {
      case "literal": {
        if (node.value === null) return "null";
        if (typeof node.value === "string") return escapeString(node.value);
        return String(node.value);
      }
      case "column":
        return colText(node.columnId);
      case "aggregate":
        return `${node.op}(${colText(node.columnId)})`;
      case "binary": {
        const prec = PRECEDENCE[node.op];
        const left = wrap(node.left, prec);
        const right = wrap(node.right, prec, true);
        return `${left} ${node.op} ${right}`;
      }
      case "compare": {
        if (node.op === "contains") {
          return `contains(${visit(node.left)}, ${visit(node.right)})`;
        }
        const prec = PRECEDENCE.compare;
        const leftIsDate = isDateExpr(node.left, columns, ctx);
        const rightIsDate = isDateExpr(node.right, columns, ctx);
        const formatSide = (side: Expr, otherIsDate: boolean) => {
          if (otherIsDate && side.kind === "literal" && typeof side.value === "number") {
            return formatDateMsIfMidnight(side.value);
          }
          return wrap(side, prec, true);
        };
        return `${formatSide(node.left, rightIsDate)} ${node.op} ${formatSide(node.right, leftIsDate)}`;
      }
      case "logic": {
        const prec = PRECEDENCE[node.op];
        const sep = node.op === "and" ? " && " : " || ";
        if (!Array.isArray(node.operands)) return "?";
        return node.operands.map(op => wrap(op, prec, true)).join(sep);
      }
      case "not":
        return `!${wrap(node.operand, PRECEDENCE.not)}`;
      case "empty":
        return `empty(${visit(node.operand)})`;
      case "concat":
        return `concat(${Array.isArray(node.parts) ? node.parts.map(visit).join(", ") : "?"})`;
      case "if": {
        if (node.else?.kind === "literal" && node.else.value === null) {
          return `if(${visit(node.test)}, ${visit(node.then)})`;
        }
        return `if(${visit(node.test)}, ${visit(node.then)}, ${visit(node.else)})`;
      }
      case "call":
        return `${node.fn}(${Array.isArray(node.args) ? node.args.map(visit).join(", ") : "?"})`;
      default:
        return "?";
    }
  };

  return visit(expr);
}

/* ───────── 光标上下文分析：驱动联想补全与当前参数签名高亮 ───────── */

export function inspectFormulaCursor(source: string, cursor: number): FormulaCursorContext {
  const safeCursor = Math.max(0, Math.min(cursor, source.length));
  const prefix = source.slice(0, safeCursor);
  const tokens = tokenizeFormula(prefix);

  // 1. 联想补全检测
  let completion: FormulaCursorContext["completion"] = null;
  const last = tokens[tokens.length - 1];
  if (last && last.end === safeCursor) {
    if (last.kind === "unknown" && last.text.startsWith("[")) {
      completion = {
        mode: "column",
        query: last.value ?? "",
        replaceStart: last.start,
        replaceEnd: safeCursor,
      };
    } else if (last.kind === "ident") {
      completion = {
        mode: "any",
        query: last.text,
        replaceStart: last.start,
        replaceEnd: safeCursor,
      };
    }
  }

  if (completion && safeCursor < source.length) {
    const token = tokenizeFormula(source).find(tok => tok.start === completion?.replaceStart);
    if (token?.kind === "column" || token?.kind === "ident") completion.replaceEnd = token.end;
  }

  // 2. 当前所在函数调用与参数位置检测
  const stack: { name: string | null; argIndex: number }[] = [];
  const nonSpace = tokens.filter(tok => tok.kind !== "space");
  for (let i = 0; i < nonSpace.length; i += 1) {
    const tok = nonSpace[i];
    if (tok.kind === "punct" && tok.text === "(") {
      const prev = i > 0 ? nonSpace[i - 1] : null;
      stack.push({
        name: prev && prev.kind === "ident" ? prev.text : null,
        argIndex: 0,
      });
    } else if (tok.kind === "punct" && tok.text === ")") {
      stack.pop();
    } else if (tok.kind === "punct" && tok.text === ",") {
      const top = stack[stack.length - 1];
      if (top) top.argIndex += 1;
    }
  }

  let activeCall: FormulaCursorContext["activeCall"] = null;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (stack[i].name) {
      activeCall = { name: stack[i].name!, argIndex: stack[i].argIndex };
      break;
    }
  }

  return { completion, activeCall };
}
