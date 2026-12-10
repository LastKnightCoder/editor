// 闪卡域查询 hooks：组件直接订阅 query 缓存，写操作后 invalidateFlashcardQueries
// 驱动刷新（对齐 pomodoro/queries.ts 范式）。

import { useQuery } from "@tanstack/react-query";
import {
  DEFAULT_FLASHCARD_SCHEDULE,
  buildTodayPlan,
  studyDayBounds,
} from "@tau/shared/flashcard-schedule";
import { getQueryClient } from "../../router";
import type { Flashcard, FlashcardDeck, FlashcardReviewDayStats } from "./types";
import * as tauri from "../../services/tauri";

/** 本地时区的当天 00:00 时间戳（统计切日与用户体感一致）；offsetDays 逐日构造，DST 日不漂移 */
function localDayStart(offsetDays = 0): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - offsetDays).getTime();
}

/** 最近 N 天（含今天）的 dayStarts，旧→新 */
function recentDayStarts(days: number): number[] {
  return Array.from({ length: days }, (_, i) => localDayStart(days - 1 - i));
}

const FLASHCARD_STALE_MS = 30_000;

export function useFlashcardDecks() {
  return useQuery({
    queryKey: ["flashcard", "decks"],
    queryFn: () => tauri.flashcardListDecks(),
    staleTime: FLASHCARD_STALE_MS,
  });
}

export function useFlashcardCards(params: { deckId?: number; deckIds?: number[] }) {
  const scopeKey = params.deckIds?.length
    ? [...params.deckIds].sort((a, b) => a - b).join(",")
    : String(params.deckId ?? "");
  return useQuery({
    queryKey: ["flashcard", "cards", scopeKey],
    queryFn: () =>
      tauri.flashcardListCards(params).catch(error => {
        // 调试用：list 失败在 UI 上只显示“加载失败”，错误本体必须可见
        // eslint-disable-next-line no-restricted-syntax
        console.error(
          `[flashcard] list_cards failed scope=${scopeKey} error=${JSON.stringify(error)} msg=${error instanceof Error ? error.message : String(error)}`
        );
        throw error;
      }),
    staleTime: FLASHCARD_STALE_MS,
  });
}

/** 最近 N 天复习统计（趋势 + 分布），含今天 */
export function useFlashcardReviewStats(days = 7) {
  return useQuery({
    queryKey: ["flashcard", "stats", "reviews", days],
    queryFn: () => tauri.flashcardReviewStats(recentDayStarts(days)),
    staleTime: FLASHCARD_STALE_MS,
  });
}

export function todayReviewedCount(stats: FlashcardReviewDayStats[] | undefined): number {
  return stats && stats.length > 0 ? stats[stats.length - 1].count : 0;
}

export function useFlashcardSchedule() {
  return useQuery({
    queryKey: ["flashcard", "schedule"],
    queryFn: () => tauri.flashcardGetSchedule(),
    staleTime: FLASHCARD_STALE_MS,
  });
}

export function useFlashcardTodayUsage(dayCutoffHour = DEFAULT_FLASHCARD_SCHEDULE.dayCutoffHour) {
  return useQuery({
    queryKey: [
      "flashcard",
      "todayUsage",
      dayCutoffHour,
      studyDayBounds(Date.now(), dayCutoffHour).startMs,
    ],
    queryFn: () => tauri.flashcardTodayUsage(),
    refetchInterval: 60_000,
    staleTime: FLASHCARD_STALE_MS,
  });
}

export function useFlashcardPlanCandidates(includeSuspended = false) {
  return useQuery({
    queryKey: ["flashcard", "planCandidates", includeSuspended],
    queryFn: () => tauri.flashcardPlanCandidates({ includeSuspended }),
    staleTime: FLASHCARD_STALE_MS,
  });
}

export function useFlashcardRetentionStats(deckIds?: number[], enabled = true) {
  const scopeKey = deckIds?.length ? [...deckIds].sort((a, b) => a - b).join(",") : "all";
  return useQuery({
    queryKey: ["flashcard", "retention", scopeKey],
    queryFn: () => tauri.flashcardRetentionStats(deckIds?.length ? { deckIds } : undefined),
    enabled,
    staleTime: FLASHCARD_STALE_MS,
  });
}

/** 先按全量轻量候选规划预算，再批量加载本轮卡片正文。 */
export async function fetchPlannedReviewBatch(
  deckId: number,
  extraNew: number,
  limit: number,
  includeSubdecks = true
): Promise<Flashcard[]> {
  const nowMs = Date.now();
  const [schedule, decks, candidates, usage] = await Promise.all([
    tauri.flashcardGetSchedule(),
    tauri.flashcardListDecks(),
    tauri.flashcardPlanCandidates(),
    tauri.flashcardTodayUsage(nowMs),
  ]);
  const plan = buildTodayPlan(
    candidates,
    decks,
    usage,
    schedule,
    nowMs,
    deckId === -1 ? { global: extraNew } : { byDeck: { [deckId]: extraNew } }
  );
  const ids = (
    deckId === -1
      ? plan.queueIds
      : ((includeSubdecks ? plan.bySubtree : plan.byDeck).get(deckId)?.queueIds ?? [])
  ).slice(0, limit);
  if (ids.length === 0) return [];
  const byId = new Map((await tauri.flashcardGetCards(ids)).map(card => [card.id, card]));
  return ids
    .map(id => byId.get(id))
    .filter((card): card is Flashcard => !!card && card.status !== "suspended");
}

export function invalidateFlashcardQueries() {
  getQueryClient().invalidateQueries({ queryKey: ["flashcard"] });
}

/** 轻量失效：只刷卡组统计与今日用量（复习中每评一张调用，避免底层页面全量重拉卡片列表/364 天统计） */
export function invalidateFlashcardDeckStats() {
  const queryClient = getQueryClient();
  queryClient.invalidateQueries({ queryKey: ["flashcard", "decks"] });
  queryClient.invalidateQueries({ queryKey: ["flashcard", "todayUsage"] });
  queryClient.invalidateQueries({ queryKey: ["flashcard", "planCandidates"] });
}

/** 主页概览：待复习总数 = 各卡组 dueCards 之和 */
export function totalDueOf(decks: FlashcardDeck[]): number {
  return decks.reduce((sum, deck) => sum + (deck.stats?.dueCards ?? 0), 0);
}
