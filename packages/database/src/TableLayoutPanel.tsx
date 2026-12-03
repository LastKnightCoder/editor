import { memo } from "react";
import { Pin } from "lucide-react";
import { cn } from "@tau/ui";
import type { TableRowHeight } from "./types";
import { MAX_FROZEN_COLUMNS, TABLE_ROW_HEIGHTS } from "./core/tableHighlight";
import { useDatabaseI18n } from "./i18n";

interface TableLayoutPanelProps {
  rowHeight: TableRowHeight;
  frozenColumnCount: number;
  visibleColumnCount: number;
  onRowHeightChange: (rowHeight: TableRowHeight) => void;
  onFrozenColumnCountChange: (count: number) => void;
}

const RowHeightGlyph = ({ height }: { height: TableRowHeight }) => {
  const lineCount = height === "compact" ? 1 : height === "medium" ? 2 : 3;
  return (
    <span aria-hidden="true" className="flex w-5 flex-col gap-[3px]">
      {Array.from({ length: lineCount }, (_, index) => (
        <span
          key={index}
          className={cn(
            "h-[2px] rounded-full bg-current",
            index === lineCount - 1 && lineCount > 1 ? "w-3.5 opacity-70" : "w-5"
          )}
        />
      ))}
    </span>
  );
};

const TableLayoutPanel: React.FC<TableLayoutPanelProps> = memo(
  ({
    rowHeight,
    frozenColumnCount,
    visibleColumnCount,
    onRowHeightChange,
    onFrozenColumnCountChange,
  }) => {
    const { t } = useDatabaseI18n();
    const freezeOptions = Array.from({ length: MAX_FROZEN_COLUMNS + 1 }, (_, i) => i);

    return (
      <div className="text-ink-1 flex w-[296px] flex-col gap-3 p-3">
        <div className="flex flex-col gap-2">
          <span className="text-tau-meta text-ink-1 font-semibold">{t("table.layout.title")}</span>
          <div
            className="grid grid-cols-3 gap-1.5"
            role="radiogroup"
            aria-label={t("table.layout.title")}
          >
            {TABLE_ROW_HEIGHTS.map(option => {
              const selected = rowHeight === option;
              return (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onRowHeightChange(option)}
                  className={cn(
                    "ease-tau-out rounded-tau-sm flex cursor-pointer flex-col items-start gap-1.5 border px-2.5 py-2 text-left transition-colors duration-[160ms]",
                    selected
                      ? "border-accent bg-accent-soft text-accent-text"
                      : "border-line-2 bg-surface text-ink-2 hover:border-line-1 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  <RowHeightGlyph height={option} />
                  <span className="text-tau-sm leading-tight font-medium">
                    {t(`table.rowHeight.${option}` as const)}
                  </span>
                  <span
                    className={cn(
                      "text-[10.5px] leading-tight",
                      selected ? "text-accent-text/80" : "text-ink-3"
                    )}
                  >
                    {t(`table.rowHeight.${option}Hint` as const)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="border-line-2 border-t" />

        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center gap-1.5">
              <Pin className="text-ink-3 size-3.5" strokeWidth={1.75} />
              <span className="text-tau-meta text-ink-1 font-semibold">
                {t("table.freeze.title")}
              </span>
            </div>
            <span className="text-tau-micro text-ink-3">{t("table.freeze.hint")}</span>
          </div>
          <div
            className="bg-hover rounded-tau-sm grid grid-cols-4 gap-0.5 p-0.5"
            role="radiogroup"
            aria-label={t("table.freeze.title")}
          >
            {freezeOptions.map(count => {
              const selected = frozenColumnCount === count;
              const disabled = count > 0 && count > visibleColumnCount;
              return (
                <button
                  key={count}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={disabled}
                  onClick={() => onFrozenColumnCountChange(count)}
                  className={cn(
                    "text-tau-sm ease-tau-out h-7 cursor-pointer rounded-[6px] px-1.5 transition-colors duration-[160ms] disabled:cursor-not-allowed disabled:opacity-40",
                    selected
                      ? "bg-surface text-ink-1 shadow-card font-medium"
                      : "text-ink-2 hover:text-ink-1"
                  )}
                >
                  {count === 0 ? t("table.freeze.none") : t("table.freeze.columns", { count })}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }
);

TableLayoutPanel.displayName = "TableLayoutPanel";

export default TableLayoutPanel;
