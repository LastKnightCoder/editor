/**
 * 闪卡页数据源：一次拉全量（卡组 + 全部卡片含参考资料），渲染期纯函数派生（model.ts）。
 * 当前快照包含正文与参考资料；大卡库仍需改为摘要查询与详情按需加载。
 * 复习评分只回写单卡缓存（setQueryData），不整表重拉。
 *
 * 变更联动：主进程表层所有写命令广播 flashcards:changed（含文章 / 卡片 / AI 对话等生成入口），
 * 本模块常驻订阅并失效对应数据库的查询；侧栏徽标经 useNavDueCount 依赖本模块，
 * 故监听随壳层加载即接线）；窗口聚焦刷新仍保留作兜底（同步等绕过表层的写入路径）。
 * 首页（待复习数）与统计页（评分分布）由 invalidateFlashcardViews 一并失效。
 */

import { FlashcardsError } from "./errors";
import type {
  CreateFlashcardDeckInput,
  CreateFlashcardInput,
  Flashcard,
  FlashcardDeck,
  FlashcardProgressSnapshot,
  FlashcardReviewRating,
  FlashcardScheduleConfig,
  FlashcardTodayUsage,
  UpdateFlashcardDeckInput,
  UpdateFlashcardInput,
} from "@/types";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { on } from "@/electron";
import useSettingStore from "@/stores/useSettingStore";
import useDatabaseConnected from "@/hooks/useDatabaseConnected";
import * as flashcardCommands from "@/commands/flashcard";
import { databaseQueryKey } from "@/services/command-context";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { queryClient } from "@/queryClient";
import { cardSuspensionPatch } from "@tau/shared/flashcard-schedule";
import { DAY_MS, startOfDay } from "./model";

const databaseId = (database: string) => database.replace(/\.db$/, "");
export const flashcardKeys = {
  root: (database: string) => ["flashcards", databaseId(database)] as const,
  snapshot: (database: string, connectionId?: string) =>
    databaseQueryKey([...flashcardKeys.root(database), "snapshot"] as const, connectionId),
  decks: (database: string, connectionId?: string) =>
    databaseQueryKey([...flashcardKeys.root(database), "decks"] as const, connectionId),
  stats: (database: string, connectionId?: string) =>
    databaseQueryKey([...flashcardKeys.root(database), "review-stats"] as const, connectionId),
  dailyStats: (database: string, days: number, connectionId?: string) =>
    databaseQueryKey([...flashcardKeys.root(database), "daily-stats", days] as const, connectionId),
  due: (database: string, connectionId?: string) =>
    databaseQueryKey([...flashcardKeys.root(database), "nav-due-count"] as const, connectionId),
};

function useFlashcardCommands() {
  const database = useSettingStore(state => state.setting.database.active);
  const { commands, connectionId } = useDatabaseCommands(flashcardCommands, database);
  return { database, commands, connectionId };
}

const hasBridge = typeof window !== "undefined" && Boolean(window.electron);
if (hasBridge) {
  on("flashcards:changed", (_event, { databaseName }: { databaseName: string }) => {
    void queryClient.invalidateQueries({ queryKey: flashcardKeys.root(databaseName) });
  });
}

export interface FlashcardSnapshot {
  decks: FlashcardDeck[];
  cards: Flashcard[];
  schedule: FlashcardScheduleConfig;
  todayUsage: FlashcardTodayUsage | null;
}

async function fetchSnapshot(
  commands: typeof flashcardCommands,
  database: string
): Promise<FlashcardSnapshot> {
  try {
    const [decks, cards, schedule, todayUsage] = await Promise.all([
      commands.listFlashcardDecks(),
      commands.listFlashcards({}),
      commands.getFlashcardSchedule(),
      commands.getFlashcardTodayUsage(),
    ]);
    return { decks, cards, schedule, todayUsage };
  } catch (error) {
    console.error("[flashcards] 加载失败", { database }, error);
    throw error;
  }
}

