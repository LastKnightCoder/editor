// 闪卡主页：今日待复习概览（品牌实底主角卡 + 自定义学习入口）+ 折叠层级卡组树 + 卡组管理入口。

import { flashcardTranslator, flashcardCount, useFlashcardI18n } from "./i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  Plus,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import DeckIcon from "@tau/shared/deck-icon";
import {
  DEFAULT_FLASHCARD_SCHEDULE,
  MAX_DECK_DEPTH,
  buildDeckTree,
  buildTodayPlan,
  extractDeckParentId,
  getDeckAncestors,
} from "@tau/shared/flashcard-schedule";
import { PageHeader } from "../../components/PageHeader";
import { ActionSheet } from "../../components/ActionSheet";
import type { ActionSheetItem } from "../../components/ActionSheet";
import { MobileConfirmDialog } from "../../components/MobileConfirmDialog";
import { useEdgeFade } from "../../hooks/useScrollState";
import { toast } from "../../components/toast";
import * as tauri from "../../services/tauri";
import {
  invalidateFlashcardQueries,
  todayReviewedCount,
  useFlashcardDecks,
  useFlashcardPlanCandidates,
  useFlashcardRetentionStats,
  useFlashcardReviewStats,
  useFlashcardSchedule,
  useFlashcardTodayUsage,
} from "./queries";
import { registerCustomReviewSession } from "./customStudyStore";
import { CustomStudySheet } from "./CustomStudySheet";
import { DeckFormSheet } from "./DeckFormSheet";
import { ScheduleSettingsSheet } from "./ScheduleSettingsSheet";
import type { FlashcardDeck } from "./types";

type FlashcardHomePageProps = {
  onBack: () => void;
  onOpenDeck: (deckId: number) => void;
  onOpenReview: (deckId: number | null, extraNew?: number) => void;
  onOpenCustomReview?: (sessionId: string) => void;
  onOpenStats: () => void;
  onError: (error: unknown, fallback: string) => void;
};

