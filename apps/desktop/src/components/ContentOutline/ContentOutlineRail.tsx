/**
 * 窄留白下的常驻大纲：每个标题一根刻度线并高亮当前节；悬停或键盘聚焦时在左侧展开完整大纲浮层，
 * 浮层盖在正文上方，不占正文宽度。
 * 挂在滚动容器的第一个子位置：零高 sticky 层把刻度条钉在视口右留白顶部，不随页头和正文滚动，
 * 跳转时刻度条与浮层保持不动。滚动容器须带 `@container`（右留白宽度按 cqi 计算）。
 */

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { FadeScroll, cn } from "@tau/ui";
import { PAGE_MARGIN_CSS } from "@/utils/pageMargin";
import type { OutlineHeader } from "./types";
import { getOutlineBaseLevel, useOutlineSync, type ResolveOutlineAnchor } from "./useOutlineSync";
import { OutlineItems } from "./OutlineItems";
import { useContentOutlineI18n } from "./i18n";

/** 刻度条与浮层底边距滚动视口底边 */
const VIEWPORT_BOTTOM_GAP = 12;
const TICK_MAX_HEIGHT = 12;
const TICK_MIN_HEIGHT = 6;
const CLOSE_DELAY_MS = 160;

interface ContentOutlineRailProps {
  headers: OutlineHeader[];
  scrollEl?: HTMLElement | null;
  resolveAnchor?: ResolveOutlineAnchor;
  onNavigate?: (header: OutlineHeader, index: number) => void;
  /** 宿主正文使用自有宽度时，刻度条须落在同一套右留白内。 */
  gutterWidth?: CSSProperties["width"];
  /** 刻度条顶边距滚动视口顶边（px），与宿主常驻大纲列的吸顶偏移一致 */
  top?: number;
}

export function ContentOutlineRail({
  headers: incomingHeaders,
  scrollEl,
  resolveAnchor,
  onNavigate,
  gutterWidth = PAGE_MARGIN_CSS,
  top = 16,
}: ContentOutlineRailProps) {
  const { t } = useContentOutlineI18n();
  const { headers, activeId, scrollToHeader } = useOutlineSync(
    incomingHeaders,
    scrollEl,
    resolveAnchor
  );
  const railRef = useRef<HTMLDivElement>(null);
  const navigate = onNavigate ?? scrollToHeader;
  const panelScrollRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef(0);
  const [open, setOpen] = useState(false);
  const [viewportHeight, setViewportHeight] = useState(0);

  useLayoutEffect(() => {
    if (!scrollEl) return;
    const update = () => setViewportHeight(scrollEl.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [scrollEl]);

  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  // 当前节的刻度滚出刻度条可视区时，把它带回中间
  useEffect(() => {
    const rail = railRef.current;
    const tick = rail?.querySelector<HTMLElement>("[data-active]");
    if (!rail || !tick) return;
    const top = tick.offsetTop - rail.scrollTop;
    if (top < 0 || top + tick.offsetHeight > rail.clientHeight) {
      rail.scrollTop = tick.offsetTop - rail.clientHeight / 2;
    }
  }, [activeId]);

  const show = () => {
    window.clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const hide = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  };

  useLayoutEffect(() => {
    if (!open) return;
    panelScrollRef.current
      ?.querySelector<HTMLElement>("[aria-current]")
      ?.scrollIntoView({ block: "nearest" });
  }, [open]);

  if (headers.length === 0) return null;
  const baseLevel = getOutlineBaseLevel(headers);
  const maxHeight = Math.max(0, viewportHeight - top - VIEWPORT_BOTTOM_GAP);
  // 刻度条上下各 8px 内边距不参与刻度分配
  const railMaxHeight = maxHeight - 16;
  const tickHeight = Math.max(
    TICK_MIN_HEIGHT,
    Math.min(TICK_MAX_HEIGHT, railMaxHeight / headers.length)
  );

  return (
    <div className="pointer-events-none sticky top-0 z-10 h-0">
      <div className="ml-auto flex justify-center" style={{ width: gutterWidth, paddingTop: top }}>
        <nav
          aria-label={t("title")}
          className="pointer-events-auto relative"
          onMouseEnter={show}
          onMouseLeave={hide}
          onFocus={show}
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) hide();
          }}
          onKeyDown={event => {
            if (event.key !== "Escape" || !open) return;
            setOpen(false);
            (document.activeElement as HTMLElement | null)?.blur();
          }}
        >
          {/* 刻度只服务指针；刻度条本身可聚焦，聚焦后展开浮层，键盘与读屏走浮层里的完整大纲 */}
          <div
            ref={railRef}
            tabIndex={0}
            aria-label={t("title")}
            className="rounded-tau-sm flex w-6 flex-col items-end overflow-y-auto py-2 outline-none [scrollbar-width:none] focus-visible:shadow-[var(--tau-focus-ring)] [&::-webkit-scrollbar]:hidden"
            style={{ maxHeight: maxHeight || undefined }}
          >
            {headers.map((header, index) => {
              const active = header.id === activeId;
              const depth = Math.min(header.level - baseLevel, 1);
              return (
                <button
                  key={header.id}
                  type="button"
                  tabIndex={-1}
                  aria-hidden
                  data-active={active || undefined}
                  onClick={() => navigate(header, index)}
                  style={{ height: tickHeight } as CSSProperties}
                  className="group/tick flex w-6 shrink-0 cursor-pointer items-center justify-end"
                >
                  <span
                    className={cn(
                      "ease-tau-out block h-0.5 rounded-full transition-[width,background-color] duration-150",
                      active
                        ? cn("bg-accent", depth ? "w-3" : "w-[18px]")
                        : cn(
                            "bg-line-2 group-hover/tick:bg-ink-3",
                            open && "bg-ink-3",
                            depth ? "w-2" : "w-3.5"
                          )
                    )}
                  />
                </button>
              );
            })}
          </div>
          <div
            inert={!open}
            className={cn(
              "bg-surface border-line-1 shadow-float rounded-tau-md ease-tau-out absolute top-0 right-[calc(100%+8px)] z-10 flex w-[248px] flex-col overflow-hidden border transition-[opacity,translate] duration-150",
              open ? "translate-x-0 opacity-100" : "pointer-events-none translate-x-1.5 opacity-0"
            )}
            style={{ maxHeight: maxHeight || undefined }}
          >
            {/* 右内边距扣掉 FadeScroll 的 6px 透明边 */}
            <FadeScroll
              scrollRef={panelScrollRef}
              className="min-h-0 flex-1 pt-1 pr-0.5 pb-2.5 pl-2"
            >
              <OutlineItems headers={headers} activeId={activeId} onSelect={navigate} />
            </FadeScroll>
          </div>
        </nav>
      </div>
    </div>
  );
}
