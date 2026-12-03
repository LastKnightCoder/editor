import React, { memo, useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  CalendarDays,
  CircleDot,
  Filter,
  Gauge,
  LayoutGrid,
  LineChart as LineChartIcon,
  PanelRightClose,
  PanelRightOpen,
  PieChart,
  Radar,
  TrendingUp,
  X,
} from "lucide-react";
import { Select, cn } from "@tau/ui";
import {
  BarChart,
  CalendarHeatmap,
  ChartEmptyState,
  ChartFrame,
  ComboChart,
  DonutChart,
  FunnelChart,
  LineChart,
  MetricCard,
  RadarChart,
  ScatterChart,
  Sparkline,
  TreemapChart,
  useChartTheme,
} from "@tau/ui/charts";
import type {
  ChartAggOp,
  ChartDateBucket,
  ChartSortMode,
  ChartViewConfig,
  ChartViewKind,
  RowData,
} from "../../types";
import type { DatabaseViewComponentProps } from "../types";
import { useDatabaseStore, useRowDetail } from "../../hooks";
import { getViewOptions } from "../../core/viewOptions";
import RowDetailModal from "../../components/RowDetailModal";
import { useDatabaseI18n } from "../../i18n";
import {
  CHART_AGG_OPS,
  CHART_DATE_BUCKETS,
  CHART_VIEW_KINDS,
  buildComboChartData,
  buildGroupedChartData,
  buildHeatmapChartData,
  buildKpiChartData,
  buildRadarChartData,
  buildScatterChartData,
  dateColumnsOf,
  dimensionColumnsOf,
  extractNumericValue,
  isDateColumn,
  numericColumnsOf,
  resolveChartConfig,
  chartDimensionPatch,
  changeChartKind,
} from "./aggregate";

const DRILL_PAGE_SIZE = 50;

const KIND_ICON: Record<ChartViewKind, typeof BarChart3> = {
  bar: BarChart3,
  line: LineChartIcon,
  combo: TrendingUp,
  donut: PieChart,
  scatter: CircleDot,
  radar: Radar,
  funnel: Filter,
  treemap: LayoutGrid,
  heatmap: CalendarDays,
  kpi: Gauge,
};

const ToggleSwitch = ({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) => (
  <div className="flex items-center justify-between gap-2 text-[12.5px]">
    <span className="text-ink-2">{label}</span>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-[18px] w-8 shrink-0 cursor-pointer rounded-full transition-colors",
        checked ? "bg-accent" : "bg-track"
      )}
    >
      <span
        className={cn(
          "bg-surface shadow-xs absolute top-0.5 left-0.5 block size-3.5 rounded-full transition-transform",
          checked && "translate-x-3.5"
        )}
      />
    </button>
  </div>
);

