import { CellPlugin } from "../../types";
import Renderer from "./components/Renderer";
import Editor from "./components/Editor";
import { numberFieldModel, numberText } from "./model";
import { parseNumber } from "./utils/numberUtils";
import NumberConfigPanel, { validateNumberConfig, type NumberConfigDraft } from "./ConfigPanel";
import { Hash } from "lucide-react";

const NumberPlugin: CellPlugin<NumberConfigDraft> = {
  type: numberFieldModel.type,
  model: numberFieldModel,
  name: "数字",
  editable: true,
  valueType: numberFieldModel.valueType,
  formatScalar: (value, column) => numberText(value, column),
  Renderer,
  Editor,
  Icon: ({ className }) => <Hash className={className} />,
  ConfigPanel: NumberConfigPanel,
  validateConfig: validateNumberConfig,

  beforeSave: value => {
    if (value === null || value === undefined) return null;
    return parseNumber(value);
  },

  afterLoad: value => {
    if (value === null || value === undefined) return null;
    return parseNumber(value);
  },

  getGroupKey: (row, column) => {
    return String(row[column.id]);
  },
  sort: params => {
    const { a, b, direction } = params;
    if (a === b) return 0;
    if (typeof a !== "number" || typeof b !== "number") return 0;

    return direction === "asc" ? a - b : b - a;
  },
  search: (searchValue, cellValue) => {
    if (cellValue === null || cellValue === undefined || !searchValue) return false;
    return String(cellValue).includes(searchValue);
  },
  filters: [
    {
      operator: "等于",
      label: "=",
      requiresValue: true,
      filter: (filterValue, row, column) => {
        const cellValue = row[column.id];
        if (typeof cellValue !== "number" || typeof filterValue !== "number") {
          return false;
        }
        return cellValue === filterValue;
      },
    },
    {
      operator: "大于",
      label: ">",
      requiresValue: true,
      filter: (filterValue, row, column) => {
        const cellValue = row[column.id];
        if (typeof cellValue !== "number" || typeof filterValue !== "number") {
          return false;
        }
        return cellValue > filterValue;
      },
    },
    {
      operator: "大于等于",
      label: ">=",
      requiresValue: true,
      filter: (filterValue, row, column) => {
        const cellValue = row[column.id];
        if (typeof cellValue !== "number" || typeof filterValue !== "number") {
          return false;
        }
        return cellValue >= filterValue;
      },
    },
    {
      operator: "小于",
      label: "<",
      requiresValue: true,
      filter: (filterValue, row, column) => {
        const cellValue = row[column.id];
        if (typeof cellValue !== "number" || typeof filterValue !== "number") {
          return false;
        }
        return cellValue < filterValue;
      },
    },
    {
      operator: "小于等于",
      label: "<=",
      requiresValue: true,
      filter: (filterValue, row, column) => {
        const cellValue = row[column.id];
        if (typeof cellValue !== "number" || typeof filterValue !== "number") {
          return false;
        }
        return cellValue <= filterValue;
      },
    },
    {
      operator: "为空",
      label: "为空",
      filter: (_filterValue, row, column) => {
        const cellValue = row[column.id];
        return cellValue === null || cellValue === undefined;
      },
    },
    {
      operator: "不为空",
      label: "不为空",
      filter: (_filterValue, row, column) => {
        const cellValue = row[column.id];
        return !(cellValue === null || cellValue === undefined);
      },
    },
  ],
};

export default NumberPlugin;
