import { getWhiteboardDocument } from "@tau/whiteboard/collaboration";
import { useQuery } from "@tanstack/react-query";
import { resolveWhiteboardEntity } from "@/commands/whiteboard-document";
import useSettingStore from "@/stores/useSettingStore";
/**
 * 画布里嵌入的白板卡片：引用整块白板（whiteboardId，旧元素的误拼 key whiteBoardId 兼容读取），
 * 显示缩略图 + 标题 + 页数，双击打开白板详情（上次停留的页）；在白板详情里双击时沿跳转链前进（trail 参数，
 * 见 features/whiteboards/navigation.ts），目标已在链上则截回那一级。沿链回来时这张卡片被定位并闪一下（element:flash）。
 *
 * 旧元素只记了页 id（whiteboardContentId，误拼 key 兼容读取）：能反查到所属白板时按该白板显示，
 * 双击打开白板详情并定位到这一页；反查不到（独立页）才打开单页画布。
 */

import { memo, useContext, useEffect, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { Presentation } from "lucide-react";
import { cn, toast } from "@tau/ui";

import { Board } from "@tau/whiteboard";
import { SKETCH_MEDIA_FRAME } from "@tau/whiteboard";
import { useSketch, useIsLowZoom } from "@tau/whiteboard";
import { SketchRect as SketchRect } from "@tau/whiteboard";
import { WhiteboardElement } from "@tau/whiteboard";
import LocalImage from "@/components/LocalImage";
import { DesktopPageSchematic as PageSchematic } from "../../DesktopPageSchematic";
import { openPage } from "@/services/page-navigation";
import { useWhiteboardDetail, useWhiteboardOwner } from "@/features/whiteboards/queries";
import { enterBoard, formatTrail, toItem } from "@/features/whiteboards/model";
import { WhiteboardNavContext, requestReveal } from "@/features/whiteboards/navigation";
import { displayTitle } from "@/features/whiteboards/format";
import { useWhiteboardI18n, whiteboardTranslator } from "@/features/whiteboards/i18n";
import { handTextClass } from "@tau/whiteboard";

interface WhiteboardCardProps {
  board: Board;
  element: WhiteboardElement;
}

// 固定高度常量
export const WHITEBOARD_CARD_HEIGHT = 80;

/** 画布纸底 + 点阵（示意图的底，同白板列表卡片） */
const CANVAS_BG =
  "bg-surface-hover bg-[radial-gradient(color-mix(in_srgb,var(--tau-ink-1)_13%,transparent)_1px,transparent_1.2px)] bg-[length:10px_10px]";

const WhiteboardCard = memo((props: WhiteboardCardProps) => {
  const { t } = useWhiteboardI18n();
  const { element, board } = props;
  const sketch = useSketch(element);
  const isLowZoom = useIsLowZoom();
  const nav = useContext(WhiteboardNavContext);
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    let timer = 0;
    const onFlash = (id: string) => {
      if (id !== element.id) return;
      setFlash(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setFlash(false), 1400);
    };
    board.on("element:flash", onFlash);
    return () => {
      board.off("element:flash", onFlash);
      window.clearTimeout(timer);
    };
  }, [board, element.id]);
  const { x, y, width, name } = element;
  const height = WHITEBOARD_CARD_HEIGHT;

  const database = useSettingStore(state => state.setting.database.active);
  const resolved = useQuery({
    queryKey: ["whiteboard-entity", database, element.entity],
    queryFn: () =>
      element.entity?.kind === "whiteboard"
        ? resolveWhiteboardEntity(database, element.entity)
        : Promise.resolve(null),
    enabled: !!element.entity,
    refetchOnWindowFocus: true,
  });
  const boardId = element.entity
    ? (resolved.data ?? null)
    : getWhiteboardDocument(board)
      ? null
      : (element.whiteboardId ?? element.whiteBoardId ?? null);
  const legacyPageId =
    !getWhiteboardDocument(board) && !element.entity && boardId === null
      ? (element.whiteboardContentId ?? element.whiteBoardContentId ?? null)
      : null;
  const detail = useWhiteboardDetail(boardId);
  const { owner, loading: ownerLoading } = useWhiteboardOwner(legacyPageId);
  const whiteboard = boardId !== null ? detail.board : owner;
  const loading = boardId !== null ? detail.loading && !detail.error : ownerLoading;
  const item = whiteboard ? toItem(whiteboard) : null;
  // 引用的整块白板已删除；旧的独立页仍可打开
  const missing = !loading && !item && legacyPageId === null;

  const [failedCover, setFailedCover] = useState<string>();
  const cover = item?.snapshot && item.snapshot !== failedCover ? item.snapshot : "";
  const firstPage = item?.pages[0];

  const handleDoubleClick = useMemoizedFn((e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (loading) return;
    try {
      if (item) {
        const next = nav
          ? enterBoard(
              nav.trail,
              { boardId: nav.boardId, pageId: nav.pageId, elementId: element.id },
              item.id
            )
          : null;
        if (next?.back) requestReveal(next.back.pageId, next.back.elementId);
        const page = next?.back?.pageId ?? legacyPageId;
        openPage("whiteboard-detail", {
          id: item.id,
          ...(page !== null ? { page } : {}),
          ...(next ? { trail: formatTrail(next.trail) } : {}),
        });
      } else if (legacyPageId !== null) {
        openPage("whiteboard-content", { id: legacyPageId });
      } else {
        toast.error(whiteboardTranslator.t("reference.deleted"));
      }
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : whiteboardTranslator.t("reference.openFailed")
      );
    }
  });

  const title = item ? displayTitle(item, t) : name || t("untitled");
  const meta = loading
    ? t("reference.loading")
    : missing
      ? t("reference.deleted")
      : item
        ? t("reference.meta", { pages: item.pages.length, elements: item.elementCount })
        : t("reference.standalone");

  const useSimplifiedRender = isLowZoom && !flash;

  return (
    <>
      {useSimplifiedRender ? (
        <g onDoubleClick={handleDoubleClick} className="cursor-move">
          <rect
            x={x}
            y={y}
            width={width}
            height={height}
            rx={12}
            ry={12}
            fill="var(--tau-bg-surface)"
            stroke={sketch.enabled ? "none" : "var(--tau-line-1)"}
            strokeWidth={1}
            opacity={missing ? 0.6 : 1}
          />
          <rect
            x={x + 8}
            y={y + 8}
            width={Math.min(102, Math.max(24, (height - 16) * 1.6))}
            height={height - 16}
            rx={8}
            ry={8}
            fill="var(--tau-bg-hover)"
            className="pointer-events-none"
          />
          {width > 140 && (
            <>
              <rect
                x={x + 122}
                y={y + 24}
                width={Math.max(24, (width - 138) * 0.72)}
                height={10}
                rx={5}
                fill="var(--tau-ink-1)"
                opacity={0.25}
                className="pointer-events-none"
              />
              <rect
                x={x + 122}
                y={y + 44}
                width={Math.max(20, (width - 138) * 0.48)}
                height={8}
                rx={4}
                fill="var(--tau-ink-3)"
                opacity={0.22}
                className="pointer-events-none"
              />
            </>
          )}
        </g>
      ) : (
        <foreignObject x={x} y={y} width={width} height={height} className="overflow-visible">
          <div
            onDoubleClick={handleDoubleClick}
            title={t("reference.open")}
            className={cn(
              "bg-surface border-line-1 flex size-full cursor-move items-center gap-2.5 overflow-hidden rounded-[12px] border p-2",
              "ease-tau-out transition-[box-shadow,border-color] duration-300",
              flash
                ? "border-accent shadow-[0_0_0_4px_color-mix(in_srgb,var(--tau-accent)_28%,transparent)]"
                : sketch.enabled
                  ? "border-transparent"
                  : "shadow-card hover:shadow-lift",
              handTextClass(sketch),
              missing && "opacity-60"
            )}
          >
            <div
              className={cn(
                "relative aspect-[16/10] h-full shrink-0 overflow-hidden rounded-[8px] shadow-[inset_0_0_0_1px_var(--tau-line-2)]",
                CANVAS_BG
              )}
            >
              {cover ? (
                <LocalImage
                  url={cover}
                  className="absolute inset-0 size-full object-cover select-none"
                  draggable={false}
                  onLoadError={() => setFailedCover(cover)}
                />
              ) : firstPage && firstPage.elementCount > 0 ? (
                <PageSchematic
                  elements={firstPage.elements}
                  aspect={16 / 10}
                  className="absolute inset-0 size-full"
                />
              ) : (
                <Presentation
                  className="text-ink-3 absolute inset-0 m-auto size-5"
                  strokeWidth={1.5}
                />
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-ink-1 truncate text-[14px] leading-[1.4] font-semibold">
                {title}
              </span>
              <span className="text-ink-3 truncate text-[12px] tabular-nums">{meta}</span>
            </div>
          </div>
        </foreignObject>
      )}
      {/* 定位闪烁是交互反馈，保持普通描边 */}
      {sketch.enabled && !flash && (
        <SketchRect
          x={x}
          y={y}
          width={width}
          height={height}
          radius={12}
          stroke={SKETCH_MEDIA_FRAME}
          strokeWidth={1.5}
          level={sketch.level}
          seed={sketch.seed}
        />
      )}
    </>
  );
});

export default WhiteboardCard;
