/**
 * 卡片墙：置顶双列横卡 + 时间分组（今天/昨天/本周/本月/更早），组内等高网格
 * （同行 stretch 拉齐）。
 *
 * 虚拟化 = 行级 @tanstack/react-virtual（按行切分，非整卡虚拟）：行序列
 * [置顶头 / 置顶行×n / 组头 / 卡片行×n]…，行高动态 measure。列数由
 * ResizeObserver 观察滚动容器宽派生（仅用于数据切行，布局仍是 CSS grid）。
 * 分组头暂不吸顶（虚拟行内 sticky 不可靠）。
 */

import { useCardsI18n } from "../i18n";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowUp, Maximize2, MoreHorizontal, Pin } from "lucide-react";
import type { ICard } from "@/types";
import { ContentPreview } from "@/components/ContentPreview";
import { cn, useEdgeFade, IconButton, Tag } from "@tau/ui";
import { SelectionCheckbox } from "@/features/shared/list/BatchControls";
import { useListI18n } from "@/features/shared/list/i18n";
import { bucketByTimeGroups } from "../queries";
import { CardActionMenu } from "./CardActionMenu";
import { CardItemView } from "./CardItemView";
import { FadeWhenOverflow } from "./FadeWhenOverflow";
import { useScrollTopOnChange } from "@/hooks/useScrollTopOnChange";
import type { CardItemActions, CardSelection, CardTimeGroupKey } from "../types";
import { formatListDate } from "@/features/shared/list/format";
import { cardMorphKey } from "../morph";

const MIN_CARD_WIDTH = 288;
const GAP = 16;
const FEATURED_COLS = 2;
const HEAD_HEIGHT = 44;
const FEATURED_ESTIMATE = 150;
const CARD_ESTIMATE = 170;

type WallRow =
  | { kind: "search-head"; count: number; ids: number[] }
  | { kind: "pin-head"; count: number; ids: number[] }
  | { kind: "featured"; cards: ICard[] }
  | { kind: "group-head"; group: CardTimeGroupKey; count: number; ids: number[] }
  | { kind: "cards"; cards: ICard[] };

export interface CardWallListProps {
  cards: ICard[];
  actions: CardItemActions;
  selection?: CardSelection;
  resetScrollKey?: string;
  /** 搜索态：按相关性平铺展示，不拆置顶与时间分组 */
  flat?: boolean;
  searchQuery?: string;
  matchSnippets?: ReadonlyMap<number, string>;
}

