import { useContext, useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { DndContext, useDragLayer } from "react-dnd";
import { useSlateStatic } from "slate-react";
import { MdDragIndicator } from "react-icons/md";
import {
  AlignLeft,
  CheckSquare,
  Code2,
  GitBranch,
  Heading,
  Image as ImageIcon,
  Info,
  Link2,
  Minus,
  Music,
  Quote,
  Sigma,
  Square,
  Table2,
  Video,
} from "lucide-react";
import { cn } from "@tau/ui";

import { editorT } from "../../../i18n-runtime";
import type { DragPreviewData, DragPreviewIcon } from "../../api/drag";
import type { EditorThemeMode } from "../../theme/ThemeService";
import { EDITOR_DRAG_TYPE, useActiveSideDrop, type BlockDragItem } from "./dragSession";

const CARD_WIDTH = 320;
const CARD_OFFSET_X = 16;
const CARD_OFFSET_Y = -14;
const VIEWPORT_MARGIN = 10;
const ESTIMATED_CARD_HEIGHT = 86;

const ICON_MAP: Record<DragPreviewIcon, typeof Square> = {
  text: AlignLeft,
  heading: Heading,
  code: Code2,
  image: ImageIcon,
  video: Video,
  audio: Music,
  table: Table2,
  callout: Info,
  quote: Quote,
  checklist: CheckSquare,
  math: Sigma,
  diagram: GitBranch,
  link: Link2,
  divider: Minus,
  block: Square,
};

function PreviewIconBadge({ icon }: { icon?: DragPreviewIcon }) {
  const Icon = ICON_MAP[icon ?? "block"];
  return (
    <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-[var(--ed-bg-hover)] text-[var(--ed-text-secondary)]">
      <Icon className="size-3.5" strokeWidth={1.75} />
    </span>
  );
}

function DragPreviewCard({
  preview,
  sideDropLabel,
}: {
  preview: DragPreviewData;
  sideDropLabel: string | null;
}) {
  const [failedThumb, setFailedThumb] = useState<string | null>(null);
  const showThumb = Boolean(preview.thumbnail && failedThumb !== preview.thumbnail);
  const hasBody = Boolean(showThumb || preview.text || preview.meta);
  const isCompactLabelOnly = !hasBody && Boolean(preview.label);
  const showMetaRow = !isCompactLabelOnly && Boolean(preview.label || sideDropLabel);
  const isSideDrop = sideDropLabel !== null;

  return (
    <div
      data-block-drag-preview
      className={cn(
        "flex w-[320px] max-w-[min(320px,72vw)] items-start gap-2.5 rounded-[10px] border border-solid bg-[var(--ed-bg-surface)] px-3 py-2.5 text-[var(--ed-text)] shadow-[var(--ed-shadow-float)]",
        isCompactLabelOnly && "items-center py-2",
        isSideDrop
          ? "border-[color:color-mix(in_srgb,var(--ed-accent)_48%,var(--ed-border))]"
          : "border-[var(--ed-border)]"
      )}
    >
      <span
        aria-hidden
        className={cn(
          "flex size-[18px] shrink-0 items-center justify-center text-[var(--ed-text-tertiary)]",
          !isCompactLabelOnly && "mt-0.5"
        )}
      >
        <MdDragIndicator className="size-4" />
      </span>

      <div className="min-w-0 flex-1">
        {isCompactLabelOnly ? (
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {preview.icon && <PreviewIconBadge icon={preview.icon} />}
              <span className="truncate text-[13px] leading-[1.4] font-medium text-[var(--ed-text)]">
                {preview.label}
              </span>
            </div>
            {sideDropLabel && (
              <span className="shrink-0 rounded-[4px] bg-[var(--ed-accent-soft)] px-1.5 py-0.5 text-[10.5px] leading-none font-medium text-[var(--ed-accent-text)]">
                {sideDropLabel}
              </span>
            )}
          </div>
        ) : (
          <>
            {showMetaRow && (
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="truncate text-[11px] leading-4 font-medium text-[var(--ed-text-tertiary)]">
                  {preview.label ?? ""}
                </span>
                {sideDropLabel && (
                  <span className="shrink-0 rounded-[4px] bg-[var(--ed-accent-soft)] px-1.5 py-0.5 text-[10.5px] leading-none font-medium text-[var(--ed-accent-text)]">
                    {sideDropLabel}
                  </span>
                )}
              </div>
            )}

            {showThumb ? (
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-solid border-[var(--ed-border)] bg-[var(--ed-bg-page)]">
                  <img
                    src={preview.thumbnail}
                    alt=""
                    onError={() => setFailedThumb(preview.thumbnail ?? null)}
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  {preview.text && (
                    <div className="truncate text-[12.5px] leading-[1.45] font-medium text-[var(--ed-text)]">
                      {preview.text}
                    </div>
                  )}
                  {preview.meta && (
                    <div className="truncate text-[11px] leading-[1.4] text-[var(--ed-text-tertiary)]">
                      {preview.meta}
                    </div>
                  )}
                </div>
              </div>
            ) : preview.variant === "code" ? (
              <div className="overflow-hidden rounded-[6px] border border-solid border-[var(--ed-border-soft)] bg-[var(--ed-code-bg)] px-2 py-1.5 font-[family-name:var(--ed-font-mono)] text-[11px] leading-[1.45] whitespace-pre text-[var(--ed-text-secondary)]">
                <div className="line-clamp-2 overflow-hidden">
                  {preview.text || preview.meta || ""}
                </div>
              </div>
            ) : preview.variant === "callout" ? (
              <div className="rounded-[6px] bg-[var(--ed-bg-hover)] px-2.5 py-1.5 text-[12.5px] leading-[1.48] text-[var(--ed-text)] shadow-[inset_2.5px_0_0_var(--ed-accent)]">
                <div className="line-clamp-2">{preview.text || preview.meta || ""}</div>
              </div>
            ) : preview.variant === "heading" ? (
              <div className="line-clamp-1 text-[14px] leading-[1.45] font-semibold text-[var(--ed-text)]">
                {preview.text}
              </div>
            ) : preview.icon ? (
              <div className="flex items-start gap-2">
                <PreviewIconBadge icon={preview.icon} />
                <div className="min-w-0 flex-1">
                  {preview.text && (
                    <div className="line-clamp-2 text-[13px] leading-[1.5] text-[var(--ed-text)]">
                      {preview.text}
                    </div>
                  )}
                  {preview.meta && (
                    <div className="mt-0.5 truncate text-[11px] leading-[1.4] text-[var(--ed-text-tertiary)]">
                      {preview.meta}
                    </div>
                  )}
                </div>
              </div>
            ) : preview.text ? (
              <div className="line-clamp-2 text-[13px] leading-[1.5] text-[var(--ed-text)]">
                {preview.text}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

export interface BlockDragLayerProps {
  containerRef: RefObject<HTMLDivElement | null>;
  themeKey?: string;
  mode?: EditorThemeMode;
  themeOverridden?: boolean;
}

function BlockDragLayerInner({
  containerRef,
  themeKey,
  mode,
  themeOverridden,
}: BlockDragLayerProps) {
  const editor = useSlateStatic();
  const portalRef = useRef<HTMLDivElement>(null);

  const { isDragging, itemType, item, clientOffset } = useDragLayer(monitor => ({
    isDragging: monitor.isDragging(),
    itemType: monitor.getItemType(),
    item: monitor.getItem() as BlockDragItem | null,
    clientOffset: monitor.getClientOffset(),
  }));

  const isBlockDragActive = isDragging && itemType === EDITOR_DRAG_TYPE;
  const sideDrop = useActiveSideDrop(editor);

  // 任意编辑器进入块拖拽时同步标记容器，隐藏所有非拖块的悬停手柄
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (isBlockDragActive) {
      el.setAttribute("data-block-dragging", "true");
      return () => {
        el.removeAttribute("data-block-dragging");
      };
    }
    el.removeAttribute("data-block-dragging");
  }, [containerRef, isBlockDragActive]);

  if (
    !isBlockDragActive ||
    !item ||
    item.sourceEditor !== editor ||
    !clientOffset ||
    typeof document === "undefined"
  ) {
    return null;
  }

  const zoom =
    (portalRef.current as (HTMLDivElement & { currentCSSZoom?: number }) | null)?.currentCSSZoom ||
    1;
  const viewportW = typeof window !== "undefined" ? window.innerWidth / zoom : 1280;
  const viewportH = typeof window !== "undefined" ? window.innerHeight / zoom : 800;
  const rawX = clientOffset.x / zoom + CARD_OFFSET_X;
  const rawY = clientOffset.y / zoom + CARD_OFFSET_Y;
  const x = Math.max(VIEWPORT_MARGIN, Math.min(rawX, viewportW - CARD_WIDTH - VIEWPORT_MARGIN));
  const y = Math.max(
    VIEWPORT_MARGIN,
    Math.min(rawY, viewportH - ESTIMATED_CARD_HEIGHT - VIEWPORT_MARGIN)
  );
  const sideDropLabel = sideDrop ? editorT(editor, "core.drag.sideColumns") : null;

  return createPortal(
    <div
      ref={portalRef}
      aria-hidden
      className="tau-editor-surface pointer-events-none fixed inset-0 z-[9999]"
      data-theme={themeOverridden ? themeKey || undefined : undefined}
      data-mode={themeOverridden ? mode : undefined}
    >
      <div style={{ transform: `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)` }}>
        <DragPreviewCard preview={item.preview} sideDropLabel={sideDropLabel} />
      </div>
    </div>,
    document.body
  );
}

/**
 * 块拖拽实体暖纸跟随层：仅在源编辑器内渲染一份，通过 Portal 挂到 body 避开白板缩放与裁切容器。
 */
export function BlockDragLayer(props: BlockDragLayerProps) {
  const { dragDropManager } = useContext(DndContext);
  if (!dragDropManager) return null;
  return <BlockDragLayerInner {...props} />;
}
