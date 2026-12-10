/**
 * 卡组 pills（与待办项目 pills / 文章标签 pills 同构）：今日总览 + 各卡组（图标 + 待复习数），
 * 卡组多时横向滚动，右缘还有内容时渐隐。右键卡组 pill = 卡组菜单。
 */

import { flashcardsTranslator, useFlashcardsI18n } from "../i18n";
import { extractDeckParentId, getDeckAncestors } from "@tau/shared/flashcard-schedule";
import type { FlashcardDeck } from "@/types";
import { ContextMenu, FilterPill } from "@tau/ui";
import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { DeckMark } from "./FlashcardBits";

export function DeckPills({
  decks,
  dueBySubtree,
  totalDue,
  value,
  onChange,
  renderDeckMenu,
}: {
  decks: FlashcardDeck[];
  dueBySubtree: Map<number, number>;
  totalDue: number;
  /** null = 今日总览 */
  value: number | null;
  onChange(deckId: number | null): void;
  renderDeckMenu(deck: FlashcardDeck): ReactNode;
}) {
  useFlashcardsI18n();
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const rootDecks = useMemo(() => {
    const idSet = new Set(decks.map(d => d.id));
    return decks.filter(d => {
      const pid = extractDeckParentId(d.meta);
      return pid == null || !idSet.has(pid);
    });
  }, [decks]);

  const activeRootId = useMemo(() => {
    if (value == null) return null;
    const chain = getDeckAncestors(decks, value);
    return chain.length > 0 ? chain[0].id : value;
  }, [value, decks]);

  useLayoutEffect(() => {
    const el = scrollEl;
    if (!el) return;
    const measure = () => setCanScrollRight(el.scrollWidth - el.scrollLeft - el.clientWidth > 8);
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", measure);
      ro?.disconnect();
    };
  }, [scrollEl, rootDecks]);

  const fadeMask = canScrollRight
    ? {
        maskImage: "linear-gradient(90deg, #000 0%, #000 calc(100% - 28px), transparent 100%)",
        WebkitMaskImage:
          "linear-gradient(90deg, #000 0%, #000 calc(100% - 28px), transparent 100%)",
      }
    : undefined;

  return (
    <div className="flex h-9 flex-none items-center pb-1">
      {/* py-1：给 pill 的 shadow-card 留出不被横向滚动裁掉的空间 */}
      <div
        ref={setScrollEl}
        className="flex min-w-0 items-center gap-1.5 overflow-x-auto py-1"
        style={fadeMask}
      >
        <FilterPill
          variant="raised"
          active={value === null}
          onClick={() => onChange(null)}
          label={flashcardsTranslator.t("ui.todaysOverview")}
          count={totalDue || undefined}
        />
        {rootDecks.map(deck => (
          <ContextMenu key={deck.id} content={renderDeckMenu(deck)}>
            <FilterPill
              variant="raised"
              active={activeRootId === deck.id}
              onClick={() => onChange(deck.id)}
              label={deck.name}
              count={dueBySubtree.get(deck.id) || undefined}
              icon={<DeckMark deck={deck} size="xs" className="-ml-1" />}
            />
          </ContextMenu>
        ))}
      </div>
    </div>
  );
}
