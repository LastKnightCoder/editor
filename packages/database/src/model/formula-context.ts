import type { FormulaBudget } from "../core/formula/budget";
import { defaultScalar } from "../core/formula/context";
import type { ColumnRef, FormulaContext, Scalar, ValueType } from "../core/formula/types";
import type { CellValue, ColumnDef } from "../types";
import type { DatabaseFieldModel } from "./field-model";

export function modelValueType(
  model: DatabaseFieldModel | undefined,
  column: ColumnDef
): ValueType | undefined {
  const declared = model?.valueType;
  return typeof declared === "function" ? declared(column) : declared;
}

export function loadedModelValue(
  model: DatabaseFieldModel,
  value: CellValue,
  column: ColumnDef,
  budget?: FormulaBudget
): CellValue {
  return model.afterLoad ? model.afterLoad(value, column.config, budget) : value;
}

export function modelScalar(
  model: DatabaseFieldModel | undefined,
  value: CellValue,
  column: ColumnDef,
  budget?: FormulaBudget
): Scalar {
  const valueType = modelValueType(model, column);
  if (!model || !valueType)
    return value == null || value === "" || (Array.isArray(value) && !value.length)
      ? null
      : JSON.stringify(value);
  const loaded = loadedModelValue(model, value, column, budget);
  return model.toScalar ? model.toScalar(loaded, column, budget) : defaultScalar(loaded, valueType);
}

export function createModelFormulaContext(
  columns: readonly ColumnDef[],
  registry: ReadonlyMap<string, DatabaseFieldModel>,
  budget?: FormulaBudget
): FormulaContext {
  const refs = new Map<string, ColumnRef | null>();
  for (const column of columns) {
    const model = registry.get(column.type);
    const valueType = modelValueType(model, column);
    refs.set(
      column.id,
      model && valueType
        ? {
            id: column.id,
            title: column.title,
            valueType,
            read: row => modelScalar(model, row[column.id], column, budget),
          }
        : null
    );
  }
  return { budget, resolveColumn: columnId => refs.get(columnId) };
}
