import React, { memo, useMemo, useState } from "react";
import { Button, Dialog, DialogBody, Menu } from "@tau/ui";
import type PluginManager from "../../../PluginManager";
import type { AggregateOp, ColumnDef, FooterSpec, RowData } from "../../../types";
import type { AggregateRegistry } from "../../../core/formula/aggregateRegistry";
import {
  AGGREGATE_LABELS,
  aggregatesFor,
  createFormulaContext,
  evaluateFooter,
  formatScalar,
  type FormulaContext,
} from "../../../core/formula";
import type { DatabaseAggregateDefinition } from "../../../core/formula/aggregateRegistry";
import { useDatabaseI18n } from "../../../i18n";
import FormulaBuilder from "../../../components/FormulaBuilder";
import { checkFormula, createFormContext } from "../../../components/FormulaBuilder/check";
import {
  exprToForm,
  formToExpr,
  hasHole,
  type FormulaForm,
} from "../../../components/FormulaBuilder/model";

interface FooterRowProps {
  formulaContext?: FormulaContext;
  columns: ColumnDef[];
  columnOrder: string[];
  columnWidths: Record<string, number>;
  /** 投影后（筛选后）的行 */
  rows: RowData[];
  footer: Record<string, FooterSpec> | undefined;
  pluginManager: PluginManager;
  /** 表尾聚合登记表：内置 9 个与扩展算子 */
  aggregateRegistry: AggregateRegistry;
  readonly: boolean;
  onChange: (columnId: string, spec: FooterSpec | null) => void;
}

const isBuiltinOp = (op: string): op is AggregateOp => op in AGGREGATE_LABELS;
const isCountKind = (definition: DatabaseAggregateDefinition) => definition.resultKind === "count";
const FORMULA_OPTION = "formula";

function formatResult(
  column: ColumnDef,
  spec: FooterSpec,
  rows: RowData[],
  ctx: FormulaContext,
  pluginManager: PluginManager,
  aggregateRegistry: AggregateRegistry
): { text: string; title?: string } {
  const result = evaluateFooter(column.id, spec, rows, ctx, aggregateRegistry);
  if (!result.ok) return { text: "—", title: result.error.message };
  const footer = result.value;
  // 算子未登记（扩展被移除）：显示为空，配置原样保留
  if (footer.kind === "unregistered") return { text: "" };
  if (footer.value === null) return { text: "—" };
  if (footer.kind === "expr") return { text: formatScalar(footer.value, footer.valueType) };
  if (footer.kind === "count") return { text: String(footer.value) };
  const format = pluginManager.getPlugin(column.type)?.formatScalar;
  return { text: format ? format(footer.value, column) : formatScalar(footer.value, "number") };
}

/** 表尾组合公式：叶子是各列的汇总，例如「小计 · 求和 × 汇率」 */
const FooterFormulaDialog: React.FC<{
  open: boolean;
  column: ColumnDef;
  spec: FooterSpec | undefined;
  columns: ColumnDef[];
  rows: RowData[];
  pluginManager: PluginManager;
  onClose: () => void;
  onSave: (spec: FooterSpec) => void;
}> = ({ open, column, spec, columns, rows, pluginManager, onClose, onSave }) => {
  const { t } = useDatabaseI18n();
  // 没有组合公式时从本列的汇总开始，用户再往后加项；公式只认内置算子
  const initial = (): FormulaForm => {
    if (spec?.kind === "expr")
      return exprToForm(spec.expr, undefined, createFormContext(columns, pluginManager, "footer"));
    const ctx = createFormulaContext(columns, pluginManager);
    const specOp = spec?.kind === "aggregate" && isBuiltinOp(spec.op) ? spec.op : undefined;
    const op = specOp ?? aggregatesFor(ctx.resolveColumn(column.id)?.valueType ?? null)[0];
    return { kind: "calc", terms: [{ value: { kind: "column", columnId: column.id, agg: op } }] };
  };
  const [form, setForm] = useState<FormulaForm>(initial);
  const [error, setError] = useState<string | null>(null);

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onClose()}
      onAfterClose={() => {
        setForm(initial());
        setError(null);
      }}
      title={t("table.footer.title")}
      context={column.title}
      width={880}
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              if (form?.kind === "unsupported" && spec?.kind === "expr") return onClose();
              const expr = formToExpr(form, "footer");
              if (hasHole(expr) || expr.kind === "hole") {
                setError(t("formula.check.incomplete"));
                return;
              }
              const check = checkFormula(expr, "footer", columns, rows, pluginManager);
              if (!check.ok) {
                setError(check.message);
                return;
              }
              onSave({ kind: "expr", expr });
            }}
          >
            {t("common.save")}
          </Button>
        </>
      }
    >
      <DialogBody>
        <FormulaBuilder
          scope="footer"
          value={form}
          onChange={next => {
            setForm(next);
            setError(null);
          }}
          columns={columns}
          rows={rows}
          pluginManager={pluginManager}
          error={error}
        />
      </DialogBody>
    </Dialog>
  );
};

