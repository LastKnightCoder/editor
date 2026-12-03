import { useEffect, useMemo, useState } from "react";
import { useThemeStore } from "@tau/themes/react";
import type { ChartPalette } from "./types";

let colorProbe: CanvasRenderingContext2D | null | undefined;

/**
 * 将任意 CSS 颜色（含 `hsl(22 58% 42%)` 空格语法）归一为 `rgba(r, g, b, a)`。
 * ECharts 内部悬停高亮/淡化时会自行解析颜色字符串，未归一的现代 CSS 语法会导致悬停项失效。
 */
export function toRgba(color: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  try {
    if (colorProbe === undefined) {
      colorProbe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    }
    if (!colorProbe) return fallback;
    colorProbe.clearRect(0, 0, 1, 1);
    colorProbe.fillStyle = fallback;
    colorProbe.fillStyle = color;
    colorProbe.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = colorProbe.getImageData(0, 0, 1, 1).data;
    return `rgba(${r}, ${g}, ${b}, ${Math.round((a / 255) * 100) / 100})`;
  } catch {
    return fallback;
  }
}

/** 修改 rgba 颜色透明度（用于面积渐变、散点气泡与雷达填充） */
export function withAlpha(rgbaColor: string, alpha: number): string {
  const match = rgbaColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!match) {
    const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(rgbaColor)?.[1];
    if (hex) {
      const rgb = hex.length < 5 ? [...hex].map(d => d + d).join("") : hex;
      const channels = [0, 2, 4].map(start => parseInt(rgb.slice(start, start + 2), 16));
      return `rgba(${channels.join(", ")}, ${Math.max(0, Math.min(1, alpha))})`;
    }
    const normalized = toRgba(rgbaColor, "");
    return normalized && normalized !== rgbaColor ? withAlpha(normalized, alpha) : rgbaColor;
  }
  return `rgba(${match[1]}, ${match[2]}, ${match[3]}, ${Math.max(0, Math.min(1, alpha))})`;
}

export function buildSeriesColors<T extends { color?: string }>(
  series: readonly T[],
  palette: readonly string[],
  offset = 0
): ReadonlyMap<T, string> {
  return new Map(
    series.map((spec, index) => [spec, spec.color ?? palette[(index + offset) % palette.length]])
  );
}

const LIGHT_FALLBACK: ChartPalette = {
  series: [
    "rgba(170, 87, 45, 1)",
    "rgba(92, 125, 153, 1)",
    "rgba(97, 121, 95, 1)",
    "rgba(163, 140, 77, 1)",
    "rgba(138, 122, 166, 1)",
    "rgba(176, 106, 94, 1)",
    "rgba(168, 154, 133, 1)",
  ],
  accent: "rgba(170, 87, 45, 1)",
  accentSoft: "rgba(170, 87, 45, 0.14)",
  ok: "rgba(97, 121, 95, 1)",
  warn: "rgba(163, 140, 77, 1)",
  danger: "rgba(176, 86, 77, 1)",
  info: "rgba(92, 125, 153, 1)",
  ink1: "rgba(67, 57, 44, 1)",
  ink2: "rgba(106, 92, 73, 1)",
  ink3: "rgba(168, 154, 133, 1)",
  inkInverse: "rgba(255, 248, 239, 1)",
  line1: "rgba(233, 225, 210, 1)",
  line2: "rgba(233, 225, 210, 0.55)",
  surface: "rgba(255, 253, 249, 1)",
  page: "rgba(243, 238, 226, 1)",
  track: "rgba(224, 214, 195, 1)",
  mode: "light",
};

const DARK_FALLBACK: ChartPalette = {
  series: [
    "rgba(222, 148, 108, 1)",
    "rgba(131, 174, 207, 1)",
    "rgba(140, 171, 135, 1)",
    "rgba(196, 164, 88, 1)",
    "rgba(165, 150, 200, 1)",
    "rgba(217, 126, 102, 1)",
    "rgba(133, 119, 104, 1)",
  ],
  accent: "rgba(222, 148, 108, 1)",
  accentSoft: "rgba(222, 148, 108, 0.18)",
  ok: "rgba(140, 171, 135, 1)",
  warn: "rgba(196, 164, 88, 1)",
  danger: "rgba(217, 126, 102, 1)",
  info: "rgba(131, 174, 207, 1)",
  ink1: "rgba(236, 226, 208, 1)",
  ink2: "rgba(168, 154, 133, 1)",
  ink3: "rgba(133, 119, 104, 1)",
  inkInverse: "rgba(36, 26, 16, 1)",
  line1: "rgba(58, 50, 39, 1)",
  line2: "rgba(58, 50, 39, 0.55)",
  surface: "rgba(46, 40, 32, 1)",
  page: "rgba(34, 29, 22, 1)",
  track: "rgba(70, 61, 49, 1)",
  mode: "dark",
};

