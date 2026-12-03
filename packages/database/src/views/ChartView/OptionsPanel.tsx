import React, { useMemo } from "react";
import { Select } from "@tau/ui";
import type { ChartViewConfig, ChartViewKind } from "../../types";
import type { ViewOptionsPanelProps } from "../types";
import { useDatabaseI18n } from "../../i18n";
import {
  CHART_VIEW_KINDS,
  chartDimensionPatch,
  changeChartKind,
  dateColumnsOf,
  dimensionColumnsOf,
  numericColumnsOf,
  resolveChartConfig,
} from "./aggregate";

const ChartOptionsPanel: React.FC<ViewOptionsPanelProps<ChartViewConfig>> = ({
  options,
  onChange,
  columns,
  pluginManager,
}) => {
  const { t } = useDatabaseI18n();
  const current = options ?? {};

  const resolved = resolveChartConfig(current, columns, pluginManager);
  const dimCols = useMemo(
    () =>
      resolved.kind === "scatter"
        ? numericColumnsOf(columns, pluginManager)
        : resolved.kind === "heatmap"
          ? dateColumnsOf(columns, pluginManager)
          : dimensionColumnsOf(columns),
    [columns, pluginManager, resolved.kind]
  );
  const numCols = useMemo(() => numericColumnsOf(columns, pluginManager), [columns, pluginManager]);

  return (
    <div className="flex flex-col gap-3">
      <div>
        <label className="text-tau-meta text-ink-2 mb-1 block font-medium">
          {t("chart.config.kind")}
        </label>
        <Select
          size="sm"
          value={current.kind ?? "bar"}
          onValueChange={value => onChange(changeChartKind(current, value as ChartViewKind))}
          options={CHART_VIEW_KINDS.map(kind => ({
            value: kind,
            label: t(`chart.kind.${kind}` as const),
          }))}
        />
      </div>

      {dimCols.length > 0 && (
        <div>
          <label className="text-tau-meta text-ink-2 mb-1 block font-medium">
            {t(
              resolved.kind === "scatter"
                ? "chart.config.xAxisNumber"
                : resolved.kind === "heatmap"
                  ? "chart.config.dateColumn"
                  : "chart.config.dimension"
            )}
          </label>
          <Select
            size="sm"
            value={resolved.dimensionColumnId}
            onValueChange={value =>
              onChange({
                ...changeChartKind(current, resolved.kind),
                ...chartDimensionPatch(resolved.kind, value),
              })
            }
            placeholder={t("chart.config.autoSelect")}
            options={[
              { value: "", label: t("chart.config.autoSelect") },
              ...dimCols.map(col => ({ value: col.id, label: col.title })),
            ]}
          />
        </div>
      )}

      {numCols.length > 0 && (
        <div>
          <label className="text-tau-meta text-ink-2 mb-1 block font-medium">
            {t(
              resolved.kind === "scatter" ? "chart.config.yAxisNumber" : "chart.config.valueColumn"
            )}
          </label>
          <Select
            size="sm"
            value={
              (resolved.kind === "scatter"
                ? (current.scatterYColumnId ?? resolved.secondaryValueColumnId)
                : current.valueColumnId) ?? ""
            }
            onValueChange={value =>
              onChange(
                resolved.kind === "scatter"
                  ? { ...changeChartKind(current, "scatter"), scatterYColumnId: value }
                  : { ...current, valueColumnId: value || undefined }
              )
            }
            placeholder={t("chart.config.autoSelect")}
            options={[
              { value: "", label: t("chart.config.autoSelect") },
              ...numCols.map(col => ({ value: col.id, label: col.title })),
            ]}
          />
        </div>
      )}
    </div>
  );
};

export default ChartOptionsPanel;