const FooterCell: React.FC<{
  column: ColumnDef;
  columns: ColumnDef[];
  width: number;
  spec: FooterSpec | undefined;
  rows: RowData[];
  ctx: FormulaContext;
  pluginManager: PluginManager;
  aggregateRegistry: AggregateRegistry;
  readonly: boolean;
  onChange: FooterRowProps["onChange"];
}> = memo(
  ({
    column,
    columns,
    width,
    spec,
    rows,
    ctx,
    pluginManager,
    aggregateRegistry,
    readonly,
    onChange,
  }) => {
    const { t } = useDatabaseI18n();
    const [open, setOpen] = useState(false);
    const [formulaOpen, setFormulaOpen] = useState(false);
    const display = useMemo(
      () => (spec ? formatResult(column, spec, rows, ctx, pluginManager, aggregateRegistry) : null),
      [column, spec, rows, ctx, pluginManager, aggregateRegistry]
    );
    // 菜单按值类型过滤：内置保持「数值类 → 计数类」分组，扩展算子放最后一组
    const available = useMemo(
      () => aggregateRegistry.listFor(ctx.resolveColumn(column.id)?.valueType ?? null),
      [aggregateRegistry, ctx, column.id]
    );
    const builtin = available.filter(definition => isBuiltinOp(definition.op));
    const extension = available.filter(definition => !isBuiltinOp(definition.op));
    // 未登记算子（扩展被移除）：无 label，格内显示为空；内置算子经词典投影，扩展算子用注册 label
    const label = spec
      ? spec.kind === "expr"
        ? t("table.footer.formula")
        : isBuiltinOp(spec.op)
          ? t(`formula.agg.${spec.op}` as const)
          : (aggregateRegistry.get(spec.op)?.label ?? null)
      : null;

    const content = (
      <span className="flex min-w-0 items-baseline justify-end gap-1.5">
        {label && display ? (
          <>
            <span className="text-ink-3 text-tau-tiny shrink-0">{label}</span>
            <span className="text-ink-1 truncate tabular-nums" title={display.title}>
              {display.text}
            </span>
          </>
        ) : (
          <span className="text-ink-3 opacity-0 transition-opacity group-hover/footer:opacity-100">
            {t("table.footer.aggregate")}
          </span>
        )}
      </span>
    );

    const radio = (definition: DatabaseAggregateDefinition) => (
      <Menu.RadioItem key={definition.op} value={definition.op}>
        {isBuiltinOp(definition.op) ? t(`formula.agg.${definition.op}` as const) : definition.label}
      </Menu.RadioItem>
    );

    return (
      <div
        className="border-line-2 box-border flex h-9 items-center border-r px-1"
        style={{ width, minWidth: width, maxWidth: width }}
      >
        {readonly ? (
          display && <div className="text-tau-sm w-full px-2">{content}</div>
        ) : (
          <>
            <Menu
              align="end"
              open={open}
              onOpenChange={setOpen}
              trigger={
                <button
                  type="button"
                  className="text-tau-sm hover:bg-hover rounded-tau-sm flex h-7 w-full cursor-pointer items-center justify-end px-2 transition-colors"
                >
                  {content}
                </button>
              }
            >
              <Menu.RadioGroup
                value={spec ? (spec.kind === "expr" ? FORMULA_OPTION : spec.op) : "none"}
                onValueChange={value => {
                  setOpen(false);
                  if (value === FORMULA_OPTION) {
                    setFormulaOpen(true);
                    return;
                  }
                  onChange(column.id, value === "none" ? null : { kind: "aggregate", op: value });
                }}
              >
                <Menu.RadioItem value="none">{t("common.none")}</Menu.RadioItem>
                <Menu.Separator />
                {builtin.filter(definition => !isCountKind(definition)).map(radio)}
                {builtin.some(definition => !isCountKind(definition)) && <Menu.Separator />}
                {builtin.filter(isCountKind).map(radio)}
                {extension.length > 0 && <Menu.Separator />}
                {extension.map(radio)}
                <Menu.Separator />
                <Menu.RadioItem value={FORMULA_OPTION}>
                  {t("table.footer.formulaOption")}
                </Menu.RadioItem>
              </Menu.RadioGroup>
            </Menu>
            <FooterFormulaDialog
              open={formulaOpen}
              column={column}
              spec={spec}
              columns={columns}
              rows={rows}
              pluginManager={pluginManager}
              onClose={() => setFormulaOpen(false)}
              onSave={next => {
                onChange(column.id, next);
                setFormulaOpen(false);
              }}
            />
          </>
        )}
      </div>
    );
  }
);

/** 表尾汇总行：吸底、随列横向滚动；未配置的格悬停才显示「汇总」入口 */
const FooterRow: React.FC<FooterRowProps> = memo(
  ({
    formulaContext,
    columns,
    columnOrder,
    columnWidths,
    rows,
    footer,
    pluginManager,
    aggregateRegistry,
    readonly,
    onChange,
  }) => {
    const ctx = useMemo(
      () => formulaContext ?? createFormulaContext(columns, pluginManager),
      [formulaContext, columns, pluginManager]
    );
    if (readonly && !footer) return null;

    return (
      <div className="group/footer border-line-1 bg-surface sticky bottom-0 z-10 flex w-full min-w-max flex-row border-t">
        <div className="border-line-2 box-border h-9 w-[52px] min-w-[52px] border-r" />
        {columnOrder.map(columnId => {
          const column = columns.find(col => col.id === columnId);
          if (!column) return null;
          return (
            <FooterCell
              key={columnId}
              column={column}
              columns={columns}
              width={columnWidths[columnId] || 200}
              spec={footer?.[columnId]}
              rows={rows}
              ctx={ctx}
              pluginManager={pluginManager}
              aggregateRegistry={aggregateRegistry}
              readonly={readonly}
              onChange={onChange}
            />
          );
        })}
        <div className="w-[40px] min-w-[40px]" />
      </div>
    );
  }
);

export default FooterRow;
