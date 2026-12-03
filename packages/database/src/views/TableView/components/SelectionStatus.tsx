import { useMemo, useRef } from "react";
import { Pencil } from "lucide-react";
import type PluginManager from "../../../PluginManager";
import type { CellRange } from "../../../core/selection";
import { acceptsCellText } from "../../../core/cells";
import { createFormulaContext, formatScalar } from "../../../core/formula";
import { useDatabaseStore } from "../../../hooks";
import { useDatabaseI18n } from "../../../i18n";

const kbdClass =
  "text-ink-2 ring-line-1 rounded-[5px] px-1.5 font-mono text-[11px] ring-1 ring-inset";

/** 多格选区的状态行：大小、单个数字列的求和与平均、单列多格快捷改值入口与快捷键；没有选区时不渲染 */
const SelectionStatus = ({
  range,
  pluginManager,
  readonly = false,
  onQuickBatchEdit,
}: {
  range: CellRange | null;
  pluginManager: PluginManager;
  readonly?: boolean;
  onQuickBatchEdit?: (anchor: HTMLElement) => void;
}) => {
  const { t } = useDatabaseI18n();
  const quickBtnRef = useRef<HTMLButtonElement>(null);
  const { columns, rows } = useDatabaseStore(state => ({
    columns: state.columns,
    rows: state.projection.rows,
  }));

  const singleEditableColumn = useMemo(() => {
    if (readonly || !range || range.columnIds.length !== 1 || range.rowIds.length <= 1) return null;
    const col = columns.find(column => column.id === range.columnIds[0]);
    if (!col || !acceptsCellText(col, pluginManager)) return null;
    return col;
  }, [readonly, range, columns, pluginManager]);

  const summary = useMemo(() => {
    if (!range) return null;
    const numeric = range.columnIds
      .map(id => columns.find(column => column.id === id))
      .filter(column => column && pluginManager.getValueType(column) === "number");
    if (numeric.length !== 1 || !numeric[0]) return null;
    const column = numeric[0];
    const ref = createFormulaContext(columns, pluginManager).resolveColumn(column.id);
    if (!ref) return null;
    const ids = new Set(range.rowIds);
    const values = rows
      .filter(row => ids.has(row.id))
      .map(row => ref.read(row))
      .filter((value): value is number => typeof value === "number");
    if (!values.length) return null;
    const sum = values.reduce((total, value) => total + value, 0);
    return {
      title: column.title,
      sum: formatScalar(sum, "number"),
      avg: formatScalar(sum / values.length, "number"),
    };
  }, [range, columns, rows, pluginManager]);

  if (!range) return null;

  return (
    <div
      onMouseDown={event => event.stopPropagation()}
      className="text-ink-3 text-tau-meta sticky left-0 flex h-8 w-fit max-w-full items-center gap-3.5 px-2.5 select-none"
    >
      <span>
        {t("selection.size", { rows: range.rowIds.length, columns: range.columnIds.length })}
      </span>
      {summary && (
        <span>
          {t("selection.summary", { column: summary.title, sum: summary.sum, avg: summary.avg })}
        </span>
      )}
      {singleEditableColumn && onQuickBatchEdit && (
        <button
          ref={quickBtnRef}
          type="button"
          onClick={() => {
            if (quickBtnRef.current) onQuickBatchEdit(quickBtnRef.current);
          }}
          className="bg-accent-soft text-accent-text hover:bg-accent/20 inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-[12px] font-medium transition-colors"
        >
          <Pencil className="size-3" strokeWidth={1.75} />
          <span>{t("batch.editCells", { count: range.rowIds.length })}</span>
        </button>
      )}
      <span className="flex items-center gap-1">
        <kbd className={kbdClass}>⌘C</kbd>
        {t("selection.copy")}
      </span>
      <span className="flex items-center gap-1">
        <kbd className={kbdClass}>⌘V</kbd>
        {t("selection.paste")}
      </span>
      <span className="flex items-center gap-1">
        <kbd className={kbdClass}>⌫</kbd>
        {t("selection.clear")}
      </span>
    </div>
  );
};

export default SelectionStatus;
