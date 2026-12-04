import type { FormulaBudget } from "./budget";
import { formulaFailure as fail } from "./diagnostic";
import { someFormulaNode } from "./walk";
import type { ColumnDef, FooterSpec } from "../../types";
import type { Expr, FormulaFn, FormulaResult, Scalar, ValueType } from "./types";

export type InferredType = ValueType | null;
const DATE_UNITS = new Set(["day", "week", "month", "year", "hour"]);

const FORMULA_FNS = [
  "today",
  "now",
  "dateDiff",
  "dateAdd",
  "formatDate",
  "year",
  "month",
  "day",
  "round",
  "floor",
  "ceil",
  "abs",
  "min",
  "max",
  "length",
  "trim",
  "replace",
  "lower",
  "upper",
  "coalesce",
  "toNumber",
  "toText",
] as const satisfies readonly FormulaFn[];

const FORMULA_FN_SET = new Set<string>(FORMULA_FNS);

export function canonicalFormulaFn(name: string): FormulaFn | undefined {
  const lower = name.toLowerCase();
  return FORMULA_FNS.find(fn => fn.toLowerCase() === lower);
}

export function isFormulaFn(name: string): name is FormulaFn {
  return FORMULA_FN_SET.has(name);
}

const pass = (value: InferredType) => ({ ok: true, value }) as const;
const ok = (value: Scalar): FormulaResult => ({ ok: true, value });
const finite = (value: number): Scalar => (Number.isFinite(value) ? value : null);
const compatible = (a: InferredType, b: InferredType) => a === null || b === null || a === b;

/** 将日期字符串（YYYY-MM-DD）解析为本地午夜毫秒时间戳 */
export function parseIsoDateToLocalMs(text: string): number | null {
  const trimmed = text.trim();
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date.getTime();
}

function toDateObj(value: Scalar): Date | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === "string") {
    const ms = parseIsoDateToLocalMs(value);
    return ms === null ? null : new Date(ms);
  }
  return null;
}

function addLocalMonths(base: Date, months: number): Date {
  const year = base.getFullYear();
  const month = base.getMonth() + months;
  const maxDay = new Date(year, month + 1, 0).getDate();
  return new Date(
    year,
    month,
    Math.min(base.getDate(), maxDay),
    base.getHours(),
    base.getMinutes(),
    base.getSeconds(),
    base.getMilliseconds()
  );
}

function isDateArgType(type: InferredType, rawNode?: unknown): boolean {
  if (type === null || type === "date") return true;
  if (
    type === "text" &&
    rawNode &&
    typeof rawNode === "object" &&
    (rawNode as { kind?: unknown }).kind === "literal" &&
    typeof (rawNode as { value?: unknown }).value === "string"
  ) {
    return parseIsoDateToLocalMs((rawNode as { value: string }).value) !== null;
  }
  return false;
}

