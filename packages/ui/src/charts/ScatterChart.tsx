import { useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { ChartEmptyState, ChartLoadingSkeleton } from "./ChartFrame";
import { EChartsCanvas, type EChartsClickParams } from "./EChartsCanvas";
import {
  buildAxisStyle,
  buildTooltipStyle,
  defaultNumberFormat,
  useChartTheme,
  withAlpha,
} from "./theme";
import type { ChartBaseProps, ChartDatumClickPayload, ChartReferenceLine } from "./types";
import { useUiI18n } from "../i18n";
import { escapeTooltipText } from "./tooltip";

export interface ScatterDatum {
  id?: string;
  label?: string;
  x: number;
  y: number;
  size?: number;
  group?: string;
}

export interface ScatterChartProps extends ChartBaseProps {
  data: readonly ScatterDatum[];
  xLabel?: string;
  yLabel?: string;
  sizeLabel?: string;
  xValueFormatter?: (value: number) => string;
  yValueFormatter?: (value: number) => string;
  sizeValueFormatter?: (value: number) => string;
  referenceLines?: readonly ChartReferenceLine[];
  onDatumClick?: (payload: ChartDatumClickPayload<ScatterDatum>) => void;
}

export function ScatterChart({
  data,
  xLabel,
  yLabel,
  sizeLabel,
  referenceLines,
  height = 300,
  ariaLabel = "Scatter chart",
  emptyText,
  loading = false,
  valueFormatter = defaultNumberFormat,
  xValueFormatter = valueFormatter,
  yValueFormatter = valueFormatter,
  sizeValueFormatter = valueFormatter,
  showLegend = true,
  hiddenSeries,
  className,
  onDatumClick,
}: ScatterChartProps) {
  const palette = useChartTheme();
  const { t } = useUiI18n();

  const allGroups = useMemo(() => {
    const map = new Map<string, ScatterDatum[]>();
    for (const item of data) {
      if (!Number.isFinite(item.x) || !Number.isFinite(item.y)) continue;
      const key = item.group ?? "__default__";
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [data]);
  const groups = useMemo(
    () => allGroups.filter(([key]) => !hiddenSeries?.has(key)),
    [allGroups, hiddenSeries]
  );
  const groupColors = useMemo(
    () =>
      new Map(
        allGroups.map(([name], index) => [name, palette.series[index % palette.series.length]])
      ),
    [allGroups, palette.series]
  );

  const sizeRange = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    for (const point of data) {
      if (typeof point.size !== "number" || !Number.isFinite(point.size)) continue;
      min = Math.min(min, point.size);
      max = Math.max(max, point.size);
    }
    if (min === Infinity) return null;
    return { min, max: max === min ? min + 1 : max };
  }, [data]);

  const option = useMemo<EChartsCoreOption>(() => {
    const axisStyle = buildAxisStyle(palette);
    const hasGroups = groups.length > 1 || (groups.length === 1 && groups[0][0] !== "__default__");

    const markLineData = (referenceLines ?? []).map(line =>
      line.axis === "x"
        ? { xAxis: line.value, name: line.label ?? "" }
        : { yAxis: line.value, name: line.label ?? "" }
    );

    const series = groups.map(([groupName, points], index) => {
      const color = groupColors.get(groupName) ?? palette.series[0];
      return {
        name: groupName === "__default__" ? (yLabel ?? t("charts.data")) : groupName,
        type: "scatter" as const,
        symbolSize: (val: number[]) => {
          if (!sizeRange || val.length < 3 || typeof val[2] !== "number") return 11;
          const norm = (val[2] - sizeRange.min) / (sizeRange.max - sizeRange.min);
          return Math.round(9 + norm * 22);
        },
        itemStyle: {
          color: withAlpha(color, 0.34),
          borderColor: color,
          borderWidth: 1.8,
        },
        emphasis: { scale: 1.25 },
        markLine:
          index === 0 && markLineData.length > 0
            ? {
                symbol: "none",
                silent: true,
                lineStyle: { color: palette.accent, type: "dashed" as const, width: 1.2 },
                label: {
                  show: true,
                  color: palette.accent,
                  fontSize: 10.5,
                  formatter: (p: { name?: string }) => p.name ?? "",
                },
                data: markLineData,
              }
            : undefined,
        data: points.map(point => ({
          name: point.label ?? "",
          value:
            typeof point.size === "number" ? [point.x, point.y, point.size] : [point.x, point.y],
          raw: point,
        })),
      };
    });

    return {
      animationDuration: 320,
      grid: {
        left: 16,
        right: 20,
        top: showLegend && hasGroups ? 36 : 22,
        bottom: xLabel ? 30 : 16,
        containLabel: true,
      },
      tooltip: {
        trigger: "item",
        ...buildTooltipStyle(palette),
        formatter: (params: { data?: { raw?: ScatterDatum }; marker?: string }) => {
          const raw = params.data?.raw;
          if (!raw) return "";
          const lines = [
            `${params.marker ?? ""}<b>${escapeTooltipText(raw.label ?? raw.group)}</b>`,
            `${escapeTooltipText(xLabel ?? "X")}: ${escapeTooltipText(xValueFormatter(raw.x))}`,
            `${escapeTooltipText(yLabel ?? "Y")}: ${escapeTooltipText(yValueFormatter(raw.y))}`,
          ];
          if (typeof raw.size === "number") {
            lines.push(
              `${escapeTooltipText(sizeLabel ?? t("charts.size"))}: ${escapeTooltipText(sizeValueFormatter(raw.size))}`
            );
          }
          return lines.join("<br/>");
        },
      },
      legend:
        showLegend && hasGroups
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
        type: "value",
        scale: true,
        name: xLabel,
        nameLocation: "middle",
        nameGap: 24,
        nameTextStyle: { color: palette.ink3, fontSize: 11 },
        ...axisStyle,
        axisLabel: { ...axisStyle.axisLabel, formatter: xValueFormatter },
      },
      yAxis: {
        type: "value",
        scale: true,
        name: yLabel,
        nameTextStyle: { color: palette.ink3, fontSize: 11 },
        ...axisStyle,
        axisLabel: { ...axisStyle.axisLabel, formatter: yValueFormatter },
        axisLine: { show: false },
      },
      series,
    };
  }, [
    groups,
    allGroups,
    groupColors,
    sizeRange,
    xLabel,
    yLabel,
    sizeLabel,
    referenceLines,
    palette,
    xValueFormatter,
    yValueFormatter,
    sizeValueFormatter,
    showLegend,
    t,
  ]);

  if (loading) return <ChartLoadingSkeleton className={className} />;
  if (!groups.length) return <ChartEmptyState title={emptyText} className={className} />;

  const handleClick = onDatumClick
    ? (params: EChartsClickParams) => {
        const raw = (params.data as { raw?: ScatterDatum } | undefined)?.raw;
        onDatumClick({
          name: raw?.label ?? params.name ?? "",
          seriesKey: raw?.group,
          seriesLabel: params.seriesName,
          value: raw ? [raw.x, raw.y] : null,
          dataIndex: params.dataIndex,
          datum: raw,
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