export function useFlashcardSnapshot() {
  const { database, commands, connectionId } = useFlashcardCommands();
  const connected = useDatabaseConnected();
  const query = useQuery({
    queryKey: flashcardKeys.snapshot(database, connectionId),
    queryFn: () => fetchSnapshot(commands, database),
    enabled: connected,
    staleTime: 30_000,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
  return {
    database,
    connectionId,
    snapshot: query.data,
    loading: query.isPending,
    error: query.error,
    retry: query.refetch,
  };
}

/** 选择卡组只读取轻量卡组列表，不为选择入口加载全部题面。 */
export function useFlashcardDecks(enabled = true) {
  const { database, commands, connectionId } = useFlashcardCommands();
  const connected = useDatabaseConnected();
  const query = useQuery({
    queryKey: flashcardKeys.decks(database, connectionId),
    queryFn: () => commands.listFlashcardDecks(),
    enabled: enabled && connected,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
  return {
    decks: query.data ?? [],
    loading: query.isPending,
    error: query.error,
    retry: query.refetch,
  };
}

/** 近 7 天（含今天）评分分布 + 未来 7 天到期分桶（主进程 flashcard:review-stats） */
export function useReviewStats() {
  const { database, commands, connectionId } = useFlashcardCommands();
  const connected = useDatabaseConnected();
  const query = useQuery({
    queryKey: flashcardKeys.stats(database, connectionId),
    queryFn: () => commands.getFlashcardReviewStats({ since: startOfDay(Date.now()) - 6 * DAY_MS }),
    enabled: connected,
    staleTime: 60_000,
  });
  return query.data ?? null;
}

function recentLocalDayStarts(days: number): number[] {
  const now = new Date();
  return Array.from({ length: days }, (_, i) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1 - i)).getTime()
  );
}

/** 半年复习热力图按天统计（与移动端 ReviewHeatmap 同口径） */
export function useDailyReviewStats(days = 26 * 7, enabled = true) {
  const { database, commands, connectionId } = useFlashcardCommands();
  const connected = useDatabaseConnected();
  const query = useQuery({
    queryKey: flashcardKeys.dailyStats(database, days, connectionId),
    queryFn: () => commands.getFlashcardDailyStats(recentLocalDayStarts(days)),
    enabled: enabled && connected,
    staleTime: 60_000,
  });
  return query.data ?? [];
}

/** 复习页打开时由页面队列回写角标；其余场景汇总卡组 dueCount（due_time 已到且未暂停）。 */
export function useNavDueCount() {
  const { database, commands, connectionId } = useFlashcardCommands();
  const connected = useDatabaseConnected();
  const query = useQuery({
    queryKey: flashcardKeys.due(database, connectionId),
    queryFn: async () =>
      (await commands.listFlashcardDecks()).reduce(
        (sum, deck) => sum + (deck.stats?.dueCount ?? 0),
        0
      ),
    enabled: connected,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
  return query.data ?? 0;
}

function patchCard(
  queryClient: QueryClient,
  database: string,
  card: Flashcard,
  connectionId?: string
) {
  queryClient.setQueryData<FlashcardSnapshot>(
    flashcardKeys.snapshot(database, connectionId),
    prev => (prev ? { ...prev, cards: prev.cards.map(c => (c.id === card.id ? card : c)) } : prev)
  );
}

/** 复习结束 / 离开页面时调用：刷新卡组计数、评分分布及今日页（含回顾段） */
export function invalidateFlashcardViews(queryClient: QueryClient, database?: string) {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: database ? flashcardKeys.root(database) : ["flashcards"],
    }),
    queryClient.invalidateQueries({ queryKey: ["home"] }),
  ]);
}

