/**
 * 左板 · 今日总览：顶部今日块（受每日限额保护的计划数 + 构成 + 预计耗时 + 临时追加 + 自定义学习 + 开始复习）→
 * 折叠卡组树（同级按今日子树可学数排序；聚合子树配额 / 构成条 / 7 日到期柱，行尾常驻新建子组与复习图标按钮）。
 */

import {
  flashcardsTranslator,
  flashcardsCount,
  flashcardsDisplayContext,
  useFlashcardsI18n,
} from "../i18n";
import { dueText } from "../format";
import {
  MAX_DECK_DEPTH,
  buildDeckTree,
  extractDeckScheduleOverride,
  getDeckSubtreeIds,
  isCardBuried,
  type DeckTodayPlan,
  type DeckTreeNode,
  type FlashcardScheduleConfig,
  type GlobalTodayPlan,
} from "@tau/shared/flashcard-schedule";
import type { Flashcard, FlashcardDeck } from "@/types";
import { Button, ContextMenu, IconButton, cn } from "@tau/ui";
import { ChevronDown, ChevronRight, FolderPlus, Play, Plus, Sparkles } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { DAY_MS, estimateMinutes, type DeckStats } from "../model";
import { DeckMark, ForecastBars, MixBar } from "./FlashcardBits";

/* 名称列可收到 0（名称 / 描述自带截断）：窄窗下网格不越界撑出横向滚动 */
const ROW_COLS =
  "grid grid-cols-[minmax(0,1fr)_150px_minmax(72px,120px)_58px_58px] items-center gap-x-4";

