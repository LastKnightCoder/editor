import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ECharts, EChartsCoreOption } from "echarts/core";
import { cn } from "../cn";
import { useUiI18n } from "../i18n";
import { ChartEmptyState, useRegisterChartExporter } from "./ChartFrame";
import { useChartTheme } from "./theme";

export interface EChartsClickParams {
  componentType?: string;
  seriesType?: string;
  seriesName?: string;
  seriesIndex?: number;
  name?: string;
  dataIndex: number;
  value?: unknown;
  data?: unknown;
}

export interface EChartsCanvasProps {
  option: EChartsCoreOption;
  onLegendChange?: (selected: Record<string, boolean>) => void;
  height?: number | string;
  ariaLabel?: string;
  className?: string;
  onClick?: (params: EChartsClickParams) => void;
}

/**
 * 按需引入 ECharts 6 的薄画布壳：
 * - 自带 ResizeObserver 自适应
 * - 向外层 ChartFrame 注册高清 PNG 导出器
 * - 统一管理事件绑定与实例销毁
 */
export function EChartsCanvas({
  option,
  height = 280,
  ariaLabel = "Chart",
  className,
  onClick,
  onLegendChange,
}: EChartsCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<ECharts | null>(null);
  const onClickRef = useRef(onClick);
  const legendRef = useRef(onLegendChange);
  const observerRef = useRef<ResizeObserver | null>(null);
  const optionRef = useRef(option);
  const [failed, setFailed] = useState(false);
  const { t } = useUiI18n();
  const palette = useChartTheme();

  const exporter = useCallback(() => {
    const chart = instanceRef.current;
    if (!chart) return null;
    return chart.getDataURL({
      type: "png",
      pixelRatio: 2,
      backgroundColor: palette.surface,
    });
  }, [palette.surface]);
  useRegisterChartExporter(failed ? null : exporter, containerRef);

  useLayoutEffect(() => {
    onClickRef.current = onClick;
    legendRef.current = onLegendChange;
    optionRef.current = option;
  }, [onClick, option, onLegendChange]);

  const release = useCallback(() => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    const chart = instanceRef.current;
    instanceRef.current = null;
    chart?.dispose();
  }, []);
  useEffect(() => release, [release]);

  useEffect(() => {
    let cancelled = false;
    const apply = async () => {
      let chart = instanceRef.current;
      if (!chart) {
        const { createChart } = await import("./echarts-runtime.ts");
        if (cancelled || !containerRef.current) return;
        chart = createChart(containerRef.current);
        instanceRef.current = chart;
        chart.on("click", params => onClickRef.current?.(params as EChartsClickParams));
        chart.on("legendselectchanged", params => {
          legendRef.current?.((params as { selected: Record<string, boolean> }).selected);
        });
        if (typeof ResizeObserver !== "undefined") {
          observerRef.current = new ResizeObserver(() => instanceRef.current?.resize());
          observerRef.current.observe(containerRef.current);
        }
      }
      chart.setOption(optionRef.current, { notMerge: true });
      setFailed(false);
    };
    void apply().catch(error => {
      if (cancelled) return;
      release();
      console.error("[charts] 图表配置失败", error);
      setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [option, release]);

  const resolvedHeight = typeof height === "number" ? `${height}px` : height;

  return (
    <>
      {failed && (
        <ChartEmptyState title={t("charts.renderFailed")} hint={null} className={className} />
      )}
      <div
        ref={containerRef}
        role={failed ? undefined : "img"}
        hidden={failed}
        aria-label={ariaLabel}
        className={cn("w-full min-w-0", className)}
        style={{ height: resolvedHeight }}
      />
    </>
  );
}
