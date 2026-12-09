/**
 * 卡片库数据源与派生。
 *
 * 数据：getScopedCards 轻表拉取（content 为主进程截好的预览块，不含播客对象），
 * react-query 承载缓存与窗口聚焦刷新；单卡全文/播客经 useCardDetail 按需获取。
 * 写入与跨窗口事件按 id 单卡并入缓存，不做整域失效——全量重拉只剩显式 refresh
 * 与窗口聚焦。标签树 / 时间分组全部前端派生（旧版同口径）。
 *
 * 派生：filterCards（标签前缀）→ bucketByTimeGroups
 * （置顶优先 → 创建时间降序的分组呈现）→ buildTagTree（层级计数）。
 */

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import {
  createScopedCard,
  deleteScopedCard,
  getScopedCard,
  getScopedCards,
  getScopedCardTagCounts,
  patchScopedCard,
  removeScopedCardTag,
  renameScopedCardTag,
} from "@/commands/card";
import { searchHybridContent } from "@/commands/fts";
import { getContentAiTitles } from "@/commands/content-ai";
import { on } from "@/electron";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { queryClient as appQueryClient } from "@/queryClient";
import { databaseQueryKey } from "@/services/command-context";
import { type ICard } from "@/types";
import type { CardMetadataPatch, ICreateCard } from "@/types/card";
import useSettingStore from "@/stores/useSettingStore";
import useGlobalStateStore from "@/stores/useGlobalStateStore";
import { resolveEmbeddingModelInfoFromSetting } from "@/utils/embedding-model-info";
import { defaultCardEventBus } from "@/utils/event-bus/card-event-bus";
import { defaultContentEventBus } from "@/utils/event-bus/content-event-bus";
import { startOfWeek } from "@/utils/time";
import { toast } from "@tau/ui";
import { cardDetailKey, cardsKey, mergeCardIntoCache } from "./cache";
import type {
  CardFilter,
  CardSearchHit,
  CardTagNode,
  CardTimeGroup,
  CardTimeGroupKey,
} from "./types";

export { cardDetailKey, cardsKey } from "./cache";

const CARD_SEARCH_COMMANDS = { searchHybridContent };
const CARD_SEARCH_DEBOUNCE_MS = 250;
const CARD_SEARCH_LIMIT = 100;

const sameDatabase = (a: unknown, b: string) =>
  typeof a === "string" && a.replace(/\.db$/, "") === b.replace(/\.db$/, "");

/**
 * 主进程写入元信息后（已节流）按正文取新标题，原地补进列表与详情缓存：
 * 首轮处理全库时每隔几秒就有一批，整表重拉代价太大。
 */
export async function patchCardAiTitles(
  queryClient: QueryClient,
  databaseName: string,
  contentIds: number[]
) {
  if (!contentIds.length) return;
  const titles = await getContentAiTitles(contentIds);
  const changed = new Set(contentIds);
  const update = (card: ICard): ICard =>
    changed.has(card.contentId) ? { ...card, aiTitle: titles[card.contentId] || undefined } : card;
  const matches = {
    predicate: (query: { queryKey: readonly unknown[] }) =>
      query.queryKey[0] === "cards" && sameDatabase(query.queryKey[1], databaseName),
  };
  queryClient.setQueriesData<ICard[] | ICard>(matches, data =>
    Array.isArray(data) ? data.map(update) : data && "contentId" in data ? update(data) : data
  );
}

on(
  "content-ai-meta:changed",
  (_event, payload: { databaseName: string; contentIds?: number[] }) => {
    void patchCardAiTitles(appQueryClient, payload.databaseName, payload.contentIds ?? []).catch(
      () => undefined
    );
  }
);

/* ---------- 查询 ---------- */

export function useCardsFeed(): {
  cards: ICard[];
  loading: boolean;
  error: string | null;
  refresh(): void;
} {
  const databaseName = useSettingStore(state => state.setting.database.active);
  const ready = useGlobalStateStore(state => state.databaseStatus[databaseName] === "ready");
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: cardsKey(databaseName),
    queryFn: () => getScopedCards(databaseName),
    enabled: Boolean(databaseName) && ready,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
  useEffect(() => {
    const editor = defaultCardEventBus.createEditor();
    /* 事件载荷即全量卡片（跨窗口经 useItemUpdateListener 按 id 回查），直接并入缓存 */
    const unsubscribe = (["card:created", "card:updated", "card:deleted"] as const).map(event =>
      editor.subscribeToOtherEditors(event, ({ card }) => {
        mergeCardIntoCache(
          queryClient,
          databaseName,
          card,
          event === "card:deleted" ? "deleted" : "upsert"
        );
        void queryClient.invalidateQueries({ queryKey: ["cards-search", databaseName] });
      })
    );
    unsubscribe.push(
      defaultContentEventBus
        .createEditor()
        .subscribeToOtherEditors("content:updated", ({ content }) => {
          if (useSettingStore.getState().setting.database.active !== databaseName) return;
          const update = (card: ICard): ICard =>
            card.contentId === content.id
              ? {
                  ...card,
                  content: content.content,
                  count: content.count,
                  update_time: Math.max(card.update_time, content.updateTime),
                }
              : card;
          queryClient.setQueryData<ICard[]>(cardsKey(databaseName), cards => cards?.map(update));
          queryClient.setQueriesData<ICard>(
            { queryKey: ["cards", databaseName, "detail"] },
            card => card && update(card)
          );
          void queryClient.invalidateQueries({ queryKey: ["cards-search", databaseName] });
        })
    );
    return () => unsubscribe.forEach(stop => stop());
  }, [databaseName, queryClient]);
  return {
    cards: ready ? (query.data ?? []) : [],
    loading: ready && query.isPending,
    error: ready ? (query.error?.message ?? null) : "数据库尚未就绪",
    refresh: () => {
      if (ready) void query.refetch();
    },
  };
}

