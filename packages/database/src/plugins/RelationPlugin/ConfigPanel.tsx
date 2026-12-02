import React, { useEffect, useState } from "react";
import { Database as DatabaseIcon } from "lucide-react";
import { Input, Radio, RadioGroup, Select, Switch } from "@tau/ui";
import type { RelationColumnConfig } from "@tau/shared/database-types";
import type { FieldConfigPanelProps, FieldConfigValidationContext } from "../../types";
import { useDatabaseStore } from "../../hooks";
import { useRelationContext, type RelationTarget } from "../../RelationHostContext";
import { databaseFallbackT, useDatabaseI18n } from "../../i18n";

const labelClass = "text-tau-meta font-medium text-ink-2";

type Draft = Partial<RelationColumnConfig>;

/**
 * 关联列配置：目标表、每格数量、双向。目标表与双向只在新建时选择；
 * 已创建的列可改数量，换目标请新建列。
 */
const RelationConfigPanel: React.FC<FieldConfigPanelProps<RelationColumnConfig>> = ({
  config,
  onChange,
  column,
  error,
  onSuggestTitle,
}) => {
  const { t } = useDatabaseI18n();
  const { host } = useRelationContext();
  const selfId = useDatabaseStore(state => state.related.selfId);
  const [targets, setTargets] = useState<RelationTarget[] | null>(null);
  const draft: Draft = config ?? {};
  const creating = column?.type !== "relation";
  const limit = draft.limit ?? "many";
  const twoWay = creating ? draft.reverseTitle !== undefined : Boolean(draft.reverseColumnId);

  useEffect(() => {
    let cancelled = false;
    host
      ?.listTargets()
      .then(list => !cancelled && setTargets(list))
      .catch(() => !cancelled && setTargets([]));
    return () => {
      cancelled = true;
    };
  }, [host]);

  const selfTitle =
    targets?.find(item => item.id === selfId)?.title || t("relation.config.reverseFallback");
  const target = targets?.find(item => item.id === draft.targetTableId);
  const targetTitle = target?.title ?? "";
  const update = (patch: Draft) => onChange({ limit, ...draft, ...patch } as RelationColumnConfig);

  const options = (targets ?? []).map(item => ({
    value: item.id,
    label: (
      <span className="flex w-full items-center gap-2">
        <DatabaseIcon className="text-ink-3 size-3.5 flex-none" />
        <span className="min-w-0 flex-1 truncate">
          {item.id === selfId
            ? t("relation.config.selfTable", { title: item.title || t("common.unnamed") })
            : item.title || t("common.unnamed")}
        </span>
        <span className="text-ink-3 text-tau-meta">
          {t("relation.config.rows", { count: item.rowCount })}
        </span>
      </span>
    ),
    searchText: item.title,
  }));

  return (
    <div className="border-line-1 flex flex-col gap-4 border-t pt-4">
      <div className="flex flex-col gap-1.5">
        <span className={labelClass}>{t("relation.config.target")}</span>
        <Select<number>
          options={options}
          value={draft.targetTableId ?? null}
          onValueChange={targetId => {
            onSuggestTitle?.(targets?.find(item => item.id === targetId)?.title ?? "");
            update({
              targetTableId: targetId,
              // 双向默认开：首次选目标时带上对方列名
              ...(twoWay || draft.targetTableId === undefined
                ? { reverseTitle: draft.reverseTitle || selfTitle }
                : {}),
            });
          }}
          placeholder={
            targets === null ? t("relation.config.loading") : t("relation.config.targetPlaceholder")
          }
          searchable
          disabled={!creating || !host}
          status={error ? "error" : undefined}
        />
        {!creating && (
          <span className="text-ink-3 text-tau-meta">{t("relation.config.targetLocked")}</span>
        )}
      </div>

      <RadioGroup<"many" | "one">
        label={<span className={labelClass}>{t("relation.config.limit")}</span>}
        value={limit}
        onValueChange={next => update({ limit: next })}
      >
        <Radio
          value="many"
          label={t("relation.config.many")}
          description={t("relation.config.manyHint")}
        />
        <Radio
          value="one"
          label={t("relation.config.one")}
          description={t("relation.config.oneHint")}
        />
      </RadioGroup>

      <div className="flex flex-col gap-2">
        <Switch
          checked={twoWay}
          disabled={!creating || draft.targetTableId === undefined}
          onCheckedChange={next =>
            update({ reverseTitle: next ? draft.reverseTitle || selfTitle : undefined })
          }
          label={
            <span className="flex flex-col">
              <span>
                {t("relation.config.twoWay", {
                  table: targetTitle || t("relation.targetFallback"),
                })}
              </span>
              <span className="text-ink-3 text-tau-meta">{t("relation.config.twoWayHint")}</span>
            </span>
          }
        />
        {creating && twoWay && (
          <Input
            value={draft.reverseTitle ?? ""}
            onChange={event => update({ reverseTitle: event.target.value })}
            placeholder={t("relation.config.reverseTitle")}
            aria-label={t("relation.config.reverseTitle")}
          />
        )}
      </div>

      {draft.targetTableId !== undefined && (
        <p className="bg-hover text-ink-2 text-tau-sm rounded-lg px-3 py-2.5">
          {t(limit === "many" ? "relation.config.summaryMany" : "relation.config.summaryOne", {
            table: targetTitle || t("relation.targetFallback"),
          })}
          {twoWay &&
            t("relation.config.summaryReverse", {
              table: targetTitle || t("relation.targetFallback"),
              column: (creating ? draft.reverseTitle : "") || selfTitle,
            })}
        </p>
      )}
      {error && <p className="text-danger text-tau-sm">{error}</p>}
    </div>
  );
};

export function validateRelationConfig(
  config: RelationColumnConfig | undefined,
  ctx: FieldConfigValidationContext
): { ok: true; config: RelationColumnConfig } | { ok: false; message: string } {
  const t = ctx.t ?? databaseFallbackT;
  if (!config || typeof config.targetTableId !== "number")
    return { ok: false, message: t("relation.config.targetRequired") };
  const reverseTitle = config.reverseTitle?.trim();
  if (ctx.column?.type !== "relation" && config.reverseTitle !== undefined && !reverseTitle)
    return { ok: false, message: t("relation.config.reverseTitleRequired") };
  return {
    ok: true,
    config: {
      ...config,
      limit: config.limit ?? "many",
      ...(config.reverseTitle !== undefined ? { reverseTitle } : {}),
    },
  };
}

export default RelationConfigPanel;
