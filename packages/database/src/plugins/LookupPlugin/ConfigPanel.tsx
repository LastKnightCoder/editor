import React, { useMemo } from "react";
import { Select } from "@tau/ui";
import type { AggregateOp, LookupColumnConfig, LookupOp } from "@tau/shared/database-types";
import type {
  ColumnDef,
  FieldConfigPanelComponent,
  FieldConfigValidationContext,
} from "../../types";
import { aggregatesFor, formatScalar } from "../../core/formula";
import {
  LOOKUP_TYPE,
  RELATION_TYPE,
  deriveRelatedRows,
  isLookupCell,
  lookupValueType,
  primaryColumnOf,
  relationIdsOf,
} from "../../core/relations";
import { useDatabaseStore } from "../../hooks";
import { databaseFallbackT, useDatabaseI18n, type DatabaseT } from "../../i18n";
import { useRelationTarget } from "../RelationPlugin/useRelationTarget";
import { formatLookupNumber } from "./Renderer";

const COUNT_OPS: AggregateOp[] = ["countAll", "countNonEmpty", "countEmpty", "unique"];
const PREVIEW_ROWS = 5;
/** 尚无关联列时给目标钩子的占位，保证钩子调用次序稳定 */
const NO_RELATION: ColumnDef = { id: "", title: "", type: RELATION_TYPE };

const opLabel = (t: DatabaseT, op: LookupOp) => t(`lookup.op.${op}`);

