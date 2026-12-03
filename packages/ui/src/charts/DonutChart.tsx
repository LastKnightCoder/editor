import { useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { useUiI18n } from "../i18n";
import { ChartEmptyState, ChartLoadingSkeleton } from "./ChartFrame";
import { EChartsCanvas, type EChartsClickParams } from "./EChartsCanvas";
import { buildTooltipStyle, defaultNumberFormat, useChartTheme } from "./theme";
import type { ChartBaseProps, ChartDatumClickPayload } from "./types";
import { escapeTooltipText } from "./tooltip";

export interface DonutDatum {
  id?: string;
  name: string;
  value: number;
  color?: string;
}

export interface DonutChartProps extends ChartBaseProps {
  data: readonly DonutDatum[];
  /** 默认 "donut"（暖纸环形图），可选 "pie" 实心饼图 */
  variant?: "donut" | "pie";
  /** 环形中心主数值文案（不传时默认显示总计） */
  centerValue?: string;
  /** 环形中心副标题（不传时默认「合计」） */
  centerLabel?: string;
  /** 超过该数量时其余小切片自动合并为「其他」；0 表示不合并 */
  maxSlices?: number;
  showLabels?: boolean;
  unit?: string;
  onDatumClick?: (
    payload: ChartDatumClickPayload<DonutDatum> & { datums: readonly DonutDatum[] }
  ) => void;
}

export function DonutChart({
  data,
  variant = "donut",
  centerValue,
  centerLabel,
  maxSlices = 7,
  showLabels = false,
  unit = "",
  height = 300,
  ariaLabel = "Donut chart",
  emptyText,
  loading = false,
  valueFormatter = defaultNumberFormat,
  showLegend = true,
  className,
  onDatumClick,
}: DonutChartProps) {
  const palette = useChartTheme();
  const { t } = useUiI18n();

  const slices = useMemo(() => {
    const valid = data.filter(item => Number.isFinite(item.value) && item.value > 0);
    const limit =
      Number.isFinite(maxSlices) && maxSlices > 0 ? Math.max(1, Math.floor(maxSlices)) : 0;
    if (!limit || valid.length <= limit) return valid.map(item => ({ ...item, members: [item] }));
    const sorted = [...valid].sort((a, b) => b.value - a.value);
    const head = sorted.slice(0, limit - 1).map(item => ({ ...item, members: [item] }));
    const members = sorted.slice(limit - 1);
    const restValue = members.reduce((sum, item) => sum + item.value, 0);
    return [...head, { name: t("charts.other"), value: restValue, color: palette.ink3, members }];
  }, [data, maxSlices, palette.ink3, t]);

  const total = useMemo(() => slices.reduce((sum, item) => sum + item.value, 0), [slices]);

  const option = useMemo<EChartsCoreOption>(() => {
    const isDonut = variant === "donut";
    return {
      animationDuration: 320,
      title: isDonut
        ? {
            text: centerValue ?? valueFormatter(total),
            subtext: centerLabel ?? (unit ? `${t("charts.total")} (${unit})` : t("charts.total")),
            left: showLegend ? "36%" : "50%",
            top: "middle",
            textAlign: "center",
            itemGap: 4,
            textStyle: { color: palette.ink1, fontSize: 22, fontWeight: 600 },
            subtextStyle: { color: palette.ink3, fontSize: 11 },
          }
        : undefined,
      tooltip: {
        trigger: "item",
        ...buildTooltipStyle(palette),
        formatter: (params: {
          name?: string;
          value?: number;
          percent?: number;
          marker?: string;
          dataIndex?: number;
        }) => {
          const val = Number(params.value ?? 0);
          const vStr = unit ? `${valueFormatter(val)} ${unit}` : valueFormatter(val);
          const name =
            params.dataIndex !== undefined ? slices[params.dataIndex]?.name : params.name;
          return `${params.marker ?? ""}<b>${escapeTooltipText(name)}</b><br/>${escapeTooltipText(vStr)} (${Number(params.percent ?? 0)}%)`;
        },
      },
      legend: showLegend
        ? {
            orient: "vertical",
            right: 12,
            top: "middle",
            icon: "roundRect",
            itemWidth: 10,
            itemHeight: 10,
            itemGap: 12,
            textStyle: { color: palette.ink2, fontSize: 12 },
            formatter: (name: string) =>
              slices[Number(name.slice("__slice_".length))]?.name ?? name,
          }
        : undefined,
      series: [
        {
          type: "pie",
          center: showLegend ? ["36%", "50%"] : ["50%", "50%"],
          radius: isDonut ? ["52%", "78%"] : ["0%", "78%"],
          padAngle: 1.5,
          itemStyle: { borderRadius: 5, borderColor: palette.surface, borderWidth: 2 },
          label: showLabels
            ? {
                show: true,
                color: palette.ink2,
                fontSize: 11.5,
                formatter: (params: { dataIndex: number; percent: number }) =>
                  `${slices[params.dataIndex]?.name ?? ""} ${params.percent}%`,
              }
            : { show: false },
          emphasis: { scale: true, scaleSize: 4 },
          data: slices.map((item, index) => ({
            name: `__slice_${index}`,
            value: item.value,
            itemStyle: { color: item.color ?? palette.series[index % palette.series.length] },
          })),
        },
      ],
    };
  }, [
    slices,
    variant,
    showLabels,
    showLegend,
    unit,
    palette,
    valueFormatter,
    centerValue,
    centerLabel,
    total,
    t,
  ]);

  if (loading) return <ChartLoadingSkeleton className={className} />;
  if (!slices.length) return <ChartEmptyState title={emptyText} className={className} />;

  const handleClick = onDatumClick
    ? (params: EChartsClickParams) => {
        const datum = slices[params.dataIndex];
        onDatumClick({
          name: datum?.name ?? params.name ?? "",
          value: datum?.value ?? Number(params.value ?? 0),
          dataIndex: params.dataIndex,
          datum,
          datums: datum?.members ?? [],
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
