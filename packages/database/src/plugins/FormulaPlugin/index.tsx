import { useDatabaseI18n } from "../../i18n";
import React, { memo } from "react";
import { Sigma } from "lucide-react";
import type { CellPlugin, CellValue, ColumnDef } from "../../types";
import type { FormulaColumnConfig } from "@tau/shared/database-types";
import {
  formatScalar,
  formulaErrorText,
  formulaConfigOf,
  formulaEnumOfColumn,
  formulaTagColor,
  isFormulaCell,
  type Scalar,
} from "../../core/formula";
import { formulaFieldModel } from "./model";
import FormulaConfigPanel, { validateFormulaConfig } from "./ConfigPanel";
import SelectList from "../../views/TableView/components/SelectList";
import {
  SCALAR_FILTERS,
  compareScalars,
  createScalarFilterEditor,
  derivedScalarOf as scalarOf,
} from "./scalarField";

const outputOf = (column: ColumnDef) => formulaConfigOf(column).output;

const Renderer: React.FC<{ value: CellValue; column: ColumnDef }> = memo(({ value, column }) => {
  const { t } = useDatabaseI18n();
  const error = isFormulaCell(value)
    ? value.diagnostic
      ? formulaErrorText(value.diagnostic, t)
      : value.error
    : undefined;
  const output = outputOf(column);
  const text = error ? "—" : formatScalar(scalarOf(value), output);
  const color = error ? null : formulaTagColor(column, scalarOf(value));
  if (color)
    return (
      <div className="flex h-full w-full items-center px-2">
        <SelectList options={[{ id: text, name: text, color }]} />
      </div>
    );
  return (
    <div
      className={`text-tau-body box-border flex h-full w-full items-center overflow-hidden px-2 py-2 [[data-row-height=medium]_&]:items-start [[data-row-height=tall]_&]:items-start [[data-row-height=tall]_&]:py-1 ${error ? "text-ink-3" : ""} ${output === "number" ? "tabular-nums" : ""}`}
      title={error}
    >
      <span className="block w-full overflow-hidden text-ellipsis whitespace-nowrap [[data-row-height=medium]_&]:line-clamp-[var(--table-text-lines,2)] [[data-row-height=medium]_&]:max-h-[var(--table-text-max-height,none)] [[data-row-height=medium]_&]:leading-[1.45] [[data-row-height=medium]_&]:break-words [[data-row-height=medium]_&]:whitespace-normal [[data-row-height=tall]_&]:line-clamp-[var(--table-text-lines,4)] [[data-row-height=tall]_&]:max-h-[var(--table-text-max-height,none)] [[data-row-height=tall]_&]:leading-[1.45] [[data-row-height=tall]_&]:break-words [[data-row-height=tall]_&]:whitespace-normal">
        {text}
      </span>
    </div>
  );
});
Renderer.displayName = "FormulaRenderer";

/**
 * 公式列：值由其他列派生（见 core/formula/derive），只读、不落库。
 * 筛选 / 排序 / 搜索 / 分组按公式结果类型工作。
 */
const FormulaPlugin: CellPlugin<FormulaColumnConfig> = {
  type: formulaFieldModel.type,
  name: "公式",
  editable: false,
  model: formulaFieldModel,
  Renderer,
  Editor: createScalarFilterEditor(outputOf),
  Icon: ({ className }) => <Sigma className={className} />,
  ConfigPanel: FormulaConfigPanel,
  validateConfig: validateFormulaConfig,
  valueType: formulaFieldModel.valueType,
  toScalar: formulaFieldModel.toScalar,
  formatScalar: (value, column) => formatScalar(value, outputOf(column)),
  beforeSave: () => undefined,
  filters: column => SCALAR_FILTERS[outputOf(column) ?? "text"] ?? [],
  sort: ({ a, b, direction, column }) => {
    // 枚举按情况顺序排，与单选按选项顺序一致
    const order = formulaEnumOfColumn(column);
    const rank = (value: Scalar) => {
      const index = order && typeof value === "string" ? order.indexOf(value) : -1;
      return index < 0 ? value : index;
    };
    return compareScalars(rank(scalarOf(a)), rank(scalarOf(b)), direction);
  },
  search: (searchValue, cellValue, column) =>
    Boolean(searchValue) &&
    formatScalar(scalarOf(cellValue), outputOf(column)).includes(searchValue),
  getGroupKey: (row, column) => formatScalar(scalarOf(row[column.id]), outputOf(column)),
};

export default FormulaPlugin;