export function OverviewBoard({
  decks,
  subtreeStats,
  plan,
  schedule,
  queue,
  cards,
  now,
  onStart,
  onOpenCustomStudy,
  onOpenDeck,
  onAddCard,
  onCreateSubDeck,
  onBumpNew,
  renderDeckMenu,
}: {
  decks: FlashcardDeck[];
  subtreeStats: Map<number, DeckStats>;
  plan: GlobalTodayPlan;
  schedule: FlashcardScheduleConfig;
  queue: Flashcard[];
  cards: Flashcard[];
  now: number;
  onStart(deckId: number | null): void;
  onOpenCustomStudy(): void;
  onOpenDeck(deckId: number): void;
  onAddCard(deckId: number): void;
  onCreateSubDeck(parentId: number): void;
  onBumpNew(): void;
  renderDeckMenu(deck: FlashcardDeck): ReactNode;
}) {
  useFlashcardsI18n();
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());

  const laterToday = cards.filter(
    c =>
      c.status !== "suspended" &&
      !isCardBuried(c, now) &&
      c.dueTime > now &&
      new Date(c.dueTime).toDateString() === new Date(now).toDateString()
  ).length;
  const nextDay = cards.filter(
    c =>
      c.status !== "suspended" &&
      !isCardBuried(c, now) &&
      c.dueTime > now &&
      c.dueTime - now < DAY_MS
  ).length;
  const cutoffLabel = `${String(schedule.dayCutoffHour).padStart(2, "0")}:00`;
  const reviewAndLearning = plan.reviewIds.length + plan.learningIds.length;

  const visibleNodes = useMemo(() => {
    const flatNodes = buildDeckTree(decks);
    const byId = new Map(flatNodes.map(n => [n.deck.id, n]));
    const childrenByParent = new Map<number | null, DeckTreeNode<FlashcardDeck>[]>();
    for (const node of flatNodes) {
      const list = childrenByParent.get(node.parentId) ?? [];
      list.push(node);
      childrenByParent.set(node.parentId, list);
    }
    const sortList = (list: DeckTreeNode<FlashcardDeck>[]) =>
      [...list].sort(
        (a, b) =>
          (plan.bySubtree.get(b.deck.id)?.queueIds.length ?? 0) -
          (plan.bySubtree.get(a.deck.id)?.queueIds.length ?? 0)
      );
    const out: DeckTreeNode<FlashcardDeck>[] = [];
    const walk = (parentId: number | null) => {
      for (const node of sortList(childrenByParent.get(parentId) ?? [])) {
        out.push(node);
        if (node.hasChildren && !collapsed.has(node.deck.id)) {
          walk(node.deck.id);
        }
      }
    };
    walk(null);
    return { nodes: out, byId };
  }, [decks, plan.bySubtree, collapsed]);

  const toggleCollapse = (id: number) => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="pr-4 pb-3 pl-[22px]">
      <div className="flex items-center gap-[14px] px-0.5 pt-3 pb-5">
        <div className="min-w-0 flex-1">
          {queue.length > 0 ? (
            <>
              <div className="text-[21px] font-semibold tracking-[-0.01em]">
                {flashcardsCount("count.due", queue.length)}
              </div>
              <div className="text-ink-2 mt-0.5 text-[12.5px] tabular-nums">
                {flashcardsTranslator.t("overview.planSummary", {
                  review: reviewAndLearning,
                  new: plan.newIds.length,
                  cap: plan.dailyNewCap,
                  cutoff: cutoffLabel,
                })}
                <Sep />
                {flashcardsCount("overview.estimate", estimateMinutes(queue))}
                {laterToday > 0 && (
                  <>
                    <Sep />
                    {flashcardsCount("overview.later", laterToday)}
                  </>
                )}
              </div>
              {plan.remainingNewPool > 0 && (
                <div className="text-ink-3 mt-1.5 flex flex-wrap items-center gap-2 text-[12px] tabular-nums">
                  <span>{flashcardsCount("overview.newPool", plan.remainingNewPool)}</span>
                  <button
                    type="button"
                    onClick={onBumpNew}
                    className="text-accent-text hover:bg-accent-soft rounded-[6px] px-1.5 py-0.5 font-medium transition-colors"
                  >
                    {flashcardsTranslator.t("ui.bumpNewCards")}
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="text-[21px] font-semibold tracking-[-0.01em]">
                {cards.length
                  ? flashcardsTranslator.t("ui.todaysReviewIsComplete")
                  : flashcardsTranslator.t("ui.noFlashcardsYet")}
              </div>
              <div className="text-ink-2 mt-0.5 flex flex-wrap items-center gap-2 text-[12.5px]">
                <span>
                  {cards.length
                    ? laterToday
                      ? flashcardsCount("overview.laterDue", laterToday)
                      : flashcardsCount("overview.nextDay", nextDay)
                    : flashcardsTranslator.t("ui.createADeckAndAddAFlashcardOrGenerateFrom")}
                </span>
                {plan.remainingNewPool > 0 && (
                  <button
                    type="button"
                    onClick={onBumpNew}
                    className="text-accent-text hover:bg-accent-soft rounded-[6px] px-1.5 py-0.5 font-medium transition-colors"
                  >
                    {flashcardsTranslator.t("ui.bumpNewCards")}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
        {cards.length > 0 && (
          <Button variant="soft" icon={Sparkles} onClick={onOpenCustomStudy}>
            {flashcardsTranslator.t("ui.customStudy")}
          </Button>
        )}
        {queue.length > 0 && (
          <Button variant="primary" icon={Play} onClick={() => onStart(null)}>
            {flashcardsTranslator.t("ui.startReview")}
          </Button>
        )}
      </div>

      {decks.length > 0 && (
        <section>
          <div className="bg-surface sticky top-0 z-[3] flex items-baseline gap-2.5 px-0.5 pt-3 pb-2">
            <span className="text-[14px] font-semibold">{flashcardsTranslator.t("ui.deck")}</span>
            <span className="text-ink-3 text-[11.5px] tabular-nums">
              {flashcardsTranslator.t("deck.groupStats", {
                decks: decks.length,
                cards: cards.length,
              })}
            </span>
            <span className="text-ink-3 ml-auto text-[11.5px]">
              {flashcardsTranslator.t("ui.sortedByDueCards")}
            </span>
          </div>
          <div className={cn(ROW_COLS, "text-ink-3 px-2.5 pb-1 text-[11px]")}>
            <span className="pl-6">{flashcardsTranslator.t("ui.name")}</span>
            <span>{flashcardsTranslator.t("ui.due")}</span>
            <span>{flashcardsTranslator.t("ui.newLearningReview")}</span>
            <span>{flashcardsTranslator.t("ui.dueIn7Days")}</span>
            <span />
          </div>
          {visibleNodes.nodes.map(node => {
            const { deck, depth, childIds, hasChildren, subtreeIds } = node;
            const s = subtreeStats.get(deck.id);
            const deckPlan = plan.bySubtree.get(deck.id) ?? plan.byDeck.get(deck.id);
            if (!s) return null;
            const override = extractDeckScheduleOverride(deck.meta);
            const deckDueToday = deckPlan?.queueIds.length ?? s.due;
            const isCollapsed = collapsed.has(deck.id);
            const subtreeIdSet = new Set(
              subtreeIds.length ? subtreeIds : getDeckSubtreeIds(decks, deck.id)
            );
            const subtreeCards = cards.filter(c => subtreeIdSet.has(c.deckId));
            return (
              <ContextMenu key={deck.id} content={renderDeckMenu(deck)}>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onOpenDeck(deck.id)}
                  onKeyDown={e => e.key === "Enter" && onOpenDeck(deck.id)}
                  className={cn(
                    ROW_COLS,
                    "hover:bg-hover ease-tau-out group relative cursor-pointer rounded-[12px] px-2.5 py-[9px] outline-none transition-colors duration-150 focus-visible:shadow-[var(--tau-focus-ring)]"
                  )}
                >
                  <div
                    className="flex min-w-0 items-center gap-2.5"
                    style={{ paddingLeft: `${depth * 20}px` }}
                  >
                    {hasChildren ? (
                      <button
                        type="button"
                        aria-label={isCollapsed ? "Expand" : "Collapse"}
                        onClick={e => {
                          e.stopPropagation();
                          toggleCollapse(deck.id);
                        }}
                        className="text-ink-3 hover:text-ink-1 hover:bg-page -ml-1 grid size-5 shrink-0 place-items-center rounded-[5px] transition-colors"
                      >
                        {isCollapsed ? (
                          <ChevronRight size={13} strokeWidth={2} />
                        ) : (
                          <ChevronDown size={13} strokeWidth={2} />
                        )}
                      </button>
                    ) : (
                      <span className="-ml-1 size-5 shrink-0" />
                    )}
                    <DeckMark deck={deck} size={depth > 0 ? "sm" : "md"} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[13.5px] font-medium">{deck.name}</span>
                        {hasChildren && (
                          <span className="bg-page text-ink-3 shrink-0 rounded-[5px] px-1.5 py-px text-[10.5px] tabular-nums">
                            {flashcardsTranslator.t("deck.subDeckCount", {
                              count: childIds.length,
                            })}
                          </span>
                        )}
                        {override?.desiredRetention != null && (
                          <span className="bg-page text-ink-3 shrink-0 rounded-[5px] px-1.5 py-px font-mono text-[10.5px]">
                            R {override.desiredRetention.toFixed(2)}
                          </span>
                        )}
                      </div>
                      <div className="text-ink-3 truncate text-[11.5px]">
                        {deck.description || flashcardsCount("count.cards", s.total)}
                      </div>
                    </div>
                  </div>
                  <DeckDueCell stats={s} deckPlan={deckPlan} deckCards={subtreeCards} now={now} />
                  {s.total ? <MixBar stats={s} /> : <span />}
                  {s.total ? <ForecastBars values={s.forecast} /> : <span />}
                  <div className="flex items-center justify-end gap-0.5">
                    {depth + 1 < MAX_DECK_DEPTH && (
                      <IconButton
                        aria-label={flashcardsTranslator.t("ui.createSubDeck")}
                        title={flashcardsTranslator.t("ui.createSubDeck")}
                        className="text-ink-3 size-7 rounded-full opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [&_svg]:size-3.5"
                        onClick={e => {
                          e.stopPropagation();
                          onCreateSubDeck(deck.id);
                        }}
                      >
                        <FolderPlus strokeWidth={1.75} />
                      </IconButton>
                    )}
                    {deckDueToday > 0 || s.total === 0 ? (
                      <IconButton
                        aria-label={
                          deckDueToday
                            ? flashcardsTranslator.t("ui.review2")
                            : flashcardsTranslator.t("ui.addCard")
                        }
                        title={
                          deckDueToday
                            ? flashcardsTranslator.t("ui.review2")
                            : flashcardsTranslator.t("ui.addCard")
                        }
                        className="text-accent enabled:hover:bg-accent-soft enabled:hover:text-accent size-7 rounded-full [&_svg]:size-3.5"
                        onClick={e => {
                          e.stopPropagation();
                          if (deckDueToday) onStart(deck.id);
                          else onAddCard(deck.id);
                        }}
                      >
                        {deckDueToday ? (
                          <Play fill="currentColor" strokeWidth={0} />
                        ) : (
                          <Plus strokeWidth={2} />
                        )}
                      </IconButton>
                    ) : (
                      <span className="size-7" />
                    )}
                  </div>
                </div>
              </ContextMenu>
            );
          })}
        </section>
      )}
    </div>
  );
}

function Sep() {
  useFlashcardsI18n();
  return <span className="text-ink-3 mx-1.5">·</span>;
}

function DeckDueCell({
  stats,
  deckPlan,
  deckCards,
  now,
}: {
  stats: DeckStats;
  deckPlan?: DeckTodayPlan;
  deckCards: Flashcard[];
  now: number;
}) {
  useFlashcardsI18n();
  if (!stats.total)
    return (
      <span className="text-ink-3 text-[12px]">{flashcardsTranslator.t("ui.noCardsYet")}</span>
    );
  const dueToday = deckPlan ? deckPlan.queueIds.length : stats.due;
  if (!dueToday) {
    const next = deckCards
      .filter(c => c.status !== "suspended" && !isCardBuried(c, now))
      .sort((a, b) => a.dueTime - b.dueTime)[0];
    return (
      <span className="text-ink-3 text-[12px] whitespace-nowrap">
        {next
          ? flashcardsTranslator.t("overview.next", {
              due: dueText(next, now, flashcardsDisplayContext()).text,
            })
          : stats.buried > 0
            ? flashcardsTranslator.t("ui.buriedToday")
            : flashcardsTranslator.t("ui.allSuspended")}
      </span>
    );
  }
  const old = deckPlan ? deckPlan.reviewIds.length + deckPlan.learningIds.length : stats.due;
  const fresh = deckPlan ? deckPlan.newIds.length : 0;
  const leftPool = deckPlan?.remainingNewPool ?? 0;
  return (
    <span className="text-ink-2 truncate text-[12px] whitespace-nowrap tabular-nums">
      <b className="text-ink-1 font-semibold">
        {flashcardsTranslator.t("overview.deckQuota", { review: old, new: fresh })}
      </b>
      {leftPool > 0 && (
        <span className="text-ink-3 ml-1.5 text-[11px]">
          ({flashcardsCount("overview.deckPoolLeft", leftPool)})
        </span>
      )}
    </span>
  );
}
