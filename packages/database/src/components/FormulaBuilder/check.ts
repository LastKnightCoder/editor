import type PluginManager from "../../PluginManager";
import type { ColumnDef, RowData } from "../../types";
import {
  builtInAggregateRegistry,
  createFormulaContext,
  evaluateFooter,
  FORMULA_TYPE,
  formatScalar,
  formulaErrorText,
  orderFormulaColumns,
  validateFormula,
  type Expr,
  type FormulaErrorCode,
  type FormulaScope,
  type ValueType,
} from "../../core/formula";
import type { DatabaseT } from "../../i18n";

export type Draft = Expr | { kind: "hole" };

export type FormulaCheck =
  | { ok: true; output: ValueType; footerText: string }
  | { ok: false; code: FormulaErrorCode; message: string };

/** 把候选公式放进列定义里（替换或追加），用于成环检测与预览 */
export function formulaColumnsWith(
  columns: ColumnDef[],
  columnId: string,
  expr: Expr,
  output: ValueType
): ColumnDef[] {
  const candidate: ColumnDef = {
    ...(columns.find(column => column.id === columnId) ?? { id: columnId, title: "" }),
    type: FORMULA_TYPE,
    config: { expr, output },
  };
  return columns.some(column => column.id === columnId)
    ? columns.map(column => (column.id === columnId ? candidate : column))
    : [...columns, candidate];
}

/** 保存前的完整检查：结构、类型、成环；footer 作用域顺带算出预览值 */
export function checkFormula(
  draft: Draft,
  scope: FormulaScope,
  columns: ColumnDef[],
  rows: RowData[],
  plugins: PluginManager,
  selfColumnId?: string,
  t?: DatabaseT
): FormulaCheck {
  if (draft.kind === "hole") {
    return {
      ok: false,
      code: "bad-ref",
      message: t ? t("formula.check.selectFirst") : "请输入公式",
    };
  }
  const ctx = createFormulaContext(columns, plugins);
  if (scope === "footer") {
    const result = evaluateFooter(
      "",
      { kind: "expr", expr: draft },
      rows,
      ctx,
      builtInAggregateRegistry
    );
    if (!result.ok)
      return { ok: false, code: result.error.code, message: formulaErrorText(result.error, t) };
    const footer = result.value;
    const output = footer.kind === "expr" ? footer.valueType : "number";
    const value = footer.kind === "expr" || footer.kind === "numeric" ? footer.value : null;
    return { ok: true, output, footerText: formatScalar(value, output) || "—" };
  }
  const valid = validateFormula(draft, ctx);
  if (!valid.ok)
    return { ok: false, code: valid.error.code, message: formulaErrorText(valid.error, t) };
  if (selfColumnId) {
    const { cyclic } = orderFormulaColumns(
      formulaColumnsWith(columns, selfColumnId, draft, valid.value)
    );
    if (cyclic.has(selfColumnId)) {
      return {
        ok: false,
        code: "cycle",
        message: t ? t("formula.check.cyclic") : "公式之间互相引用了",
      };
    }
  }
  return { ok: true, output: valid.value, footerText: "" };
}