/** 引用列配置：一句话「从 [关联列] 关联的行里，取 [字段]，[汇总方式]」，下方预览前几行的真实结果 */
const LookupConfigPanel: FieldConfigPanelComponent<LookupColumnConfig> = ({
  config,
  onChange,
  column,
  columns,
  rows,
  pluginManager,
  title,
  error,
  onSuggestTitle,
}) => {
  const { t } = useDatabaseI18n();
  const related = useDatabaseStore(state => state.related);
  const draft: Partial<LookupColumnConfig> = config ?? {};
  const op = draft.op ?? "show";
  const relations = columns.filter(item => item.type === RELATION_TYPE && item.id !== column?.id);
  const relation = relations.find(item => item.id === draft.relationColumnId);
  const target = useRelationTarget(relation ?? NO_RELATION);
  const fields = relation
    ? (target.table?.columns ?? []).filter(item => item.type !== LOOKUP_TYPE)
    : [];
  const field = fields.find(item => item.id === draft.targetColumnId);
  const numeric = field ? pluginManager.getValueType(field) === "number" : false;
  const allowed = new Set<LookupOp>(["show", ...aggregatesFor(numeric ? "number" : null)]);
  const update = (patch: Partial<LookupColumnConfig>) => {
    const next = { op, ...draft, ...patch } as LookupColumnConfig;
    onChange(next);
    const nextRelation = relations.find(item => item.id === next.relationColumnId);
    const nextField = target.table?.columns.find(item => item.id === next.targetColumnId);
    if (nextRelation && nextField)
      onSuggestTitle?.(
        [nextRelation.title, nextField.title, next.op === "show" ? "" : opLabel(t, next.op)]
          .filter(Boolean)
          .join(" · ")
      );
  };

  const preview = useMemo(() => {
    if (!relation || !field) return null;
    const draftColumn: ColumnDef = {
      id: column?.id ?? "__lookup_preview__",
      title: title || t("plugin.lookup.name"),
      type: LOOKUP_TYPE,
      config: { relationColumnId: relation.id, targetColumnId: field.id, op },
    };
    const previewColumns = [...columns.filter(item => item.id !== draftColumn.id), draftColumn];
    // 自关联时派生依赖全表，先整表派生再取前几行
    return deriveRelatedRows(rows, previewColumns, related, pluginManager)
      .slice(0, PREVIEW_ROWS)
      .map((row, index) => ({
        source: rows[index],
        value: row[draftColumn.id],
        column: draftColumn,
      }));
  }, [relation, field, op, column, columns, rows, related, pluginManager, title, t]);

  const primary = primaryColumnOf(columns);
  const ops: LookupOp[] = ["show", ...COUNT_OPS, "sum", "avg", "median", "min", "max"];

  return (
    <div className="border-line-1 flex flex-col gap-4 border-t pt-4">
      {relations.length === 0 ? (
        <p className="text-ink-3 text-tau-sm">{t("lookup.config.needRelation")}</p>
      ) : (
        <div className="text-ink-1 text-tau-body flex flex-wrap items-center gap-x-1.5 gap-y-2">
          <span>{t("lookup.config.from")}</span>
          <Select
            className="w-auto min-w-28"
            size="sm"
            matchTriggerWidth={false}
            options={relations.map(item => ({ value: item.id, label: item.title }))}
            value={draft.relationColumnId ?? null}
            onValueChange={relationColumnId =>
              update({ relationColumnId, targetColumnId: undefined as unknown as string })
            }
            placeholder={t("lookup.config.relationPlaceholder")}
          />
          <span>{t("lookup.config.take")}</span>
          <Select
            className="w-auto min-w-28"
            size="sm"
            matchTriggerWidth={false}
            searchable
            disabled={!relation}
            options={fields.map(item => ({ value: item.id, label: item.title }))}
            value={draft.targetColumnId ?? null}
            onValueChange={targetColumnId => {
              const nextField = fields.find(item => item.id === targetColumnId);
              const nextNumeric = nextField
                ? pluginManager.getValueType(nextField) === "number"
                : false;
              const keepOp = op === "show" || COUNT_OPS.includes(op as AggregateOp) || nextNumeric;
              update({ targetColumnId, op: keepOp ? op : "show" });
            }}
            placeholder={t("lookup.config.fieldPlaceholder")}
          />
          <span>{t("lookup.config.comma")}</span>
          <Select<LookupOp>
            className="w-auto min-w-24"
            size="sm"
            matchTriggerWidth={false}
            disabled={!field}
            options={ops.map(item => ({
              value: item,
              label: allowed.has(item) ? (
                opLabel(t, item)
              ) : (
                <span className="flex w-full justify-between gap-3">
                  <span>{opLabel(t, item)}</span>
                  <span className="text-ink-3 text-tau-meta">{t("lookup.config.numbersOnly")}</span>
                </span>
              ),
              disabled: !allowed.has(item),
              group:
                item === "show"
                  ? "show"
                  : COUNT_OPS.includes(item as AggregateOp)
                    ? "count"
                    : "number",
            }))}
            value={op}
            onValueChange={next => update({ op: next })}
          />
        </div>
      )}

      {preview && (
        <div className="ring-line-1 overflow-hidden rounded-lg ring-1 ring-inset">
          <div className="text-ink-3 text-tau-meta grid h-7 grid-cols-[1fr_1.6fr_88px] items-center px-3">
            <span>{primary?.title}</span>
            <span>{t("lookup.config.previewSource")}</span>
            <span className="text-right">{title || t("plugin.lookup.name")}</span>
          </div>
          {preview.map(({ source, value, column: draftColumn }) => {
            const sourceTitles = relationIdsOf(source[relation!.id]).flatMap(id => {
              const row = target.rowById.get(id);
              if (!row) return [];
              const text = pluginManager.getCellText(row[field!.id], field!);
              return [
                `${target.titleOf(row) || t("common.unnamed")}${op === "show" ? "" : ` ${text || t("lookup.config.emptyValue")}`}`,
              ];
            });
            const cell = isLookupCell(value) ? value : null;
            const result =
              cell && typeof cell.value === "number" && lookupValueType(draftColumn) === "number"
                ? formatLookupNumber(
                    cell.value,
                    draftColumn,
                    field,
                    pluginManager.getPlugin(field!.type)?.formatScalar
                  )
                : formatScalar(cell?.value ?? null, "text");
            return (
              <div
                key={source.id}
                className="border-line-2 text-tau-sm grid h-8 grid-cols-[1fr_1.6fr_88px] items-center border-t px-3"
              >
                <span className="truncate">
                  {primary ? pluginManager.getCellText(source[primary.id], primary) : ""}
                </span>
                <span className="text-ink-3 truncate">{sourceTitles.join(" · ")}</span>
                <span className={`truncate text-right tabular-nums ${result ? "" : "text-ink-3"}`}>
                  {result || t("lookup.config.emptyValue")}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {relation && field && (
        <p className="bg-hover text-ink-2 text-tau-sm rounded-lg px-3 py-2.5">
          {t(op === "show" ? "lookup.config.summaryShow" : "lookup.config.summaryAggregate", {
            column: title || t("plugin.lookup.name"),
            relation: relation.title,
            field: field.title,
            op: opLabel(t, op),
          })}
        </p>
      )}
      {error && <p className="text-danger text-tau-sm">{error}</p>}
    </div>
  );
};

export function validateLookupConfig(
  config: LookupColumnConfig | undefined,
  ctx: FieldConfigValidationContext
): { ok: true; config: LookupColumnConfig } | { ok: false; message: string } {
  const t = ctx.t ?? databaseFallbackT;
  const relation = ctx.columns.find(item => item.id === config?.relationColumnId);
  if (!config || !relation || relation.type !== RELATION_TYPE)
    return { ok: false, message: t("lookup.config.relationRequired") };
  if (!config.targetColumnId) return { ok: false, message: t("lookup.config.fieldRequired") };
  return { ok: true, config: { ...config, op: config.op ?? "show" } };
}

LookupConfigPanel.dialogWidth = 560;

export default LookupConfigPanel;