/** 静态校验内置函数调用并推导结果类型 */
export function validateFormulaCall(
  fn: string,
  argTypes: InferredType[],
  rawArgs: unknown[]
): FormulaResult<InferredType> {
  if (!isFormulaFn(fn)) return fail("bad-ref", "formula.error.unknownFn", { fn });

  const expectArity = (min: number, max = min) => {
    if (argTypes.length < min || argTypes.length > max) {
      return min === max
        ? fail("bad-ref", "formula.error.arity", { fn, count: min })
        : fail("bad-ref", "formula.error.arityRange", { fn, min, max });
    }
    return null;
  };

  const expectUnit = (index: number) => {
    const type = argTypes[index];
    if (!compatible(type, "text")) {
      return fail("type", "formula.error.textArg", { fn, index: index + 1 });
    }
    const raw = rawArgs[index];
    if (
      raw &&
      typeof raw === "object" &&
      (raw as { kind?: unknown }).kind === "literal" &&
      typeof (raw as { value?: unknown }).value === "string" &&
      !DATE_UNITS.has((raw as { value: string }).value)
    ) {
      return fail("bad-ref", "formula.error.unit", { fn });
    }
    return null;
  };

  switch (fn) {
    case "today":
    case "now":
      return expectArity(0) ?? pass("date");

    case "dateDiff": {
      const arity = expectArity(3);
      if (arity) return arity;
      if (!isDateArgType(argTypes[0], rawArgs[0]))
        return fail("type", "formula.error.dateArg", { fn, index: 1 });
      if (!isDateArgType(argTypes[1], rawArgs[1]))
        return fail("type", "formula.error.dateArg", { fn, index: 2 });
      return expectUnit(2) ?? pass("number");
    }

    case "dateAdd": {
      const arity = expectArity(3);
      if (arity) return arity;
      if (!isDateArgType(argTypes[0], rawArgs[0]))
        return fail("type", "formula.error.dateArg", { fn, index: 1 });
      if (!compatible(argTypes[1], "number"))
        return fail("type", "formula.error.numberArg", { fn, index: 2 });
      return expectUnit(2) ?? pass("date");
    }

    case "formatDate": {
      const arity = expectArity(2);
      if (arity) return arity;
      if (!isDateArgType(argTypes[0], rawArgs[0]))
        return fail("type", "formula.error.dateArg", { fn, index: 1 });
      if (!compatible(argTypes[1], "text"))
        return fail("type", "formula.error.textArg", { fn, index: 2 });
      return pass("text");
    }

    case "year":
    case "month":
    case "day": {
      const arity = expectArity(1);
      if (arity) return arity;
      if (!isDateArgType(argTypes[0], rawArgs[0]))
        return fail("type", "formula.error.dateArg", { fn, index: 1 });
      return pass("number");
    }

    case "round": {
      const arity = expectArity(1, 2);
      if (arity) return arity;
      if (!compatible(argTypes[0], "number"))
        return fail("type", "formula.error.numberArg", { fn, index: 1 });
      if (argTypes.length === 2 && !compatible(argTypes[1], "number"))
        return fail("type", "formula.error.numberArg", { fn, index: 2 });
      return pass("number");
    }

    case "floor":
    case "ceil":
    case "abs": {
      const arity = expectArity(1);
      if (arity) return arity;
      if (!compatible(argTypes[0], "number"))
        return fail("type", "formula.error.numberArg", { fn, index: 1 });
      return pass("number");
    }

    case "min":
    case "max": {
      if (argTypes.length < 2) return fail("bad-ref", "formula.error.minArgs", { fn, count: 2 });
      for (let i = 0; i < argTypes.length; i += 1) {
        if (!compatible(argTypes[i], "number"))
          return fail("type", "formula.error.numberArg", { fn, index: i + 1 });
      }
      return pass("number");
    }

    case "length": {
      const arity = expectArity(1);
      if (arity) return arity;
      if (!compatible(argTypes[0], "text"))
        return fail("type", "formula.error.textArg", { fn, index: 1 });
      return pass("number");
    }

    case "trim":
    case "lower":
    case "upper": {
      const arity = expectArity(1);
      if (arity) return arity;
      if (!compatible(argTypes[0], "text"))
        return fail("type", "formula.error.textArg", { fn, index: 1 });
      return pass("text");
    }

    case "replace": {
      const arity = expectArity(3);
      if (arity) return arity;
      for (let i = 0; i < 3; i += 1) {
        if (!compatible(argTypes[i], "text"))
          return fail("type", "formula.error.textArg", { fn, index: i + 1 });
      }
      return pass("text");
    }

    case "coalesce": {
      if (argTypes.length < 2) return fail("bad-ref", "formula.error.minArgs", { fn, count: 2 });
      let resolved: InferredType = null;
      for (const type of argTypes) {
        if (type === null) continue;
        if (resolved === null) resolved = type;
        else if (resolved !== type) {
          return fail("type", "formula.error.sameType", { fn });
        }
      }
      return pass(resolved);
    }

    case "toNumber": {
      const arity = expectArity(1);
      if (arity) return arity;
      return pass("number");
    }

    case "toText": {
      const arity = expectArity(1);
      if (arity) return arity;
      return pass("text");
    }
  }
}

