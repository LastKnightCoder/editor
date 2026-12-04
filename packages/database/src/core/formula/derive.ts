import dayjs from "dayjs";
import type { FormulaColumnConfig } from "@tau/shared/database-types";
import type PluginManager from "../../PluginManager";
import type { ColumnDef, RowData } from "../../types";
import { createFormulaContext } from "./context";
import { formulaFailure } from "./diagnostic";
import { evaluateExpr } from "./evaluate";
import { exprUsesCurrentTime } from "./functions";
import type { Expr, FormulaContext, FormulaError, Scalar, ValueType } from "./types";
import type { FormulaBudget } from "./budget";
import { referencedColumns, validateFormula } from "./validate";

export const FORMULA_TYPE = "formula";

/** 公式列在派生行里的值：只存在于投影，不进存储 */
export interface FormulaCellValue {
  value: Scalar;
  /** 算不出来时给用户的一句话原因 */
  error?: string;
  diagnostic?: FormulaError;
}

export const isFormulaCell = (value: unknown): value is FormulaCellValue =>
  typeof value === "object" && value !== null && "value" in value && !Array.isArray(value);

export const formulaConfigOf = (column: ColumnDef): Partial<FormulaColumnConfig> =>
  (column.config as Partial<FormulaColumnConfig> | undefined) ?? {};

/** 标量的展示文本；数字最多两位小数，日期到天 */
export function formatScalar(value: Scalar, valueType: ValueType | undefined): string {
  if (value === null) return "";
  if (valueType === "date" && typeof value === "number") return dayjs(value).format("YYYY-MM-DD");
  if (typeof value === "number")
    return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
  if (typeof value === "boolean") return value ? "是" : "否";
  return value;
}

/** 公式列的依赖顺序；互相引用（含自引用）的列单独列出 */
export function orderFormulaColumns(
  columns: readonly ColumnDef[],
  budget?: FormulaBudget
): {
  order: ColumnDef[];
  cyclic: Set<string>;
} {
  const formulas = new Map(
    columns.filter(column => column.type === FORMULA_TYPE).map(column => [column.id, column])
  );
  const order: ColumnDef[] = [];
  const cyclic = new Set<string>();
  const done = new Set<string>();
  const active = new Map<string, number>();
  const stack: Array<{ column: ColumnDef; dependencies: string[]; next: number }> = [];
  const push = (column: ColumnDef) => {
    budget?.consume();
    const expr = formulaConfigOf(column).expr;
    active.set(column.id, stack.length);
    stack.push({
      column,
      dependencies: expr && typeof expr === "object" ? referencedColumns(expr, budget) : [],
      next: 0,
    });
  };
  for (const column of formulas.values()) {
    if (done.has(column.id)) continue;
    push(column);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      if (frame.next < frame.dependencies.length) {
        budget?.consume();
        const id = frame.dependencies[frame.next++];
        const dependency = formulas.get(id);
        if (!dependency || done.has(id)) continue;
        const start = active.get(id);
        if (start !== undefined) {
          for (let i = start; i < stack.length; i++) {
            budget?.consume();
            cyclic.add(stack[i].column.id);
          }
        } else push(dependency);
      } else {
        active.delete(frame.column.id);
        done.add(frame.column.id);
        order.push(frame.column);
        stack.pop();
      }
    }
  }
  return { order: order.filter(column => !cyclic.has(column.id)), cyclic };
}

type RowDeriver = (row: RowData) => RowData;

/**
 * 给行补上公式列的值（按现成的求值上下文；表达式在建立时校验一次，
 * 同一源行对象复用同一派生结果，未改动的行不重算、引用稳定）。
 * model 子入口按字段 model 构造上下文后复用同一派生逻辑。
 */
