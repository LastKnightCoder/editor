/** 字段纯数据子入口：零 React / DOM 依赖，主进程与 MCP 只依赖这里 */
export { defineFieldModel, type DatabaseFieldModel } from "./field-model";
export { builtInFieldModels } from "./built-in";
export {
  collectContentRefs,
  diffContentRefs,
  toFieldModelMap,
  type AnyConfigFieldModel,
  type FieldModelRegistry,
} from "./content-refs";
export {
  tableToMarkdown,
  type TableToMarkdownInput,
  type TableToMarkdownResult,
  tableRowTitles,
} from "./table-markdown";
export type { CellValue, ColumnDef, RowData, SelectOption } from "../types";
export { applyRelationDelta, syncSelfRelationRows } from "../core/relation-write";
export {
  RELATION_TYPE,
  LOOKUP_TYPE,
  emptyRelated,
  primaryColumnOf,
  relationTargetIds,
  relationIdsOf,
  relationTitlesOf,
  lookupConfigOf,
  lookupValueType,
  isLookupCell,
  isDerivedFieldType,
  type LookupCellValue,
  type RelatedTable,
  type RelatedTables,
} from "../core/relations";
export {
  FORMULA_TYPE,
  formulaConfigOf,
  isFormulaCell,
  formatScalar,
  type FormulaCellValue,
} from "../core/formula/derive";
export { deriveTableRows, createTableRowDeriver } from "./derive";
export { createFormulaBudget, joinText } from "../core/formula/budget";
export { hasTimeDependentFormula } from "../core/formula/functions";
export { diffRows } from "../core/changes";
export { DatabaseSaveError, revertRejectedData } from "../core/reconcile";
export type { RawCell } from "../core/cells";
export { toCsv, parseDelimited, type ExportCell } from "../core/clipboard";
export { compileFormulaColumn, type CompiledFormulaColumn } from "./formula";