function readPalette(modeFallback: "light" | "dark"): ChartPalette {
  const fb = modeFallback === "dark" ? DARK_FALLBACK : LIGHT_FALLBACK;
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined") return fb;
  const root = document.documentElement;
  const domMode = root.getAttribute("data-mode");
  const mode: "light" | "dark" =
    domMode === "dark" ? "dark" : domMode === "light" ? "light" : modeFallback;
  const base = mode === "dark" ? DARK_FALLBACK : LIGHT_FALLBACK;
  const style = getComputedStyle(root);
  const v = (name: string, fallback: string) => {
    const raw = style.getPropertyValue(name).trim();
    return raw ? toRgba(raw, fallback) : fallback;
  };
  const accent = v("--tau-accent", base.accent);
  return {
    series: [
      accent,
      v("--tau-tag-2", base.series[1]),
      v("--tau-tag-1", base.series[2]),
      v("--tau-tag-4", base.series[3]),
      v("--tau-tag-3", base.series[4]),
      v("--tau-tag-5", base.series[5]),
      v("--tau-ink-3", base.series[6]),
    ],
    accent,
    accentSoft: v("--tau-accent-soft", base.accentSoft),
    ok: v("--tau-ok", base.ok),
    warn: v("--tau-warn", base.warn),
    danger: v("--tau-danger", base.danger),
    info: v("--tau-info", base.info),
    ink1: v("--tau-ink-1", base.ink1),
    ink2: v("--tau-ink-2", base.ink2),
    ink3: v("--tau-ink-3", base.ink3),
    inkInverse: v("--tau-ink-inverse", base.inkInverse),
    line1: v("--tau-line-1", base.line1),
    line2: v("--tau-line-2", base.line2),
    surface: v("--tau-bg-surface", base.surface),
    page: v("--tau-bg-page", base.page),
    track: v("--tau-bg-track", base.track),
    mode,
  };
}

/** 读取当前主题族 × 明暗模式的暖纸图表色板；切换主题或明暗时自动刷新 */
export function useChartTheme(): ChartPalette {
  const theme = useThemeStore(state => state.theme);
  const mode = useThemeStore(state => state.mode);
  const [domTick, setDomTick] = useState(0);

  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => setDomTick(tick => tick + 1));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-mode", "class"],
    });
    return () => observer.disconnect();
  }, []);

  return useMemo(() => {
    void theme;
    void domTick;
    return readPalette(mode);
  }, [theme, mode, domTick]);
}

/** 默认暖纸 Tooltip 样式（不透明纸底 + 细描边 + 轻投影） */
export function buildTooltipStyle(palette: ChartPalette) {
  return {
    backgroundColor: palette.surface,
    borderColor: palette.line1,
    borderWidth: 1,
    padding: [8, 12],
    textStyle: {
      color: palette.ink1,
      fontSize: 12,
      fontFamily:
        '-apple-system, BlinkMacSystemFont, "PingFang SC", "HarmonyOS Sans SC", sans-serif',
    },
    extraCssText:
      "border-radius: 9px; box-shadow: var(--tau-shadow-float, 0 12px 28px -10px rgba(80,64,44,.28));",
  };
}

/** 默认坐标轴刻度/网格线样式（剥离 ECharts 默认硬框与深灰） */
export function buildAxisStyle(palette: ChartPalette) {
  return {
    axisLine: { lineStyle: { color: palette.line1 } },
    axisTick: { show: false },
    axisLabel: { color: palette.ink3, fontSize: 11 },
    splitLine: { lineStyle: { color: palette.line2, type: "dashed" as const } },
  };
}

export function defaultNumberFormat(value: number): string {
  if (!Number.isFinite(value)) return "";
  if (Math.abs(value) >= 10000 && Number.isInteger(value)) {
    return value.toLocaleString();
  }
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}
