import { useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { ChartEmptyState, ChartLoadingSkeleton } from "./ChartFrame";
import { EChartsCanvas, type EChartsClickParams } from "./EChartsCanvas";
import { buildAxisStyle, buildTooltipStyle, defaultNumberFormat, useChartTheme } from "./theme";
import { escapeTooltipText } from "./tooltip";
import { useUiI18n } from "../i18n";
import type { ChartBaseProps, ChartDatumClickPayload } from "./types";

export interface WaterfallDatum {
  label: string;
  value: number;
  /** "total" 表示期初/小计/结余柱（从 0 起画）；缺省为相对前值增减 */
  kind?: "delta" | "total";
}

export interface WaterfallChartProps extends ChartBaseProps {
  data: readonly WaterfallDatum[];
  unit?: string;
  showValues?: boolean;
  onDatumClick?: (payload: ChartDatumClickPayload<WaterfallDatum>) => void;
}

/** 收支/净变化瀑布图：正向增量为 ok 绿、负向减量为 danger 砖红、总计/结余为 accent 陶土橙 */
export function WaterfallChart({
  data,
  unit = "",
  showValues = true,
  height = 300,
  ariaLabel = "Waterfall chart",
  emptyText,
  loading = false,
  valueFormatter = defaultNumberFormat,
  className,
  onDatumClick,
}: WaterfallChartProps) {
  const palette = useChartTheme();
  const { t } = useUiI18n();

  const computed = useMemo(() => {
    let running = 0;
    return data.map(item => {
      if (item.kind === "total") {
        running = item.value;
        return {
          ...item,
          base: Math.min(0, item.value),
          span: Math.abs(item.value),
          end: item.value,
          tone: "total" as const,
        };
      }
      const start = running;
      const end = running + item.value;
      running = end;
      return {
        ...item,
        base: Math.min(start, end),
        span: Math.abs(item.value),
        end,
        tone: item.value >= 0 ? ("pos" as const) : ("neg" as const),
      };
    });
  }, [data]);

  const option = useMemo<EChartsCoreOption>(() => {
    const axisStyle = buildAxisStyle(palette);
    return {
      animationDuration: 320,
      grid: { left: 16, right: 18, top: 26, bottom: 14, containLabel: true },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow", shadowStyle: { color: palette.line2 } },
        ...buildTooltipStyle(palette),
        formatter: (params: Array<{ dataIndex?: number }>) => {
          const idx = params[0]?.dataIndex ?? 0;
          const row = computed[idx];
          if (!row) return "";
          const sign = row.kind === "total" ? "" : row.value > 0 ? "+" : "";
          const deltaStr = `${sign}${valueFormatter(row.value)}${unit ? ` ${unit}` : ""}`;
          const endStr = `${valueFormatter(row.end)}${unit ? ` ${unit}` : ""}`;
          return `<b>${escapeTooltipText(row.label)}</b><br/>${escapeTooltipText(t(row.kind === "total" ? "charts.total" : "charts.change"))}: ${escapeTooltipText(deltaStr)}<br/>${escapeTooltipText(t("charts.balance"))}: ${escapeTooltipText(endStr)}`;
        },
      },
      xAxis: {
        type: "category",
        data: computed.map(item => item.label),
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
      series: [
        {
          name: "__base__",
          type: "bar",
          stack: "waterfall",
          stackStrategy: "all",
          silent: true,
          itemStyle: { color: "transparent", borderColor: "transparent" },
          emphasis: { disabled: true },
          data: computed.map(item => item.base),
        },
        {
          name: t("charts.change"),
          type: "bar",
          stack: "waterfall",
          stackStrategy: "all",
          barMaxWidth: 40,
          label: showValues
            ? {
                show: true,
                position: "top",
                color: palette.ink2,
                fontSize: 11,
                formatter: (p: { dataIndex: number }) => {
                  const row = computed[p.dataIndex];
                  if (!row) return "";
                  const sign = row.kind === "total" ? "" : row.value > 0 ? "+" : "";
                  return `${sign}${valueFormatter(row.value)}`;
                },
              }
            : { show: false },
          data: computed.map(item => ({
            value: item.span,
            itemStyle: {
              color:
                item.tone === "total"
                  ? palette.accent
                  : item.tone === "pos"
                    ? palette.ok
                    : palette.danger,
              borderRadius: [4, 4, 4, 4],
            },
          })),
        },
      ],
    };
  }, [computed, showValues, unit, palette, valueFormatter, t]);

  if (loading) return <ChartLoadingSkeleton className={className} />;
  if (!data.length) return <ChartEmptyState title={emptyText} className={className} />;

  const handleClick = onDatumClick
    ? (params: EChartsClickParams) => {
        const datum = data[params.dataIndex];
        onDatumClick({
          name: datum?.label ?? params.name ?? "",
          value: datum?.value ?? null,
          dataIndex: params.dataIndex,
          datum,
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
