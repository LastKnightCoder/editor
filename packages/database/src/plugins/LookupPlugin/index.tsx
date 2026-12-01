import React from "react";
import { CornerDownRight } from "lucide-react";
import type { LookupColumnConfig } from "@tau/shared/database-types";
import type { CellPlugin } from "../../types";
import { formatScalar } from "../../core/formula";
import { lookupValueType } from "../../core/relations";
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
  filters: column => SCALAR_FILTERS[lookupValueType(column)],
  sort: ({ a, b, direction }) => compareScalars(derivedScalarOf(a), derivedScalarOf(b), direction),
  search: (searchValue, cellValue, column) =>
    Boolean(searchValue) &&
    formatScalar(derivedScalarOf(cellValue), lookupValueType(column)).includes(searchValue),
  getGroupKey: (row, column) =>
    formatScalar(derivedScalarOf(row[column.id]), lookupValueType(column)),
};

export default LookupPlugin;
