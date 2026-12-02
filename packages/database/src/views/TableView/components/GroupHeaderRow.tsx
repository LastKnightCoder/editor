import React, { memo, useMemo } from "react";
import {
  CalendarDays,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  MoreHorizontal,
  Plus,
} from "lucide-react";
import { Menu, Tooltip, cn } from "@tau/ui";
import type PluginManager from "../../../PluginManager";
import type { AggregateOp, CellValue, ColumnDef, FooterSpec, RowData } from "../../../types";
import type { RowGroup } from "../../types";
import {
  AGGREGATE_LABELS,
  evaluateFooter,
  formatScalar,
  type FormulaContext,
} from "../../../core/formula";
import type { AggregateRegistry } from "../../../core/formula/aggregateRegistry";
import { useDatabaseI18n } from "../../../i18n";

const emptyOnCellChange = () => {
  // no-op
};

const isBuiltinOp = (op: string): op is AggregateOp => op in AGGREGATE_LABELS;

export interface GroupHeaderRowProps {
  group: RowGroup;
  column: ColumnDef;
  columnValue: CellValue;
  collapsed: boolean;
  /** 展开组后下一组表头上方的呼吸留白（16px） */
  spaced: boolean;
  columns: ColumnDef[];
  columnOrder: string[];
  columnWidths: Record<string, number>;
  footer: Record<string, FooterSpec> | undefined;
  formulaContext: FormulaContext;
  aggregateRegistry: AggregateRegistry;
  pluginManager: PluginManager;
  theme: "light" | "dark";
  canAddRow: boolean;
  onToggleCollapse: (groupKey: string) => void;
  onCollapseAll: () => void;
  onExpandAll: () => void;
  onAddRowInGroup?: (group: RowGroup) => void;
}

/**
 * 分组表头：纯纸底 + 组间留白分层；左侧吸左渲染折叠箭头、分组值、等宽计数及悬停 +/⋯；
 * 右侧列位自动跟随 viewConfig.footer 对齐渲染本组实时小计，按 [group.rows, footer] 记忆化求值。
 */
