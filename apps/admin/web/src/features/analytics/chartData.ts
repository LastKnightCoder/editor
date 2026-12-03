import type { BreakdownRow, TrendRow } from "@tau/analytics/contracts";

export interface BreakdownChartItem extends Record<string, unknown> {
  key: string;
  label: string;
  count: number;
}

export interface TrendChartPoint extends Record<string, unknown> {
  day: string;
  axisLabel: string;
  reporting_installations: number;
  download_starts: number;
}

export const DATE_PRESETS = [
  { key: "7d", days: 7, label: "7 天" },
  { key: "30d", days: 30, label: "30 天" },
  { key: "90d", days: 90, label: "90 天" },
] as const;

export type DatePresetKey = (typeof DATE_PRESETS)[number]["key"];

/** 上海自然日，与统计服务口径一致 */
export const shanghaiDay = (time = Date.now()) =>
  new Date(time + 8 * 3600000).toISOString().slice(0, 10);

export function presetRange(days: number, now = Date.now()): { from: string; to: string } {
  return {
    from: shanghaiDay(now - (days - 1) * 86400000),
    to: shanghaiDay(now),
  };
}

export function matchDatePreset(from: string, to: string, now = Date.now()): DatePresetKey | "" {
  for (const preset of DATE_PRESETS) {
    const range = presetRange(preset.days, now);
    if (from === range.from && to === range.to) return preset.key;
  }
  return "";
}

/** 统计值均为非负整数；隐藏小数据量下坐标轴自动细分出的小数刻度 */
export function formatCount(value: number): string {
  return Number.isInteger(value) ? value.toLocaleString() : "";
}

export function formatPercent(count: number, total: number): string {
  if (!total || count <= 0) return "0%";
  const ratio = (count / total) * 100;
  return ratio < 0.1 ? "<0.1%" : `${ratio.toFixed(1)}%`;
}

/** 同一年内 X 轴用 MM-DD 避免拥挤，跨年保留完整 YYYY-MM-DD */
export function toTrendPoints(rows: readonly TrendRow[]): TrendChartPoint[] {
  const years = new Set(rows.map(row => row.day.slice(0, 4)));
  const sameYear = years.size <= 1;
  return rows.map(row => ({
    day: row.day,
    axisLabel: sameYear ? row.day.slice(5) : row.day,
    reporting_installations: row.reporting_installations,
    download_starts: row.download_starts,
  }));
}

/** 水平柱图按数量截断长尾，保持条目可读；完整列表可在表格视图查看 */
export function collapseBreakdown(
  rows: readonly BreakdownRow[],
  limit = 12
): { items: BreakdownChartItem[]; collapsedCount: number } {
  const valid = rows.filter(row => row.count > 0);
  if (valid.length <= limit) {
    return {
      items: valid.map(row => ({ key: row.key, label: row.label, count: row.count })),
      collapsedCount: 0,
    };
  }
  const head = valid
    .slice(0, limit - 1)
    .map(row => ({ key: row.key, label: row.label, count: row.count }));
  const tail = valid.slice(limit - 1);
  const restCount = tail.reduce((sum, row) => sum + row.count, 0);
  return {
    items: [...head, { key: "__other__", label: `其他（${tail.length} 项）`, count: restCount }],
    collapsedCount: tail.length,
  };
}

export function horizontalBarHeight(itemCount: number): number {
  return Math.max(220, itemCount * 36 + 56);
}
