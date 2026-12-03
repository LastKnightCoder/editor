import { useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { ChartEmptyState, ChartLoadingSkeleton } from "./ChartFrame";
import { EChartsCanvas, type EChartsClickParams } from "./EChartsCanvas";
import {
  buildAxisStyle,
  buildSeriesColors,
  buildTooltipStyle,
  defaultNumberFormat,
  useChartTheme,
  withAlpha,
} from "./theme";
import type {
  ChartBaseProps,
  ChartDatumClickPayload,
  ChartReferenceLine,
  ChartSeriesSpec,
} from "./types";

export interface LineChartProps<
  T extends Record<string, unknown> = Record<string, unknown>,
> extends ChartBaseProps {
  data: readonly T[];
  xKey: keyof T & string;
  series: readonly ChartSeriesSpec[];
  smooth?: boolean;
  area?: boolean;
  showValues?: boolean;
  referenceLine?: ChartReferenceLine;
  unit?: string;
  onDatumClick?: (payload: ChartDatumClickPayload<T>) => void;
}

export function LineChart<T extends Record<string, unknown>>({
  data,
  xKey,
  series,
  smooth = true,
  area = false,
  showValues = false,
  referenceLine,
  unit = "",
  height = 300,
  ariaLabel = "Line chart",
  emptyText,
  loading = false,
  valueFormatter = defaultNumberFormat,
  showLegend = false,
  hiddenSeries,
  className,
  onDatumClick,
}: LineChartProps<T>) {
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
    const axisStyle = buildAxisStyle(palette);

    const echartsSeries = visibleSeries.map((spec, index) => {
      const color = seriesColors.get(spec) ?? palette.series[0];
      const useArea = spec.area ?? area;
      const useSmooth = spec.smooth ?? smooth;
      return {
        name: spec.label ?? spec.key,
        type: "line" as const,
        smooth: useSmooth ? 0.35 : false,
        stack: spec.stack,
        symbol: "circle",
        symbolSize: 7,
        showSymbol: data.length <= 24,
        itemStyle: { color, borderColor: palette.surface, borderWidth: 2 },
        lineStyle: {
          color,
          width: 2.25,
          type: spec.dashed ? ("dashed" as const) : ("solid" as const),
        },
        areaStyle: useArea
          ? {
              color: {
                type: "linear" as const,
                x: 0,
                y: 0,
                x2: 0,
                y2: 1,
                colorStops: [
                  { offset: 0, color: withAlpha(color, palette.mode === "dark" ? 0.28 : 0.2) },
                  { offset: 1, color: withAlpha(color, 0) },
                ],
              },
            }
          : undefined,
        label: showValues
          ? {
              show: true,
              position: "top" as const,
              color: palette.ink2,
              fontSize: 11,
              formatter: (params: { value: unknown }) => {
                const n = Number(params.value);
                return Number.isFinite(n) ? valueFormatter(n) : "";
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
                data: [{ yAxis: referenceLine.value }],
              }
            : undefined,
        data: data.map(row => {
          const v = row[spec.key];
          if (v === null || v === undefined || v === "") return null;
          const n = Number(v);
          return Number.isFinite(n) ? n : null;
        }),
      };
    });

    return {
      animationDuration: 320,
      grid: { left: 14, right: 20, top: showLegend ? 36 : 24, bottom: 14, containLabel: true },
      tooltip: {
        trigger: "axis",
        axisPointer: { lineStyle: { color: palette.line1, type: "dashed" } },
        ...buildTooltipStyle(palette),
        valueFormatter: (value: unknown) => {
          const n = Number(value);
          if (!Number.isFinite(n)) return "—";
          return unit ? `${valueFormatter(n)} ${unit}` : valueFormatter(n);
        },
      },
      legend: showLegend
        ? {
            top: 0,
            right: 0,
            icon: "circle",
            itemWidth: 8,
            itemHeight: 8,
            textStyle: { color: palette.ink2, fontSize: 12 },
          }
        : undefined,
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: categories,
        ...axisStyle,
        axisLabel: { color: palette.ink2, fontSize: 11.5 },
        splitLine: { show: false },
      },
      yAxis: {
        type: "value",
        ...axisStyle,
        axisLine: { show: false },
        axisLabel: {
          color: palette.ink3,
          fontSize: 11,
          formatter: (v: number) => valueFormatter(v),
        },
      },
      series: echartsSeries,
    };
  }, [
    data,
    xKey,
    visibleSeries,
    smooth,
    area,
    showValues,
    referenceLine,
    unit,
    palette,
    valueFormatter,
    showLegend,
    series,
    seriesColors,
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
      onClick={handleClick}
    />
  );
}
