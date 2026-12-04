/**
 * 无 React / DOM 依赖的数据表行派生（关联标题 + 引用列 + 公式列），
 * 供主进程查询数据库等非 UI 消费方复用与前端投影完全一致的求值逻辑。
 */

import { createRowDeriverFromContext } from "../core/formula/derive";
import {
  createRelatedRowDeriverWithAdapter,
  emptyRelated,
  type RelatedTables,
  type RelationFieldAdapter,
} from "../core/relations";
import type { ColumnDef, RowData } from "../types";
import { toFieldModelMap, type FieldModelRegistry } from "./content-refs";
import type { DatabaseFieldModel } from "./field-model";
import {
  createModelFormulaContext,
  loadedModelValue,
  modelScalar,
  modelValueType,
} from "./formula-context";

function fieldModelAdapter(
  registry: ReadonlyMap<string, DatabaseFieldModel>,
  related: RelatedTables
): RelationFieldAdapter {
  return {
    getValueType: column => modelValueType(registry.get(column.type), column),
    getCellText: (value, column) => {
      const model = registry.get(column.type);
      return model
        ? model.toText(
            loadedModelValue(model, value, column, related.budget),
            column,
            related.budget
          )
        : String(value ?? "");
    },
    toScalar: (value, column) =>
      modelScalar(registry.get(column.type), value, column, related.budget),
    createFormulaContext: columns => createModelFormulaContext(columns, registry, related.budget),
  };
}

/**
 * 派生普通数据表的关联标题、引用列（lookup）与公式列（formula）：
 * 求值顺序与前端 projectDatabase 严格一致（先关联与引用，再公式）。
 */
export function deriveTableRows(
  rows: RowData[],
  columns: readonly ColumnDef[],
  related: RelatedTables = emptyRelated,
  models: FieldModelRegistry,
  allSelfRows?: RowData[]
): RowData[] {
  return rows.map(createTableRowDeriver(columns, related, models, allSelfRows ?? rows));
}

export function createTableRowDeriver(
  columns: readonly ColumnDef[],
  related: RelatedTables,
  models: FieldModelRegistry,
  allSelfRows: RowData[]
): (row: RowData) => RowData {
  const registry = toFieldModelMap(models);
  const adapter = fieldModelAdapter(registry, related);
  const deriveRelated = createRelatedRowDeriverWithAdapter(allSelfRows, columns, related, adapter);
  const deriveFormula = createRowDeriverFromContext(
    columns,
    createModelFormulaContext(columns, registry, related.budget)
  );
  return row => {
    const derived = deriveRelated(row);
    return deriveFormula ? deriveFormula(derived) : derived;
  };
}
