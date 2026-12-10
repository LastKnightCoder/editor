/**
 * 闪卡复习页 · 复习台（一整张纸，与待办页同构）：
 * 纸顶工具栏（标题 + 今日摘要 + 概况 / 调度 / 新建卡组 / 新建闪卡）与顶层卡组 pills（今日总览 + 根卡组）→
 * 纸内列表占满宽度（今日总览 = 今日块 + 折叠卡组树；选中卡组 = 层级面包屑 + 子卡组范围 + 虚拟化卡片列表）；
 * 概况（真实保留率 / 复习热力图 / 近 7 天评分 / 7·30·90 天到期预测 / 易忘卡诊断）是右侧非模态抽屉。
 *
 * 复习 = 沉浸模式：支持正式排期与自定义学习练习模式（不改排期）；编辑 = CardEditorDialog（按需加载参考资料）。
 */

import {
  flashcardsTranslator,
  flashcardsCount,
  flashcardsErrorText,
  useFlashcardsI18n,
} from "../i18n";
import { usePage, usePageBreadcrumb, usePageParams } from "@/page/PageProvider";
import { isEditableTarget } from "@tau/ui";
import {
  DEFAULT_FLASHCARD_SCHEDULE,
  MAX_DECK_DEPTH,
  buildTodayPlan,
  extractDeckParentId,
  getDeckAncestors,
  getDeckSubtreeIds,
  getLeechCardIds,
  isCardBuried,
  resolveDeckSchedule,
  studyDayBounds,
  type CustomStudyPreset,
} from "@tau/shared/flashcard-schedule";
import type { Flashcard, FlashcardDeck, FlashcardDifficulty, FlashcardType } from "@/types";
import { useQueryClient } from "@tanstack/react-query";
import { Button, FadeScroll, IconButton, Loading, toast } from "@tau/ui";
import { BarChart3, FolderPlus, Plus, SlidersHorizontal, Sparkles } from "lucide-react";
import { sendToChat } from "@/features/chat/chatSend";
import {
  consumeFlashcardPractice,
  usePendingFlashcardPractice,
} from "@/services/flashcard-practice-bridge";
import { MotionConfig } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { BatchTagsDialog } from "../components/BatchTagsDialog";
import { CardEditorDialog } from "../components/CardEditorDialog";
import { CustomStudyDialog, type CustomStudyLaunch } from "../components/CustomStudyDialog";
import { DeckBoard, type DeckScopeMode, type StatusFilter } from "../components/DeckBoard";
import { DeckDialog } from "../components/DeckDialog";
import { DeckPills } from "../components/DeckPills";
import { DeckSide } from "../components/DeckSide";
import { DeleteDeckDialog } from "../components/DeleteDeckDialog";
import { OverviewBoard } from "../components/OverviewBoard";
import { OverviewSide } from "../components/OverviewSide";
import { RescheduleDialog } from "../components/RescheduleDialog";
import { ReviewSession } from "../components/ReviewSession";
import { ScheduleSettingsDialog } from "../components/ScheduleSettingsDialog";
import { StatsDrawer } from "../components/StatsDrawer";
import {
  renderCardMenu as cardMenuItems,
  renderDeckMenu as deckMenuItems,
} from "../components/flashcardMenus";
import { useSidebarCollapsedWhile } from "@/app/useSidebarCollapsedWhile";
import { deckPathLabel } from "../deckTree";
import { deckStats, type DeckStats } from "../model";
import { overlayOpen } from "../overlay";
import {
  flashcardKeys,
  invalidateFlashcardViews,
  useDailyReviewStats,
  useFlashcardMutations,
  useFlashcardSnapshot,
  useRetentionStats,
  useReviewStats,
} from "../queries";

import { useDeferredCardDelete } from "../hooks/useDeferredCardDelete";
import { useNow } from "../hooks/useNow";
import { useAppContextProvider } from "@/hooks/useAppContextProvider";

const PAGE_KEY = "review";