export function FlashcardHomePage({
  onBack,
  onOpenDeck,
  onOpenReview,
  onOpenCustomReview,
  onOpenStats,
  onError,
}: FlashcardHomePageProps) {
  useFlashcardI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  useEdgeFade(scrollRef);
  const decksQuery = useFlashcardDecks();
  const reviewStatsQuery = useFlashcardReviewStats(1);
  const scheduleQuery = useFlashcardSchedule();
  const schedule = scheduleQuery.data ?? DEFAULT_FLASHCARD_SCHEDULE;
  const todayUsageQuery = useFlashcardTodayUsage(schedule.dayCutoffHour);
  const candidatesQuery = useFlashcardPlanCandidates();
  const decks = useMemo(() => decksQuery.data ?? [], [decksQuery.data]);
  const reviewedToday = todayReviewedCount(reviewStatsQuery.data);
  const [extraNew, setExtraNew] = useState(0);
  const [customStudyOpen, setCustomStudyOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const retentionQuery = useFlashcardRetentionStats(undefined, customStudyOpen);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const previousDay = useRef(todayUsageQuery.data?.dayStartMs);
  useEffect(() => {
    const day = todayUsageQuery.data?.dayStartMs;
    if (day == null) return;
    if (previousDay.current != null && previousDay.current !== day) setExtraNew(0);
    previousDay.current = day;
  }, [todayUsageQuery.data?.dayStartMs]);

  const planReady =
    decksQuery.isSuccess &&
    scheduleQuery.isSuccess &&
    todayUsageQuery.isSuccess &&
    candidatesQuery.isSuccess;
  const planError =
    decksQuery.error ?? scheduleQuery.error ?? todayUsageQuery.error ?? candidatesQuery.error;

  const plan = useMemo(
    () =>
      buildTodayPlan(candidatesQuery.data ?? [], decks, todayUsageQuery.data, schedule, now, {
        global: extraNew,
      }),
    [candidatesQuery.data, decks, todayUsageQuery.data, schedule, now, extraNew]
  );
  const plannedNew = plan.newIds.length;
  const plannedReviewAndLearning = plan.reviewIds.length + plan.learningIds.length;
  const totalDue = plan.queueIds.length;
  const remainingNewPool = plan.remainingNewPool;
  const decksWithDue = [...plan.byDeck.values()].filter(deck => deck.queueIds.length > 0).length;

  const decksById = useMemo(() => new Map(decks.map(d => [d.id, d])), [decks]);
  const visibleTreeNodes = useMemo(() => {
    const nodes = buildDeckTree(decks);
    const out = [];
    for (const node of nodes) {
      let hidden = false;
      let pid = node.parentId;
      while (pid != null) {
        if (collapsed.has(pid)) {
          hidden = true;
          break;
        }
        const p = decksById.get(pid);
        pid = p ? extractDeckParentId(p.meta) : null;
      }
      if (!hidden) out.push(node);
    }
    return out;
  }, [decks, decksById, collapsed]);

  const toggleCollapse = (id: number) => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const [formOpen, setFormOpen] = useState(false);
  const [defaultParentId, setDefaultParentId] = useState<number | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [editingDeck, setEditingDeck] = useState<FlashcardDeck | null>(null);
  const [moreDeck, setMoreDeck] = useState<FlashcardDeck | null>(null);
  const [deletingDeck, setDeletingDeck] = useState<FlashcardDeck | null>(null);

  const moreDeckDepth = moreDeck ? getDeckAncestors(decks, moreDeck.id).length : 0;
  const moreItems: ActionSheetItem[] = moreDeck
    ? [
        {
          label: flashcardTranslator.t("ui.startReview"),
          icon: "▶",
          onClick: () => {
            onOpenReview(moreDeck.id);
            setMoreDeck(null);
          },
        },
        ...(moreDeckDepth < MAX_DECK_DEPTH
          ? [
              {
                label: flashcardTranslator.t("ui.createSubDeck"),
                icon: "+",
                onClick: () => {
                  setEditingDeck(null);
                  setDefaultParentId(moreDeck.id);
                  setFormOpen(true);
                  setMoreDeck(null);
                },
              },
            ]
          : []),
        {
          label: flashcardTranslator.t("ui.editDeck"),
          icon: "✎",
          onClick: () => {
            setEditingDeck(moreDeck);
            setDefaultParentId(null);
            setFormOpen(true);
            setMoreDeck(null);
          },
        },
        {
          label: flashcardTranslator.t("ui.deleteDeck"),
          icon: "🗑",
          danger: true,
          onClick: () => {
            setDeletingDeck(moreDeck);
            setMoreDeck(null);
          },
        },
      ]
    : [];

  const deletingChildCount = deletingDeck
    ? decks.filter(d => extractDeckParentId(d.meta) === deletingDeck.id).length
    : 0;

  const confirmDeleteDeck = async () => {
    if (!deletingDeck) return;
    try {
      await tauri.flashcardDeleteDeck(deletingDeck.id);
      invalidateFlashcardQueries();
      toast({ type: "success", text: flashcardTranslator.t("ui.deckDeleted") });
    } catch (error) {
      onError(error, flashcardTranslator.t("ui.couldNotDeleteDeck"));
    } finally {
      setDeletingDeck(null);
    }
  };

  return (
    <div className="mobile-kb-screen bg-page flex h-full flex-col">
      <PageHeader
        title={flashcardTranslator.t("ui.flashcards")}
        onBack={onBack}
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label={flashcardTranslator.t("ui.scheduleSettings")}
              onClick={() => setScheduleOpen(true)}
              className="bg-surface text-ink-1 shadow-card grid h-9 w-9 place-items-center rounded-full active:scale-90"
            >
              <SlidersHorizontal size={16} />
            </button>
            <button
              type="button"
              aria-label={flashcardTranslator.t("ui.newDeck")}
              onClick={() => {
                setEditingDeck(null);
                setDefaultParentId(null);
                setFormOpen(true);
              }}
              className="bg-surface text-ink-1 shadow-card grid h-9 w-9 place-items-center rounded-full active:scale-90"
            >
              <Plus size={18} />
            </button>
          </div>
        }
      />
      <div ref={scrollRef} className="edge-fade-scroll mobile-page-scroll flex-1 overflow-y-auto">
        <div className="flex flex-col gap-[22px] px-5 pt-2 pb-4">
          {/* 今日待复习概览 */}
          <div
            className="shadow-lift text-ink-inverse rounded-[24px] p-5"
            style={{ background: "var(--tau-accent)" }}
          >
            <div className="flex items-start justify-between">
              <div>
                <div className="text-[12.5px] font-bold opacity-85">
                  {flashcardTranslator.t("home.dueToday")}
                </div>
                <div className="mt-1.5 text-[42px] leading-[1.15] font-extrabold">
                  {planReady ? totalDue : "—"}{" "}
                  <span className="text-[16px] font-bold opacity-85">
                    {flashcardTranslator.t("unit.cards", { count: totalDue })}
                  </span>
                </div>
                <div className="mt-1 text-[11.5px] font-semibold opacity-80">
                  {decks.length > 0
                    ? flashcardTranslator.t("home.todayPlanSummary", {
                        review: plannedReviewAndLearning,
                        fresh: plannedNew,
                      })
                    : flashcardTranslator.t("ui.createADeckToGetStarted")}
                </div>
                {decks.length > 0 ? (
                  <div className="mt-0.5 text-[11px] font-semibold opacity-75">
                    {flashcardTranslator.t("home.summary", {
                      decks: decksWithDue,
                      reviewed: reviewedToday,
                    })}
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                aria-label={flashcardTranslator.t("ui.viewReviewStatistics")}
                onClick={onOpenStats}
                className="grid h-[52px] w-[52px] place-items-center rounded-[18px] bg-white/[0.18] text-[24px] active:scale-90"
              >
                🧠
              </button>
            </div>
            {!planReady ? (
              <button
                type="button"
                disabled={!planError}
                onClick={() => {
                  void decksQuery.refetch();
                  void scheduleQuery.refetch();
                  void todayUsageQuery.refetch();
                  void candidatesQuery.refetch();
                }}
                className="mt-4 w-full rounded-[17px] bg-white/20 py-3 text-center text-[14px] font-bold"
              >
                {flashcardTranslator.t(planError ? "ui.retry" : "ui.loading")}
              </button>
            ) : totalDue > 0 ? (
              <button
                type="button"
                onClick={() => onOpenReview(null, extraNew)}
                className="text-accent mt-4 w-full rounded-[17px] bg-white py-3 text-[15px] font-extrabold active:scale-[0.98]"
              >
                {flashcardTranslator.t("ui.startReview")}
              </button>
            ) : decks.length > 0 ? (
              <div className="mt-4 rounded-[17px] bg-white/20 py-3 text-center text-[14px] font-bold">
                {flashcardTranslator.t("ui.allDoneForTodaySeeYouTomorrow")}
              </div>
            ) : null}
            <div className="mt-2.5 flex gap-2">
              {planReady && (candidatesQuery.data?.length ?? 0) > 0 && onOpenCustomReview ? (
                <button
                  type="button"
                  onClick={() => setCustomStudyOpen(true)}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-[14px] bg-white/[0.18] py-2 text-[12px] font-bold text-white active:scale-[0.98]"
                >
                  <Sparkles size={13} />
                  {flashcardTranslator.t("ui.customStudy")}
                </button>
              ) : null}
              {planReady && remainingNewPool > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    const nextExtra = extraNew + 10;
                    setExtraNew(nextExtra);
                    toast({
                      type: "info",
                      text: flashcardTranslator.t("home.extraNewApplied", { amount: 10 }),
                    });
                  }}
                  className="flex-1 rounded-[14px] bg-white/[0.16] py-2 text-[12px] font-bold text-white active:scale-[0.98]"
                >
                  {flashcardTranslator.t("ui.addExtraNewCards")}
                </button>
              ) : null}
            </div>
          </div>

          {/* 折叠层级卡组列表 */}
          <div>
            <div className="mb-2.5 flex items-center justify-between px-1">
              <span className="text-ink-2 text-[13px] font-extrabold tracking-wide">
                {flashcardCount("deck.titleCount", decks.length)}
              </span>
            </div>
            {decksQuery.isLoading ? (
              <div className="text-ink-3 px-1 py-6 text-center text-[13px] font-semibold">
                {flashcardTranslator.t("ui.loading")}
              </div>
            ) : decks.length === 0 ? (
              <button
                type="button"
                onClick={() => {
                  setEditingDeck(null);
                  setDefaultParentId(null);
                  setFormOpen(true);
                }}
                className="border-line-1 text-ink-3 active:bg-hover grid min-h-[120px] w-full place-items-center rounded-[20px] border-2 border-dashed text-[13.5px] font-extrabold"
              >
                {flashcardTranslator.t("ui.createYourFirstDeck")}
              </button>
            ) : (
              <div className="flex flex-col gap-2.5">
                {visibleTreeNodes.map(node => {
                  const { deck, depth, hasChildren, childIds, subtreeIds } = node;
                  const subtreePlan = plan.bySubtree.get(deck.id) ?? plan.byDeck.get(deck.id);
                  const total = subtreeIds.reduce(
                    (sum, id) => sum + (decksById.get(id)?.stats?.totalCards ?? 0),
                    0
                  );
                  const freshCount = subtreeIds.reduce(
                    (sum, id) => sum + (decksById.get(id)?.stats?.newCards ?? 0),
                    0
                  );
                  const learningCount = subtreeIds.reduce(
                    (sum, id) => sum + (decksById.get(id)?.stats?.learningCards ?? 0),
                    0
                  );
                  const due = planReady
                    ? (subtreePlan?.queueIds.length ?? 0)
                    : subtreeIds.reduce(
                        (sum, id) => sum + (decksById.get(id)?.stats?.dueCards ?? 0),
                        0
                      );
                  const solidCount = Math.max(0, total - freshCount - learningCount);
                  const mastered =
                    total > 0
                      ? Math.max(0, Math.min(100, Math.round((solidCount / total) * 100)))
                      : 0;
                  const isCollapsed = collapsed.has(deck.id);
                  return (
                    <div
                      key={deck.id}
                      style={{ marginLeft: `${depth * 16}px` }}
                      className="bg-surface shadow-card active:bg-hover flex items-center gap-3 rounded-[20px] p-3.5"
                      onClick={() => onOpenDeck(deck.id)}
                    >
                      {hasChildren ? (
                        <button
                          type="button"
                          aria-label={isCollapsed ? "Expand" : "Collapse"}
                          onClick={event => {
                            event.stopPropagation();
                            toggleCollapse(deck.id);
                          }}
                          className="text-ink-3 active:bg-press -ml-1 grid h-7 w-7 flex-none place-items-center rounded-full"
                        >
                          {isCollapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                        </button>
                      ) : null}
                      <div
                        className="grid h-[42px] w-[42px] flex-none place-items-center rounded-[13px]"
                        style={{ background: hexToSoft(deck.coverColor), color: deck.coverColor }}
                      >
                        <DeckIcon emoji={deck.emoji} className="size-[20px]" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[15px] font-extrabold">{deck.name}</span>
                          {hasChildren ? (
                            <span className="bg-page text-ink-3 flex-none rounded-full px-1.5 py-0.5 text-[10px] font-bold">
                              {flashcardTranslator.t("deck.subDeckCount", {
                                count: childIds.length,
                              })}
                            </span>
                          ) : null}
                        </div>
                        <div className="text-ink-2 mt-0.5 text-[12px] font-semibold">
                          {flashcardTranslator.t("deck.composition", {
                            total,
                            review: solidCount,
                            learning: learningCount,
                          })}
                        </div>
                        <div className="bg-page mt-1.5 h-[5px] overflow-hidden rounded-full">
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${mastered}%`, background: deck.coverColor }}
                          />
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label={flashcardTranslator.t("ui.deckActions")}
                        onClick={event => {
                          event.stopPropagation();
                          setMoreDeck(deck);
                        }}
                        className="text-ink-3 active:bg-press -mr-1 grid h-8 w-8 flex-none place-items-center rounded-full"
                      >
                        <MoreHorizontal size={17} />
                      </button>
                      <div
                        className="flex-none rounded-[13px] px-2 py-1.5 text-center"
                        style={
                          due > 0
                            ? { background: "var(--tau-accent-soft)", color: "var(--tau-accent)" }
                            : { background: "var(--tau-bg-page)", color: "var(--tau-ink-3)" }
                        }
                      >
                        <div className="text-[16px] leading-none font-extrabold">{due}</div>
                        <div className="mt-0.5 text-[9.5px] font-bold opacity-75">
                          {due > 0
                            ? flashcardTranslator.t("ui.due")
                            : flashcardTranslator.t("ui.allDone")}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      <DeckFormSheet
        open={formOpen}
        deck={editingDeck}
        decks={decks}
        defaultParentId={defaultParentId}
        onClose={() => setFormOpen(false)}
        onError={onError}
      />
      <ScheduleSettingsSheet
        open={scheduleOpen}
        schedule={schedule}
        onClose={() => setScheduleOpen(false)}
        onError={onError}
      />
      <CustomStudySheet
        open={customStudyOpen}
        initialDeckId={null}
        decks={decks}
        candidates={candidatesQuery.data ?? []}
        schedule={schedule}
        recentWrongCardIds={retentionQuery.data?.recentWrongCardIds ?? []}
        onStart={launch => {
          const sid = registerCustomReviewSession(launch);
          onOpenCustomReview?.(sid);
        }}
        onClose={() => setCustomStudyOpen(false)}
      />
      <ActionSheet
        open={moreDeck !== null}
        title={moreDeck?.name}
        items={moreItems}
        onClose={() => setMoreDeck(null)}
      />
      <MobileConfirmDialog
        open={deletingDeck !== null}
        title={flashcardTranslator.t("ui.deleteDeck")}
        description={
          deletingChildCount > 0
            ? `${flashcardTranslator.t("deck.deleteWarning", {
                name: deletingDeck?.name ?? "",
              })} ${flashcardTranslator.t("deck.deleteChildPromote", { count: deletingChildCount })}`
            : flashcardTranslator.t("deck.deleteWarning", {
                name: deletingDeck?.name ?? "",
              })
        }
        danger
        confirmText={flashcardTranslator.t("ui.delete")}
        onCancel={() => setDeletingDeck(null)}
        onConfirm={() => void confirmDeleteDeck()}
      />
    </div>
  );
}

/** 桌面端创建的卡组色值可能是任意 hex（如 #2563eb），瓷贴底色统一按透明度混合 */
function hexToSoft(hex: string): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return "var(--tau-bg-page)";
  const int = parseInt(match[1], 16);
  const r = (int >> 16) & 255;
  const g = (int >> 8) & 255;
  const b = int & 255;
  return `rgba(${r}, ${g}, ${b}, 0.14)`;
}
