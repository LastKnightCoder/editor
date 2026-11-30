import React from "react";
import { ListChecks, PanelRight, Rows3 } from "lucide-react";
import { CellPlugin, CellValue, ColumnDef, RowData } from "../../types";
import { useMemoizedFn } from "ahooks";
import { Tooltip } from "@tau/ui";
import { useDatabaseI18n } from "../../i18n";
import { useDatabaseSlots, type RowDetailForm } from "../../DatabaseHostContext";

// 入口图标随详情形态：正文详情、任务面板、只有字段
const FORM_ICON: Record<RowDetailForm, typeof PanelRight> = {
  body: PanelRight,
  panel: ListChecks,
  fields: Rows3,
};

const PrimaryColumnRenderer: React.FC<{
  value: CellValue;
  plugin: CellPlugin<unknown>;
  column: ColumnDef;
  theme: "light" | "dark";
  readonly: boolean;
  onCellValueChange: (newValue: CellValue) => void;
  className?: string;
  row?: RowData;
  onOpenDetail?: (row: RowData) => void;
}> = ({ value, plugin, column, theme, readonly, onCellValueChange, row, onOpenDetail }) => {
  const Renderer = plugin.Renderer;
  const { t } = useDatabaseI18n();
  const { rowDetail } = useDatabaseSlots();
  const form = rowDetail?.useForm?.(row?.id ?? "") ?? "body";
  const Icon = FORM_ICON[form];
  const handleOpenDetail = useMemoizedFn((e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (row && onOpenDetail) {
      onOpenDetail(row);
    }
  });

  return (
    <div className="relative flex h-full w-full items-center">
      <div className="h-full min-w-0 flex-1">
        <Renderer
          value={value}
          column={column}
          theme={theme}
          readonly={readonly}
          onCellValueChange={onCellValueChange}
        />
      </div>
      <div
        className="bg-surface-hover text-ink-2 rounded-tau-sm absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-1 px-1.5 py-1"
        onDoubleClick={e => {
          e.stopPropagation();
          e.preventDefault();
        }}
      >
        <Tooltip content={t("row.detailTitle")} delay={1000}>
          <button
            type="button"
            aria-label={t("row.detailTitle")}
            onClick={handleOpenDetail}
            className="hover:text-ink-1"
          >
            <Icon className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </Tooltip>
      </div>
    </div>
  );
};

export default PrimaryColumnRenderer;
