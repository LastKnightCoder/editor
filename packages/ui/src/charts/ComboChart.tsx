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
} from "./theme";
import type { ChartBaseProps, ChartDatumClickPayload, ChartSeriesSpec } from "./types";

export interface ComboChartProps<
  T extends Record<string, unknown> = Record<string, unknown>,
> extends ChartBaseProps {
  data: readonly T[];
  xKey: keyof T & string;
  barSeries: readonly ChartSeriesSpec[];
  lineSeries: readonly ChartSeriesSpec[];
  leftUnit?: string;
  rightUnit?: string;
  leftValueFormatter?: (value: number) => string;
  rightValueFormatter?: (value: number) => string;
  showValues?: boolean;
  onDatumClick?: (payload: ChartDatumClickPayload<T>) => void;
}

/** 柱折组合双轴图：左轴柱状看当期量，右轴折线看累计值、均值或比率 */
export function ComboChart<T extends Record<string, unknown>>({
  data,
  xKey,
  barSeries,
  lineSeries,
  leftUnit = "",
  rightUnit = "",
  showValues = false,
  height = 300,
  ariaLabel = "Combo chart",
  emptyText,
  loading = false,
  valueFormatter = defaultNumberFormat,
  leftValueFormatter = valueFormatter,
  rightValueFormatter = valueFormatter,
  showLegend = true,
  hiddenSeries,
  className,
  onDatumClick,
}: ComboChartProps<T>) {
  const palette = useChartTheme();
  const barColors = useMemo(
    () => buildSeriesColors(barSeries, palette.series, 1),
    [barSeries, palette.series]
  );
  const lineColors = useMemo(
    () => buildSeriesColors(lineSeries, palette.series),
    [lineSeries, palette.series]
  );
  const visibleBars = useMemo(
    () => barSeries.filter(s => !hiddenSeries?.has(s.key)),
    [barSeries, hiddenSeries]
  );
  const visibleLines = useMemo(
    () => lineSeries.filter(s => !hiddenSeries?.has(s.key)),
    [lineSeries, hiddenSeries]
  );
  const allVisible = useMemo(() => [...visibleBars, ...visibleLines], [visibleBars, visibleLines]);

  const option = useMemo<EChartsCoreOption>(() => {
    const categories = data.map(row => String(row[xKey] ?? ""));
    const axisStyle = buildAxisStyle(palette);
    const hasRightAxis =
      visibleBars.some(s => s.yAxis === "right") || visibleLines.some(s => s.yAxis !== "left");
    const format = (spec: ChartSeriesSpec, isLine: boolean) => {
      const right = spec.yAxis === "right" || (isLine && spec.yAxis !== "left");
      const formatter = right ? rightValueFormatter : leftValueFormatter;
      const unit = right ? rightUnit : leftUnit;
      return (value: number) => formatter(value) + unit;
    };

    const barItems = visibleBars.map(spec => {
      const color = barColors.get(spec) ?? palette.series[0];
      const formatter = format(spec, false);
      return {
        name: spec.label ?? spec.key,
        type: "bar" as const,
        yAxisIndex: spec.yAxis === "right" ? 1 : 0,
        stack: spec.stack,
        barMaxWidth: 36,
        itemStyle: { color, borderRadius: [5, 5, 0, 0] },
        label: showValues
          ? {
              show: true,
              position: "top" as const,
              color: palette.ink2,
              fontSize: 11,
              formatter: (p: { value: unknown }) => formatter(Number(p.value ?? 0)),
            }
          : { show: false },
        data: data.map(row => Number(row[spec.key] ?? 0) || 0),
        tooltip: { valueFormatter: (value: unknown) => formatter(Number(value ?? 0)) },
      };
    });

    const lineItems = visibleLines.map(spec => {
      const color = lineColors.get(spec) ?? palette.series[0];
      return {
        name: spec.label ?? spec.key,
        type: "line" as const,
        yAxisIndex: spec.yAxis === "left" ? 0 : hasRightAxis ? 1 : 0,
        smooth: spec.smooth ?? 0.3,
        symbol: "circle",
        symbolSize: 7,
        itemStyle: { color, borderColor: palette.surface, borderWidth: 2 },
        lineStyle: {
          color,
          width: 2.3,
          type: spec.dashed ? ("dashed" as const) : ("solid" as const),
        },
        tooltip: { valueFormatter: (value: unknown) => format(spec, true)(Number(value ?? 0)) },
        data: data.map(row => {
          const raw = row[spec.key];
          if (raw === null || raw === undefined || raw === "") return null;
          const n = Number(raw);
          return Number.isFinite(n) ? n : null;
        }),
      };
    });

    const yAxisList: Record<string, unknown>[] = [
      {
        type: "value",
        ...axisStyle,
        axisLine: { show: false },
        axisLabel: {
          color: palette.ink3,
          fontSize: 11,
          formatter: (v: number) => `${leftValueFormatter(v)}${leftUnit}`,
        },
      },
    ];
    if (hasRightAxis) {
      yAxisList.push({
        type: "value",
        ...axisStyle,
        axisLine: { show: false },
        splitLine: { show: false },
        axisLabel: {
          color: palette.accent,
          fontSize: 11,
          formatter: (v: number) => `${rightValueFormatter(v)}${rightUnit}`,
        },
      });
    }

    return {
      animationDuration: 320,
      grid: {
        left: 14,
        right: hasRightAxis ? 18 : 16,
        top: showLegend ? 36 : 24,
        bottom: 14,
        containLabel: true,
      },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow", shadowStyle: { color: palette.line2 } },
        ...buildTooltipStyle(palette),
      },
      legend: showLegend
        ? {
            top: 0,
            right: 0,
            icon: "roundRect",
            itemWidth: 10,
            itemHeight: 10,
            textStyle: { color: palette.ink2, fontSize: 12 },
          }
        : undefined,
      xAxis: {
        type: "category",
        data: categories,
        ...axisStyle,
        axisLabel: { color: palette.ink2, fontSize: 11.5 },
        splitLine: { show: false },
      },
      yAxis: yAxisList,
      series: [...barItems, ...lineItems],
    };
  }, [
    data,
    xKey,
    visibleBars,
    visibleLines,
    leftUnit,
    rightUnit,
    showValues,
    palette,
    leftValueFormatter,
    rightValueFormatter,
    showLegend,
    barSeries,
    lineSeries,
    barColors,
    lineColors,
  ]);

  if (loading) return <ChartLoadingSkeleton className={className} />;
  if (!data.length || !allVisible.length) {
    return <ChartEmptyState title={emptyText} className={className} />;
  }

  const handleClick = onDatumClick
    ? (params: EChartsClickParams) => {
        const spec =
          typeof params.seriesIndex === "number" ? allVisible[params.seriesIndex] : undefined;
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
