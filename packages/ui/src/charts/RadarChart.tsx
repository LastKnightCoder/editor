import { escapeTooltipText } from "./tooltip";
import { useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { ChartEmptyState, ChartLoadingSkeleton } from "./ChartFrame";
import { EChartsCanvas, type EChartsClickParams } from "./EChartsCanvas";
import {
  buildSeriesColors,
  buildTooltipStyle,
  defaultNumberFormat,
  useChartTheme,
  withAlpha,
} from "./theme";
import type { ChartBaseProps, ChartDatumClickPayload } from "./types";

export interface RadarIndicator {
  valueFormatter?: (value: number) => string;
  name: string;
  max?: number;
}

export interface RadarSeries {
  key: string;
  label: string;
  values: readonly number[];
  color?: string;
}

export interface RadarChartProps extends ChartBaseProps {
  indicators: readonly RadarIndicator[];
  series: readonly RadarSeries[];
  onDatumClick?: (payload: ChartDatumClickPayload<RadarSeries>) => void;
}

export function RadarChart({
  indicators,
  series,
  height = 300,
  ariaLabel = "Radar chart",
  emptyText,
  loading = false,
  valueFormatter = defaultNumberFormat,
  showLegend = true,
  hiddenSeries,
  className,
  onDatumClick,
}: RadarChartProps) {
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
    const resolvedIndicators = indicators.map((indicator, idx) => {
      if (typeof indicator.max === "number" && indicator.max > 0) return indicator;
      const maxVal = visibleSeries.reduce((max, s) => Math.max(max, Number(s.values[idx]) || 0), 1);
      return { name: indicator.name, max: Math.ceil(maxVal * 1.15) };
    });

    return {
      animationDuration: 320,
      tooltip: {
        trigger: "item",
        ...buildTooltipStyle(palette),
        valueFormatter: (v: unknown) => valueFormatter(Number(v ?? 0)),
        formatter: indicators.some(i => i.valueFormatter)
          ? (params: { name: string; value: number[] }) =>
              [
                escapeTooltipText(params.name),
                ...indicators.map(
                  (indicator, index) =>
                    escapeTooltipText(indicator.name) +
                    ": " +
                    escapeTooltipText(
                      (indicator.valueFormatter ?? valueFormatter)(params.value[index])
                    )
                ),
              ].join("<br/>")
          : undefined,
      },
      legend: showLegend
        ? {
            bottom: 0,
            icon: "circle",
            itemWidth: 8,
            itemHeight: 8,
            textStyle: { color: palette.ink2, fontSize: 12 },
          }
        : undefined,
      radar: {
        center: ["50%", showLegend ? "46%" : "50%"],
        radius: "64%",
        splitNumber: 4,
        axisName: { color: palette.ink2, fontSize: 11.5 },
        splitLine: { lineStyle: { color: palette.line1 } },
        axisLine: { lineStyle: { color: palette.line2 } },
        splitArea: { areaStyle: { color: ["transparent"] } },
        indicator: resolvedIndicators,
      },
      series: [
        {
          type: "radar",
          symbol: "circle",
          symbolSize: 6,
          data: visibleSeries.map(s => {
            const color = seriesColors.get(s) ?? palette.series[0];
            return {
              name: s.label,
              value: [...s.values],
              lineStyle: { color, width: 2 },
              itemStyle: { color, borderColor: palette.surface, borderWidth: 1.5 },
              areaStyle: { color: withAlpha(color, palette.mode === "dark" ? 0.22 : 0.16) },
            };
          }),
        },
      ],
    };
  }, [indicators, visibleSeries, palette, valueFormatter, showLegend, seriesColors]);

  if (loading) return <ChartLoadingSkeleton className={className} />;
  if (indicators.length < 3 || !visibleSeries.length) {
    return <ChartEmptyState title={emptyText} className={className} />;
  }

  const handleClick = onDatumClick
    ? (params: EChartsClickParams) => {
        const s = visibleSeries[params.dataIndex];
        onDatumClick({
          name: params.name ?? s?.label ?? "",
          seriesKey: s?.key,
          seriesLabel: s?.label,
          value: s ? [...s.values] : null,
          dataIndex: params.dataIndex,
          datum: s,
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