const GroupHeaderRow: React.FC<GroupHeaderRowProps> = memo(
  ({
    group,
    column,
    columnValue,
    collapsed,
    spaced,
    columns,
    columnOrder,
    columnWidths,
    footer,
    formulaContext,
    aggregateRegistry,
    pluginManager,
    theme,
    canAddRow,
    onToggleCollapse,
    onCollapseAll,
    onExpandAll,
    onAddRowInGroup,
  }) => {
    const { t } = useDatabaseI18n();
    const isEmpty = Boolean(group.empty);
    const Renderer = pluginManager.getPlugin(column.type)?.Renderer;

    const columnMap = useMemo(() => new Map(columns.map(col => [col.id, col])), [columns]);

    // 汇总与控制区使用独立高度槽，首列也参与求值。
    const subtotals = useMemo(() => {
      if (!footer) return null;
      const entries = new Map<string, { label: string; text: string; title?: string }>();
      columnOrder.forEach(columnId => {
        const spec = footer[columnId];
        if (!spec) return;
        const col = columnMap.get(columnId);
        if (!col) return;
        const result = evaluateFooter(
          columnId,
          spec,
          group.rows as RowData[],
          formulaContext,
          aggregateRegistry
        );
        if (!result.ok) {
          entries.set(columnId, { label: "", text: "—", title: result.error.message });
          return;
        }
        const computed = result.value;
        if (computed.kind === "unregistered") return;
        const label =
          spec.kind === "expr"
            ? t("table.footer.formula")
            : isBuiltinOp(spec.op)
              ? t(`formula.agg.${spec.op}` as const)
              : (aggregateRegistry.get(spec.op)?.label ?? "");
        if (!label) return;
        let text = "—";
        if (computed.value !== null) {
          if (computed.kind === "expr") text = formatScalar(computed.value, computed.valueType);
          else if (computed.kind === "count") text = String(computed.value);
          else {
            const fmt = pluginManager.getPlugin(col.type)?.formatScalar;
            text = fmt ? fmt(computed.value, col) : formatScalar(computed.value, "number");
          }
        }
        entries.set(columnId, { label, text });
      });
      return entries.size > 0 ? entries : null;
    }, [
      footer,
      columnOrder,
      columnMap,
      group.rows,
      formulaContext,
      aggregateRegistry,
      pluginManager,
      t,
    ]);

    const groupLabelNode = (() => {
      if (isEmpty) {
        return <span className="text-ink-3 text-tau-sm italic">{t("table.group.empty")}</span>;
      }
      if (column.type === "date") {
        return (
          <span className="text-ink-1 text-tau-sm inline-flex items-center gap-1.5 font-medium">
            <CalendarDays className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.75} />
            <span>{group.label}</span>
          </span>
        );
      }
      if (Renderer) {
        return (
          <div className="pointer-events-none flex max-w-[260px] min-w-0 items-center overflow-hidden [&>div]:px-0">
            <Renderer
              value={columnValue}
              column={column}
              theme={theme}
              readonly
              onCellValueChange={emptyOnCellChange}
            />
          </div>
        );
      }
      return <span className="text-ink-1 text-tau-sm font-medium">{group.label}</span>;
    })();

    return (
      <div
        className={cn(
          "group/ghdr bg-surface relative flex w-full min-w-max flex-col justify-end",
          spaced ? "h-[56px] pt-4" : "h-10"
        )}
      >
        <div
          className={cn(
            "relative flex h-10 w-full min-w-max flex-col justify-center border-b",
            collapsed ? "border-line-2" : "border-line-1"
          )}
        >
          {/* 左侧吸左控制区：折叠箭头 + 分组值 + 等宽计数 + 悬停添加与操作 */}
          <div
            className={cn(
              "bg-surface sticky left-0 z-[2] flex w-fit max-w-[min(420px,100%)] shrink-0 self-start items-center gap-1.5 pr-3 pl-2",
              subtotals ? "mb-[18px] h-[22px]" : "h-full"
            )}
          >
            <button
              type="button"
              onClick={() => onToggleCollapse(group.key)}
              aria-expanded={!collapsed}
              title={isEmpty ? t("table.group.empty") : group.label}
              className="hover:bg-hover flex min-w-0 cursor-pointer items-center gap-1.5 overflow-hidden rounded-[7px] pr-2 pl-1 transition-colors"
            >
              <span
                className={cn(
                  "text-ink-3 group-hover/ghdr:text-ink-2 grid size-[18px] shrink-0 place-items-center transition-transform duration-150",
                  collapsed && "-rotate-90"
                )}
              >
                <ChevronDown className="size-3.5" strokeWidth={1.75} />
              </span>
              {groupLabelNode}
              <span className="text-ink-3 pl-0.5 font-mono text-[12px] tabular-nums">
                {group.rows.length}
              </span>
            </button>

            {canAddRow && onAddRowInGroup && (
              <Tooltip content={t("table.group.addRow")}>
                <button
                  type="button"
                  aria-label={t("table.group.addRow")}
                  onClick={event => {
                    event.stopPropagation();
                    onAddRowInGroup(group);
                  }}
                  className="text-ink-3 hover:bg-accent-soft hover:text-accent-text grid size-[22px] shrink-0 cursor-pointer place-items-center rounded-md opacity-0 transition-opacity group-hover/ghdr:opacity-100 focus-visible:opacity-100"
                >
                  <Plus className="size-3.5" strokeWidth={1.75} />
                </button>
              </Tooltip>
            )}

            <Menu
              align="start"
              trigger={
                <button
                  type="button"
                  title={t("table.group.actions")}
                  aria-label={t("table.group.actions")}
                  onClick={event => event.stopPropagation()}
                  className="text-ink-3 hover:bg-hover hover:text-ink-1 grid size-[22px] shrink-0 cursor-pointer place-items-center rounded-md opacity-0 transition-opacity group-hover/ghdr:opacity-100 focus-visible:opacity-100"
                >
                  <MoreHorizontal className="size-3.5" strokeWidth={1.75} />
                </button>
              }
            >
              <Menu.Item onSelect={() => onToggleCollapse(group.key)}>
                {collapsed ? t("table.group.expand") : t("table.group.collapse")}
              </Menu.Item>
              <Menu.Separator />
              <Menu.Item onSelect={onCollapseAll}>
                <span className="flex items-center gap-2">
                  <ChevronsDownUp className="text-ink-2 size-3.5" strokeWidth={1.75} />
                  <span>{t("table.group.collapseAll")}</span>
                </span>
              </Menu.Item>
              <Menu.Item onSelect={onExpandAll}>
                <span className="flex items-center gap-2">
                  <ChevronsUpDown className="text-ink-2 size-3.5" strokeWidth={1.75} />
                  <span>{t("table.group.expandAll")}</span>
                </span>
              </Menu.Item>
            </Menu>
          </div>

          {/* 小计沿列宽横向滚动，与吸左控制区分开占位。 */}
          {subtotals && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-[18px] w-full min-w-max flex-row">
              <div className="w-[52px] min-w-[52px] shrink-0" />
              {columnOrder.map(columnId => {
                const width = columnWidths[columnId] || 200;
                const item = subtotals.get(columnId);
                return (
                  <div
                    key={columnId}
                    data-group-subtotal={columnId}
                    style={{ width: `${width}px`, minWidth: `${width}px`, maxWidth: `${width}px` }}
                    className="flex h-full items-center justify-end gap-1.5 overflow-hidden px-2.5 text-[12px] whitespace-nowrap"
                  >
                    {item && (
                      <>
                        <span className="text-ink-3 truncate text-[11px]">{item.label}</span>
                        <span
                          className="text-ink-2 truncate font-mono tabular-nums"
                          title={item.title}
                        >
                          {item.text}
                        </span>
                      </>
                    )}
                  </div>
                );
              })}
              <div className="w-[40px] min-w-[40px] shrink-0" />
            </div>
          )}
        </div>
      </div>
    );
  }
);

GroupHeaderRow.displayName = "GroupHeaderRow";

export default GroupHeaderRow;
