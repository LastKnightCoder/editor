/**
 * 无 React / DOM 依赖的公式列编译与校验，供桌面 MCP 写工具校验新增公式列。
 */
import { defaultScalar } from "../core/formula/context";
import { orderFormulaColumns } from "../core/formula/derive";
import { parseFormula } from "../core/formula/syntax";
import { validateFormula } from "../core/formula/validate";
import type { ColumnRef, Expr, FormulaContext, ValueType } from "../core/formula/types";
import type { CellValue, ColumnDef } from "../types";
import type { DatabaseFieldModel } from "./field-model";
import { toFieldModelMap, type FieldModelRegistry } from "./content-refs";

export type CompiledFormulaColumn =
  | { ok: true; expr: Expr; output: ValueType }
  | { ok: false; message: string };

function createModelFormulaContext(
  columns: readonly ColumnDef[],
  registry: ReadonlyMap<string, DatabaseFieldModel>
): FormulaContext {
  const refs = new Map<string, ColumnRef | null>();
  for (const column of columns) {
    const model = registry.get(column.type);
    const declared = model?.valueType;
    const valueType = typeof declared === "function" ? declared(column) : declared;
    if (!model || !valueType) {
      refs.set(column.id, null);
      continue;
    }
    refs.set(column.id, {
      id: column.id,
      title: column.title,
      valueType,
      read: row => {
        const value = (row as Record<string, unknown>)[column.id] as CellValue;
        return model.toScalar ? model.toScalar(value, column) : defaultScalar(value, valueType);
      },
    });
  }
  return {
    resolveColumn: columnId => refs.get(columnId),
  };
}

/** 解析并校验一条行公式源码，同时检查是否与其他公式列成环 */
export function compileFormulaColumn(
  source: string,
  columns: readonly ColumnDef[],
  models: FieldModelRegistry,
  selfColumnId?: string
): CompiledFormulaColumn {
  const trimmed = source.trim();
  if (!trimmed) return { ok: false, message: "公式不能为空" };
  const parsed = parseFormula(trimmed, [...columns], "row");
  if (!parsed.ok) return { ok: false, message: parsed.error.message };

  const registry = toFieldModelMap(models);
  const ctx = createModelFormulaContext(columns, registry);
  const valid = validateFormula(parsed.expr, ctx);
  if (!valid.ok) return { ok: false, message: valid.error.message };

  if (selfColumnId) {
    const candidate: ColumnDef = {
      id: selfColumnId,
      title: "",
      type: "formula",
      config: { expr: parsed.expr, output: valid.value },
    };
    const nextCols = columns.some(col => col.id === selfColumnId)
      ? columns.map(col => (col.id === selfColumnId ? candidate : col))
      : [...columns, candidate];
    const { cyclic } = orderFormulaColumns(nextCols);
    if (cyclic.has(selfColumnId)) {
      return { ok: false, message: "公式之间互相引用了" };
    }
  }
  return { ok: true, expr: parsed.expr, output: valid.value };
}
