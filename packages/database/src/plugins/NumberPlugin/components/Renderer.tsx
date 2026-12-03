import React, { memo } from "react";
import { CellValue, ColumnDef } from "../../../types";
import { numberText } from "../model";

interface NumberRendererProps {
  value: CellValue;
  column: ColumnDef;
}

const NumberRenderer: React.FC<NumberRendererProps> = memo(({ value, column }) => {
  const text = numberText(value, column);

  return (
    <div
      className={`box-border flex h-full w-full items-center overflow-hidden px-2 py-2 whitespace-nowrap tabular-nums [[data-row-height=medium]_&]:items-start [[data-row-height=tall]_&]:items-start [[data-table-cell]_&]:justify-end ${text.startsWith("-") ? "text-danger [[data-cell-highlight]_&]:text-inherit" : ""}`}
    >
      <span className="truncate">{text}</span>
    </div>
  );
});

export default NumberRenderer;
