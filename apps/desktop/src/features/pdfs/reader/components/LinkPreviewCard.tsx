/**
 * 内链悬停预读卡与外链极简地址胶囊：
 * - 内链悬停：未钉住时经 `<Anchored>` 紧贴链接上方/下方出现；点击「钉住」后停靠到阅读井右上角，
 *   允许用户继续滚动正文与做标注的同时对照公式或图表。
 * - 目标内容通过 `render.renderPage(dest.page, { rect, width })` 实时渲染真实 PDF 裁剪位图，
 *   夜间模式下同步应用页面反色滤镜，左侧以极细陶土橙竖标指示精确目标行。
 * - 外链悬停：仅展示极简不透明暖纸域名胶囊，不弹大卡片。
 */

import { useEffect, useState } from "react";
import { CornerDownLeft, ExternalLink, Pin, X } from "lucide-react";
import type { PageDestination, PageRef } from "@embedpdf/engine";
import { Anchored } from "@embedpdf/react/anchored";
import { useRender } from "@embedpdf/react/render";
import { usePageList } from "@embedpdf/react/runtime";
import { cn } from "@tau/ui";
import { useOverlayDismiss } from "@/page/PageProvider";
import { pdfText, pdfValue, usePdfI18n } from "../../i18n";
import { computePreviewCropRect } from "../jumpHistory";
import { overlayProps } from "../readerContext";

export interface LinkPreviewTarget {
  linkId: string;
  sourcePage: PageRef;
  sourceBounds: { x: number; y: number; width: number; height: number };
  destination: PageDestination;
  destPageIndex: number;
  destSection?: string;
  pinned: boolean;
}

export interface ExternalLinkHint {
  linkId: string;
  sourcePage: PageRef;
  sourceBounds: { x: number; y: number; width: number; height: number };
  host: string;
  displayPath: string;
  isWeb: boolean;
}

const PREVIEW_CARD_WIDTH = 392;
const PREVIEW_CARD_MAX_HEIGHT = 240;

interface LinkPreviewCardProps {
  preview: LinkPreviewTarget;
  night: boolean;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onTogglePin: () => void;
  onJump: () => void;
  onClose: () => void;
}

