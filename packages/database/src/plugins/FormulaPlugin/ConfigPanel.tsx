import React, { useState } from "react";
import type { FieldConfigPanelProps, FieldConfigValidationContext } from "../../types";
import type { FormulaColumnConfig } from "@tau/shared/database-types";
import { createFormulaContext, exprToSource } from "../../core/formula";
import FormulaBuilder from "../../components/FormulaBuilder";
import { checkFormula, type Draft } from "../../components/FormulaBuilder/check";
import { useDatabaseI18n } from "../../i18n";

const labelClass = "text-tau-meta font-medium text-ink-2";

/** 保存前的草稿配置可能携带未通过语法解析的 parseError（仅编辑器态短暂存在） */
type FormulaDraftConfig = Partial<FormulaColumnConfig> & {
  __parseError?: string | null;
};

/** 公式字段的配置面板：编辑器草稿实时解析并写回 { expr, output }，保存时再整体校验 */
const FormulaConfigPanel: React.FC<FieldConfigPanelProps<FormulaColumnConfig>> = ({
  config,
  onChange,
  onSubmit,
  column,
  columns,
  rows,
  pluginManager,
  title,
  error,
  setError,
}) => {
  const { t } = useDatabaseI18n();
  const [source, setSource] = useState(() => {
    const expr = column?.type === "formula" ? column.config?.expr : undefined;
    if (!expr) return "";
    const ctx = createFormulaContext(columns, pluginManager);
    return exprToSource(expr, columns, ctx);
  });

  return (
    <div className="flex flex-col gap-1.5">
      <span className={labelClass}>{t("plugin.formula.label")}</span>
      <FormulaBuilder
        scope="row"
        onSubmit={onSubmit}
        source={source}
        onChange={next => {
          setSource(next.source);
          setError(null);
          const draft: FormulaDraftConfig = {
            expr: (next.expr ?? { kind: "hole" }) as FormulaColumnConfig["expr"],
            output: next.output ?? config?.output ?? "number",
            __parseError: next.parseError ?? null,
          };
          onChange(draft as FormulaColumnConfig);
        }}
        columns={columns}
        rows={rows}
        pluginManager={pluginManager}
        selfColumnId={column?.id}
        resultLabel={title}
        error={error}
      />
    </div>
  );
};

/** 保存前的完整校验：语法、空位、类型与成环 */
export function validateFormulaConfig(
  config: FormulaColumnConfig | undefined,
  ctx: FieldConfigValidationContext
): { ok: true; config: FormulaColumnConfig } | { ok: false; message: string } {
  const t = ctx.t;
  const draftConfig = config as FormulaDraftConfig | undefined;
  if (draftConfig?.__parseError) {
    return { ok: false, message: draftConfig.__parseError };
  }
  if (!config?.expr) {
    return { ok: false, message: t ? t("formula.check.selectFirst") : "请输入公式" };
  }
  const expr = config.expr as Draft;
  const check = checkFormula(
    expr,
    "row",
    ctx.columns,
    ctx.rows,
    ctx.pluginManager,
    ctx.column?.id,
    t
  );
  if (!check.ok || expr.kind === "hole") {
    return {
      ok: false,
      message: check.ok ? (t ? t("formula.check.incomplete") : "还有没填完的地方") : check.message,
    };
  }
  return { ok: true, config: { expr, output: check.output } };
}

/** 公式编辑器使用宽松弹窗宽度 */
const FormulaConfigPanelWithWidth = Object.assign(FormulaConfigPanel, { dialogWidth: 820 });

export default FormulaConfigPanelWithWidth;
