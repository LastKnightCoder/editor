import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type MutableRefObject,
  type ReactNode,
} from "react";
import { Download } from "lucide-react";
import { cn } from "../cn";
import { useUiI18n } from "../i18n";
import type { ChartFrameProps } from "./types";

export type ChartExporter = () => string | null | Promise<string | null>;

type ExportSurface = { exporter: ChartExporter; element?: RefObject<HTMLElement | null> };
const ChartExportContext = createContext<MutableRefObject<Map<symbol, ExportSurface>> | null>(null);

/** 子图表挂载时注册导出数据 URL 的函数（ECharts Canvas 或 SVG 均可接入） */
export function useRegisterChartExporter(
  exporter: ChartExporter | null,
  element?: RefObject<HTMLElement | null>
) {
  const slot = useContext(ChartExportContext);
  useLayoutEffect(() => {
    if (!slot || !exporter) return;
    const registration = Symbol();
    slot.current.set(registration, { exporter, element });
    return () => {
      slot.current.delete(registration);
    };
  }, [slot, exporter, element]);
}

/** 捕获完整图表内容，保留 HTML 指标、SVG、Canvas 与当前计算样式。 */
async function containerToPng(container: HTMLElement, backgroundColor: string): Promise<string> {
  const { snapdom } = await import("@zumer/snapdom");
  const image = await snapdom.toPng(container, { scale: 2, backgroundColor, embedFonts: true });
  return image.src;
}

function triggerDownload(dataUrl: string, filename: string) {
  const link = document.createElement("a");
  link.href = dataUrl;
  link.download = filename.endsWith(".png") ? filename : `${filename}.png`;
  link.click();
}

export function ChartEmptyState({
  title,
  hint,
  className,
}: {
  title?: ReactNode;
  hint?: ReactNode;
  className?: string;
}) {
  const { t } = useUiI18n();
  return (
    <div
      className={cn(
        "text-ink-3 flex h-full min-h-[160px] w-full flex-col items-center justify-center gap-1.5 px-4 text-center",
        className
      )}
    >
      <svg
        width="26"
        height="26"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        className="opacity-45"
        aria-hidden="true"
      >
        <path d="M3 3v18h18" />
        <path d="M7 15l4-4 3 3 5-6" strokeDasharray="2 2" />
      </svg>
      <div className="text-ink-2 text-[12.5px] font-medium">{title ?? t("charts.emptyTitle")}</div>
      {hint !== null && (
        <div className="text-ink-3 text-[11.5px]">{hint ?? t("charts.emptyHint")}</div>
      )}
    </div>
  );
}

export function ChartLoadingSkeleton({ className }: { className?: string }) {
  const { t } = useUiI18n();
  const heights = ["42%", "74%", "56%", "88%", "64%", "48%"];
  return (
    <div
      role="status"
      aria-label={t("charts.loading")}
      className={cn("flex h-full min-h-[160px] w-full items-end gap-3 px-6 pt-8 pb-4", className)}
    >
      {heights.map((height, index) => (
        <span
          key={index}
          style={{ height }}
          className="bg-hover flex-1 animate-pulse rounded-t-[6px] rounded-b-[2px]"
        />
      ))}
    </div>
  );
}

/**
 * 统一图表外框：标题、副标题、交互图例开关、空态、加载态与一键导出 PNG。
 * 默认带暖纸卡片壳；`bare` 模式下直接铺在父纸面上。
 */
export function ChartFrame({
  title,
  subtitle,
  extra,
  legend,
  hiddenSeries,
  onToggleSeries,
  exportable = false,
  exportFilename = "chart",
  loading = false,
  empty = false,
  emptyTitle,
  emptyHint,
  bare = false,
  footer,
  className,
  bodyClassName,
  children,
}: ChartFrameProps) {
  const { t } = useUiI18n();
  const exporterRef = useRef(new Map<symbol, ExportSurface>());
  const bodyRef = useRef<HTMLDivElement>(null);

  const [exportFailed, setExportFailed] = useState(false);
  const handleExport = useCallback(async () => {
    const exporters = exporterRef.current;
    setExportFailed(false);
    const body = bodyRef.current;
    if (!body) return;
    const surface = exporters.size === 1 ? exporters.values().next().value : undefined;
    const direct =
      surface?.element?.current &&
      body.childNodes.length === 1 &&
      body.firstChild === surface.element.current
        ? await surface.exporter()
        : null;
    if (direct) {
      triggerDownload(direct, exportFilename);
      return;
    }
    const bg =
      getComputedStyle(document.documentElement).getPropertyValue("--tau-bg-surface").trim() ||
      "#fffdf9";
    const png = await containerToPng(body, bg);
    if (png) triggerDownload(png, exportFilename);
  }, [exportFilename]);

  const hasHeader = Boolean(title || subtitle || extra || legend?.length || exportable);

  return (
    <ChartExportContext.Provider value={exporterRef}>
      <div
        className={cn(
          "flex min-w-0 flex-col gap-3",
          !bare && "bg-surface border-line-1 shadow-card rounded-[14px] border p-4",
          className
        )}
      >
        {hasHeader && (
          <div className="flex flex-wrap items-start justify-between gap-3">
            {(title || subtitle) && (
              <div className="min-w-0">
                {title && <div className="text-ink-1 text-[14px] font-semibold">{title}</div>}
                {subtitle && <div className="text-ink-3 mt-0.5 text-[12px]">{subtitle}</div>}
              </div>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {legend && legend.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {legend.map(item => {
                    const off = hiddenSeries?.has(item.key) ?? false;
                    const interactive = Boolean(onToggleSeries);
                    return (
                      <button
                        key={item.key}
                        type="button"
                        disabled={!interactive}
                        aria-pressed={interactive ? !off : undefined}
                        onClick={() => onToggleSeries?.(item.key)}
                        className={cn(
                          "text-ink-2 inline-flex items-center gap-1.5 rounded-[6px] px-1.5 py-0.5 text-[12px] transition-opacity",
                          interactive && "hover:bg-hover hover:text-ink-1 cursor-pointer",
                          off && "line-through opacity-35"
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className="size-2 shrink-0 rounded-[2px]"
                          style={{ backgroundColor: item.color }}
                        />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              {extra}
              {exportable && !loading && !empty && (
                <button
                  type="button"
                  title={t("charts.exportPng")}
                  aria-label={t("charts.exportPng")}
                  onClick={() =>
                    void handleExport().catch(error => {
                      console.error("[charts] PNG 导出失败", error);
                      setExportFailed(true);
                    })
                  }
                  className="text-ink-3 hover:bg-hover hover:text-ink-1 inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[12px] transition-colors"
                >
                  <Download className="size-3.5" strokeWidth={1.75} />
                  <span>{t("charts.exportPng")}</span>
                </button>
              )}
            </div>
          </div>
        )}

        <div ref={bodyRef} className={cn("relative min-h-0 w-full flex-1", bodyClassName)}>
          {loading ? (
            <ChartLoadingSkeleton />
          ) : empty ? (
            <ChartEmptyState title={emptyTitle} hint={emptyHint} />
          ) : (
            children
          )}
        </div>

        {exportable && !empty && !loading && exportFailed && (
          <div role="alert">{t("charts.exportFailed")}</div>
        )}
        {footer && (
          <div className="text-ink-3 flex items-center justify-between text-[11.5px]">{footer}</div>
        )}
      </div>
    </ChartExportContext.Provider>
  );
}
