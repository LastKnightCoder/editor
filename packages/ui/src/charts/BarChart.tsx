import { useMemo, useState } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { ChartEmptyState, ChartLoadingSkeleton } from "./ChartFrame";
import { EChartsCanvas, type EChartsClickParams } from "./EChartsCanvas";
import {
  buildAxisStyle,
  buildSeriesColors,
  buildTooltipStyle,
  defaultNumberFormat,
  useChartTheme,
} from "./theme";
import type {
  ChartBaseProps,
  ChartDatumClickPayload,
  ChartReferenceLine,
  ChartSeriesSpec,
} from "./types";

export interface BarChartProps<
  T extends Record<string, unknown> = Record<string, unknown>,
> extends ChartBaseProps {
  data: readonly T[];
  xKey: keyof T & string;
  series: readonly ChartSeriesSpec[];
  orientation?: "vertical" | "horizontal";
  /** "percent" 按 stack 分组，正负方向各自归一为 100% */
  stacked?: boolean | "percent";
  showValues?: boolean;
  referenceLine?: ChartReferenceLine;
  unit?: string;
  onDatumClick?: (payload: ChartDatumClickPayload<T>) => void;
}

export function BarChart<T extends Record<string, unknown>>({
  data,
  xKey,
  series,
  orientation = "vertical",
  stacked = false,
  showValues = false,
  referenceLine,
  unit = "",
  height = 300,
  ariaLabel = "Bar chart",
  emptyText,
  loading = false,
  valueFormatter = defaultNumberFormat,
  showLegend = false,
  hiddenSeries,
  className,
  onDatumClick,
}: BarChartProps<T>) {
  const [legendSelected, setLegendSelected] = useState<Record<string, boolean>>({});
  const palette = useChartTheme();
  const seriesColors = useMemo(
    () => buildSeriesColors(series, palette.series),
    [series, palette.series]
  );
  const visibleSeries = useMemo(
    () => series.filter(item => !hiddenSeries?.has(item.key)),
    [series, hiddenSeries]
  );

  const option = useMemo<EChartsCoreOption>(() => {
    const categories = data.map(row => String(row[xKey] ?? ""));
    const isHorizontal = orientation === "horizontal";
    const isPercent = stacked === "percent";
    const axisStyle = buildAxisStyle(palette);

    const totals = isPercent
      ? data.map(row => {
          const groups = new Map<string, { positive: number; negative: number }>();
          for (const spec of visibleSeries) {
            if (showLegend && legendSelected[spec.label ?? spec.key] === false) continue;
            const group = spec.stack ?? "__stack__";
            const total = groups.get(group) ?? { positive: 0, negative: 0 };
            const value = Number(row[spec.key] ?? 0);
            if (Number.isFinite(value)) {
              if (value >= 0) total.positive += value;
              else total.negative -= value;
            }
            groups.set(group, total);
          }
          return groups;
        })
      : null;

    const echartsSeries = visibleSeries.map((spec, index) => {
      const color = seriesColors.get(spec) ?? palette.series[0];
      const isTop = !stacked || index === visibleSeries.length - 1;
      const radius = isTop ? (isHorizontal ? [0, 5, 5, 0] : [5, 5, 0, 0]) : 0;

      return {
        name: spec.label ?? spec.key,
        type: "bar" as const,
        stack: stacked ? (spec.stack ?? "__stack__") : undefined,
        barMaxWidth: isHorizontal ? 28 : 42,
        itemStyle: { color, borderRadius: radius },
        emphasis: { focus: "series" as const },
        label: showValues
          ? {
              show: true,
              position: stacked
                ? ("inside" as const)
                : isHorizontal
                  ? ("right" as const)
                  : ("top" as const),
              color: stacked ? palette.inkInverse : palette.ink2,
              fontSize: 11,
              formatter: (params: { value: unknown }) => {
                const n = Number(params.value);
                if (!Number.isFinite(n) || n === 0) return "";
                return isPercent ? `${Math.round(n)}%` : valueFormatter(n);
              },
            }
          : { show: false },
        markLine:
          referenceLine && index === 0
            ? {
                symbol: "none",
                silent: true,
                lineStyle: {
                  color: referenceLine.color ?? palette.accent,
                  type: "dashed" as const,
                  width: 1.25,
                },
                label: {
                  show: Boolean(referenceLine.label),
                  formatter: referenceLine.label ?? "",
                  color: palette.accent,
                  fontSize: 11,
                  position: "insideEndTop" as const,
                },
                data: [
                  isHorizontal ? { xAxis: referenceLine.value } : { yAxis: referenceLine.value },
                ],
              }
            : undefined,
        data: data.map((row, rowIndex) => {
          const raw = Number(row[spec.key] ?? 0);
          if (!Number.isFinite(raw)) return 0;
          if (isPercent && totals) {
            const group = totals[rowIndex].get(spec.stack ?? "__stack__");
            const total = raw >= 0 ? group?.positive : group?.negative;
            return total ? (raw / total) * 100 : 0;
          }
          return raw;
        }),
      };
    });

    const categoryAxis = {
      type: "category" as const,
      data: categories,
      inverse: isHorizontal,
      ...axisStyle,
      axisLabel: { color: palette.ink2, fontSize: 11.5 },
      splitLine: { show: false },
    };

    const valueAxis = {
      type: "value" as const,
      max: isPercent ? 100 : undefined,
      ...axisStyle,
      axisLine: { show: false },
      axisLabel: {
        color: palette.ink3,
        fontSize: 11,
        formatter: (v: number) => (isPercent ? `${v}%` : valueFormatter(v)),
      },
    };

    return {
      animationDuration: 320,
      grid: {
        left: isHorizontal ? 16 : 14,
        right: showValues && isHorizontal ? 44 : 18,
        top: showLegend ? 36 : 24,
        bottom: 14,
        containLabel: true,
      },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow", shadowStyle: { color: palette.line2 } },
        ...buildTooltipStyle(palette),
        valueFormatter: (value: unknown) => {
          const n = Number(value);
          if (!Number.isFinite(n)) return String(value ?? "");
          if (isPercent) return `${n}%`;
          return unit ? `${valueFormatter(n)} ${unit}` : valueFormatter(n);
        },
      },
      legend: showLegend
        ? {
            selected: isPercent ? legendSelected : undefined,
            top: 0,
            right: 0,
            icon: "roundRect",
            itemWidth: 10,
            itemHeight: 10,
            textStyle: { color: palette.ink2, fontSize: 12 },
          }
        : undefined,
      xAxis: isHorizontal ? valueAxis : categoryAxis,
      yAxis: isHorizontal ? categoryAxis : valueAxis,
      series: echartsSeries,
    };
  }, [
    data,
    xKey,
    visibleSeries,
    orientation,
    stacked,
    showValues,
    referenceLine,
    unit,
    palette,
    valueFormatter,
    showLegend,
    series,
    seriesColors,
    legendSelected,
  ]);

  if (loading) return <ChartLoadingSkeleton className={className} />;
  if (!data.length || !visibleSeries.length) {
    return <ChartEmptyState title={emptyText} className={className} />;
  }

  const handleClick = onDatumClick
    ? (params: EChartsClickParams) => {
        const spec =
          typeof params.seriesIndex === "number" ? visibleSeries[params.seriesIndex] : undefined;
        onDatumClick({
          name: params.name ?? String(data[params.dataIndex]?.[xKey] ?? ""),
          seriesKey: spec?.key,
          seriesLabel: spec?.label ?? params.seriesName,
          value: typeof params.value === "number" ? params.value : Number(params.value ?? 0),
          dataIndex: params.dataIndex,
          datum: data[params.dataIndex],
        });
      }
    : undefined;

  return (
    <EChartsCanvas
      option={option}
      height={height}
      ariaLabel={ariaLabel}
      className={className}
      onLegendChange={showLegend && stacked === "percent" ? setLegendSelected : undefined}
      onClick={handleClick}
    />
  );
}
