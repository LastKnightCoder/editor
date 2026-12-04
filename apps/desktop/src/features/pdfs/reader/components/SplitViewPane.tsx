/**
 * 同文档分屏对照副视图：
 * - 共享主阅读器同一份文档实例（经独立 `SPLIT_STAGE_TOKEN` 驱动第二个 `<Stage>`，零额外解码开销）；
 * - 专注对照查看：支持独立翻页、缩放、一键对齐主屏当前页、切换上下/左右分屏与关闭；
 * - 同步渲染页面位图（含夜间反色）、引擎高亮/下划线与只读区域标注框，避免重复挂载选区浮条与页边栏。
 */

import { useEffect, useMemo, useRef } from "react";
import { ChevronDown, ChevronUp, Columns2, LocateFixed, Minus, Plus, Rows2, X } from "lucide-react";
import { AnnotationLayer } from "@embedpdf/react/annotation";
import { RenderLayer } from "@embedpdf/react/render";
import { Scrollbar, Stage, useStage, useStageState } from "@embedpdf/react/stage";
import { IconButton, cn } from "@tau/ui";
import type { PdfAnnotation } from "@/types";
import { pdfText, pdfValue, usePdfI18n } from "../../i18n";
import { COLOR_SPECS, annotationColor, annotationPage, annotationRect } from "../annotationModel";
import { SPLIT_STAGE_TOKEN, overlayProps } from "../readerContext";
import type { SplitDirection } from "../readerPrefs";

export interface SplitViewPaneProps {
  initialPageIndex: number;
  primaryPage: number;
  totalPages: number;
  night: boolean;
  records: readonly PdfAnnotation[];
  direction: SplitDirection;
  onToggleDirection: () => void;
  onClose: () => void;
}

const ICON = { size: 14, strokeWidth: 1.8 } as const;