function PreviewCardBody({
  preview,
  night,
  onMouseEnter,
  onMouseLeave,
  onTogglePin,
  onJump,
  onClose,
}: LinkPreviewCardProps) {
  usePdfI18n();

  const render = useRender();
  const pages = usePageList();
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const destPageInfo = pages[preview.destPageIndex];
  const crop = destPageInfo
    ? computePreviewCropRect(preview.destination, destPageInfo.size, {
        width: PREVIEW_CARD_WIDTH,
        height: PREVIEW_CARD_MAX_HEIGHT,
      })
    : null;

  const cropKey = crop
    ? `${preview.destination.page.objectNumber}:${Math.round(crop.rect.x)}:${Math.round(crop.rect.y)}:${Math.round(crop.rect.width)}:${Math.round(crop.rect.height)}`
    : null;

  useEffect(() => {
    setImageUrl(null);
    setFailed(false);
    if (!crop || !cropKey) return;
    const controller = new AbortController();
    let revoke: (() => void) | undefined;

    const dpr = Math.min(2, window.devicePixelRatio || 2);
    const width = Math.round(PREVIEW_CARD_WIDTH * dpr);

    void (async () => {
      try {
        const pageImage = await render.renderPage(preview.destination.page, {
          rect: crop.rect,
          width,
          signal: controller.signal,
        });
        const obj = await pageImage.objectUrl().abortWith(controller.signal);
        if (controller.signal.aborted) {
          obj.revoke();
          return;
        }
        revoke = obj.revoke;
        setImageUrl(obj.url);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    })();

    return () => {
      controller.abort();
      revoke?.();
    };
    // cropKey 完整编码了目标页与裁剪矩形
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [render, cropKey]);

  const pageNumber = preview.destPageIndex + 1;
  const aspectRatio = crop ? crop.rect.width / crop.rect.height : 16 / 9;

  return (
    <div
      {...overlayProps}
      role="dialog"
      aria-label={pdfText("link.previewTitle", { page: pdfValue(pageNumber) })}
      onPointerDown={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className="bg-surface border-line-1 shadow-float rounded-tau-md pointer-events-auto flex shrink-0 flex-col overflow-hidden border"
      style={{ width: PREVIEW_CARD_WIDTH, maxWidth: "100%" }}
    >
      <div className="border-line-2 bg-surface flex items-center gap-1.5 border-b px-2.5 py-1.5">
        <span className="text-tau-meta text-ink-1 shrink-0 font-semibold tabular-nums">
          {pdfText("page.number", { page: pdfValue(pageNumber) })}
        </span>
        {preview.destSection && (
          <span className="text-tau-meta text-ink-3 min-w-0 flex-1 truncate">
            {preview.destSection}
          </span>
        )}
        {!preview.destSection && <span className="flex-1" />}
        <button
          type="button"
          aria-pressed={preview.pinned}
          title={preview.pinned ? pdfText("link.unpin") : pdfText("link.pin")}
          onClick={onTogglePin}
          className={cn(
            "rounded-tau-sm text-tau-meta inline-flex items-center gap-1 px-1.5 py-0.5 transition-colors duration-150",
            preview.pinned
              ? "bg-selected text-accent-text"
              : "text-ink-2 hover:bg-hover hover:text-ink-1"
          )}
        >
          <Pin size={12} strokeWidth={1.75} />
          <span>{preview.pinned ? pdfText("link.pinned") : pdfText("link.pin")}</span>
        </button>
        <button
          type="button"
          title={pdfText("link.goTo")}
          onClick={onJump}
          className="rounded-tau-sm text-tau-meta text-accent-text hover:bg-accent-soft inline-flex items-center gap-1 px-1.5 py-0.5 font-medium transition-colors duration-150"
        >
          <span>{pdfText("link.goTo")}</span>
          <CornerDownLeft size={12} strokeWidth={1.75} />
        </button>
        {preview.pinned && (
          <button
            type="button"
            title={pdfText("action.closeShortcut")}
            aria-label={pdfText("action.closeShortcut")}
            onClick={onClose}
            className="rounded-tau-sm text-ink-3 hover:bg-hover hover:text-ink-1 grid size-5 place-items-center transition-colors duration-150"
          >
            <X size={13} strokeWidth={1.75} />
          </button>
        )}
      </div>

      <div
        className="relative w-full overflow-hidden bg-white"
        style={{ aspectRatio: String(aspectRatio) }}
      >
        {imageUrl ? (
          <img
            src={imageUrl}
            alt={pdfText("link.previewTitle", { page: pdfValue(pageNumber) })}
            draggable={false}
            className={cn(
              "block h-full w-full object-contain select-none",
              night && "[filter:invert(0.88)_hue-rotate(180deg)]"
            )}
          />
        ) : (
          <div className="bg-surface-hover text-tau-meta text-ink-3 flex h-full min-h-[120px] items-center justify-center">
            {failed ? pdfText("link.previewFailed") : pdfText("link.previewLoading")}
          </div>
        )}
        {crop && (
          <span
            aria-hidden
            className="bg-accent pointer-events-none absolute left-1.5 w-[2.5px] rounded-full"
            style={{ top: `${Math.round(crop.indicatorFraction * 100)}%`, height: 28 }}
          />
        )}
      </div>
    </div>
  );
}

export function LinkPreviewCard(props: LinkPreviewCardProps) {
  useOverlayDismiss(props.onClose, true);

  if (props.preview.pinned) {
    return (
      <div className="pointer-events-none max-w-full shrink-0">
        <PreviewCardBody {...props} />
      </div>
    );
  }

  return (
    <Anchored
      anchor={{ page: props.preview.sourcePage, bounds: props.preview.sourceBounds }}
      gap={8}
      placement="top"
    >
      <PreviewCardBody {...props} />
    </Anchored>
  );
}

export function ExternalLinkPill({ hint }: { hint: ExternalLinkHint }) {
  usePdfI18n();

  return (
    <Anchored anchor={{ page: hint.sourcePage, bounds: hint.sourceBounds }} gap={6} placement="top">
      <div
        {...overlayProps}
        className="bg-surface border-line-1 shadow-lift pointer-events-none inline-flex max-w-[340px] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px]"
      >
        <span className="text-ink-1 truncate font-medium">{hint.host}</span>
        {hint.displayPath && <span className="text-ink-3 truncate">{hint.displayPath}</span>}
        <ExternalLink size={12} strokeWidth={1.75} className="text-ink-3 shrink-0" />
        {hint.isWeb && (
          <span className="text-ink-3 border-line-1 ml-0.5 shrink-0 border-l pl-1.5 text-[11px]">
            {pdfText("link.ctrlExternalHint")}
          </span>
        )}
      </div>
    </Anchored>
  );
}
