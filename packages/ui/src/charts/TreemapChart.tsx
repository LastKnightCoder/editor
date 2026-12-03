import { useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { ChartEmptyState, ChartLoadingSkeleton } from "./ChartFrame";
import { EChartsCanvas, type EChartsClickParams } from "./EChartsCanvas";
import { buildTooltipStyle, defaultNumberFormat, useChartTheme, withAlpha } from "./theme";
import type { ChartBaseProps, ChartDatumClickPayload } from "./types";
import { escapeTooltipText } from "./tooltip";

export interface TreemapNode {
  id?: string;
  name: string;
  value: number;
  color?: string;
  children?: readonly TreemapNode[];
}

export interface TreemapChartProps extends ChartBaseProps {
  data: readonly TreemapNode[];
  unit?: string;
  onDatumClick?: (payload: ChartDatumClickPayload<TreemapNode>) => void;
}

export function TreemapChart({
  data,
  unit = "",
  height = 300,
  ariaLabel = "Treemap chart",
  emptyText,
  loading = false,
  valueFormatter = defaultNumberFormat,
  className,
  onDatumClick,
}: TreemapChartProps) {
  const palette = useChartTheme();
  const valid = useMemo(
    () =>
      data.filter(node => (Number.isFinite(node.value) && node.value > 0) || node.children?.length),
    [data]
  );

  const option = useMemo<EChartsCoreOption>(() => {
    const mapNode = (node: TreemapNode, colorIndex: number): Record<string, unknown> => {
      const baseColor = node.color ?? palette.series[colorIndex % palette.series.length];
      return {
        name: node.name,
        value: node.value,
        raw: node,
        itemStyle: {
          color: withAlpha(baseColor, palette.mode === "dark" ? 0.28 : 0.2),
          borderColor: withAlpha(baseColor, 0.72),
          borderWidth: 1.5,
          borderRadius: 7,
          gapWidth: 6,
        },
        children: node.children?.map(child => mapNode(child, colorIndex)),
      };
    };

    return {
      animationDuration: 320,
      tooltip: {
        trigger: "item",
        ...buildTooltipStyle(palette),
        formatter: (params: { name?: string; value?: number }) => {
          const val = Number(params.value ?? 0);
          return `<b>${escapeTooltipText(params.name)}</b><br/>${escapeTooltipText(valueFormatter(val))}${unit ? ` ${escapeTooltipText(unit)}` : ""}`;
        },
      },
      series: [
        {
          type: "treemap",
          left: 4,
          right: 4,
          top: 4,
          bottom: 4,
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          label: {
            show: true,
            color: palette.ink1,
            fontSize: 12,
            fontWeight: 500,
            formatter: (params: { name?: string; value?: number }) =>
              `${params.name ?? ""}\n${valueFormatter(Number(params.value ?? 0))}${unit ? ` ${unit}` : ""}`,
            lineHeight: 17,
          },
          data: valid.map((node, index) => mapNode(node, index)),
        },
      ],
    };
  }, [valid, unit, palette, valueFormatter]);

  if (loading) return <ChartLoadingSkeleton className={className} />;
  if (!valid.length) return <ChartEmptyState title={emptyText} className={className} />;

  const handleClick = onDatumClick
    ? (params: EChartsClickParams) => {
        const raw =
          (params.data as { raw?: TreemapNode } | undefined)?.raw ?? valid[params.dataIndex];
        onDatumClick({
          name: params.name ?? raw?.name ?? "",
          value: raw?.value ?? Number(params.value ?? 0),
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