export function useFlashcardMutations() {
  const queryClient = useQueryClient();
  const { database, commands, connectionId } = useFlashcardCommands();
  const refresh = () => invalidateFlashcardViews(queryClient, database);
  const assertCurrentDatabase = () => {
    if (databaseId(useSettingStore.getState().setting.database.active) !== databaseId(database)) {
      throw new FlashcardsError(
        "数据库已切换，请重新打开闪卡操作",
        "ui.theDatabaseChangedReopenTheFlashcardAction"
      );
    }
  };

  return {
    async createCard(input: CreateFlashcardInput) {
      assertCurrentDatabase();
      const card = await commands.createFlashcard(input);
      refresh();
      return card;
    },
    async updateCard(input: UpdateFlashcardInput) {
      assertCurrentDatabase();
      const card = await commands.updateFlashcard(input);
      if (!card) throw new FlashcardsError("闪卡已不存在", "ui.thisFlashcardNoLongerExists");
      patchCard(queryClient, database, card, connectionId);
      refresh();
      return card;
    },
    async deleteCard(id: number) {
      assertCurrentDatabase();
      if (!(await commands.deleteFlashcard(id)))
        throw new FlashcardsError("闪卡已不存在", "ui.thisFlashcardNoLongerExists");
      // 延迟删除在 resolve 后放开 pending（useDeferredCardDelete）：等重拉落地，避免已删卡片闪回
      await refresh();
    },
    async setSuspended(card: Flashcard, suspended: boolean) {
      assertCurrentDatabase();
      const updated = await commands.updateFlashcard({
        id: card.id,
        ...cardSuspensionPatch(card, suspended),
      });
      if (!updated) throw new FlashcardsError("闪卡已不存在", "ui.thisFlashcardNoLongerExists");
      patchCard(queryClient, database, updated, connectionId);
      refresh();
      return updated;
    },
    async moveToDeck(card: Flashcard, deckId: number) {
      assertCurrentDatabase();
      const updated = await commands.updateFlashcard({ id: card.id, deckId });
      if (!updated) throw new FlashcardsError("闪卡已不存在", "ui.thisFlashcardNoLongerExists");
      patchCard(queryClient, database, updated, connectionId);
      refresh();
    },
    async createDeck(input: CreateFlashcardDeckInput) {
      assertCurrentDatabase();
      const deck = await commands.createFlashcardDeck(input);
      refresh();
      return deck;
    },
    async updateDeck(input: UpdateFlashcardDeckInput) {
      assertCurrentDatabase();
      const deck = await commands.updateFlashcardDeck(input);
      if (!deck) throw new FlashcardsError("卡组已不存在", "ui.thisDeckNoLongerExists");
      refresh();
      return deck;
    },
    async deleteDeck(id: number) {
      assertCurrentDatabase();
      if (!(await commands.deleteFlashcardDeck(id)))
        throw new FlashcardsError("卡组已不存在", "ui.thisDeckNoLongerExists");
      refresh();
    },
    /** 主进程从落库前的真实排期生成撤销凭据，同时返回更新后的卡与学习步标记。 */
    async submitReview(card: Flashcard, rating: FlashcardReviewRating) {
      assertCurrentDatabase();
      const updated = await commands.submitFlashcardReview({
        cardId: card.id,
        deckId: card.deckId,
        rating,
      });
      if (!updated) throw new FlashcardsError("闪卡已不存在", "ui.thisFlashcardNoLongerExists");
      const { undo, isInSessionStep, ...updatedCard } = updated;
      patchCard(queryClient, database, updatedCard, connectionId);
      return { undo, isInSessionStep, card: updatedCard };
    },
    async undoReview(payload: Parameters<typeof flashcardCommands.undoFlashcardReview>[0]) {
      assertCurrentDatabase();
      const restored = await commands.undoFlashcardReview(payload);
      if (!restored) throw new FlashcardsError("闪卡已不存在", "ui.thisFlashcardNoLongerExists");
      patchCard(queryClient, database, restored, connectionId);
      return restored;
    },
    async saveSchedule(patch: Partial<FlashcardScheduleConfig>) {
      assertCurrentDatabase();
      const next = await commands.saveFlashcardSchedule(patch);
      queryClient.setQueryData<FlashcardSnapshot>(
        flashcardKeys.snapshot(database, connectionId),
        prev => (prev ? { ...prev, schedule: next } : prev)
      );
      refresh();
      return next;
    },
    async resetCardProgress(cardId: number) {
      assertCurrentDatabase();
      const res = await commands.resetFlashcardProgress(cardId);
      if (!res) throw new FlashcardsError("闪卡已不存在", "ui.thisFlashcardNoLongerExists");
      patchCard(queryClient, database, res.card, connectionId);
      refresh();
      return res;
    },
    async restoreCardProgress(snapshot: FlashcardProgressSnapshot) {
      assertCurrentDatabase();
      const restored = await commands.restoreFlashcardProgress(snapshot);
      if (!restored) throw new FlashcardsError("闪卡已不存在", "ui.thisFlashcardNoLongerExists");
      patchCard(queryClient, database, restored, connectionId);
      refresh();
      return restored;
    },
    refresh,
  };
}

export type FlashcardMutations = ReturnType<typeof useFlashcardMutations>;