/**
 * 侧栏标签树：只观察卡片库列表缓存、不主动拉取（侧栏常驻，不能在启动时就全量拉卡片）；
 * 子项只在卡片库页位于栈顶时展开，此时页面已经拉过列表。
 */
export function useCardTagTree(): CardTagNode[] {
  const databaseName = useSettingStore(state => state.setting.database.active);
  const query = useQuery({
    queryKey: cardsKey(databaseName),
    queryFn: () => getScopedCards(databaseName),
    enabled: false,
  });
  return useMemo(() => buildTagTree(query.data ?? []), [query.data]);
}

/**
 * 卡片库混合召回（FTS + 向量）：按资料库与连接代次隔离，去抖 250ms；
 * 仅返回远程命中列表，由调用方与本地即时匹配做并集排序，避免索引滞后或单路失败导致无结果。
 */
export function useCardSearch(query: string): {
  hits: CardSearchHit[] | null;
  searching: boolean;
} {
  const databaseName = useSettingStore(state => state.setting.database.active);
  const ready = useGlobalStateStore(state => state.databaseStatus[databaseName] === "ready");
  const { commands, connectionId } = useDatabaseCommands(CARD_SEARCH_COMMANDS, databaseName);
  const trimmed = query.trim();
  const debounced = useDebouncedValue(trimmed, CARD_SEARCH_DEBOUNCE_MS);
  const settled = Boolean(trimmed && debounced === trimmed);

  const search = useQuery({
    queryKey: databaseQueryKey(["cards-search", databaseName, debounced], connectionId),
    queryFn: async (): Promise<CardSearchHit[]> => {
      const modelInfo = resolveEmbeddingModelInfoFromSetting(useSettingStore.getState().setting);
      const results = await commands.searchHybridContent({
        query: debounced,
        types: ["card"],
        limit: CARD_SEARCH_LIMIT,
        ...(modelInfo ? { modelInfo } : {}),
      });
      return results
        .filter(item => item.type === "card")
        .map(item => ({
          id: item.id,
          snippet: item.section?.text || item.snippet,
        }));
    },
    enabled: Boolean(databaseName) && ready && settled,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    retry: false,
  });

  return {
    hits: ready && settled && !search.isError ? (search.data ?? null) : null,
    searching: Boolean(trimmed && ready && (!settled || search.isFetching)),
  };
}

/** 单卡全量（含全文与播客）：预览弹窗与导出/演示按需取 */
export function useCardDetail(id: number | null) {
  const databaseName = useSettingStore(state => state.setting.database.active);
  return useQuery({
    queryKey: cardDetailKey(databaseName, id),
    queryFn: () => getScopedCard(databaseName, id ?? 0),
    enabled: id != null && Boolean(databaseName),
  });
}

/* ---------- 变更（单卡并入缓存，不整域失效） ---------- */

export function useCardsMutations() {
  const databaseName = useSettingStore(state => state.setting.database.active);
  const queryClient = useQueryClient();
  const assertActive = () => {
    if (
      useSettingStore.getState().setting.database.active !== databaseName ||
      useGlobalStateStore.getState().databaseStatus[databaseName] !== "ready"
    ) {
      throw new Error("数据库已切换或尚未就绪");
    }
  };
  const changed = (card: ICard, event: "card:created" | "card:updated") => {
    mergeCardIntoCache(queryClient, databaseName, card, "upsert");
    void queryClient.invalidateQueries({ queryKey: ["cards-search", databaseName] });
    if (useSettingStore.getState().setting.database.active === databaseName) {
      defaultCardEventBus.createEditor().publishCardEvent(event, card);
    }
  };
  const patch = useMutation({
    mutationFn: ({ id, patch }: { id: number; patch: CardMetadataPatch }) => {
      assertActive();
      return patchScopedCard(databaseName, id, patch);
    },
    onSuccess: card => changed(card, "card:updated"),
    onError: () => toast.error("卡片保存失败"),
  });
  const create = useMutation({
    mutationFn: (card: ICreateCard) => {
      assertActive();
      return createScopedCard(databaseName, card);
    },
    onSuccess: card => changed(card, "card:created"),
  });

  const toggleTop = useMutation({
    mutationFn: ({ card, isTop }: { card: ICard; isTop: boolean }) =>
      patch.mutateAsync({ id: card.id, patch: { isTop } }),
  });
  const remove = useMutation({
    mutationFn: (id: number) => {
      assertActive();
      return deleteScopedCard(databaseName, id);
    },
    onSuccess: (_count, id) => {
      const card = queryClient
        .getQueryData<ICard[]>(cardsKey(databaseName))
        ?.find(card => card.id === id);
      if (card) mergeCardIntoCache(queryClient, databaseName, card, "deleted");
      void queryClient.invalidateQueries({ queryKey: ["cards-search", databaseName] });
      if (card && useSettingStore.getState().setting.database.active === databaseName) {
        defaultCardEventBus.createEditor().publishCardEvent("card:deleted", card);
      }
    },
  });
  return { toggleTop, remove, patch, create };
}

