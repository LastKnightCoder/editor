/**
 * 闪卡复习页 · 复习台（一整张纸，与待办页同构）：
 * 纸顶工具栏（标题 + 今日摘要 + 新建卡组 / 新建闪卡）与卡组 pills（今日总览 + 各卡组）→
 * 纸内列表占满宽度（今日总览 = 今日块 + 卡组行；选中卡组 = 卡组的卡片列表）；
 * 概况（近 7 天评分 / 未来 7 天到期；卡组概况）是右侧非模态抽屉，由工具栏「概况」按钮开关。
 *
 * 复习 = 沉浸模式：页面换成 ReviewSession（同样一整张纸，纸即题卡），
 * 导航侧栏收成图标列（mac 信号灯画在侧栏里，不整列隐藏），
 * 结束后恢复进入前的侧栏状态。编辑 = CardEditorDialog；删除卡片不确认，Toast 撤销 5 秒后才落库。
 * 键位（本页在栈顶、无浮层、不在输入框时）：N 新建闪卡。
 */

import { flashcardsTranslator, flashcardsErrorText, useFlashcardsI18n } from "../i18n";
import { usePage, usePageBreadcrumb, usePageParams } from "@/page/PageProvider";
import { isEditableTarget } from "@tau/ui";
import type { Flashcard, FlashcardDeck, FlashcardType } from "@/types";
import { useQueryClient } from "@tanstack/react-query";
import { Button, IconButton, Loading, toast } from "@tau/ui";
import { FadeScroll } from "@tau/ui";
import { BarChart3, FolderPlus, Plus } from "lucide-react";
import { MotionConfig } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CardEditorDialog } from "../components/CardEditorDialog";
import { DeckBoard, type StatusFilter } from "../components/DeckBoard";
import { DeckDialog } from "../components/DeckDialog";
import { DeckPills } from "../components/DeckPills";
import { DeckSide } from "../components/DeckSide";
import { DeleteDeckDialog } from "../components/DeleteDeckDialog";
import { OverviewBoard } from "../components/OverviewBoard";
import { OverviewSide } from "../components/OverviewSide";
import { ReviewSession } from "../components/ReviewSession";
import { StatsDrawer } from "../components/StatsDrawer";
import {
  renderCardMenu as cardMenuItems,
  renderDeckMenu as deckMenuItems,
} from "../components/flashcardMenus";
import { useSidebarCollapsedWhile } from "@/app/useSidebarCollapsedWhile";
import { deckStats, reviewQueue, type DeckStats } from "../model";
import { overlayOpen } from "../overlay";
import {
  flashcardKeys,
  invalidateFlashcardViews,
  useFlashcardMutations,
  useFlashcardSnapshot,
  useReviewStats,
} from "../queries";

import { useDeferredCardDelete } from "../hooks/useDeferredCardDelete";
import { useNow } from "../hooks/useNow";
import { useAppContextProvider } from "@/hooks/useAppContextProvider";

const PAGE_KEY = "review";

