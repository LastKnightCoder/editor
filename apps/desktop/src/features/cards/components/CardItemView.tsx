/**
 * 卡片墙条目卡（等高网格卡）。
 *
 * 结构 = 正文快照摘要（前 3 块静态渲染，限高截断）+ 标签行贴底
 * （同行等高由行容器 stretch 保证）。hover 平铺
 * 「详情 / 更多」；更多菜单走域内共享的 CardActionMenu（与预览 ⋯ 菜单同源）。
 */

import { useCardsI18n } from "../i18n";
import { Maximize2, MoreHorizontal, Pin } from "lucide-react";
import type { ICard } from "@/types";
import { ContentPreview } from "@/components/ContentPreview";
import { FadeWhenOverflow } from "./FadeWhenOverflow";
import { IconButton, cn, Tag } from "@tau/ui";
import { SelectionCheckbox } from "@/features/shared/list/BatchControls";
import { CardActionMenu } from "./CardActionMenu";
import { HighlightedText } from "./HighlightedText";
import { parseSearchTerms } from "../searchModel";
import type { CardItemActions, CardSelection } from "../types";
import { formatListDate } from "@/features/shared/list/format";
import { cardMorphKey } from "../morph";

export interface CardItemViewProps {
  card: ICard;
  actions: CardItemActions;
  selection?: CardSelection;
  /** 正文预览限高（px），由墙的列数分档决定（列少放宽、列多收紧） */
  previewMaxHeight?: number;
  highlight?: string;
  matchSnippet?: string;
}

export function CardItemView({
  card,
  actions,
  selection,
  previewMaxHeight = 150,
  highlight,
  matchSnippet,
}: CardItemViewProps) {
  const { t, locale } = useCardsI18n();
  const selecting = Boolean(selection?.selecting);
  const selected = Boolean(selection?.selected.has(card.id));
  const terms = highlight ? parseSearchTerms(highlight) : [];
  const isTagMatched = (tag: string) => {
    if (terms.length === 0) return false;
    const lower = tag.toLowerCase();
    return terms.some(term => lower.includes(term));
  };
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
        "bg-surface border-line-1 ease-tau-out group relative flex cursor-pointer flex-col gap-2 rounded-[var(--tau-radius-md)] border p-[13px] pb-[11px]",
        // 落在卡片库那张纸上：细描边分隔，hover 只加深描边、不加阴影
        "transition-[border-color,background-color] duration-200",
        selected ? "border-accent bg-selected" : "hover:border-line-2"
      )}
      style={!selected && card.isTop ? { borderColor: "var(--tau-accent)" } : undefined}
    >
      {/* 常态右上角悬停操作绝对定位，不给未多选态预留顶部空白占位；多选态原位切为勾选框 */}
      {selecting ? (
        <div
          className="absolute top-2 right-2 z-[2]"
          onClick={e => {
            e.stopPropagation();
            selection?.onToggle(card.id, e.shiftKey);
          }}
        >
          <SelectionCheckbox checked={selected} />
        </div>
      ) : (
        <div
          className="bg-surface absolute top-2 right-2 z-[2] flex gap-0.5 rounded-[8px] opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100"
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
      )}

      {card.isTop && (
        <div className="flex items-center gap-1.5 text-[11px]">
          <Pin
            className="text-accent size-3 shrink-0"
            strokeWidth={1.75}
            aria-label={t("pinned")}
          />
        </div>
      )}

      {/* 正文预览保留格式，限高避免长内容撑开卡片；溢出时底部一行渐隐替代硬切 */}
      <div className={cn("min-h-0 min-w-0 flex-1 overflow-hidden", selecting && "pr-6")}>
        <FadeWhenOverflow style={{ maxHeight: previewMaxHeight }}>
          <ContentPreview content={card.content} highlight={highlight} />
        </FadeWhenOverflow>
      </div>

      {matchSnippet && (
        <div className="border-accent/65 bg-accent-soft/45 text-ink-2 line-clamp-2 rounded-r-[6px] border-l-2 py-0.5 pr-1.5 pl-2 text-[11.5px] leading-[1.45]">
          <HighlightedText text={matchSnippet} query={highlight} />
        </div>
      )}

      <div className="flex min-w-0 items-center gap-1.5">
        <div
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden"
          title={card.tags.join("、")}
        >
          {card.tags.slice(0, 2).map(tag => {
            const matched = isTagMatched(tag);
            return (
              <Tag key={tag} color={matched ? "orange" : "gray"} showDot={false}>
                <HighlightedText text={tag} query={highlight} />
              </Tag>
            );
          })}
          {card.tags.length > 2 && <Tag title={card.tags.join("、")}>+{card.tags.length - 2}</Tag>}
        </div>
        <span className="text-ink-3 flex shrink-0 items-center gap-2 text-[10.5px] tabular-nums">
          {card.linkCount > 0 && (
            <span className="text-info">
              {t("meta.links", {
                count: card.linkCount,
                amount: card.linkCount.toLocaleString(locale),
              })}
            </span>
          )}
          <span>
            {t("meta.words", { count: card.count, amount: card.count.toLocaleString(locale) })}
          </span>
          <span>{formatListDate(card.create_time, locale, false)}</span>
        </span>
      </div>
    </article>
  );
}