export function CardWallList({
  cards,
  actions,
  selection,
  resetScrollKey,
  flat = false,
  searchQuery,
  matchSnippets,
}: CardWallListProps) {
  const { t } = useCardsI18n();
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [cols, setCols] = useState(3);
  const [showBackToTop, setShowBackToTop] = useState(false);
  useEdgeFade(scrollEl);

  useScrollTopOnChange(scrollEl, resetScrollKey, () => setShowBackToTop(false));

  /* 列数跟随滚动容器宽（侧栏收起/拖宽/窗口缩放统一覆盖；rAF 合并） */
  const widthRef = useRef(0);
  useLayoutEffect(() => {
    const el = scrollEl;
    if (!el) return;
    let raf = 0;
    const measure = () => {
      const style = getComputedStyle(el);
      const width =
        el.clientWidth -
        parseFloat(style.paddingLeft || "0") -
        parseFloat(style.paddingRight || "0");
      if (width === widthRef.current) return;
      widthRef.current = width;
      setCols(Math.max(1, Math.min(6, Math.floor((width + GAP) / (MIN_CARD_WIDTH + GAP)))));
    };
    /* 初次同步对齐：layout effect 与其中的 setState 均先于首帧绘制，避免先画默认 3 列、下一帧才收缩 */
    measure();
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [scrollEl]);

  /** 置顶列数跟随主列数：窄屏单列时置顶与普通卡同宽，层级靠左色脊 / 徽章保底 */
  const featuredCols = Math.min(FEATURED_COLS, cols);

  const rows = useMemo<WallRow[]>(() => {
    const list: WallRow[] = [];
    if (flat) {
      if (cards.length > 0) {
        list.push({ kind: "search-head", count: cards.length, ids: cards.map(c => c.id) });
        for (let i = 0; i < cards.length; i += cols) {
          list.push({ kind: "cards", cards: cards.slice(i, i + cols) });
        }
      }
      return list;
    }
    const tops = cards.filter(card => card.isTop);
    if (tops.length > 0) {
      list.push({ kind: "pin-head", count: tops.length, ids: tops.map(c => c.id) });
      for (let i = 0; i < tops.length; i += featuredCols) {
        list.push({ kind: "featured", cards: tops.slice(i, i + featuredCols) });
      }
    }
    for (const group of bucketByTimeGroups(cards)) {
      list.push({
        kind: "group-head",
        group: group.key,
        count: group.cards.length,
        ids: group.cards.map(c => c.id),
      });
      for (let i = 0; i < group.cards.length; i += cols) {
        list.push({ kind: "cards", cards: group.cards.slice(i, i + cols) });
      }
    }
    return list;
  }, [cards, cols, featuredCols, flat]);

  /** 预览限高分档：列少卡宽时放宽（减少宽扁卡下部留白），列多卡窄时收紧（防挤压） */
  const previewMaxH = cols <= 2 ? 200 : cols >= 4 ? 120 : 150;
  const featuredMaxH = cols <= 2 ? 180 : cols >= 4 ? 120 : 140;

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollEl,
    estimateSize: index => {
      const row = rows[index];
      if (row.kind === "search-head" || row.kind === "pin-head" || row.kind === "group-head")
        return HEAD_HEIGHT;
      if (row.kind === "featured") return FEATURED_ESTIMATE;
      return CARD_ESTIMATE;
    },
    overscan: 6,
    getItemKey: index => {
      const row = rows[index];
      if (row.kind === "search-head") return "search-head";
      if (row.kind === "pin-head") return "pin-head";
      if (row.kind === "group-head") return `head-${row.group}`;
      const first = row.cards[0];
      return `${row.kind}-${first.id}`;
    },
  });

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={setScrollEl}
        onScroll={event => setShowBackToTop(event.currentTarget.scrollTop > 100)}
        className="edge-fade-scroll -mx-[18px] min-h-0 flex-1 overflow-y-auto px-[18px]"
      >
        {rows.length === 0 ? null : (
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {virtualizer.getVirtualItems().map(item => {
              const row = rows[item.index];
              return (
                <div
                  key={item.key}
                  ref={virtualizer.measureElement}
                  data-index={item.index}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${item.start}px)`,
                  }}
                >
                  {row.kind === "search-head" && (
                    <SectionHead
                      first={item.index === 0}
                      label={t("group.searchResults")}
                      count={row.count}
                      ids={row.ids}
                      selection={selection}
                    />
                  )}
                  {row.kind === "pin-head" && (
                    <SectionHead
                      first={item.index === 0}
                      label={t("group.pinned")}
                      count={row.count}
                      ids={row.ids}
                      selection={selection}
                    />
                  )}
                  {row.kind === "group-head" && (
                    <SectionHead
                      first={item.index === 0}
                      label={t(`group.${row.group}`)}
                      count={row.count}
                      ids={row.ids}
                      selection={selection}
                    />
                  )}
                  {row.kind === "featured" && (
                    <div
                      className="grid gap-4 pb-4"
                      style={{
                        gridTemplateColumns: `repeat(${Math.min(featuredCols, row.cards.length)}, minmax(0, 1fr))`,
                      }}
                    >
                      {row.cards.map(card => (
                        <FeaturedCard
                          key={card.id}
                          card={card}
                          actions={actions}
                          selection={selection}
                          previewMaxHeight={featuredMaxH}
                        />
                      ))}
                    </div>
                  )}
                  {row.kind === "cards" && (
                    <div
                      className="grid items-stretch gap-4 pb-4"
                      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
                    >
                      {row.cards.map(card => (
                        <CardItemView
                          key={card.id}
                          card={card}
                          actions={actions}
                          selection={selection}
                          previewMaxHeight={previewMaxH}
                          highlight={searchQuery}
                          matchSnippet={matchSnippets?.get(card.id)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {showBackToTop && (
        <IconButton
          title={t("backTop")}
          className="bg-surface enabled:hover:bg-surface-hover shadow-float rounded-tau-md absolute right-3 bottom-5 size-9"
          onClick={() => {
            virtualizer.scrollToOffset(0);
            setShowBackToTop(false);
          }}
        >
          <ArrowUp className="size-4" strokeWidth={1.75} />
        </IconButton>
      )}
    </div>
  );
}

/** first = 墙内首个组头不压上边距；其余组头 pt-4 叠加上行 pb-4 构成 32px 组间距 */
function SectionHead({
  label,
  count,
  ids,
  selection,
  first = false,
}: {
  label: string;
  count: number;
  ids: readonly number[];
  selection?: CardSelection;
  first?: boolean;
}) {
  const { t, locale } = useCardsI18n();
  const { t: tList } = useListI18n();
  const showGroupToggle = Boolean(
    selection?.selecting && selection.onToggleGroup && ids.length > 0
  );
  const allInGroup = showGroupToggle && ids.every(id => selection?.selected.has(id));
  return (
    <header className={cn("flex items-center gap-2 pb-2", first ? "pt-2" : "pt-4")}>
      <b className="text-ink-2 text-[13px] font-semibold">{label}</b>
      <span className="text-ink-3 text-[11px] tabular-nums">
        {t("meta.cards", { count, amount: count.toLocaleString(locale) })}
      </span>
      <span className="bg-line-1 ml-1 h-px flex-1" />
      {showGroupToggle && (
        <button
          type="button"
          onClick={() => selection?.onToggleGroup?.(ids)}
          className="text-accent-text hover:bg-accent-soft rounded-[6px] px-2 py-0.5 text-[11.5px] font-medium transition-colors"
        >
          {tList(allInGroup ? "batch.deselectGroup" : "batch.selectGroup")}
        </button>
      )}
    </header>
  );
}

/** 置顶横卡：双列宽，左缘置顶色脊，正文静态摘要（同条目卡口径） */
function FeaturedCard({
  card,
  actions,
  selection,
  previewMaxHeight,
}: {
  card: ICard;
  actions: CardItemActions;
  selection?: CardSelection;
  previewMaxHeight: number;
}) {
  const { t, locale } = useCardsI18n();
  const selecting = Boolean(selection?.selecting);
  const selected = Boolean(selection?.selected.has(card.id));
  return (
    <article
      tabIndex={0}
      aria-selected={selecting ? selected : undefined}
      data-morph-key={cardMorphKey(card.id)}
      onPointerEnter={() => actions.onPrefetch?.(card)}
      onClick={e => {
        if (selection && (selecting || e.metaKey || e.ctrlKey || e.shiftKey)) {
          e.preventDefault();
          selection.onToggle(card.id, e.shiftKey);
          return;
        }
        actions.onOpen(card);
      }}
      className={cn(
        "bg-surface border-line-1 ease-tau-out group relative flex cursor-pointer overflow-hidden rounded-[var(--tau-radius-lg)] border py-4 pl-[18px] pr-5",
        "transition-[border-color,background-color] duration-200",
        selected ? "border-accent bg-selected" : "hover:border-line-2"
      )}
    >
      <span className="absolute inset-y-0 left-0 w-1" style={{ background: "var(--tau-accent)" }} />
      {selecting ? (
        <div
          className="absolute top-2.5 right-3 z-[2]"
          onClick={e => {
            e.stopPropagation();
            selection?.onToggle(card.id, e.shiftKey);
          }}
        >
          <SelectionCheckbox checked={selected} />
        </div>
      ) : (
        <>
          <span
            className="bg-accent-soft text-accent absolute top-3 right-3.5 grid size-[22px] place-items-center rounded-full transition-opacity duration-150 group-focus-within:opacity-0 group-hover:opacity-0 has-[[aria-expanded=true]]:opacity-0"
            title={t("pinned")}
          >
            <Pin className="size-3" strokeWidth={1.75} />
          </span>
          <div
            className="bg-surface absolute top-2.5 right-3 z-[2] flex gap-0.5 rounded-[8px] opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100"
            onClick={e => e.stopPropagation()}
          >
            <IconButton
              title={t("action.detail")}
              className="size-[22px] rounded-[7px]"
              onClick={() => actions.onOpenDetail(card)}
            >
              <Maximize2 className="size-[13px]" strokeWidth={1.75} />
            </IconButton>
            <CardActionMenu
              card={card}
              actions={actions}
              trigger={
                <IconButton title={t("action.more")} className="size-[22px] rounded-[7px]">
                  <MoreHorizontal className="size-[13px]" strokeWidth={1.75} />
                </IconButton>
              }
            />
          </div>
        </>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden pr-7">
          <FadeWhenOverflow style={{ maxHeight: previewMaxHeight }}>
            <ContentPreview content={card.content} />
          </FadeWhenOverflow>
        </div>
        <div className="text-ink-3 flex min-w-0 items-center gap-1.5 text-[11.5px] tabular-nums">
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden"
            title={card.tags.join("、")}
          >
            {card.tags.map(tag => (
              <Tag key={tag} title={tag} className="shrink-0">
                {tag}
              </Tag>
            ))}
          </div>
          <span className="flex shrink-0 items-center gap-2.5">
            {card.linkCount > 0 && (
              <span className="text-info">⇄ {card.linkCount.toLocaleString(locale)}</span>
            )}
            <span>
              {t("meta.words", { count: card.count, amount: card.count.toLocaleString(locale) })}
            </span>
            <span>{formatListDate(card.create_time, locale, false)}</span>
          </span>
        </div>
      </div>
    </article>
  );
}