/** 标签选择器候选：当前库全部卡片的标签计数 */
export function loadCardTagSuggestions() {
  return getScopedCardTagCounts(useSettingStore.getState().setting.database.active);
}

/** 标签整体改名 / 删除：受影响卡片逐张并入缓存并发总线事件（保活的详情页随之更新） */
export function useCardTagMutations() {
  const databaseName = useSettingStore(state => state.setting.database.active);
  const queryClient = useQueryClient();
  const apply = (cards: ICard[]) => {
    const editor = defaultCardEventBus.createEditor();
    for (const card of cards) {
      mergeCardIntoCache(queryClient, databaseName, card, "upsert");
      editor.publishCardEvent("card:updated", card);
    }
  };
  return {
    rename: (from: string, to: string) => renameScopedCardTag(databaseName, from, to).then(apply),
    remove: (tag: string) => removeScopedCardTag(databaseName, tag).then(apply),
  };
}

/* ---------- 派生 ---------- */

/** 置顶优先 → 创建时间降序（旧版排序口径） */
export function sortCards(cards: ICard[]): ICard[] {
  return [...cards].sort(
    (a, b) => Number(b.isTop) - Number(a.isTop) || b.create_time - a.create_time
  );
}

/** 标签过滤后，按置顶优先、创建时间降序排列。 */
export function filterCards(cards: ICard[], filter: CardFilter): ICard[] {
  const filtered = cards.filter(card => {
    if (filter.tag && !card.tags.some(t => t === filter.tag || t.startsWith(filter.tag + "/")))
      return false;
    return true;
  });
  return sortCards(filtered);
}

/** 置顶之外的卡片按创建时间归段（今天/昨天/本周/本月/更早） */
export function bucketByTimeGroups(cards: ICard[]): CardTimeGroup[] {
  const buckets = new Map<CardTimeGroupKey, ICard[]>();
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  for (const card of cards) {
    if (card.isTop) continue;
    const key = timeGroupKey(card.create_time, startOfToday);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(card);
    else buckets.set(key, [card]);
  }
  const order: CardTimeGroupKey[] = ["today", "yesterday", "week", "month", "earlier"];
  return order
    .map(key => ({ key, cards: buckets.get(key) ?? [] }))
    .filter(group => group.cards.length > 0);
}

function timeGroupKey(ts: number, startOfToday: number): CardTimeGroupKey {
  const today = new Date(startOfToday);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const week = startOfWeek(today);
  const month = new Date(today.getFullYear(), today.getMonth(), 1);
  if (ts >= startOfToday) return "today";
  if (ts >= yesterday.getTime()) return "yesterday";
  if (ts >= week.getTime()) return "week";
  if (ts >= month.getTime()) return "month";
  return "earlier";
}

/** 层级标签树：`a/b` 按段拆层，计数含后代（左树与旧版前缀过滤同口径） */
export function buildTagTree(cards: ICard[]): CardTagNode[] {
  const root: CardTagNode = { path: "", name: "", count: 0, children: [] };
  const findOrCreate = (parent: CardTagNode, name: string) => {
    let child = parent.children.find(node => node.name === name);
    if (!child) {
      child = { path: parent.path ? `${parent.path}/${name}` : name, name, count: 0, children: [] };
      parent.children.push(child);
    }
    return child;
  };
  for (const card of cards) {
    const countedPaths = new Set<string>();
    for (const tag of card.tags) {
      let node = root;
      for (const segment of tag.split("/")) {
        node = findOrCreate(node, segment);
        if (!countedPaths.has(node.path)) {
          node.count += 1;
          countedPaths.add(node.path);
        }
      }
    }
  }
  const sortTree = (nodes: CardTagNode[]): CardTagNode[] =>
    nodes
      .map(node => ({ ...node, children: sortTree(node.children) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
  return sortTree(root.children);
}