interface ActiveReviewState {
  queue: number[];
  cardsById: Map<number, Flashcard>;
  scopeId: number | null;
  mode: "scheduled" | "practice";
  title?: string;
  rescheduledIds: ReadonlySet<number>;
}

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
  const [scopeMode, setScopeMode] = useState<DeckScopeMode>("subtree");
  const [statsOpen, setStatsOpen] = useState(false);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [type, setType] = useState<FlashcardType | "all">("all");
  const [review, setReview] = useState<ActiveReviewState | null>(null);
  const [editor, setEditor] = useState<{ card: Flashcard | null; deckId: number | null } | null>(
    null
  );
  const [deckDialog, setDeckDialog] = useState<{
    deck: FlashcardDeck | null;
    defaultParentId?: number | null;
  } | null>(null);
  const [deletingDeck, setDeletingDeck] = useState<FlashcardDeck | null>(null);
  const [scheduleDialog, setScheduleDialog] = useState<{ open: boolean; deckId: number | null }>({
    open: false,
    deckId: null,
  });
  const [customStudy, setCustomStudy] = useState<{
    deckId: number | null;
    preset: CustomStudyPreset;
  } | null>(null);
  const [rescheduleIds, setRescheduleIds] = useState<number[] | null>(null);
  const [batchTagIds, setBatchTagIds] = useState<number[] | null>(null);
  const [extraNewGlobal, setExtraNewGlobal] = useState(0);
  const [startingReview, setStartingReview] = useState(false);
  const reviewRequest = useRef(0);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const dailyStats = useDailyReviewStats(26 * 7, statsOpen);
  const previousUsageDay = useRef<string | null>(null);

  useEffect(() => {
    if (!snapshot) return;
    const cutoffs = new Set([
      snapshot.schedule.dayCutoffHour,
      ...snapshot.decks.map(
        deck => resolveDeckSchedule(snapshot.schedule, deck.meta).dayCutoffHour
      ),
    ]);
    const day = [...cutoffs]
      .sort((a, b) => a - b)
      .map(hour => studyDayBounds(now, hour).startMs)
      .join(":");
    const expired = snapshot.todayUsage && now >= snapshot.todayUsage.nextDayStartMs;
    if (expired || (previousUsageDay.current !== null && previousUsageDay.current !== day)) {
      if (expired) setExtraNewGlobal(0);
      void queryClient.invalidateQueries({
        queryKey: flashcardKeys.snapshot(database, connectionId),
      });
    }
    previousUsageDay.current = day;
  }, [now, snapshot, queryClient, database, connectionId]);

  const { pendingDelete, scheduleDelete } = useDeferredCardDelete({
    async deleteCard(id) {
      await mutations.deleteCard(id);
      removeReviewCard(id);
    },
  });
  const excludedReviewIds = useMemo(
    () => new Set([...pendingDelete, ...(review?.rescheduledIds ?? [])]),
    [pendingDelete, review?.rescheduledIds]
  );
  useEffect(() => {
    setStartingReview(false);
    return () => {
      reviewRequest.current += 1;
    };
  }, []);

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
    const schedule = snapshot.schedule ?? DEFAULT_FLASHCARD_SCHEDULE;
    const byDeck = new Map<number, Flashcard[]>();
    for (const card of cards) {
      const list = byDeck.get(card.deckId) ?? [];
      list.push(card);
      byDeck.set(card.deckId, list);
    }
    const stats = new Map<number, DeckStats>();
    const subtreeStats = new Map<number, DeckStats>();
    const childrenByParent = new Map<number, FlashcardDeck[]>();
    for (const d of snapshot.decks) {
      const pid = extractDeckParentId(d.meta);
      if (pid != null) {
        const list = childrenByParent.get(pid) ?? [];
        list.push(d);
        childrenByParent.set(pid, list);
      }
    }
    for (const d of snapshot.decks) {
      stats.set(d.id, deckStats(byDeck.get(d.id) ?? [], now));
      const subIds = getDeckSubtreeIds(snapshot.decks, d.id);
      const subCards = subIds.flatMap(id => byDeck.get(id) ?? []);
      subtreeStats.set(d.id, deckStats(subCards, now));
    }
    const cardsById = new Map(cards.map(c => [c.id, c]));
    const decksById = new Map(snapshot.decks.map(d => [d.id, d]));
    const plan = buildTodayPlan(cards, snapshot.decks, snapshot.todayUsage, schedule, now, {
      global: extraNewGlobal,
    });
    const queue = plan.queueIds
      .map(id => cardsById.get(id))
      .filter((c): c is Flashcard => Boolean(c));
    return {
      cards,
      leechIds: new Set(getLeechCardIds(cards, snapshot.decks, schedule)),
      schedule,
      plan,
      byDeck,
      stats,
      subtreeStats,
      childrenByParent,
      queue,
      allStats: deckStats(cards, now),
      cardsById,
      decksById,
      dueBySubtree: new Map(
        snapshot.decks.map(d => [d.id, plan.bySubtree.get(d.id)?.queueIds.length ?? 0])
      ),
    };
  }, [snapshot, pendingDelete, now, extraNewGlobal]);

  const deck = deckId != null ? (derived?.decksById.get(deckId) ?? null) : null;

  const activeScopeDeckIds = useMemo(() => {
    if (!deck || !snapshot) return undefined;
    return scopeMode === "self" ? [deck.id] : getDeckSubtreeIds(snapshot.decks, deck.id);
  }, [deck, snapshot, scopeMode]);

  const retentionStats = useRetentionStats(activeScopeDeckIds, statsOpen);
  const globalRetentionStats = useRetentionStats(undefined, customStudy !== null);

  const navDueCount = derived?.queue.length;
  useEffect(() => {
    if (navDueCount === undefined) return;
    queryClient.setQueryData(flashcardKeys.due(database, connectionId), navDueCount);
  }, [database, connectionId, navDueCount, queryClient]);

  /* 外部带 deckId / cardId 进入 */
  useEffect(() => {
    if (params.cardId != null) {
      if (!derived) return;
      reviewRequest.current += 1;
      setStartingReview(false);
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
    reviewRequest.current += 1;
    setStartingReview(false);
    setDeckId(params.deckId);
    navigator.push("review", {});
  }, [params.deckId, params.cardId, derived, navigator]);

  const pendingPractice = usePendingFlashcardPractice();
  useEffect(() => {
    if (!pendingPractice || !derived) return;
    consumeFlashcardPractice(pendingPractice.id);
    void launchHydratedReview(pendingPractice.cardIds, {
      scopeId: pendingPractice.deckId ?? null,
      mode: "practice",
      title: pendingPractice.title,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 消费外部专项练习请求并立即进入练习队列
  }, [pendingPractice, derived !== null]);

  const openAiWeaknessDiagnosis = (targetDeck: FlashcardDeck | null) => {
    const scopeText = targetDeck
      ? flashcardsTranslator.t("diagnosis.promptDeck", {
          deck: targetDeck.name,
          deckId: targetDeck.id,
        })
      : flashcardsTranslator.t("diagnosis.promptGlobal");
    void sendToChat({
      content: [{ type: "text", text: scopeText }],
    });
  };

  /* 选中的卡组被删除后回到总览 */
  useEffect(() => {
    if (snapshot && deckId != null && !snapshot.decks.some(d => d.id === deckId)) setDeckId(null);
  }, [snapshot, deckId]);

  /* ---------- 复习（按队列 ID 批量水合完整卡片，列表保持纯摘要态） ---------- */

  const syncReviewCards = (updatedList: Flashcard[]) => {
    if (!updatedList.length) return;
    setReview(prev => {
      if (!prev) return prev;
      const nextMap = new Map(prev.cardsById);
      let changed = false;
      for (const item of updatedList) {
        if (nextMap.has(item.id)) {
          nextMap.set(item.id, item);
          changed = true;
        }
      }
      return changed ? { ...prev, cardsById: nextMap } : prev;
    });
  };

  const removeReviewCard = (cardId: number) => {
    setReview(prev => {
      if (!prev || !prev.cardsById.has(cardId)) return prev;
      const nextMap = new Map(prev.cardsById);
      nextMap.delete(cardId);
      return { ...prev, cardsById: nextMap };
    });
  };

  // 将所有可能影响在途复习卡的写入操作同步镜像到 review.cardsById
  const activeMutations = useMemo(
    () => ({
      ...mutations,
      async updateCard(input: Parameters<typeof mutations.updateCard>[0]) {
        const updated = await mutations.updateCard(input);
        syncReviewCards([updated]);
        return updated;
      },
      async deleteCard(id: number) {
        await mutations.deleteCard(id);
        removeReviewCard(id);
      },
      async setSuspended(card: Flashcard, suspended: boolean) {
        const updated = await mutations.setSuspended(card, suspended);
        syncReviewCards([updated]);
        return updated;
      },
      async submitReview(card: Flashcard, rating: Parameters<typeof mutations.submitReview>[1]) {
        const res = await mutations.submitReview(card, rating);
        syncReviewCards([res.card]);
        return res;
      },
      async undoReview(payload: Parameters<typeof mutations.undoReview>[0]) {
        const restored = await mutations.undoReview(payload);
        const siblings = payload.buriedSiblings?.length
          ? await mutations.getCardsByIds(payload.buriedSiblings.map(item => item.cardId))
          : [];
        syncReviewCards([restored, ...siblings]);
        return restored;
      },
      async buryCard(cardId: number, buriedUntil: number | null) {
        const res = await mutations.buryCard(cardId, buriedUntil);
        syncReviewCards([res.card]);
        return res;
      },
      async rescheduleCards(payload: Parameters<typeof mutations.rescheduleCards>[0]) {
        const res = await mutations.rescheduleCards(payload);
        syncReviewCards(res.cards);
        setReview(prev =>
          prev
            ? {
                ...prev,
                rescheduledIds: new Set([
                  ...prev.rescheduledIds,
                  ...res.cards.filter(card => prev.cardsById.has(card.id)).map(card => card.id),
                ]),
              }
            : prev
        );
        return res;
      },
      async restoreRescheduled(previous: Parameters<typeof mutations.restoreRescheduled>[0]) {
        const restored = await mutations.restoreRescheduled(previous);
        syncReviewCards(restored);
        setReview(prev => {
          if (!prev) return prev;
          const ids = new Set(prev.rescheduledIds);
          for (const card of restored) ids.delete(card.id);
          return { ...prev, rescheduledIds: ids };
        });
        return restored;
      },
      async resetCardProgress(cardId: number) {
        const res = await mutations.resetCardProgress(cardId);
        syncReviewCards([res.card]);
        return res;
      },
      async restoreCardProgress(snap: Parameters<typeof mutations.restoreCardProgress>[0]) {
        const restored = await mutations.restoreCardProgress(snap);
        syncReviewCards([restored]);
        return restored;
      },
    }),
    [mutations]
  );

  const launchHydratedReview = async (
    queueIds: number[],
    meta: { scopeId: number | null; mode: "scheduled" | "practice"; title?: string }
  ) => {
    if (!queueIds.length || startingReview) return;
    const request = ++reviewRequest.current;
    setStartingReview(true);
    try {
      const fullCards = await mutations.getCardsByIds(queueIds);
      if (request !== reviewRequest.current) return;
      const cardsById = new Map(fullCards.map(c => [c.id, c]));
      const validQueue = queueIds.filter(id => cardsById.has(id));
      if (!validQueue.length) {
        toast.info(flashcardsTranslator.t("ui.thereAreNoCardsToReview"));
        return;
      }
      setReview({ queue: validQueue, cardsById, rescheduledIds: new Set(), ...meta });
    } catch {
      if (request === reviewRequest.current)
        toast.error(flashcardsTranslator.t("ui.couldNotLoadFlashcards"));
    } finally {
      if (request === reviewRequest.current) setStartingReview(false);
    }
  };

  useSidebarCollapsedWhile(review !== null);
  const startReview = (scopeId: number | null) => {
    if (!derived) return;
    const freshPlan = buildTodayPlan(
      derived.cards,
      snapshot?.decks ?? [],
      snapshot?.todayUsage,
      derived.schedule,
      Date.now(),
      { global: extraNewGlobal }
    );
    const queue =
      scopeId != null
        ? ((scopeMode === "self" && deckId === scopeId
            ? freshPlan.byDeck
            : freshPlan.bySubtree
          ).get(scopeId)?.queueIds ?? [])
        : freshPlan.queueIds;
    if (!queue.length) {
      toast.info(flashcardsTranslator.t("ui.thereAreNoCardsToReview"));
      return;
    }
    void launchHydratedReview(queue, { scopeId, mode: "scheduled" });
  };

  const startCustomStudy = (launch: CustomStudyLaunch) => {
    void launchHydratedReview(launch.queue, {
      scopeId: launch.scopeId,
      mode: launch.mode,
      title: launch.title,
    });
  };

  const endReview = (reviewed: number) => {
    reviewRequest.current += 1;
    setStartingReview(false);
    const prevReview = review;
    setReview(null);
    if (prevReview?.mode === "practice") {
      if (reviewed) {
        toast.success(flashcardsTranslator.t("review.practiceExit", { reviewed }));
      }
      return;
    }
    const scopeId = prevReview?.scopeId ?? null;
    void invalidateFlashcardViews(queryClient);
    if (reviewed && derived) {
      const nextPlan = buildTodayPlan(
        derived.cards,
        snapshot?.decks ?? [],
        snapshot?.todayUsage,
        derived.schedule,
        Date.now(),
        { global: extraNewGlobal }
      );
      const left =
        scopeId != null
          ? (nextPlan.bySubtree.get(scopeId)?.queueIds.length ?? 0)
          : nextPlan.queueIds.length;
      toast.success(
        left
          ? flashcardsTranslator.t("review.exitRemaining", { reviewed, left })
          : flashcardsTranslator.t("review.exitDone", { reviewed })
      );
    }
  };

  /* ---------- 搁置 / 取消搁置 / 批量 ---------- */

  const burySingleCard = async (card: Flashcard) => {
    if (!derived) return;
    const cardDeck = derived.decksById.get(card.deckId);
    const cfg = resolveDeckSchedule(derived.schedule, cardDeck?.meta);
    const until = studyDayBounds(Date.now(), cfg.dayCutoffHour).nextStartMs;
    try {
      const res = await mutations.buryCard(card.id, until);
      toast.info(flashcardsTranslator.t("bury.cardSuccess"), {
        action: {
          label: flashcardsTranslator.t("ui.undo"),
          onClick: () => {
            void mutations.buryCard(card.id, res.previousBuriedUntil).catch(() => {
              toast.error(flashcardsTranslator.t("ui.couldNotUndo"));
            });
          },
        },
      });
    } catch {
      toast.error(flashcardsTranslator.t("ui.couldNotSave"));
    }
  };

  const unburySingleCard = async (card: Flashcard) => {
    try {
      await mutations.buryCard(card.id, null);
      toast.success(flashcardsCount("bury.unburied", 1));
    } catch {
      toast.error(flashcardsTranslator.t("ui.couldNotSave"));
    }
  };

  const handleBatchBury = async (targetCards: Flashcard[]) => {
    if (!derived || !targetCards.length) return;
    try {
      const results = await Promise.all(
        targetCards.map(card => {
          const cfg = resolveDeckSchedule(
            derived.schedule,
            derived.decksById.get(card.deckId)?.meta
          );
          const until = studyDayBounds(Date.now(), cfg.dayCutoffHour).nextStartMs;
          return mutations.buryCard(card.id, until);
        })
      );
      toast.success(flashcardsCount("bury.batchSuccess", results.length), {
        action: {
          label: flashcardsTranslator.t("ui.undo"),
          onClick: () => {
            void Promise.all(
              results.map(r => mutations.buryCard(r.card.id, r.previousBuriedUntil))
            ).catch(() => toast.error(flashcardsTranslator.t("ui.couldNotUndo")));
          },
        },
      });
    } catch {
      toast.error(flashcardsTranslator.t("ui.couldNotSave"));
    }
  };

  const handleUnburyScope = async (deckIds: number[]) => {
    try {
      const count = await mutations.unburyCards({ deckIds });
      if (count > 0) toast.success(flashcardsCount("bury.unburied", count));
    } catch {
      toast.error(flashcardsTranslator.t("ui.couldNotSave"));
    }
  };

  const handleBatchMove = async (targetCards: Flashcard[], targetDeckId: number) => {
    try {
      await Promise.all(targetCards.map(c => mutations.moveToDeck(c, targetDeckId)));
      toast.success(flashcardsCount("batch.moved", targetCards.length));
    } catch {
      toast.error(flashcardsTranslator.t("ui.couldNotMove"));
    }
  };

  const handleBatchSuspendToggle = async (targetCards: Flashcard[]) => {
    const allSuspended = targetCards.every(c => c.status === "suspended");
    try {
      await Promise.all(targetCards.map(c => mutations.setSuspended(c, !allSuspended)));
      toast.success(
        flashcardsCount(allSuspended ? "batch.resumed" : "batch.suspended", targetCards.length)
      );
    } catch {
      toast.error(flashcardsTranslator.t("ui.couldNotUpdateReviewStatus"));
    }
  };

  const handleBatchDifficulty = async (
    targetCards: Flashcard[],
    difficulty: FlashcardDifficulty
  ) => {
    try {
      await Promise.all(targetCards.map(c => mutations.updateCard({ id: c.id, difficulty })));
      toast.success(flashcardsCount("batch.difficultyUpdated", targetCards.length));
    } catch {
      toast.error(flashcardsTranslator.t("ui.couldNotSave"));
    }
  };

  const handleBatchToggleTag = async (tag: string, add: boolean) => {
    if (!batchTagIds || !derived) return;
    const targets = batchTagIds
      .map(id => derived.cardsById.get(id))
      .filter((c): c is Flashcard => Boolean(c));
    await Promise.all(
      targets.map(card => {
        const nextTags = add ? [...new Set([...card.tags, tag])] : card.tags.filter(t => t !== tag);
        return mutations.updateCard({ id: card.id, tags: nextTags });
      })
    );
  };

  const handleBatchDelete = (targetCards: Flashcard[]) => {
    targetCards.forEach(c => scheduleDelete(c));
  };

  const openNewCard = (targetDeckId: number | null = deckId) => {
    if (!snapshot?.decks.length) {
      setDeckDialog({ deck: null });
      toast.info(flashcardsTranslator.t("ui.createADeckFirst"));
      return;
    }
    setEditor({ card: null, deckId: targetDeckId });
  };

  const navigateDeck = (nextDeckId: number | null) => {
    reviewRequest.current += 1;
    setStartingReview(false);
    setDeckId(nextDeckId);
    setScopeMode("subtree");
    setStatus("all");
    setType("all");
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

  /* 标题栏面包屑 */
  const crumbScope = review
    ? review.title
      ? review.title
      : review.scopeId != null && snapshot
        ? deckPathLabel(review.scopeId, snapshot.decks)
        : flashcardsTranslator.t("ui.allDecks")
    : deck && snapshot
      ? deckPathLabel(deck.id, snapshot.decks)
      : null;
  const breadcrumb = useMemo(() => {
    if (crumbScope == null) return null;
    return (
      <span className="text-tau-meta text-ink-2 flex min-w-0 items-center gap-1">
        <button
          type="button"
          disabled={review !== null}
          onClick={() => navigateDeck(null)}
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

  const renderDeckMenu = (target: FlashcardDeck) => {
    const depth = getDeckAncestors(snapshot.decks, target.id).length;
    return deckMenuItems(target, {
      canCreateSubDeck: depth < MAX_DECK_DEPTH,
      onEdit: targetDeck => setDeckDialog({ deck: targetDeck }),
      onAddCard: openNewCard,
      onCreateSubDeck: parentId => setDeckDialog({ deck: null, defaultParentId: parentId }),
      onDelete: setDeletingDeck,
    });
  };
  const renderCardMenu = (card: Flashcard) =>
    cardMenuItems(card, {
      decks: snapshot.decks,
      now,
      mutations,
      onEdit: target => setEditor({ card: target, deckId: target.deckId }),
      onBury: target => void burySingleCard(target),
      onUnbury: target => void unburySingleCard(target),
      onReschedule: target => setRescheduleIds([target.id]),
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
        mutations={activeMutations}
        onClose={() => setEditor(null)}
        onDelete={card => {
          scheduleDelete(card);
        }}
      />
      <DeckDialog
        open={deckDialog !== null}
        deck={deckDialog?.deck ?? null}
        decks={snapshot.decks}
        defaultParentId={deckDialog?.defaultParentId ?? null}
        mutations={mutations}
        onClose={() => setDeckDialog(null)}
        onCreated={created => navigateDeck(created.id)}
      />
      <DeleteDeckDialog
        deck={deletingDeck}
        cardCount={deletingDeck ? (derived.byDeck.get(deletingDeck.id)?.length ?? 0) : 0}
        childDeckCount={
          deletingDeck ? (derived.childrenByParent.get(deletingDeck.id)?.length ?? 0) : 0
        }
        mutations={mutations}
        onClose={() => setDeletingDeck(null)}
        onDeleted={removed => deckId === removed.id && navigateDeck(null)}
      />
      <ScheduleSettingsDialog
        open={scheduleDialog.open}
        initialDeckId={scheduleDialog.deckId}
        decks={snapshot.decks}
        globalSchedule={derived.schedule}
        mutations={mutations}
        onClose={() => setScheduleDialog({ open: false, deckId: null })}
      />
      <CustomStudyDialog
        open={customStudy !== null}
        initialDeckId={customStudy?.deckId ?? null}
        initialPreset={customStudy?.preset ?? "cram"}
        decks={snapshot.decks}
        cards={derived.cards}
        schedule={derived.schedule}
        recentWrongCardIds={globalRetentionStats?.recentWrongCardIds ?? []}
        now={now}
        onStart={startCustomStudy}
        onClose={() => setCustomStudy(null)}
      />
      <RescheduleDialog
        cardIds={rescheduleIds}
        mutations={activeMutations}
        onClose={() => setRescheduleIds(null)}
      />
      <BatchTagsDialog
        open={batchTagIds !== null}
        cards={(batchTagIds ?? [])
          .map(id => derived.cardsById.get(id))
          .filter((c): c is Flashcard => Boolean(c))}
        allTags={[...new Set(derived.cards.flatMap(c => c.tags))]}
        onToggleTag={handleBatchToggleTag}
        onClose={() => setBatchTagIds(null)}
      />
    </>
  );

  if (review) {
    const scopeDeck =
      review.scopeId != null ? (derived.decksById.get(review.scopeId) ?? null) : null;
    const sessionSchedule = scopeDeck
      ? resolveDeckSchedule(derived.schedule, scopeDeck.meta)
      : derived.schedule;
    return (
      <MotionConfig reducedMotion="user">
        <ReviewSession
          queue={review.queue}
          cardsById={review.cardsById}
          excludedCardIds={excludedReviewIds}
          decksById={derived.decksById}
          scope={scopeDeck}
          mode={review.mode}
          sessionTitle={review.title}
          globalSchedule={derived.schedule}
          schedule={sessionSchedule}
          mutations={activeMutations}
          onEdit={card => setEditor({ card, deckId: card.deckId })}
          onReschedule={card => setRescheduleIds([card.id])}
          onExit={endReview}
        />
        {dialogs}
      </MotionConfig>
    );
  }

  const deckAncestors = deck ? getDeckAncestors(snapshot.decks, deck.id).slice(0, -1) : [];
  const deckDepth = deckAncestors.length + 1;
  const directChildren = deck ? (derived.childrenByParent.get(deck.id) ?? []) : [];
  const subtreeDeckIds = deck ? getDeckSubtreeIds(snapshot.decks, deck.id) : [];
  const ownCardCount = deck ? (derived.byDeck.get(deck.id)?.length ?? 0) : 0;
  const subtreeCardCount = deck ? (derived.subtreeStats.get(deck.id)?.total ?? ownCardCount) : 0;
  const childDeckCounts = new Map(
    directChildren.map(child => [
      child.id,
      derived.subtreeStats.get(child.id)?.total ?? derived.byDeck.get(child.id)?.length ?? 0,
    ])
  );
  const scopedDeckIds = deck ? (scopeMode === "self" ? [deck.id] : subtreeDeckIds) : [];
  const deckCards = deck ? scopedDeckIds.flatMap(id => derived.byDeck.get(id) ?? []) : [];
  const currentStats = deck ? deckStats(deckCards, now) : null;
  const currentSchedule = deck
    ? resolveDeckSchedule(derived.schedule, deck.meta)
    : derived.schedule;
  const buriedInDeckScope = deckCards.filter(c => isCardBuried(c, now)).length;
  const deckTypeCounts = new Map<FlashcardType, number>();
  for (const card of deckCards)
    deckTypeCounts.set(card.type, (deckTypeCounts.get(card.type) ?? 0) + 1);

  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto flex h-full min-h-0 w-full max-w-[1720px] flex-col px-4 pt-1 pb-4">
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
                variant="ghost"
                size="sm"
                icon={Sparkles}
                className="shrink-0 whitespace-nowrap"
                onClick={() => openAiWeaknessDiagnosis(deck)}
              >
                {flashcardsTranslator.t("diagnosis.button")}
              </Button>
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
                aria-label={flashcardsTranslator.t("ui.scheduleSettings")}
                title={flashcardsTranslator.t("ui.scheduleSettings")}
                onClick={() => setScheduleDialog({ open: true, deckId })}
              >
                <SlidersHorizontal size={15} strokeWidth={1.75} />
              </IconButton>
              <IconButton
                aria-label={flashcardsTranslator.t("ui.newDeck")}
                title={flashcardsTranslator.t("ui.newDeck")}
                onClick={() => setDeckDialog({ deck: null, defaultParentId: null })}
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
                dueBySubtree={derived.dueBySubtree}
                totalDue={derived.queue.length}
                value={deck?.id ?? null}
                onChange={navigateDeck}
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
                onClick={() => setDeckDialog({ deck: null, defaultParentId: null })}
              >
                {flashcardsTranslator.t("ui.newDeck")}
              </Button>
            </div>
          ) : (
            <div className="relative grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)]">
              <FadeScroll scrollRef={setScrollEl} className="mb-4 min-h-0 pl-2.5">
                {deck ? (
                  <DeckBoard
                    deck={deck}
                    allDecks={snapshot.decks}
                    ancestors={deckAncestors}
                    directChildren={directChildren}
                    subtreeCardCount={subtreeCardCount}
                    ownCardCount={ownCardCount}
                    childDeckCounts={childDeckCounts}
                    scopeMode={scopeMode}
                    onScopeModeChange={setScopeMode}
                    onNavigateDeck={navigateDeck}
                    onCreateSubDeck={
                      deckDepth < MAX_DECK_DEPTH
                        ? () => setDeckDialog({ deck: null, defaultParentId: deck.id })
                        : undefined
                    }
                    cards={deckCards}
                    stats={currentStats ?? derived.allStats}
                    deckPlan={
                      scopeMode === "self"
                        ? derived.plan.byDeck.get(deck.id)
                        : (derived.plan.bySubtree.get(deck.id) ?? derived.plan.byDeck.get(deck.id))
                    }
                    leechIds={derived.leechIds}
                    buriedCount={buriedInDeckScope}
                    scrollElement={scrollEl}
                    now={now}
                    status={status}
                    type={type}
                    onStatusChange={setStatus}
                    onTypeChange={setType}
                    onStart={() => startReview(deck.id)}
                    onOpenCustomStudy={() => setCustomStudy({ deckId: deck.id, preset: "cram" })}
                    onAddCard={() => openNewCard(deck.id)}
                    onOpenSchedule={() => setScheduleDialog({ open: true, deckId: deck.id })}
                    onUnburyAll={() => void handleUnburyScope(scopedDeckIds)}
                    onOpenCard={card => setEditor({ card, deckId: card.deckId })}
                    onBatchMove={handleBatchMove}
                    onBatchBury={handleBatchBury}
                    onBatchReschedule={selected => setRescheduleIds(selected.map(c => c.id))}
                    onBatchSuspendToggle={handleBatchSuspendToggle}
                    onBatchOpenTags={selected => setBatchTagIds(selected.map(c => c.id))}
                    onBatchDifficulty={handleBatchDifficulty}
                    onBatchDelete={handleBatchDelete}
                    deckMenu={renderDeckMenu(deck)}
                    renderCardMenu={renderCardMenu}
                  />
                ) : (
                  <OverviewBoard
                    decks={snapshot.decks}
                    subtreeStats={derived.subtreeStats}
                    plan={derived.plan}
                    schedule={derived.schedule}
                    queue={derived.queue}
                    cards={derived.cards}
                    now={now}
                    onStart={startReview}
                    onOpenCustomStudy={() => setCustomStudy({ deckId: null, preset: "cram" })}
                    onOpenDeck={navigateDeck}
                    onAddCard={openNewCard}
                    onCreateSubDeck={parentId =>
                      setDeckDialog({ deck: null, defaultParentId: parentId })
                    }
                    onBumpNew={() => {
                      setExtraNewGlobal(n => n + 10);
                      toast.success(flashcardsTranslator.t("ui.bumpedNewCards"));
                    }}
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
                    ? deckPathLabel(deck.id, snapshot.decks)
                    : flashcardsTranslator.t("ui.ratingsOver7DaysDueOverTheNext7Days")
                }
              >
                {deck ? (
                  <DeckSide
                    stats={currentStats ?? derived.allStats}
                    cards={deckCards}
                    leechIds={derived.leechIds}
                    retentionStats={retentionStats}
                    schedule={currentSchedule}
                    typeCounts={deckTypeCounts}
                    now={now}
                    createTime={deck.createTime}
                    onEditCard={card => setEditor({ card, deckId: card.deckId })}
                    onRescheduleCard={card => setRescheduleIds([card.id])}
                    onDrillLeeches={() => {
                      setStatsOpen(false);
                      setCustomStudy({ deckId: deck.id, preset: "leech" });
                    }}
                    onAiDiagnose={() => {
                      setStatsOpen(false);
                      openAiWeaknessDiagnosis(deck);
                    }}
                  />
                ) : (
                  <OverviewSide
                    reviewStats={reviewStats}
                    retentionStats={retentionStats}
                    dailyStats={dailyStats}
                    cards={derived.cards}
                    leechIds={derived.leechIds}
                    schedule={derived.schedule}
                    forecast={derived.allStats.forecast}
                    now={now}
                    onEditCard={card => setEditor({ card, deckId: card.deckId })}
                    onRescheduleCard={card => setRescheduleIds([card.id])}
                    onDrillLeeches={() => {
                      setStatsOpen(false);
                      setCustomStudy({ deckId: null, preset: "leech" });
                    }}
                    onAiDiagnose={() => {
                      setStatsOpen(false);
                      openAiWeaknessDiagnosis(null);
                    }}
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
