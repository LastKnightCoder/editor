/**
 * 卡片库列表视图：行式平铺，点列头排序（创建 / 更新 / 字数 / 链接，置顶始终在前）。
 *
 * 行 = 标题（AI 标题优先）+ 一行摘要 | 标签 | 链接 | 字数 | 更新 | 创建 | 悬停操作（详情 + ⋯）；
 * 点行打开预览弹窗，与卡片墙同一组操作。行高固定，@tanstack/react-virtual 定高虚拟滚动；
 * 列头在滚动容器内吸顶（scrollMargin 让出列头高度）。
 */

import { useCardsI18n } from "../i18n";
import { useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Link2, Maximize2, MoreHorizontal, Star } from "lucide-react";
import type { ICard } from "@/types";
import { IconButton, cn, useEdgeFade } from "@tau/ui";
import { SelectionCheckbox } from "@/features/shared/list/BatchControls";
import { ListTags, SortHeader } from "@/features/shared/list/ListControls";
import { formatRelativeTime, formatListDate } from "@/features/shared/list/format";
import { cardListText, type CardListSort } from "../listModel";
import { parseSearchTerms } from "../searchModel";
import { CardActionMenu } from "./CardActionMenu";
import { HighlightedText } from "./HighlightedText";
import { useScrollTopOnChange } from "@/hooks/useScrollTopOnChange";
import type { CardItemActions, CardSelection } from "../types";
import { cardMorphKey } from "../morph";

/** 每行虚拟槽位含 6px 间距（实际行高 54px），避免多选连续行背景粘连 */
const ROW_HEIGHT = 60;
const ROW_INNER_HEIGHT = 54;
const HEAD_HEIGHT = 32;
/** 列头分隔线与首行之间的留白，避免首行悬停底色贴线 */
const HEAD_GAP = 6;
const ROWS_TOP = HEAD_HEIGHT + HEAD_GAP;
const COLS =
  "grid grid-cols-[minmax(240px,1fr)_minmax(120px,200px)_52px_64px_80px_96px_56px] items-center gap-4";
const COLS_SELECT =
  "grid grid-cols-[24px_minmax(240px,1fr)_minmax(120px,200px)_52px_64px_80px_96px_56px] items-center gap-4";

export interface CardListViewProps {
  cards: ICard[];
  sort: CardListSort;
  relevanceOrder: boolean;
  onSortChange(sort: CardListSort): void;
  actions: CardItemActions;
  selection?: CardSelection;
  /** 变化时滚回顶部（标签或搜索词切换） */
  resetScrollKey?: string;
  searchQuery?: string;
  matchSnippets?: ReadonlyMap<number, string>;
}

export function CardListView({
  cards,
  sort,
  relevanceOrder: useRelevanceOrder,
  onSortChange,
  actions,
  selection,
  resetScrollKey,
  searchQuery,
  matchSnippets,
}: CardListViewProps) {
  const { t } = useCardsI18n();
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  useEdgeFade(scrollEl, { top: false });
  const rows = cards;

  useScrollTopOnChange(
    scrollEl,
    `${resetScrollKey ?? ""}\n${useRelevanceOrder ? "relevance" : sort}`
  );

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollEl,
    estimateSize: () => ROW_HEIGHT,
    scrollMargin: ROWS_TOP,
    overscan: 10,
    getItemKey: index => rows[index].id,
  });

  const head = (key: CardListSort, label: string, className?: string) => (
    <SortHeader
      label={label}
      active={!useRelevanceOrder && sort === key}
      onSort={() => {
        onSortChange(key);
      }}
      className={className}
    />
  );

  const selecting = Boolean(selection?.selecting);
  const colsClass = selecting ? COLS_SELECT : COLS;
  const allSelected =
    selecting && rows.length > 0 && rows.every(c => selection?.selected.has(c.id));
  const someSelected = selecting && rows.some(c => selection?.selected.has(c.id));

  return (
    <div
      ref={setScrollEl}
      className="edge-fade-scroll -mx-[18px] min-h-0 flex-1 overflow-y-auto px-[18px]"
    >
      <div
        className={cn(
          colsClass,
          "bg-surface text-tau-sm text-ink-3 sticky top-0 z-[2] px-3 shadow-[0_1px_0_var(--tau-line-2)]"
        )}
        style={{ height: HEAD_HEIGHT }}
      >
        {selecting && (
          <SelectionCheckbox
            checked={allSelected}
            indeterminate={!allSelected && someSelected}
            onClick={() => selection?.onToggleAll?.()}
            className="-ml-1"
          />
        )}
        <span>{t("column.content")}</span>
        <span>{t("column.tags")}</span>
        {head("links", t("column.links"), "justify-self-end")}
        {head("words", t("column.words"), "justify-self-end")}
        {head("updated", t("column.updated"))}
        {head("created", t("column.created"))}
        <span />
      </div>
      <div
        style={{ height: virtualizer.getTotalSize(), marginTop: HEAD_GAP, position: "relative" }}
      >
        {virtualizer.getVirtualItems().map(item => (
          <CardListRow
            key={item.key}
            card={rows[item.index]}
            actions={actions}
            selection={selection}
            offset={item.start - ROWS_TOP}
            searchQuery={searchQuery}
            matchSnippet={matchSnippets?.get(rows[item.index].id)}
          />
        ))}
      </div>
    </div>
  );
}