export function SplitViewPane({
  initialPageIndex,
  primaryPage,
  totalPages,
  night,
  records,
  direction,
  onToggleDirection,
  onClose,
}: SplitViewPaneProps) {
  usePdfI18n();

  const splitStage = useStage(SPLIT_STAGE_TOKEN);
  const splitState = useStageState(undefined, SPLIT_STAGE_TOKEN);
  const initializedRef = useRef(false);

  const layoutReady = splitState.pageCount > 0;
  const page = splitState.currentPageIndex + 1;
  const total = splitState.pageCount || totalPages;
  const zoomLabel =
    splitState.zoomLevel > 0 ? `${Math.round(splitState.zoomLevel * 100)}%` : "100%";

  // 首次就绪时定位到打开分屏时的主屏页，随后完全独立滚动
  useEffect(() => {
    if (!layoutReady || initializedRef.current) return;
    initializedRef.current = true;
    splitStage.goToPage(initialPageIndex, { behavior: "instant" });
  }, [layoutReady, initialPageIndex, splitStage]);

  const areaRecordsByPage = useMemo(() => {
    const map = new Map<number, PdfAnnotation[]>();
    for (const record of records) {
      if (record.type !== "area") continue;
      const pageIndex = annotationPage(record) - 1;
      const list = map.get(pageIndex);
      if (list) list.push(record);
      else map.set(pageIndex, [record]);
    }
    return map;
  }, [records]);

  const syncToPrimary = () => {
    splitStage.goToPage(Math.max(0, primaryPage - 1), { behavior: "smooth" });
  };

  const toggleDirectionTitle =
    direction === "vertical" ? pdfText("split.switchHorizontal") : pdfText("split.switchVertical");

  return (
    <div className="bg-surface-hover flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div
        {...overlayProps}
        className="bg-surface border-line-2 flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b px-2.5 [&>*]:shrink-0"
      >
        <span className="bg-surface-hover text-ink-3 rounded-full px-2 py-0.5 text-[11px] font-medium">
          {pdfText("split.badge")}
        </span>
        <IconButton
          title={pdfText("split.prevPage")}
          aria-label={pdfText("split.prevPage")}
          onClick={() => splitStage.previousPage({ behavior: "smooth" })}
          className="size-6"
        >
          <ChevronUp {...ICON} />
        </IconButton>
        <span className="text-tau-meta text-ink-2 min-w-[52px] text-center tabular-nums">
          <b className="text-ink-1 font-semibold">{page}</b> / {total}
        </span>
        <IconButton
          title={pdfText("split.nextPage")}
          aria-label={pdfText("split.nextPage")}
          onClick={() => splitStage.nextPage({ behavior: "smooth" })}
          className="size-6"
        >
          <ChevronDown {...ICON} />
        </IconButton>
        <span aria-hidden className="bg-line-1 mx-0.5 h-3.5 w-px shrink-0" />
        <IconButton
          title={pdfText("zoom.out")}
          aria-label={pdfText("zoom.out")}
          onClick={() => splitStage.zoomOut()}
          className="size-6"
        >
          <Minus {...ICON} />
        </IconButton>
        <button
          type="button"
          title={pdfText("zoom.fitWidth")}
          onClick={() => splitStage.fitWidth()}
          className="rounded-tau-sm text-tau-meta text-ink-2 hover:bg-hover hover:text-ink-1 h-6 min-w-[42px] px-1 tabular-nums"
        >
          {zoomLabel}
        </button>
        <IconButton
          title={pdfText("zoom.in")}
          aria-label={pdfText("zoom.in")}
          onClick={() => splitStage.zoomIn()}
          className="size-6"
        >
          <Plus {...ICON} />
        </IconButton>
        <span className="flex-1" />
        <button
          type="button"
          title={pdfText("split.syncPrimaryHint", { page: pdfValue(primaryPage) })}
          onClick={syncToPrimary}
          className="rounded-tau-sm text-tau-meta text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex h-6 items-center gap-1 px-2 transition-colors duration-150"
        >
          <LocateFixed size={13} strokeWidth={1.8} />
          <span>{pdfText("split.syncPrimary")}</span>
        </button>
        <IconButton
          title={toggleDirectionTitle}
          aria-label={toggleDirectionTitle}
          onClick={onToggleDirection}
          className="size-6"
        >
          {direction === "vertical" ? <Columns2 {...ICON} /> : <Rows2 {...ICON} />}
        </IconButton>
        <IconButton
          title={pdfText("split.closeShortcut")}
          aria-label={pdfText("split.closeShortcut")}
          onClick={onClose}
          className="size-6"
        >
          <X {...ICON} />
        </IconButton>
      </div>

      <Stage
        token={SPLIT_STAGE_TOKEN}
        className="min-h-0 min-w-0 flex-1"
        overlay={
          <>
            <Scrollbar axis="y" className="right-1" />
            <Scrollbar axis="x" className="bottom-1" />
          </>
        }
      >
        {pageCtx => {
          const areaList = areaRecordsByPage.get(pageCtx.pageIndex) ?? [];
          const scale = pageCtx.transform.viewScale;
          return (
            <div className="relative h-full w-full" draggable={false}>
              <div
                className={cn(
                  "absolute inset-0 overflow-hidden",
                  night && "[filter:invert(0.88)_hue-rotate(180deg)]"
                )}
              >
                <RenderLayer />
              </div>
              <AnnotationLayer />
              {areaList.length > 0 && (
                <div className="pointer-events-none absolute inset-0 z-[2]">
                  {areaList.map(record => {
                    const rect = annotationRect(record);
                    if (!rect) return null;
                    const spec = COLOR_SPECS[annotationColor(record)];
                    return (
                      <div
                        key={record.id}
                        aria-hidden
                        className={cn(
                          "rounded-tau-sm absolute border-2",
                          spec.border,
                          spec.areaFill
                        )}
                        style={{
                          left: rect.x * scale,
                          top: rect.y * scale,
                          width: rect.width * scale,
                          height: rect.height * scale,
                        }}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          );
        }}
      </Stage>
    </div>
  );
}
