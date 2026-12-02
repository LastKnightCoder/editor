import { CornerDownRight } from "lucide-react";
import type { LookupColumnConfig } from "@tau/shared/database-types";
import type { CellFilterDefinition, CellPlugin, ColumnDef } from "../../types";
import { formatScalar } from "../../core/formula";
import {
  isLookupCell,
  lookupConfigOf,
  lookupValueType,
  relationConfigOf,
  RELATION_TYPE,
} from "../../core/relations";
import { lookupFieldModel } from "./model";
import Renderer from "./Renderer";
import LookupConfigPanel, { validateLookupConfig } from "./ConfigPanel";
import {
  SCALAR_FILTERS,
  compareScalars,
  createScalarFilterEditor,
  derivedScalarOf,
} from "../FormulaPlugin/scalarField";

/**
 * 引用列：经本表的关联列读取目标表字段，值由投影派生（core/relations）、只读、不落库。
 * 筛选 / 排序 / 搜索 / 分组按结果值类型工作，可参与公式与表尾汇总。
 */
const LookupPlugin: CellPlugin<LookupColumnConfig> = {
  type: lookupFieldModel.type,
  name: "引用",
  editable: false,
  model: lookupFieldModel,
  Renderer,
  Editor: createScalarFilterEditor(lookupValueType),
  Icon: ({ className }) => <CornerDownRight className={className} />,
  ConfigPanel: LookupConfigPanel,
  validateConfig: validateLookupConfig,
  valueType: lookupFieldModel.valueType,
  toScalar: lookupFieldModel.toScalar,
  beforeSave: () => undefined,
  filters: (column, context) => {
    const scalarRules = SCALAR_FILTERS[lookupValueType(column)];
    if (!context) return scalarRules;
    const { columns, related, plugins } = context;
    const config = lookupConfigOf(column);
    const relation = columns.find(
      item => item.id === config.relationColumnId && item.type === RELATION_TYPE
    );
    const targetId = relation ? relationConfigOf(relation).targetTableId : undefined;
    const targetColumns =
      typeof targetId !== "number" || related.missing.has(targetId)
        ? undefined
        : targetId === related.selfId
          ? columns
          : related.tables.get(targetId)?.columns;
    const target = targetColumns?.find(item => item.id === config.targetColumnId);
    const dateTarget =
      (config.op ?? "show") === "show" && target && plugins.getValueType(target) === "date"
        ? target
        : undefined;
    // 目标尚未加载或已失效时，存量日期条件仍有规则，不能被投影当作无条件放行。
    const ruleColumn: ColumnDef = dateTarget ?? {
      id: column.id,
      title: column.title,
      type: "date",
      config: { isRange: true },
    };
    const dateRules = plugins
      .getFilterDefinitions(ruleColumn, { columns: targetColumns ?? [], related })
      .filter(rule => rule.requiresValue !== false)
      .map(rule => {
        const initialValue = rule.getInitialValue;
        return {
          ...rule,
          hidden: !dateTarget || rule.hidden,
          getInitialValue: initialValue ? () => initialValue(ruleColumn) : undefined,
          filter: (filterValue, row) => {
            const cell = row[column.id];
            if (!dateTarget || !isLookupCell(cell) || cell.error) return false;
            return cell.values.some(value =>
              rule.filter(
                filterValue,
                {
                  id: row.id,
                  [dateTarget.id]: plugins.transformAfterLoad(
                    dateTarget.type,
                    value,
                    dateTarget.config
                  ),
                },
                dateTarget
              )
            );
          },
        } satisfies CellFilterDefinition<unknown>;
      });
    if (!dateTarget) return [...scalarRules, ...dateRules];
    return [
      ...dateRules,
      ...SCALAR_FILTERS.date.filter(rule => rule.requiresValue === false),
      ...scalarRules
        .filter(rule => rule.requiresValue !== false)
        .map(rule => ({ ...rule, hidden: true })),
    ];
  },
  sort: ({ a, b, direction }) => compareScalars(derivedScalarOf(a), derivedScalarOf(b), direction),
  search: (searchValue, cellValue, column) =>
    Boolean(searchValue) &&
    formatScalar(derivedScalarOf(cellValue), lookupValueType(column)).includes(searchValue),
  getGroupKey: (row, column) =>
    formatScalar(derivedScalarOf(row[column.id]), lookupValueType(column)),
};

export default LookupPlugin;
