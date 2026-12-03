import { useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { ChartEmptyState, ChartLoadingSkeleton } from "./ChartFrame";
import { EChartsCanvas, type EChartsClickParams } from "./EChartsCanvas";
import { buildTooltipStyle, defaultNumberFormat, useChartTheme } from "./theme";
import type { ChartBaseProps, ChartDatumClickPayload } from "./types";
import { useUiI18n } from "../i18n";
import { escapeTooltipText } from "./tooltip";

export interface FunnelDatum {
  id?: string;
  name: string;
  value: number;
  color?: string;
}

export interface FunnelChartProps extends ChartBaseProps {
  data: readonly FunnelDatum[];
  unit?: string;
  /** 是否保持输入顺序（false 按数值降序）；默认 "none" 保持业务阶段顺序 */
  sort?: "none" | "descending" | "ascending";
  onDatumClick?: (payload: ChartDatumClickPayload<FunnelDatum>) => void;
}

export function FunnelChart({
  data,
  unit = "",
  sort = "none",
  height = 300,
  ariaLabel = "Funnel chart",
  emptyText,
  loading = false,
  valueFormatter = defaultNumberFormat,
  className,
  onDatumClick,
}: FunnelChartProps) {
  const palette = useChartTheme();
  const { t } = useUiI18n();

  const items = useMemo(
    () => data.filter(item => Number.isFinite(item.value) && item.value >= 0),
    [data]
  );

  const option = useMemo<EChartsCoreOption>(() => {
    const topValue = items.reduce((max, item) => Math.max(max, item.value), 0) || 1;
    const ordered =
      sort === "none"
        ? items
        : [...items].sort((a, b) => (sort === "ascending" ? a.value - b.value : b.value - a.value));
    return {
      animationDuration: 320,
      tooltip: {
        trigger: "item",
        ...buildTooltipStyle(palette),
        formatter: (params: {
          name?: string;
          value?: number;
          dataIndex?: number;
          marker?: string;
        }) => {
          const val = Number(params.value ?? 0);
          const idx = params.dataIndex ?? 0;
          const totalPct = Math.round((val / topValue) * 100);
          const position = ordered.indexOf(items[idx]);
          const prevVal = position > 0 ? ordered[position - 1].value : val;
          const stepPct = position > 0 && prevVal > 0 ? Math.round((val / prevVal) * 100) : 100;
          const vStr = unit ? `${valueFormatter(val)} ${unit}` : valueFormatter(val);
          return `${params.marker ?? ""}<b>${escapeTooltipText(params.name)}</b><br/>${escapeTooltipText(vStr)} · ${escapeTooltipText(t("charts.funnelShare"))} ${totalPct}%${position > 0 ? ` · ${escapeTooltipText(t("charts.funnelPrevious"))} ${stepPct}%` : ""}`;
        },
      },
      series: [
        {
          type: "funnel",
          left: "10%",
          right: "18%",
          top: 16,
          bottom: 16,
          minSize: "18%",
          maxSize: "100%",
          sort,
          gap: 4,
          itemStyle: { borderColor: palette.surface, borderWidth: 1, borderRadius: 4 },
          label: {
            show: true,
            position: "inside",
            color: palette.inkInverse,
            fontSize: 12,
            fontWeight: 500,
            formatter: (params: { name?: string; value?: number }) => {
              const val = Number(params.value ?? 0);
              const pct = Math.round((val / topValue) * 100);
              return `${params.name ?? ""} · ${valueFormatter(val)}${unit ? ` ${unit}` : ""} (${pct}%)`;
            },
          },
          data: items.map((item, index) => ({
            name: item.name,
            value: item.value,
            itemStyle: { color: item.color ?? palette.series[index % palette.series.length] },
          })),
        },
      ],
    };
  }, [items, sort, unit, palette, valueFormatter, t]);

  if (loading) return <ChartLoadingSkeleton className={className} />;
  if (!items.length) return <ChartEmptyState title={emptyText} className={className} />;

  const handleClick = onDatumClick
    ? (params: EChartsClickParams) => {
        const datum = items[params.dataIndex];
        onDatumClick({
          name: params.name ?? datum?.name ?? "",
          value: datum?.value ?? Number(params.value ?? 0),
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
