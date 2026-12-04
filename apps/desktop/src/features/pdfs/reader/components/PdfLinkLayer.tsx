/**
 * 页面内链与外链交互层（挂在 Stage.children 页面坐标系内）：
 * - 基于 `linkPlugin()` 暴露的链接几何绘制克制的悬停反馈（暖陶底线 / 虚线），不上浮不改变布局；
 * - 不阻断 `pointerdown`：在链接文字上拖动划词正常触发选区，仅在无拖拽/无选区的轻点时触发跳转；
 * - 抓手模式（`pan`）或框选截图模式（`snapshot`）下自动隐身，不干扰平移与框选；
 * - 修饰键外链在本层仲裁，避免全局 capture 监听绕过划词与标注手势。
 */

import { useEffect, useRef } from "react";
import { useMemoizedFn } from "ahooks";
import type { PageRef } from "@embedpdf/engine";
import { useAnnotation } from "@embedpdf/react/annotation";
import {
  useInteraction,
  useInteractionEvent,
  useInteractionState,
} from "@embedpdf/react/interaction";
import { LinkToken, useLink, type Link } from "@embedpdf/react/link";
import { shallowArray, usePage, useSelector } from "@embedpdf/react/runtime";
import { useSelection } from "@embedpdf/react/selection";
import { cn } from "@tau/ui";
import { classifyLinkUri } from "../jumpHistory";

export interface PdfLinkLayerProps {
  onLinkHoverEnter: (pageRef: PageRef, link: Link) => void;
  onLinkHoverLeave: (linkId: string) => void;
  onLinkActivate: (pageRef: PageRef, link: Link, modifiers: { external: boolean }) => void;
}

const CLICK_MOVE_THRESHOLD_PX = 4;
const SINGLE_CLICK_DELAY_MS = 400;

interface LinkPress {
  x: number;
  y: number;
  button: number;
  blocked: boolean;
  handled: boolean;
}

export function PdfLinkLayer({
  onLinkHoverEnter,
  onLinkHoverLeave,
  onLinkActivate,
}: PdfLinkLayerProps) {
  const page = usePage();
  const linkCap = useLink();
  const selection = useSelection();
  const annotation = useAnnotation();
  const interaction = useInteraction();
  const activeToolId = useInteractionState(state => state.activeToolId);
  const links = useSelector(LinkToken, cap => cap.listLinks(page.ref), shallowArray);
  const press = useRef<LinkPress | null>(null);
  const clickTimer = useRef<number | null>(null);

  const cancelClick = useMemoizedFn(() => {
    if (clickTimer.current !== null) window.clearTimeout(clickTimer.current);
    clickTimer.current = null;
  });

  const annotationAt = (x: number, y: number) => {
    const hit = annotation.getAt(page.ref, page.toPagePoint(x, y));
    return hit !== null && hit.subtype !== "link";
  };

  const queueClick = (item: Link, external: boolean) => {
    const started = press.current;
    if (!started || started.handled || started.blocked || selection.hasSelection()) return;
    started.handled = true;
    // 等待双击选词窗口结束；期间新按下、拖拽或工具切换都会取消。
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = null;
      if (
        !started.blocked &&
        !selection.hasSelection() &&
        !annotationAt(started.x, started.y) &&
        interaction.getActiveToolId() === "pointer"
      ) {
        onLinkActivate(page.ref, item, { external });
      }
    }, SINGLE_CLICK_DELAY_MS);
  };

  useEffect(() => {
    void linkCap.ensureLoaded(page.ref).catch(error => {
      console.warn("[pdf-reader] 链接加载失败", error);
    });
  }, [linkCap, page.ref]);

  useEffect(() => cancelClick, [cancelClick]);
  useInteractionEvent(cap => cap.onGestureStarted, cancelClick);
  useEffect(() => {
    if (activeToolId !== "pointer") cancelClick();
  }, [activeToolId, cancelClick]);

  // 非默认指针工具（抓手平移 / Alt 框选截图等）下让位，不拦截指针
  if (activeToolId !== "pointer" || links.length === 0) return null;

  const scale = page.transform.viewScale;

  return (
    <div className="pointer-events-none absolute inset-0 z-[2]">
      {links.map(item => {
        const resolution = linkCap.resolve(item.target);
        if (resolution.kind === "reported") return null;

        const isUri = resolution.kind === "uri";
        const classified = isUri ? classifyLinkUri(resolution.uri) : null;
        const webHref = classified?.kind === "web" ? classified.uri : undefined;

        return (
          <a
            key={item.id}
            role="link"
            tabIndex={0}
            aria-label={linkCap.getLabel(item)}
            onPointerDownCapture={e => {
              cancelClick();
              press.current = {
                x: e.clientX,
                y: e.clientY,
                button: e.button,
                blocked: e.button !== 0 || annotationAt(e.clientX, e.clientY),
                handled: false,
              };
            }}
            onPointerMove={e => {
              const started = press.current;
              if (
                e.buttons &&
                started &&
                Math.hypot(e.clientX - started.x, e.clientY - started.y) >= CLICK_MOVE_THRESHOLD_PX
              ) {
                started.blocked = true;
                cancelClick();
              }
            }}
            onPointerCancel={() => {
              press.current = null;
              cancelClick();
            }}
            onPointerEnter={e => {
              if (!e.buttons && !annotationAt(e.clientX, e.clientY))
                onLinkHoverEnter(page.ref, item);
            }}
            onPointerLeave={e => {
              if (e.buttons && press.current) {
                press.current.blocked = true;
                cancelClick();
              }
              onLinkHoverLeave(item.id);
            }}
            onClick={e => {
              e.preventDefault();
              if (e.detail >= 2) {
                cancelClick();
                return;
              }
              if (e.detail === 0 && !press.current) {
                cancelClick();
                onLinkActivate(page.ref, item, { external: e.ctrlKey || e.metaKey });
                return;
              }
              const started = press.current;
              if (
                started &&
                Math.hypot(e.clientX - started.x, e.clientY - started.y) >= CLICK_MOVE_THRESHOLD_PX
              )
                started.blocked = true;
              queueClick(item, e.ctrlKey || e.metaKey);
            }}
            onDoubleClick={cancelClick}
            onContextMenu={e => {
              // macOS 的 Ctrl 主键单击可能同时产生 contextmenu 和 click，共用一次手势。
              if (!e.ctrlKey || !webHref || press.current?.button !== 0) return;
              e.preventDefault();
              e.stopPropagation();
              queueClick(item, true);
            }}
            onKeyDown={e => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                cancelClick();
                press.current = null;
                onLinkActivate(page.ref, item, { external: e.ctrlKey || e.metaKey });
              }
            }}
            className={cn(
              "pointer-events-auto absolute block cursor-pointer rounded-[2px] border-b transition-[background-color,border-color] duration-150 focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--tau-accent)]",
              isUri
                ? "border-dashed border-transparent hover:border-[var(--tau-info)] hover:bg-[var(--tau-info-soft)]/50"
                : "border-transparent hover:border-[var(--tau-accent)] hover:bg-[var(--tau-accent-soft)]"
            )}
            style={{
              left: item.bounds.x * scale,
              top: item.bounds.y * scale,
              width: item.bounds.width * scale,
              height: item.bounds.height * scale,
            }}
          />
        );
      })}
    </div>
  );
}
