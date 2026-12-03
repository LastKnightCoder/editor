import type { ReactNode } from "react";

export interface ChartPalette {
  /** 6 色主序列（由 --tau-accent + --tau-tag-1..5 派生）+ 柔和中性兜底 */
  series: readonly string[];
  accent: string;
  accentSoft: string;
  ok: string;
  warn: string;
  danger: string;
  info: string;
  ink1: string;
  ink2: string;
  ink3: string;
  inkInverse: string;
  line1: string;
  line2: string;
  surface: string;
  page: string;
  track: string;
  mode: "light" | "dark";
}

export interface ChartSeriesSpec {
  key: string;
  label?: string;
  color?: string;
  /** 组合图 / 双轴场景的 Y 轴归属 */
  yAxis?: "left" | "right";
  /** 堆叠组名 */
  stack?: string;
  /** 折线是否填充柔和面积 */
  area?: boolean;
  /** 折线是否平滑 */
  smooth?: boolean;
  /** 折线是否虚线 */
  dashed?: boolean;
}

export interface ChartReferenceLine {
  value: number;
  label?: string;
  color?: string;
  axis?: "x" | "y";
}

export interface ChartLegendItem {
  key: string;
  label: string;
  color: string;
}

export interface ChartDatumClickPayload<T = Record<string, unknown>> {
  name: string;
  seriesKey?: string;
  seriesLabel?: string;
  value: number | number[] | null;
  dataIndex: number;
  datum?: T;
}

export interface ChartBaseProps {
  /** 图表容器高度（px 或 CSS 值）；默认 "100%"（若无父高度则回退 280px） */
  height?: number | string;
  /** 无障碍文本说明 */
  ariaLabel?: string;
  /** 空数据态自定义文案 */
  emptyText?: string;
  /** 加载骨架态 */
  loading?: boolean;
  /** 数值格式化器（用于轴刻度、标签与 Tooltip） */
  valueFormatter?: (value: number) => string;
  /** 是否显示交互图例 */
  showLegend?: boolean;
  className?: string;
  /** 受控隐藏的系列 key 集合 */
  hiddenSeries?: ReadonlySet<string>;
}

export interface ChartFrameProps {
  title?: ReactNode;
  subtitle?: ReactNode;
  extra?: ReactNode;
  legend?: readonly ChartLegendItem[];
  hiddenSeries?: ReadonlySet<string>;
  onToggleSeries?: (key: string) => void;
  exportable?: boolean;
  exportFilename?: string;
  loading?: boolean;
  empty?: boolean;
  emptyTitle?: ReactNode;
  emptyHint?: ReactNode;
  /** 无卡片外壳，直接铺在父级纸面上 */
  bare?: boolean;
  footer?: ReactNode;
  className?: string;
  bodyClassName?: string;
  children?: ReactNode;
}
