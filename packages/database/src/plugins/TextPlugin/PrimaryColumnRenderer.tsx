import React from "react";
import { FileText, ListChecks, PanelRight, Rows3 } from "lucide-react";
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
  const { rowDetail, hasRowBody } = useDatabaseSlots();
  const form = rowDetail?.useForm?.(row?.id ?? "") ?? "body";
  const Icon = FORM_ICON[form];
  const showBodyIndicator = Boolean(row && hasRowBody?.(row));

  const handleOpenDetail = useMemoizedFn((e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (row && onOpenDetail) {
      onOpenDetail(row);
    }
  });

  return (
    <div className="relative flex h-full w-full items-center">
      <div className="flex h-full min-w-0 flex-1 items-center">
        <div className="h-full min-w-0 flex-1">
          <Renderer
            value={value}
            column={column}
            theme={theme}
            readonly={readonly}
            onCellValueChange={onCellValueChange}
          />
        </div>
        {showBodyIndicator && (
          <Tooltip content={t("table.row.hasBody")} delay={400}>
            <button
              type="button"
              aria-label={t("table.row.hasBody")}
              onClick={handleOpenDetail}
              onMouseDown={e => e.stopPropagation()}
              className="text-ink-3 hover:text-ink-1 mr-2 inline-flex shrink-0 cursor-pointer items-center opacity-75 transition-opacity group-hover/row:opacity-0"
            >
              <FileText className="size-3" strokeWidth={1.75} />
            </button>
          </Tooltip>
        )}
      </div>
      {onOpenDetail && (
        <div
          className="pointer-events-none absolute top-1/2 right-1.5 z-[2] -translate-y-1/2 opacity-0 transition-opacity duration-150 group-hover/row:pointer-events-auto group-hover/row:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
          onDoubleClick={e => {
            e.stopPropagation();
            e.preventDefault();
          }}
        >
          <button
            type="button"
            aria-label={t("row.detailTitle")}
            onMouseDown={e => e.stopPropagation()}
            onClick={handleOpenDetail}
            className="bg-surface text-ink-2 hover:text-ink-1 ring-line-1 hover:ring-ink-3 inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[12px] shadow-xs ring-1 transition-colors ring-inset"
          >
            <Icon className="size-3" strokeWidth={1.75} />
            <span>{t("table.row.openShort")}</span>
          </button>
        </div>
      )}
    </div>
  );
};

export default PrimaryColumnRenderer;