const ChartView: React.FC<DatabaseViewComponentProps> = memo(
  ({ pluginManager, theme, readonly, config, onRowDetailOpen, onRowDelete }) => {
    const { t } = useDatabaseI18n();
    const palette = useChartTheme();
    const { columns, projection, viewConfig, setViewOptions, deleteRow } = useDatabaseStore(
      state => ({
        columns: state.columns,
        projection: state.projection,
        viewConfig: state.viewConfig,
        setViewOptions: state.setViewOptions,
        deleteRow: state.deleteRow,
      })
    );

    const rows = projection.allRows;
    const canEditView = !readonly || Boolean(config?.allowViewEditing);

    const rawOptions = useMemo(
      () => getViewOptions<ChartViewConfig>(viewConfig, "chart") ?? {},
      [viewConfig]
    );
    const resolved = useMemo(
      () => resolveChartConfig(rawOptions, columns, pluginManager),
      [rawOptions, columns, pluginManager]
    );

    const [hiddenSeries, setHiddenSeries] = useState<Set<string>>(() => new Set());
    type Drill = { title: string; rows: RowData[] };
    const [drill, updateDrill] = useState<Drill | null>(null);
    const [drillPage, setDrillPage] = useState(0);
    const setDrill = (value: Drill | null) => {
      updateDrill(value);
      setDrillPage(0);
    };
    useEffect(() => {
      setDrill(null);
      setHiddenSeries(previous => (previous.size ? new Set() : previous));
    }, [
      rows,
      resolved.kind,
      resolved.dimensionColumnId,
      resolved.dateBucket,
      resolved.agg,
      resolved.valueColumnId,
      resolved.splitColumnId,
      resolved.secondaryValueColumnId,
    ]);

    const { detailRowId, openRowDetail, closeRowDetail } = useRowDetail(onRowDetailOpen);

    const updateOptions = (patch: Partial<ChartViewConfig>) => {
      if (!canEditView) return;
      let nextPatch = patch;
      if ("dimensionColumnId" in patch) {
        const { dimensionColumnId, ...rest } = patch;
        nextPatch = {
          ...rest,
          ...chartDimensionPatch(patch.kind ?? resolved.kind, dimensionColumnId),
        };
      }
      if (resolved.kind === "scatter" && "secondaryValueColumnId" in nextPatch) {
        const { secondaryValueColumnId, ...rest } = nextPatch;
        nextPatch = { ...rest, scatterYColumnId: secondaryValueColumnId };
      }
      setViewOptions("chart", {
        ...changeChartKind(rawOptions, patch.kind ?? resolved.kind),
        ...nextPatch,
      });
      if ("kind" in patch || "dimensionColumnId" in patch || "splitColumnId" in patch) {
        setHiddenSeries(new Set());
        setDrill(null);
      }
    };

    const toggleSeries = (key: string) => {
      setHiddenSeries(prev => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    };

    const labels = useMemo(
      () => ({
        empty: t("chart.emptyBucket"),
        yes: t("kanban.bucket.yes"),
        no: t("kanban.bucket.no"),
        defaultSeries: t("chart.defaultSeries"),
        cumulative: t("chart.cumulative"),
        overall: t("chart.overall"),
      }),
      [t]
    );

    const dimColumns = useMemo(() => dimensionColumnsOf(columns), [columns]);
    const numColumns = useMemo(
      () => numericColumnsOf(columns, pluginManager),
      [columns, pluginManager]
    );
    const dateColumns = useMemo(
      () => dateColumnsOf(columns, pluginManager),
      [columns, pluginManager]
    );
    const primaryCol = useMemo(() => columns.find(col => col.isPrimary) ?? columns[0], [columns]);
    const activeDimCol = columns.find(c => c.id === resolved.dimensionColumnId);
    const activeValCol = columns.find(c => c.id === resolved.valueColumnId);
    const showDateBucket = Boolean(
      activeDimCol &&
      isDateColumn(activeDimCol, pluginManager) &&
      (resolved.kind === "bar" ||
        resolved.kind === "line" ||
        resolved.kind === "combo" ||
        resolved.kind === "donut" ||
        resolved.kind === "funnel" ||
        resolved.kind === "treemap")
    );

    const valueFormatter = useMemo(() => {
      if (resolved.agg === "count" || !activeValCol) {
        return (value: number) =>
          Number.isInteger(value) ? value.toLocaleString() : String(Math.round(value * 100) / 100);
      }
      const pluginFmt = pluginManager.getPlugin(activeValCol.type)?.formatScalar;
      return (value: number) =>
        pluginFmt ? pluginFmt(value, activeValCol) : String(Math.round(value * 100) / 100);
    }, [resolved.agg, activeValCol, pluginManager]);

    const axisFormatters = useMemo(() => {
      const forColumn = (id: string) => {
        const column = columns.find(c => c.id === id);
        const format = column && pluginManager.getPlugin(column.type)?.formatScalar;
        return (value: number) => (column && format ? format(value, column) : String(value));
      };
      return {
        secondary: forColumn(resolved.secondaryValueColumnId),
        x: forColumn(resolved.dimensionColumnId),
        y: forColumn(resolved.secondaryValueColumnId),
        size: forColumn(resolved.sizeColumnId),
      };
    }, [
      columns,
      pluginManager,
      resolved.secondaryValueColumnId,
      resolved.dimensionColumnId,
      resolved.sizeColumnId,
    ]);

    // 各类图表数据派生
    const groupedData = useMemo(() => {
      if (
        resolved.kind !== "bar" &&
        resolved.kind !== "line" &&
        resolved.kind !== "donut" &&
        resolved.kind !== "funnel" &&
        resolved.kind !== "treemap"
      ) {
        return null;
      }
      const sortOverride =
        resolved.kind === "line" && activeDimCol && isDateColumn(activeDimCol, pluginManager)
          ? "label"
          : resolved.sort;
      return buildGroupedChartData(
        rows,
        columns,
        pluginManager,
        {
          ...resolved,
          splitColumnId: resolved.kind === "bar" ? resolved.splitColumnId : "",
          sort: sortOverride,
        },
        labels
      );
    }, [rows, columns, pluginManager, resolved, activeDimCol, labels]);

    const comboData = useMemo(
      () =>
        resolved.kind === "combo"
          ? buildComboChartData(rows, columns, pluginManager, resolved, labels)
          : null,
      [rows, columns, pluginManager, resolved, labels]
    );

    const scatterData = useMemo(
      () =>
        resolved.kind === "scatter"
          ? buildScatterChartData(rows, columns, pluginManager, resolved, labels)
          : null,
      [rows, columns, pluginManager, resolved, labels]
    );

    const radarData = useMemo(
      () =>
        resolved.kind === "radar"
          ? buildRadarChartData(rows, columns, pluginManager, resolved, labels)
          : null,
      [rows, columns, pluginManager, resolved, labels]
    );

    const heatmapData = useMemo(
      () =>
        resolved.kind === "heatmap"
          ? buildHeatmapChartData(rows, columns, pluginManager, resolved)
          : null,
      [rows, columns, pluginManager, resolved]
    );

    const kpiData = useMemo(
      () =>
        resolved.kind === "kpi"
          ? buildKpiChartData(rows, columns, pluginManager, resolved, labels)
          : null,
      [rows, columns, pluginManager, resolved, labels]
    );

    const metricSummary =
      resolved.agg === "count" || !activeValCol
        ? t("chart.agg.count")
        : `${activeValCol.title} · ${t(`chart.agg.${resolved.agg}` as const)}`;

    const frameTitle = useMemo(() => {
      switch (resolved.kind) {
        case "scatter":
          return scatterData?.xLabel && scatterData?.yLabel
            ? `${scatterData.xLabel} × ${scatterData.yLabel}`
            : t("chart.kind.scatter");
        case "radar":
          if (numColumns.length >= 3)
            return t("chart.kind.radar") + " · " + t(`chart.agg.${resolved.agg}` as const);
          return metricSummary;
        case "heatmap":
          return heatmapData?.dateColumnTitle
            ? t("chart.title.heatmap", { field: heatmapData.dateColumnTitle })
            : t("chart.kind.heatmap");
        case "kpi":
          return metricSummary;
        case "combo":
          return comboData
            ? `${comboData.barLabel} × ${comboData.lineLabel}`
            : t("chart.kind.combo");
        default:
          return activeDimCol
            ? t("chart.title.byDimension", { field: activeDimCol.title, metric: metricSummary })
            : metricSummary;
      }
    }, [
      resolved.kind,
      resolved.agg,
      numColumns.length,
      scatterData,
      heatmapData,
      comboData,
      activeDimCol,
      metricSummary,
      t,
    ]);

    const frameLegend = useMemo(() => {
      if (
        resolved.kind === "bar" &&
        groupedData &&
        !groupedData.limitExceeded &&
        groupedData.series.length > 1
      ) {
        return groupedData.series.map((spec, idx) => ({
          ...spec,
          color: palette.series[idx % palette.series.length],
        }));
      }
      return undefined;
    }, [resolved.kind, groupedData, palette.series]);

    const renderChartContent = () => {
      if (
        groupedData?.limitExceeded ||
        comboData?.limitExceeded ||
        radarData?.limitExceeded ||
        scatterData?.limitExceeded
      ) {
        return (
          <ChartEmptyState
            title={t("chart.empty.tooManyGroups")}
            hint={t("chart.empty.tooManyGroupsHint")}
          />
        );
      }
      if (!rows.length) {
        return (
          <ChartEmptyState title={t("chart.empty.noRows")} hint={t("chart.empty.noRowsHint")} />
        );
      }

      switch (resolved.kind) {
        case "bar": {
          if (!groupedData?.buckets.length) return <ChartEmptyState />;
          const series = groupedData.series.map(spec => ({
            ...spec,
            label: spec.label === labels.defaultSeries ? metricSummary : spec.label,
          }));
          const isSplit = groupedData.series.length > 1;
          return (
            <BarChart
              data={groupedData.chartRows}
              xKey="__label__"
              series={series}
              orientation={resolved.horizontal ? "horizontal" : "vertical"}
              stacked={isSplit && resolved.stacked}
              showValues={resolved.showLabels}
              hiddenSeries={hiddenSeries}
              valueFormatter={valueFormatter}
              height="100%"
              referenceLine={
                resolved.showReferenceLine
                  ? {
                      value: groupedData.averageValue,
                      label: `${t("chart.average")} ${valueFormatter(groupedData.averageValue)}`,
                    }
                  : undefined
              }
              onDatumClick={payload => {
                const bucket = groupedData.buckets[payload.dataIndex];
                if (!bucket) return;
                const subset =
                  isSplit && payload.seriesKey && bucket.seriesRows[payload.seriesKey]
                    ? bucket.seriesRows[payload.seriesKey]
                    : bucket.rows;
                setDrill({
                  title:
                    isSplit && payload.seriesKey
                      ? `${bucket.label} · ${payload.seriesLabel ?? payload.seriesKey}`
                      : bucket.label,
                  rows: subset,
                });
              }}
            />
          );
        }

        case "line": {
          if (!groupedData?.buckets.length) return <ChartEmptyState />;
          return (
            <LineChart
              data={groupedData.chartRows}
              xKey="__label__"
              series={[{ key: "__total__", label: metricSummary }]}
              area={resolved.area}
              showValues={resolved.showLabels}
              valueFormatter={valueFormatter}
              height="100%"
              referenceLine={
                resolved.showReferenceLine
                  ? {
                      value: groupedData.averageValue,
                      label: `${t("chart.average")} ${valueFormatter(groupedData.averageValue)}`,
                    }
                  : undefined
              }
              onDatumClick={payload => {
                const bucket = groupedData.buckets[payload.dataIndex];
                if (bucket) setDrill({ title: bucket.label, rows: bucket.rows });
              }}
            />
          );
        }

        case "combo": {
          if (!comboData?.buckets.length) return <ChartEmptyState />;
          return (
            <ComboChart
              data={comboData.chartRows}
              xKey="__label__"
              barSeries={[{ key: "__bar__", label: comboData.barLabel }]}
              lineSeries={[{ key: "__line__", label: comboData.lineLabel, yAxis: "right" }]}
              showValues={resolved.showLabels}
              valueFormatter={valueFormatter}
              leftValueFormatter={valueFormatter}
              rightValueFormatter={
                resolved.secondaryValueColumnId ? axisFormatters.secondary : valueFormatter
              }
              height="100%"
              onDatumClick={payload => {
                const bucket = comboData.buckets[payload.dataIndex];
                if (!bucket) return;
                const cumulative =
                  payload.seriesKey === "__line__" && !resolved.secondaryValueColumnId;
                const members = cumulative
                  ? [
                      ...new Map(
                        comboData.buckets
                          .slice(0, payload.dataIndex + 1)
                          .flatMap(b => b.rows)
                          .map(row => [row.id, row])
                      ).values(),
                    ]
                  : bucket.rows;
                setDrill({ title: bucket.label, rows: members });
              }}
            />
          );
        }

        case "donut": {
          if (!groupedData?.buckets.length) return <ChartEmptyState />;
          return (
            <DonutChart
              data={groupedData.buckets.map(b => ({ id: b.key, name: b.label, value: b.value }))}
              variant={resolved.solidPie ? "pie" : "donut"}
              showLabels={resolved.showLabels}
              valueFormatter={valueFormatter}
              height="100%"
              onDatumClick={payload => {
                const keys = new Set(payload.datums.map(datum => datum.id));
                const rows = new Map(
                  groupedData.buckets
                    .filter(bucket => keys.has(bucket.key))
                    .flatMap(bucket => bucket.rows)
                    .map(row => [row.id, row])
                );
                if (rows.size) setDrill({ title: payload.name, rows: [...rows.values()] });
              }}
            />
          );
        }

        case "scatter": {
          if (!scatterData || !scatterData.points.length) {
            return (
              <ChartEmptyState
                title={t("chart.empty.needNumber")}
                hint={t("chart.empty.needNumberHint")}
              />
            );
          }
          const refLines =
            resolved.showReferenceLine && scatterData.meanX !== null && scatterData.meanY !== null
              ? [
                  {
                    axis: "x" as const,
                    value: scatterData.meanX,
                    label: `${t("chart.average")} ${axisFormatters.x(scatterData.meanX)}`,
                  },
                  {
                    axis: "y" as const,
                    value: scatterData.meanY,
                    label: `${t("chart.average")} ${axisFormatters.y(scatterData.meanY)}`,
                  },
                ]
              : undefined;
          return (
            <ScatterChart
              data={scatterData.points}
              xLabel={scatterData.xLabel}
              yLabel={scatterData.yLabel}
              sizeLabel={scatterData.sizeLabel}
              xValueFormatter={axisFormatters.x}
              yValueFormatter={axisFormatters.y}
              sizeValueFormatter={axisFormatters.size}
              referenceLines={refLines}
              valueFormatter={valueFormatter}
              height="100%"
              onDatumClick={payload => {
                const matched = scatterData.points.find(p => p.id === payload.datum?.id);
                if (matched) setDrill({ title: matched.label, rows: [matched.row] });
              }}
            />
          );
        }

        case "radar": {
          if (!radarData || radarData.indicators.length < 3 || !radarData.series.length) {
            return (
              <ChartEmptyState
                title={t("chart.empty.needRadar")}
                hint={t("chart.empty.needRadarHint")}
              />
            );
          }
          return (
            <RadarChart
              indicators={radarData.indicators}
              series={radarData.series}
              valueFormatter={valueFormatter}
              height="100%"
              onDatumClick={payload => {
                const subset = radarData.drillRowsByKey.get(payload.seriesKey ?? payload.name);
                if (subset?.length) setDrill({ title: payload.name, rows: subset });
              }}
            />
          );
        }

        case "funnel": {
          if (!groupedData?.buckets.length) return <ChartEmptyState />;
          return (
            <FunnelChart
              data={groupedData.buckets.map(b => ({ id: b.key, name: b.label, value: b.value }))}
              valueFormatter={valueFormatter}
              height="100%"
              onDatumClick={payload => {
                const bucket = groupedData.buckets.find(bucket => bucket.key === payload.datum?.id);
                if (bucket) setDrill({ title: bucket.label, rows: bucket.rows });
              }}
            />
          );
        }

        case "treemap": {
          if (!groupedData?.buckets.length) return <ChartEmptyState />;
          return (
            <TreemapChart
              data={groupedData.buckets.map(b => ({ id: b.key, name: b.label, value: b.value }))}
              valueFormatter={valueFormatter}
              height="100%"
              onDatumClick={payload => {
                const bucket = groupedData.buckets.find(b => b.key === payload.datum?.id);
                if (bucket) setDrill({ title: bucket.label, rows: bucket.rows });
              }}
            />
          );
        }

        case "heatmap": {
          if (!heatmapData || !heatmapData.dateColumnTitle) {
            return (
              <ChartEmptyState
                title={t("chart.empty.needDate")}
                hint={t("chart.empty.needDateHint")}
              />
            );
          }
          return (
            <div className="flex h-full w-full items-center justify-center px-2">
              <CalendarHeatmap
                data={heatmapData.days}
                weeks={resolved.heatmapWeeks}
                cellSize={20}
                cellGap={5}
                valueFormatter={valueFormatter}
                onDayClick={day => {
                  const subset = heatmapData.drillByDate.get(day.date) ?? [];
                  if (subset.length) setDrill({ title: day.date, rows: subset });
                }}
              />
            </div>
          );
        }

        case "kpi": {
          if (!kpiData) return <ChartEmptyState />;
          return (
            <div className="mx-auto flex h-full w-full max-w-[660px] flex-col justify-center gap-6 px-2">
              <div className="flex flex-wrap items-end justify-between gap-6">
                <MetricCard
                  bare
                  label={metricSummary}
                  value={kpiData.value}
                  valueFormatter={valueFormatter}
                  progress={
                    resolved.kpiTarget
                      ? {
                          value: kpiData.value,
                          target: resolved.kpiTarget,
                          label: t("chart.kpi.targetProgress", {
                            target: valueFormatter(resolved.kpiTarget),
                          }),
                        }
                      : undefined
                  }
                  className="min-w-[240px] flex-1"
                />
                {kpiData.sparkline.length > 1 && (
                  <Sparkline data={kpiData.sparkline} width={220} height={62} />
                )}
              </div>

              {kpiData.breakdown.length > 0 && (
                <div className="border-line-2 grid grid-cols-3 gap-3 border-t pt-4">
                  {kpiData.breakdown.map(item => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setDrill({ title: item.label, rows: item.rows })}
                      className="hover:bg-hover rounded-tau-sm flex cursor-pointer flex-col items-start gap-0.5 px-2.5 py-2 text-left transition-colors"
                    >
                      <span className="text-ink-3 max-w-full truncate text-[11.5px]">
                        {item.label}
                      </span>
                      <span className="text-ink-1 text-[18px] font-semibold tabular-nums">
                        {valueFormatter(item.value)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        }
      }
    };

    const showConfigRail = canEditView && !resolved.configCollapsed;
    const isBar = resolved.kind === "bar";
    const isLine = resolved.kind === "line";
    const isCombo = resolved.kind === "combo";
    const isDonut = resolved.kind === "donut";
    const isScatter = resolved.kind === "scatter";
    const isHeatmap = resolved.kind === "heatmap";
    const isKpi = resolved.kind === "kpi";
    const isRadar = resolved.kind === "radar";

    return (
      <div className="bg-surface flex h-full min-h-0 w-full flex-1 overflow-hidden">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col p-6">
          <ChartFrame
            bare
            exportable={rows.length > 0}
            exportFilename={frameTitle}
            title={frameTitle}
            subtitle={t("chart.subtitle", { count: rows.length })}
            legend={frameLegend}
            hiddenSeries={hiddenSeries}
            onToggleSeries={frameLegend ? toggleSeries : undefined}
            extra={
              canEditView ? (
                <button
                  type="button"
                  onClick={() => updateOptions({ configCollapsed: !resolved.configCollapsed })}
                  aria-pressed={!resolved.configCollapsed}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[12px] transition-colors",
                    !resolved.configCollapsed
                      ? "bg-accent-soft text-accent-text font-medium"
                      : "text-ink-3 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  {resolved.configCollapsed ? (
                    <PanelRightOpen className="size-3.5" strokeWidth={1.75} />
                  ) : (
                    <PanelRightClose className="size-3.5" strokeWidth={1.75} />
                  )}
                  <span>{t("chart.config.toggle")}</span>
                </button>
              ) : undefined
            }
            footer={
              <>
                <span>{t("chart.footerHint")}</span>
                <span className="tabular-nums">{t("chart.rowCount", { count: rows.length })}</span>
              </>
            }
            className="h-full min-h-0 flex-1"
            bodyClassName="flex min-h-[320px] flex-1 items-center justify-center"
          >
            {renderChartContent()}
          </ChartFrame>

          {/* 点击下钻记录浮层（纯不透明纸卡） */}
          {drill && (
            <div className="bg-surface border-line-1 shadow-float absolute right-5 bottom-5 z-20 flex max-h-[296px] w-[320px] max-w-[calc(100%-40px)] flex-col overflow-hidden rounded-[12px] border">
              <div className="border-line-2 flex items-center justify-between gap-2 border-b px-3 py-2">
                <span className="text-ink-1 truncate text-[12.5px] font-semibold">
                  {drill.title}
                  <span className="text-ink-3 ml-1.5 font-normal tabular-nums">
                    ({drill.rows.length})
                  </span>
                </span>
                <button
                  type="button"
                  aria-label={t("common.close")}
                  onClick={() => setDrill(null)}
                  className="text-ink-3 hover:bg-hover hover:text-ink-1 grid size-6 shrink-0 cursor-pointer place-items-center rounded-[6px]"
                >
                  <X className="size-3.5" strokeWidth={2} />
                </button>
              </div>
              <div className="flex flex-col gap-0.5 overflow-y-auto p-1.5">
                {drill.rows
                  .slice(drillPage * DRILL_PAGE_SIZE, (drillPage + 1) * DRILL_PAGE_SIZE)
                  .map(row => {
                    const titleText = primaryCol ? String(row[primaryCol.id] ?? "").trim() : "";
                    const valNum =
                      activeValCol && resolved.agg !== "count"
                        ? extractNumericValue(row, activeValCol, pluginManager)
                        : null;
                    return (
                      <button
                        key={row.id}
                        type="button"
                        onClick={() => openRowDetail(row)}
                        className="hover:bg-hover flex w-full cursor-pointer items-center gap-2 rounded-[7px] px-2 py-1.5 text-left text-[12.5px] transition-colors"
                      >
                        <span className="text-ink-1 min-w-0 flex-1 truncate">
                          {titleText || t("chart.emptyBucket")}
                        </span>
                        {valNum !== null && (
                          <span className="text-ink-3 shrink-0 text-[12px] tabular-nums">
                            {valueFormatter(valNum)}
                          </span>
                        )}
                      </button>
                    );
                  })}
              </div>
              {drill.rows.length > DRILL_PAGE_SIZE && (
                <div className="flex justify-between px-3 py-2">
                  <button
                    type="button"
                    disabled={drillPage === 0}
                    onClick={() => setDrillPage(drillPage - 1)}
                  >
                    {t("row.prev")}
                  </button>
                  <span>
                    {drillPage + 1} / {Math.ceil(drill.rows.length / DRILL_PAGE_SIZE)}
                  </span>
                  <button
                    type="button"
                    disabled={(drillPage + 1) * DRILL_PAGE_SIZE >= drill.rows.length}
                    onClick={() => setDrillPage(drillPage + 1)}
                  >
                    {t("row.next")}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 右侧可折叠配置栏（与纸同色，细边分隔） */}
        {showConfigRail && (
          <aside className="border-line-1 bg-surface flex w-[276px] shrink-0 flex-col gap-4 overflow-y-auto border-l p-4">
            <div className="flex flex-col gap-2">
              <span className="text-ink-2 text-[11.5px] font-semibold">
                {t("chart.config.kind")}
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                {CHART_VIEW_KINDS.map(kind => {
                  const Icon = KIND_ICON[kind];
                  const active = resolved.kind === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      aria-pressed={active}
                      onClick={() => updateOptions({ kind })}
                      className={cn(
                        "flex h-8 cursor-pointer items-center gap-1.5 rounded-[8px] border px-2 text-[12px] transition-colors",
                        active
                          ? "border-accent bg-accent-soft text-accent-text font-medium"
                          : "border-line-2 text-ink-2 hover:border-line-1 hover:bg-hover hover:text-ink-1"
                      )}
                    >
                      <Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
                      <span className="truncate">{t(`chart.kind.${kind}` as const)}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 维度 / X 轴 / 日期列 */}
            {!isKpi && (
              <div className="flex flex-col gap-1.5">
                <span className="text-ink-2 text-[11.5px] font-semibold">
                  {isScatter
                    ? t("chart.config.xAxisNumber")
                    : isHeatmap
                      ? t("chart.config.dateColumn")
                      : t("chart.config.dimension")}
                </span>
                <Select
                  size="sm"
                  value={resolved.dimensionColumnId}
                  onValueChange={value => updateOptions({ dimensionColumnId: value })}
                  options={(isScatter ? numColumns : isHeatmap ? dateColumns : dimColumns).map(
                    col => ({ value: col.id, label: col.title })
                  )}
                />
              </div>
            )}

            {/* 日期分桶粒度 */}
            {showDateBucket && (
              <div className="flex flex-col gap-1.5">
                <span className="text-ink-2 text-[11.5px] font-semibold">
                  {t("chart.config.dateBucket")}
                </span>
                <Select
                  size="sm"
                  value={resolved.dateBucket}
                  onValueChange={value => updateOptions({ dateBucket: value as ChartDateBucket })}
                  options={CHART_DATE_BUCKETS.map(bucket => ({
                    value: bucket,
                    label: t(`chart.bucket.${bucket}` as const),
                  }))}
                />
              </div>
            )}

            {/* 散点 Y 轴 + 气泡大小 */}
            {isScatter && numColumns.length > 0 && (
              <>
                <div className="flex flex-col gap-1.5">
                  <span className="text-ink-2 text-[11.5px] font-semibold">
                    {t("chart.config.yAxisNumber")}
                  </span>
                  <Select
                    size="sm"
                    value={resolved.secondaryValueColumnId}
                    onValueChange={value => updateOptions({ secondaryValueColumnId: value })}
                    options={numColumns.map(col => ({ value: col.id, label: col.title }))}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="text-ink-2 text-[11.5px] font-semibold">
                    {t("chart.config.bubbleSize")}
                  </span>
                  <Select
                    size="sm"
                    value={resolved.sizeColumnId}
                    onValueChange={value => updateOptions({ sizeColumnId: value || undefined })}
                    options={[
                      { value: "", label: t("common.none") },
                      ...numColumns.map(col => ({ value: col.id, label: col.title })),
                    ]}
                  />
                </div>
              </>
            )}

            {/* 指标聚合 */}
            {!isScatter && (
              <div className="flex flex-col gap-1.5">
                <span className="text-ink-2 text-[11.5px] font-semibold">
                  {t("chart.config.metric")}
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <Select
                    size="sm"
                    value={resolved.agg}
                    onValueChange={value => updateOptions({ agg: value as ChartAggOp })}
                    options={CHART_AGG_OPS.filter(
                      op => op === "count" || numColumns.length > 0
                    ).map(op => ({
                      value: op,
                      label: t(`chart.agg.${op}` as const),
                    }))}
                  />
                  {resolved.agg !== "count" &&
                    numColumns.length > 0 &&
                    !(isRadar && numColumns.length >= 3) && (
                      <Select
                        size="sm"
                        value={resolved.valueColumnId}
                        onValueChange={value => updateOptions({ valueColumnId: value })}
                        options={numColumns.map(col => ({ value: col.id, label: col.title }))}
                      />
                    )}
                </div>
              </div>
            )}

            {/* 组合图右轴折线字段 */}
            {isCombo && numColumns.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-ink-2 text-[11.5px] font-semibold">
                  {t("chart.config.rightLine")}
                </span>
                <Select
                  size="sm"
                  value={resolved.secondaryValueColumnId}
                  onValueChange={value =>
                    updateOptions({ secondaryValueColumnId: value || undefined })
                  }
                  options={[
                    { value: "", label: t("chart.cumulative") },
                    ...numColumns.map(col => ({ value: col.id, label: col.title })),
                  ]}
                />
              </div>
            )}

            {/* 拆分系列 / 气泡着色 */}
            {(isBar || isScatter) && dimColumns.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-ink-2 text-[11.5px] font-semibold">
                  {isScatter ? t("chart.config.colorGroup") : t("chart.config.splitSeries")}
                </span>
                <Select
                  size="sm"
                  value={resolved.splitColumnId}
                  onValueChange={value => updateOptions({ splitColumnId: value || undefined })}
                  options={[
                    { value: "", label: t("common.none") },
                    ...dimColumns
                      .filter(col => col.id !== resolved.dimensionColumnId)
                      .map(col => ({ value: col.id, label: col.title })),
                  ]}
                />
              </div>
            )}

            {/* 排序方式 */}
            {(isBar || isDonut || resolved.kind === "funnel" || resolved.kind === "treemap") && (
              <div className="flex flex-col gap-1.5">
                <span className="text-ink-2 text-[11.5px] font-semibold">
                  {t("chart.config.sort")}
                </span>
                <Select
                  size="sm"
                  value={resolved.sort}
                  onValueChange={value => updateOptions({ sort: value as ChartSortMode })}
                  options={(["desc", "asc", "label"] as const).map(mode => ({
                    value: mode,
                    label: t(`chart.sort.${mode}` as const),
                  }))}
                />
              </div>
            )}

            {/* 单指标目标值 */}
            {isKpi && (
              <div className="flex flex-col gap-1.5">
                <span className="text-ink-2 text-[11.5px] font-semibold">
                  {t("chart.config.kpiTarget")}
                </span>
                <input
                  type="number"
                  min={0}
                  value={resolved.kpiTarget ?? ""}
                  placeholder={t("chart.config.kpiTargetPlaceholder")}
                  onChange={event => {
                    const num = Number(event.target.value);
                    updateOptions({
                      kpiTarget:
                        event.target.value.trim() && Number.isFinite(num) && num > 0
                          ? num
                          : undefined,
                    });
                  }}
                  className="border-line-1 bg-surface text-ink-1 focus:border-accent h-7 w-full rounded-[7px] border px-2 text-[12.5px] tabular-nums outline-none"
                />
              </div>
            )}

            {/* 显示开关 */}
            {!isHeatmap && !isKpi && !isRadar && (
              <div className="border-line-2 flex flex-col gap-2.5 border-t pt-3">
                <span className="text-ink-2 text-[11.5px] font-semibold">
                  {t("chart.config.display")}
                </span>
                {isBar && (
                  <ToggleSwitch
                    checked={resolved.horizontal}
                    label={t("chart.opt.horizontal")}
                    onChange={horizontal => updateOptions({ horizontal })}
                  />
                )}
                {isBar && Boolean(resolved.splitColumnId) && (
                  <ToggleSwitch
                    checked={resolved.stacked}
                    label={t("chart.opt.stacked")}
                    onChange={stacked => updateOptions({ stacked })}
                  />
                )}
                {isLine && (
                  <ToggleSwitch
                    checked={resolved.area}
                    label={t("chart.opt.area")}
                    onChange={area => updateOptions({ area })}
                  />
                )}
                {isDonut && (
                  <ToggleSwitch
                    checked={resolved.solidPie}
                    label={t("chart.opt.solidPie")}
                    onChange={solidPie => updateOptions({ solidPie })}
                  />
                )}
                {(isBar || isLine || isCombo || isDonut) && (
                  <ToggleSwitch
                    checked={resolved.showLabels}
                    label={t("chart.opt.showLabels")}
                    onChange={showLabels => updateOptions({ showLabels })}
                  />
                )}
                {(isBar || isLine || isScatter) && (
                  <ToggleSwitch
                    checked={resolved.showReferenceLine}
                    label={t("chart.opt.showReferenceLine")}
                    onChange={showReferenceLine => updateOptions({ showReferenceLine })}
                  />
                )}
              </div>
            )}
          </aside>
        )}

        {detailRowId && (
          <RowDetailModal
            rowId={detailRowId}
            columns={columns}
            pluginManager={pluginManager}
            theme={theme}
            onClose={closeRowDetail}
            readonly={readonly}
            allowDeleteColumn={!readonly && config?.allowDeleteColumn !== false}
            onDeleteRow={
              !readonly && config?.allowDeleteRow !== false
                ? rowId => {
                    if (onRowDelete) return onRowDelete(rowId);
                    deleteRow(rowId);
                  }
                : undefined
            }
          />
        )}
      </div>
    );
  }
);

ChartView.displayName = "ChartView";

export default ChartView;
