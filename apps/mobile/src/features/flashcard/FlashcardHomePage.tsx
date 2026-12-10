// 闪卡主页：今日待复习概览（品牌实底主角卡）+ 卡组列表 + 卡组管理入口。

import { flashcardTranslator, flashcardCount, useFlashcardI18n } from "./i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { MoreHorizontal, Plus, SlidersHorizontal } from "lucide-react";
import DeckIcon from "@tau/shared/deck-icon";
import { DEFAULT_FLASHCARD_SCHEDULE, buildTodayPlan } from "@tau/shared/flashcard-schedule";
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
  useFlashcardReviewStats,
  useFlashcardSchedule,
  useFlashcardTodayUsage,
  useFlashcardPlanCandidates,
} from "./queries";
import { DeckFormSheet } from "./DeckFormSheet";
import { ScheduleSettingsSheet } from "./ScheduleSettingsSheet";
import type { FlashcardDeck } from "./types";

type FlashcardHomePageProps = {
  onBack: () => void;
  onOpenDeck: (deckId: number) => void;
  onOpenReview: (deckId: number | null, extraNew?: number) => void;
  onOpenStats: () => void;
  onError: (error: unknown, fallback: string) => void;
};

export function FlashcardHomePage({
  onBack,
  onOpenDeck,
  onOpenReview,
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

  const [formOpen, setFormOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [editingDeck, setEditingDeck] = useState<FlashcardDeck | null>(null);
  const [moreDeck, setMoreDeck] = useState<FlashcardDeck | null>(null);
  const [deletingDeck, setDeletingDeck] = useState<FlashcardDeck | null>(null);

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
        {
          label: flashcardTranslator.t("ui.editDeck"),
          icon: "✎",
          onClick: () => {
            setEditingDeck(moreDeck);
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
                className="mt-2.5 w-full rounded-[14px] bg-white/[0.16] py-2 text-[12px] font-bold text-white active:scale-[0.98]"
              >
                {flashcardTranslator.t("ui.addExtraNewCards")}
              </button>
            ) : null}
          </div>

          {/* 卡组列表 */}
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
                  setFormOpen(true);
                }}
                className="border-line-1 text-ink-3 active:bg-hover grid min-h-[120px] w-full place-items-center rounded-[20px] border-2 border-dashed text-[13.5px] font-extrabold"
              >
                {flashcardTranslator.t("ui.createYourFirstDeck")}
              </button>
            ) : (
              <div className="flex flex-col gap-2.5">
                {decks.map(deck => {
                  const stats = deck.stats;
                  const due = stats?.dueCards ?? 0;
                  const total = stats?.totalCards ?? 0;
                  // 巩固口径与下方文案一致（total - 新卡 - 学习中），并钳制到 0-100：
                  // 全新卡组会算出负数，负 width 是非法 CSS 会被忽略而误显示满条
                  const solidCount = total - (stats?.newCards ?? 0) - (stats?.learningCards ?? 0);
                  const mastered =
                    total > 0
                      ? Math.max(0, Math.min(100, Math.round((solidCount / total) * 100)))
                      : 0;
                  return (
                    <div
                      key={deck.id}
                      className="bg-surface shadow-card active:bg-hover flex items-center gap-3.5 rounded-[20px] p-4"
                      onClick={() => onOpenDeck(deck.id)}
                    >
                      <div
                        className="grid h-[46px] w-[46px] flex-none place-items-center rounded-[14px] text-[22px]"
                        style={{ background: hexToSoft(deck.coverColor), color: deck.coverColor }}
                      >
                        <DeckIcon emoji={deck.emoji} className="size-[22px]" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[15px] font-extrabold">{deck.name}</div>
                        <div className="text-ink-2 mt-0.5 text-[12px] font-semibold">
                          {flashcardTranslator.t("deck.composition", {
                            total,
                            review: total - (stats?.newCards ?? 0) - (stats?.learningCards ?? 0),
                            learning: stats?.learningCards ?? 0,
                          })}
                        </div>
                        <div className="bg-page mt-2 h-[5px] overflow-hidden rounded-full">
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
        onClose={() => setFormOpen(false)}
        onError={onError}
      />
      <ScheduleSettingsSheet
        open={scheduleOpen}
        schedule={schedule}
        onClose={() => setScheduleOpen(false)}
        onError={onError}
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
        description={flashcardTranslator.t("deck.deleteWarning", {
          name: deletingDeck?.name ?? "",
        })}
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