export function FlashcardsView() {
  useFlashcardsI18n();
  const { navigator } = usePage();
  const queryClient = useQueryClient();
  const { database, connectionId, snapshot, loading, error, retry } = useFlashcardSnapshot();
  const reviewStats = useReviewStats();
  const mutations = useFlashcardMutations();
  const now = useNow(snapshot);

  const params = usePageParams<{ deckId?: number; cardId?: number }>();
  const [deckId, setDeckId] = useState<number | null>(params.deckId ?? null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [type, setType] = useState<FlashcardType | "all">("all");
  const [review, setReview] = useState<{ queue: number[]; scopeId: number | null } | null>(null);
  const [editor, setEditor] = useState<{ card: Flashcard | null; deckId: number | null } | null>(
    null
  );
  const [deckDialog, setDeckDialog] = useState<{ deck: FlashcardDeck | null } | null>(null);
  const [deletingDeck, setDeletingDeck] = useState<FlashcardDeck | null>(null);

  const { pendingDelete, scheduleDelete } = useDeferredCardDelete(mutations);

  useAppContextProvider("flashcard-view", "闪卡复习台", () => {
    if (!snapshot) return null;
    const activeDeck = deckId != null ? (snapshot.decks.find(d => d.id === deckId) ?? null) : null;
    return {
      selectedDeckId: deckId,
      selectedDeckName: activeDeck?.name ?? null,
      isReviewing: Boolean(review),
      deckCount: snapshot.decks.length,
      cardCount: snapshot.cards.length,
    };
  });

  /* ---------- 派生 ---------- */

  const derived = useMemo(() => {
    if (!snapshot) return null;
    const cards = snapshot.cards.filter(c => !pendingDelete.has(c.id));
    const byDeck = new Map<number, Flashcard[]>();
    for (const card of cards) {
      const list = byDeck.get(card.deckId) ?? [];
      list.push(card);
      byDeck.set(card.deckId, list);
    }
    const stats = new Map<number, DeckStats>();
    for (const deck of snapshot.decks)
      stats.set(deck.id, deckStats(byDeck.get(deck.id) ?? [], now));
    return {
      cards,
      byDeck,
      stats,
      queue: reviewQueue(cards, now),
      allStats: deckStats(cards, now),
      cardsById: new Map(cards.map(c => [c.id, c])),
      decksById: new Map(snapshot.decks.map(d => [d.id, d])),
      dueByDeck: new Map([...stats].map(([id, s]) => [id, s.due])),
    };
  }, [snapshot, pendingDelete, now]);

  const navDueCount = derived?.queue.length;
  useEffect(() => {
    if (navDueCount === undefined) return;
    queryClient.setQueryData(flashcardKeys.due(database, connectionId), navDueCount);
  }, [database, connectionId, navDueCount, queryClient]);

  const deck = deckId != null ? (derived?.decksById.get(deckId) ?? null) : null;

  /* 外部带 deckId 进入（今日页复习卡等）：选中该卡组，参数随即消费掉（原位更新） */
  useEffect(() => {
    if (params.cardId != null) {
      if (!derived) return;
      const card = derived.cardsById.get(params.cardId);
      navigator.push("review", {});
      if (!card) {
        toast.error(flashcardsTranslator.t("ui.thisFlashcardNoLongerExists"));
        return;
      }
      setReview(null);
      setDeckId(card.deckId);
      setEditor({ card, deckId: card.deckId });
      return;
    }
    if (params.deckId == null) return;
    setDeckId(params.deckId);
    navigator.push("review", {});
  }, [params.deckId, params.cardId, derived, navigator]);

  /* 选中的卡组被删除后回到总览 */
  useEffect(() => {
    if (snapshot && deckId != null && !snapshot.decks.some(d => d.id === deckId)) setDeckId(null);
  }, [snapshot, deckId]);

  /* ---------- 复习 ---------- */

  useSidebarCollapsedWhile(review !== null);
  const startReview = (scopeId: number | null) => {
    if (!derived) return;
    const queue = reviewQueue(derived.cards, Date.now(), scopeId).map(c => c.id);
    if (!queue.length) {
      toast.info(flashcardsTranslator.t("ui.thereAreNoCardsToReview"));
      return;
    }
    setReview({ queue, scopeId });
  };
  const endReview = (reviewed: number) => {
    const scopeId = review?.scopeId ?? null;
    setReview(null);
    void invalidateFlashcardViews(queryClient);
    if (reviewed && derived) {
      const left = reviewQueue(derived.cards, Date.now(), scopeId).length;
      toast.success(
        left
          ? flashcardsTranslator.t("review.exitRemaining", { reviewed: reviewed, left: left })
          : flashcardsTranslator.t("review.exitDone", { reviewed: reviewed })
      );
    }
  };

  const openNewCard = (targetDeckId: number | null = deckId) => {
    if (!snapshot?.decks.length) {
      setDeckDialog({ deck: null });
      toast.info(flashcardsTranslator.t("ui.createADeckFirst"));
      return;
    }
    setEditor({ card: null, deckId: targetDeckId });
  };

  /* 键位：N 新建（仅本页在栈顶，浮层与输入框让位） */
  const keyHandlers = useRef({ openNewCard, deckId, reviewing: review !== null });
  keyHandlers.current = { openNewCard, deckId, reviewing: review !== null };
  useEffect(() => {
    const onKeydown = (e: KeyboardEvent) => {
      const h = keyHandlers.current;
      if (h.reviewing || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (navigator.current()?.key !== PAGE_KEY || isEditableTarget(e.target)) return;
      if (overlayOpen()) return;
      const key = e.key.toLowerCase();
      if (key === "n") {
        e.preventDefault();
        h.openNewCard(h.deckId);
      }
    };
    window.addEventListener("keydown", onKeydown);
    return () => window.removeEventListener("keydown", onKeydown);
  }, [navigator]);

  /* 标题栏面包屑：卡组视图 / 复习中显示「闪卡复习 / 范围」 */
  const crumbScope = review
    ? review.scopeId != null
      ? (derived?.decksById.get(review.scopeId)?.name ?? "")
      : flashcardsTranslator.t("ui.allDecks")
    : (deck?.name ?? null);
  const breadcrumb = useMemo(() => {
    if (crumbScope == null) return null;
    return (
      <span className="text-tau-meta text-ink-2 flex min-w-0 items-center gap-1">
        <button
          type="button"
          disabled={review !== null}
          onClick={() => setDeckId(null)}
          className="ease-tau-out hover:text-accent-text rounded-tau-sm hover:bg-hover px-1.5 py-0.5 transition-colors disabled:pointer-events-none"
        >
          {flashcardsTranslator.t("ui.flashcardReview")}
        </button>
        <span className="text-ink-3">/</span>
        <span className="text-ink-1 truncate px-1.5 font-semibold">{crumbScope}</span>
      </span>
    );
  }, [crumbScope, review]);
  usePageBreadcrumb(PAGE_KEY, breadcrumb);

  if (error && !snapshot) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <p className="text-danger">{flashcardsTranslator.t("ui.couldNotLoadFlashcards")}</p>
        <p
          role="alert"
          className="text-ink-2 text-tau-body max-w-xl px-6 text-center break-words select-text"
        >
          {flashcardsErrorText(error) ||
            flashcardsTranslator.t("ui.couldNotReadFlashcardsTryAgain")}
        </p>
        <Button variant="secondary" onClick={() => void retry()}>
          {flashcardsTranslator.t("ui.retry")}
        </Button>
      </div>
    );
  }
  if (loading || !snapshot || !derived) return <Loading />;

  /* ---------- 菜单 ---------- */

  const renderDeckMenu = (target: FlashcardDeck) =>
    deckMenuItems(target, {
      onEdit: deck => setDeckDialog({ deck }),
      onAddCard: openNewCard,
      onDelete: setDeletingDeck,
    });
  const renderCardMenu = (card: Flashcard) =>
    cardMenuItems(card, {
      decks: snapshot.decks,
      mutations,
      onEdit: card => setEditor({ card, deckId: card.deckId }),
      onDelete: scheduleDelete,
    });

  const dialogs = (
    <>
      <CardEditorDialog
        open={editor !== null}
        card={editor?.card ?? null}
        decks={snapshot.decks}
        defaultDeckId={editor?.deckId ?? null}
        now={now}
        mutations={mutations}
        onClose={() => setEditor(null)}
        onDelete={scheduleDelete}
      />
      <DeckDialog
        open={deckDialog !== null}
        deck={deckDialog?.deck ?? null}
        mutations={mutations}
        onClose={() => setDeckDialog(null)}
        onCreated={created => setDeckId(created.id)}
      />
      <DeleteDeckDialog
        deck={deletingDeck}
        cardCount={deletingDeck ? (derived.byDeck.get(deletingDeck.id)?.length ?? 0) : 0}
        mutations={mutations}
        onClose={() => setDeletingDeck(null)}
        onDeleted={removed => deckId === removed.id && setDeckId(null)}
      />
    </>
  );

  if (review) {
    return (
      <MotionConfig reducedMotion="user">
        <ReviewSession
          queue={review.queue}
          cardsById={derived.cardsById}
          decksById={derived.decksById}
          scope={review.scopeId != null ? (derived.decksById.get(review.scopeId) ?? null) : null}
          mutations={mutations}
          onEdit={card => setEditor({ card, deckId: card.deckId })}
          onExit={endReview}
        />
        {dialogs}
      </MotionConfig>
    );
  }

  const deckCards = deck ? (derived.byDeck.get(deck.id) ?? []) : [];
  const currentStats = deck ? (derived.stats.get(deck.id) ?? deckStats(deckCards, now)) : null;
  const deckTypeCounts = new Map<FlashcardType, number>();
  for (const card of deckCards)
    deckTypeCounts.set(card.type, (deckTypeCounts.get(card.type) ?? 0) + 1);

  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto flex h-full min-h-0 w-full max-w-[1720px] flex-col px-4 pt-1 pb-4">
        {/* 一整张纸：工具栏与卡组 pills 固定在纸顶，左右两栏在纸内各自滚动（同待办页） */}
        <div className="bg-surface shadow-card rounded-tau-lg flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex flex-none flex-col px-8 pt-5">
            <div className="mb-1 flex h-10 flex-none items-center gap-3">
              <h1 className="text-tau-title-lg shrink-0 font-semibold tracking-[-0.01em] whitespace-nowrap">
                {flashcardsTranslator.t("ui.flashcardReview")}
              </h1>
              <span className="text-ink-2 text-tau-meta w-0 flex-1 truncate whitespace-nowrap tabular-nums">
                {flashcardsTranslator.t("home.total", {
                  due: derived.queue.length,
                  total: derived.cards.length,
                  decks: snapshot.decks.length,
                })}
              </span>
              <Button
                variant={statsOpen ? "soft" : "ghost"}
                size="sm"
                icon={BarChart3}
                aria-pressed={statsOpen}
                title={
                  deck
                    ? flashcardsTranslator.t("ui.deckOverview")
                    : flashcardsTranslator.t("ui.ratingsOver7DaysDueOverTheNext7Days")
                }
                className="shrink-0 whitespace-nowrap"
                onClick={() => setStatsOpen(open => !open)}
              >
                {flashcardsTranslator.t("ui.overview")}
              </Button>
              <IconButton
                aria-label={flashcardsTranslator.t("ui.newDeck")}
                title={flashcardsTranslator.t("ui.newDeck")}
                onClick={() => setDeckDialog({ deck: null })}
              >
                <FolderPlus size={16} strokeWidth={1.75} />
              </IconButton>
              <Button
                variant="soft"
                icon={Plus}
                className="shrink-0 whitespace-nowrap"
                onClick={() => openNewCard(deckId)}
              >
                {flashcardsTranslator.t("ui.newFlashcard")}
              </Button>
            </div>
            {snapshot.decks.length > 0 && (
              <DeckPills
                decks={snapshot.decks}
                dueByDeck={derived.dueByDeck}
                totalDue={derived.queue.length}
                value={deck?.id ?? null}
                onChange={id => {
                  setDeckId(id);
                  setStatus("all");
                  setType("all");
                }}
                renderDeckMenu={renderDeckMenu}
              />
            )}
          </div>

          {snapshot.decks.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-16 text-center">
              <p className="text-ink-2 text-[15px] font-medium">
                {flashcardsTranslator.t("ui.noDecksYet")}
              </p>
              <p className="text-ink-3 text-[12.5px]">
                {flashcardsTranslator.t("ui.createADeckForYourFlashcardsSuchAsOperatingSystems")}
              </p>
              <Button
                className="mt-3"
                variant="primary"
                size="sm"
                icon={FolderPlus}
                onClick={() => setDeckDialog({ deck: null })}
              >
                {flashcardsTranslator.t("ui.newDeck")}
              </Button>
            </div>
          ) : (
            // 左栏 pl-2.5 + 板内 pl-[22px] = 页头的 px-8；两栏滚动区离纸底 16px，滚动条不贴纸缘
            // 概况抽屉在此绝对定位盖在右侧
            <div className="relative grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)]">
              <FadeScroll className="mb-4 min-h-0 pl-2.5">
                {deck ? (
                  <DeckBoard
                    deck={deck}
                    cards={deckCards}
                    stats={currentStats ?? derived.allStats}
                    now={now}
                    status={status}
                    type={type}
                    onStatusChange={setStatus}
                    onTypeChange={setType}
                    onStart={() => startReview(deck.id)}
                    onAddCard={() => openNewCard(deck.id)}
                    onOpenCard={card => setEditor({ card, deckId: card.deckId })}
                    deckMenu={renderDeckMenu(deck)}
                    renderCardMenu={renderCardMenu}
                  />
                ) : (
                  <OverviewBoard
                    decks={snapshot.decks}
                    stats={derived.stats}
                    queue={derived.queue}
                    cards={derived.cards}
                    now={now}
                    onStart={startReview}
                    onOpenDeck={setDeckId}
                    onAddCard={openNewCard}
                    renderDeckMenu={renderDeckMenu}
                  />
                )}
              </FadeScroll>
              <StatsDrawer
                open={statsOpen}
                onClose={() => setStatsOpen(false)}
                title={
                  deck
                    ? flashcardsTranslator.t("ui.deckOverview")
                    : flashcardsTranslator.t("ui.recentActivity")
                }
                subtitle={
                  deck
                    ? deck.name
                    : flashcardsTranslator.t("ui.ratingsOver7DaysDueOverTheNext7Days")
                }
              >
                {deck ? (
                  <DeckSide
                    stats={currentStats ?? derived.allStats}
                    typeCounts={deckTypeCounts}
                    now={now}
                    createTime={deck.createTime}
                  />
                ) : (
                  <OverviewSide
                    reviewStats={reviewStats}
                    forecast={derived.allStats.forecast}
                    now={now}
                  />
                )}
              </StatsDrawer>
            </div>
          )}
        </div>
        {dialogs}
      </div>
    </MotionConfig>
  );
}