function CardListRow({
  card,
  actions,
  selection,
  offset,
  searchQuery,
  matchSnippet,
}: {
  card: ICard;
  actions: CardItemActions;
  selection?: CardSelection;
  offset: number;
  searchQuery?: string;
  matchSnippet?: string;
}) {
  const { t, locale } = useCardsI18n();
  const selecting = Boolean(selection?.selecting);
  const selected = Boolean(selection?.selected.has(card.id));
  const { title, excerpt } = cardListText(card);
  const terms = searchQuery ? parseSearchTerms(searchQuery) : [];
  const headlineMatches =
    terms.length > 0 && terms.some(term => `${title} ${excerpt}`.toLowerCase().includes(term));
  const subtitleText =
    matchSnippet && !headlineMatches ? matchSnippet : excerpt || (title ? "" : t("card.empty"));
  const cell = "text-tau-sm text-ink-2 truncate tabular-nums";
  return (
    <div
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
      onKeyDown={e => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          if (selection && selecting) selection.onToggle(card.id, false);
          else actions.onOpen(card);
        }
      }}
      className={cn(
        selecting ? COLS_SELECT : COLS,
        "group absolute left-0 top-0 w-full cursor-pointer rounded-[var(--tau-radius-md)] px-3 outline-none transition-[background-color,box-shadow] duration-150 focus-visible:shadow-[var(--tau-focus-ring)]",
        selected
          ? "bg-selected shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--tau-accent)_22%,transparent)]"
          : "hover:bg-hover"
      )}
      style={{ height: ROW_INNER_HEIGHT, transform: `translateY(${offset}px)` }}
    >
      {selecting && (
        <span
          className="-ml-1 flex items-center"
          onClick={e => {
            e.stopPropagation();
            selection?.onToggle(card.id, e.shiftKey);
          }}
        >
          <SelectionCheckbox checked={selected} />
        </span>
      )}
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-1.5 text-[13.5px] font-medium">
          {card.isTop && (
            <Star
              className="text-accent fill-accent size-[13px] shrink-0"
              strokeWidth={1.75}
              aria-label={t("pinned")}
            />
          )}
          <span className="truncate">
            <HighlightedText
              text={title || t("card.fallback", { id: card.id })}
              query={searchQuery}
            />
          </span>
        </p>
        <p className="text-ink-3 truncate text-[11.5px]">
          <HighlightedText text={subtitleText} query={searchQuery} />
        </p>
      </div>
      <ListTags tags={card.tags} />
      <span className={cn(cell, "flex items-center justify-end gap-1")}>
        {card.linkCount > 0 ? (
          <>
            <Link2 className="text-ink-3 size-3 shrink-0" strokeWidth={1.75} />
            {card.linkCount.toLocaleString(locale)}
          </>
        ) : (
          <span className="text-ink-3">—</span>
        )}
      </span>
      <span className={cn(cell, "text-right")}>{card.count.toLocaleString(locale)}</span>
      <span className={cell}>{formatRelativeTime(card.update_time, locale)}</span>
      <span className={cell}>{formatListDate(card.create_time, locale)}</span>
      {selecting ? (
        <span />
      ) : (
        <div
          className="flex justify-end gap-0.5 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100"
          onClick={e => e.stopPropagation()}
        >
          <IconButton
            title={t("action.detail")}
            className="size-[23px] rounded-[7px]"
            onClick={() => actions.onOpenDetail(card)}
          >
            <Maximize2 className="size-[13px]" strokeWidth={1.75} />
          </IconButton>
          <CardActionMenu
            card={card}
            actions={actions}
            trigger={
              <IconButton title={t("action.more")} className="size-[23px] rounded-[7px]">
                <MoreHorizontal className="size-[13px]" strokeWidth={1.75} />
              </IconButton>
            }
          />
        </div>
      )}
    </div>
  );
}
