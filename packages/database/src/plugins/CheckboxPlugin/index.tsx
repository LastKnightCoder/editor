import React from "react";
import { CellPlugin, CellValue, ColumnDef } from "../../types";
import { Checkbox } from "@tau/ui";
import { SquareCheck } from "lucide-react";
import { checkboxFieldModel } from "./model";
import { useDatabaseI18n } from "../../i18n";

const Renderer: React.FC<{
  value: CellValue;
  column: ColumnDef;
  theme: "light" | "dark";
  readonly: boolean;
  onCellValueChange: (newValue: CellValue) => void;
}> = ({ value, readonly, onCellValueChange }) => {
  const { t } = useDatabaseI18n();
  const checkLabel = t("plugin.checkbox.check");
  const checked = Boolean(value);

  const handleToggle = () => {
    if (readonly) return;
    onCellValueChange(!checked);
  };

  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    handleToggle();
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
  };

  return (
    <div
      className="flex h-full w-full items-center px-2"
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      <Checkbox
        checked={checked}
        disabled={readonly}
        aria-label={checkLabel}
        onClick={event => event.stopPropagation()}
        onChange={event => onCellValueChange(event.target.checked)}
      />
    </div>
  );
};

const CheckboxPlugin: CellPlugin<unknown> = {
  type: checkboxFieldModel.type,
  model: checkboxFieldModel,
  name: "复选框",
  editable: false,
  capabilities: { boolean: true },
  valueType: checkboxFieldModel.valueType,
  Renderer,
  Icon: ({ className }) => <SquareCheck className={className} />,
  beforeSave: value => Boolean(value),
  afterLoad: checkboxFieldModel.afterLoad,
  getGroupKey: (row, column) => {
    return String(row[column.id]);
  },
  sort: params => {
    const { a, b, direction } = params;
    if (a === b) return 0;

    return direction === "asc" ? (a ? 1 : -1) : b ? 1 : -1;
  },
  search: (searchValue, cellValue) => {
    if (!searchValue) return false;
    const checked = Boolean(cellValue);
    const searchLower = searchValue.toLowerCase();
    const trueValues = ["是", "true", "1", "yes", "选中", "已选"];
    const falseValues = ["否", "false", "0", "no", "未选"];
    if (checked) {
      return trueValues.some(v => v.includes(searchLower));
    } else {
      return falseValues.some(v => v.includes(searchLower));
    }
  },
  filters: [
    {
      operator: "已选",
      label: "已选",
      requiresValue: false,
      filter: (_value, row, column) => Boolean(row[column.id]) === true,
    },
    {
      operator: "未选",
      label: "未选",
      requiresValue: false,
      filter: (_value, row, column) => Boolean(row[column.id]) === false,
    },
  ],
};

export default CheckboxPlugin;