export function createRowDeriverFromContext(
  columns: readonly ColumnDef[],
  ctx: FormulaContext
): RowDeriver | null {
  if (!columns.some(column => column.type === FORMULA_TYPE)) return null;
  const { order, cyclic } = orderFormulaColumns(columns, ctx.budget);
  const fixed = new Map<string, FormulaCellValue>();
  for (const id of cyclic) {
    const { error } = formulaFailure("cycle", "formula.check.cyclic");
    fixed.set(id, { value: null, error: error.message, diagnostic: error });
  }
  const runnable = order.flatMap(column => {
    const { expr } = formulaConfigOf(column);
    const valid = validateFormula(expr, ctx);
    if (!valid.ok || !expr) {
      fixed.set(column.id, {
        value: null,
        diagnostic: valid.ok ? undefined : valid.error,
        error: valid.ok ? "还有没填完的地方" : valid.error.message,
      });
      return [];
    }
    return [{ id: column.id, expr }];
  });

  const timeDependent = runnable.some(item => exprUsesCurrentTime(item.expr));
  const cache = new WeakMap<RowData, RowData>();
  return row => {
    if (!timeDependent) {
      const cached = cache.get(row);
      if (cached) return cached;
    }
    const derived: RowData = { ...row };
    fixed.forEach((value, id) => (derived[id] = value));
    for (const { id, expr } of runnable) {
      const result = evaluateExpr(expr, derived, ctx);
      derived[id] = result.ok
        ? { value: result.value }
        : { value: null, error: result.error.message, diagnostic: result.error };
    }
    if (!timeDependent) cache.set(row, derived);
    return derived;
  };
}

function createRowDeriver(
  columns: readonly ColumnDef[],
  plugins: PluginManager
): RowDeriver | null {
  if (!columns.some(column => column.type === FORMULA_TYPE)) return null;
  return createRowDeriverFromContext(columns, createFormulaContext(columns, plugins));
}

const derivers = new WeakMap<
  readonly ColumnDef[],
  { plugins: PluginManager; derive: RowDeriver | null }
>();

/** 按列定义取派生器；列定义数组不变时复用（store 的列与行均为不可变更新） */
export function getRowDeriver(
  columns: readonly ColumnDef[],
  plugins: PluginManager
): RowDeriver | null {
  const cached = derivers.get(columns);
  if (cached && cached.plugins === plugins) return cached.derive;
  const derive = createRowDeriver(columns, plugins);
  derivers.set(columns, { plugins, derive });
  return derive;
}

export function deriveFormulaRows(
  rows: RowData[],
  columns: readonly ColumnDef[],
  plugins: PluginManager
): RowData[] {
  const derive = getRowDeriver(columns, plugins);
  return derive ? rows.map(derive) : rows;
}

/**
 * 「按条件显示」且每个结果都是固定文字时，结果像单选一样是一组枚举：
 * 返回按情况顺序去重的取值，供标签着色与排序；否则返回 null。
 */
export function formulaEnumOf(expr: unknown): string[] | null {
  let node = expr as Expr | undefined;
  if (node?.kind !== "if") return null;
  const values: string[] = [];
  const take = (leaf: Expr) => {
    if (leaf?.kind !== "literal") return false;
    if (typeof leaf.value === "string") values.push(leaf.value.trim());
    return typeof leaf.value === "string" || leaf.value === null;
  };
  while (node?.kind === "if") {
    if (!take(node.then)) return null;
    node = node.else;
  }
  if (!take(node)) return null;
  const distinct = [...new Set(values.filter(Boolean))];
  return distinct.length ? distinct : null;
}

const enums = new WeakMap<object, string[] | null>();

/** 列的枚举型结果，按列配置缓存 */
export function formulaEnumOfColumn(column: ColumnDef): string[] | null {
  const config = column.config as object | undefined;
  if (!config || formulaConfigOf(column).output !== "text") return null;
  if (!enums.has(config)) enums.set(config, formulaEnumOf(formulaConfigOf(column).expr));
  return enums.get(config) ?? null;
}

/**
 * 枚举标签色板：相邻两色色相尽量拉开（单选色板顺序里红 / 橙 / 黄在部分主题下几乎同色），
 * 不用 gray（它表示「无分类」）。超过色板长度后循环。
 */
const FORMULA_TAG_COLORS = ["blue", "orange", "green", "purple", "red", "yellow"] as const;

/** 枚举值的标签色：按情况顺序分配，不同的词不同色，同一个词恒定同色 */
export function enumTagColor(values: readonly string[] | null, value: Scalar) {
  const index = values && typeof value === "string" ? values.indexOf(value.trim()) : -1;
  return index < 0 ? null : FORMULA_TAG_COLORS[index % FORMULA_TAG_COLORS.length];
}

export const formulaTagColor = (column: ColumnDef, value: Scalar) =>
  enumTagColor(formulaEnumOfColumn(column), value);