// Intl 按十进制 halfExpand 舍入，避免二进制缩放跨过中点或溢出。
const roundFormats = new Map<number, Intl.NumberFormat>();

const pad2 = (n: number) => String(n).padStart(2, "0");

function replaceText(
  text: string,
  find: string,
  replacement: string,
  budget?: FormulaBudget
): string {
  if (!find) return text;
  let cursor = 0;
  let result = "";
  let match: number;
  while ((match = text.indexOf(find, cursor)) !== -1) {
    budget?.consume();
    budget?.checkString(result.length + match - cursor + replacement.length);
    result += text.slice(cursor, match) + replacement;
    cursor = match + find.length;
  }
  budget?.checkString(result.length + text.length - cursor);
  return result + text.slice(cursor);
}

/** 运行期求值内置函数 */
export function evaluateFormulaCall(
  fn: Exclude<FormulaFn, "coalesce">,
  args: Scalar[],
  now: Date = new Date(),
  budget?: FormulaBudget
): FormulaResult {
  switch (fn) {
    case "today":
      return ok(new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime());

    case "now":
      return ok(now.getTime());

    case "dateDiff": {
      const a = toDateObj(args[0] ?? null);
      const b = toDateObj(args[1] ?? null);
      const unit = typeof args[2] === "string" ? args[2] : "";
      if (!a || !b || args[2] === null) return ok(null);
      if (!DATE_UNITS.has(unit)) return fail("bad-ref", "formula.error.unit", { fn });
      if (unit === "hour") return ok(Math.trunc((b.getTime() - a.getTime()) / 3_600_000));
      // 按自然日 UTC 午夜求天数差，避免夏令时 23/25 小时导致偏移
      const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
      const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
      const days = Math.round((utcB - utcA) / 86_400_000);
      if (unit === "day") return ok(days);
      if (unit === "week") return ok(Math.trunc(days / 7));
      if (unit === "month") {
        return ok((b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth()));
      }
      return ok(b.getFullYear() - a.getFullYear());
    }

    case "dateAdd": {
      const base = toDateObj(args[0] ?? null);
      const amount = args[1];
      const unit = typeof args[2] === "string" ? args[2] : "";
      if (!base || args[2] === null || typeof amount !== "number" || !Number.isFinite(amount))
        return ok(null);
      if (!DATE_UNITS.has(unit)) return fail("bad-ref", "formula.error.unit", { fn });
      const delta = Math.trunc(amount);
      if (unit === "hour")
        return ok(finite(new Date(base.getTime() + delta * 3_600_000).getTime()));
      if (unit === "day") {
        const next = new Date(base.getTime());
        next.setDate(next.getDate() + delta);
        return ok(finite(next.getTime()));
      }
      if (unit === "week") {
        const next = new Date(base.getTime());
        next.setDate(next.getDate() + delta * 7);
        return ok(finite(next.getTime()));
      }
      if (unit === "month") return ok(finite(addLocalMonths(base, delta).getTime()));
      return ok(finite(addLocalMonths(base, delta * 12).getTime()));
    }

    case "formatDate": {
      const d = toDateObj(args[0] ?? null);
      const fmt = typeof args[1] === "string" ? args[1] : "";
      if (!d || !fmt) return ok("");
      let text = fmt;
      for (const [token, value] of [
        ["YYYY", String(d.getFullYear())],
        ["MM", pad2(d.getMonth() + 1)],
        ["DD", pad2(d.getDate())],
        ["HH", pad2(d.getHours())],
        ["mm", pad2(d.getMinutes())],
        ["ss", pad2(d.getSeconds())],
      ])
        text = replaceText(text, token, value, budget);
      return ok(text);
    }

    case "year": {
      const d = toDateObj(args[0] ?? null);
      return ok(d ? d.getFullYear() : null);
    }
    case "month": {
      const d = toDateObj(args[0] ?? null);
      return ok(d ? d.getMonth() + 1 : null);
    }
    case "day": {
      const d = toDateObj(args[0] ?? null);
      return ok(d ? d.getDate() : null);
    }

    case "round": {
      const n = args[0];
      if (typeof n !== "number" || !Number.isFinite(n)) return ok(null);
      const rawDigits = args.length >= 2 && typeof args[1] === "number" ? args[1] : 0;
      const digits = Math.min(10, Math.max(0, Math.trunc(rawDigits)));
      let format = roundFormats.get(digits);
      if (!format) {
        format = new Intl.NumberFormat("en-US", {
          useGrouping: false,
          maximumFractionDigits: digits,
        });
        roundFormats.set(digits, format);
      }
      return ok(Number(format.format(n)));
    }

    case "floor": {
      const n = args[0];
      return ok(typeof n === "number" && Number.isFinite(n) ? Math.floor(n) : null);
    }

    case "ceil": {
      const n = args[0];
      return ok(typeof n === "number" && Number.isFinite(n) ? Math.ceil(n) : null);
    }

    case "abs": {
      const n = args[0];
      return ok(typeof n === "number" && Number.isFinite(n) ? Math.abs(n) : null);
    }

    case "min":
    case "max": {
      const nums = args.filter(
        (value): value is number => typeof value === "number" && Number.isFinite(value)
      );
      if (!nums.length) return ok(null);
      return ok(nums.reduce((a, b) => (fn === "min" ? Math.min(a, b) : Math.max(a, b))));
    }

    case "length": {
      const v = args[0];
      return ok(typeof v === "string" ? v.length : 0);
    }

    case "trim": {
      const v = args[0];
      return ok(typeof v === "string" ? v.trim() : "");
    }

    case "lower": {
      const v = args[0];
      return ok(typeof v === "string" ? v.toLowerCase() : "");
    }

    case "upper": {
      const v = args[0];
      return ok(typeof v === "string" ? v.toUpperCase() : "");
    }

    case "replace": {
      const text = typeof args[0] === "string" ? args[0] : "";
      const find = typeof args[1] === "string" ? args[1] : "";
      const to = typeof args[2] === "string" ? args[2] : "";
      if (!find) return ok(text);
      return ok(replaceText(text, find, to, budget));
    }

    case "toNumber": {
      const v = args[0];
      if (typeof v === "number") return ok(finite(v));
      if (typeof v === "boolean") return ok(v ? 1 : 0);
      if (typeof v === "string") {
        const trimmed = v.trim();
        if (!trimmed) return ok(null);
        const parsed = Number(trimmed);
        return ok(Number.isFinite(parsed) ? parsed : null);
      }
      return ok(null);
    }

    case "toText": {
      const v = args[0];
      if (v === null) return ok("");
      if (typeof v === "boolean") return ok(v ? "是" : "否");
      return ok(String(v));
    }
  }
}

/** 检查表达式是否依赖当前时间（today / now），用于跳过跨日缓存与跨午夜刷新 */
export function exprUsesCurrentTime(expr: Expr | null | undefined): boolean {
  return someFormulaNode(
    expr,
    node => node.kind === "call" && (node.fn === "today" || node.fn === "now")
  );
}

export function hasTimeDependentFormula(
  columns: readonly ColumnDef[],
  footer?: Record<string, FooterSpec>
): boolean {
  for (const col of columns) {
    if (col.type !== "formula") continue;
    const expr = (col.config as { expr?: Expr } | undefined)?.expr;
    if (exprUsesCurrentTime(expr)) return true;
  }
  return Object.values(footer ?? {}).some(
    spec => spec?.kind === "expr" && exprUsesCurrentTime(spec.expr)
  );
}
