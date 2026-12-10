import {
  extractCardSrs,
  getDeckAncestors,
  resolveDeckSchedule,
  studyDayBounds,
  type FlashcardScheduleConfig,
  type FlashcardTodayUsage,
  type PlanDeckLike,
} from "./flashcard-schedule";

export interface FlashcardReviewUsageRow {
  cardId: number;
  deckId: number;
  reviewTime: number;
  firstReviewTime: number;
  usageKind: "new" | "review" | "learning" | "legacy";
}

/** 评分前的类别随历史记录保存，重置或后续编辑不改写已发生的学习事实。 */
export function encodeFlashcardReviewNotes(
  card: { status: string; memoryStability: number | null; data: unknown },
  notes?: string
): string {
  const usage =
    card.status === "new" || card.memoryStability == null
      ? "new"
      : card.status === "learning" || extractCardSrs(card.data).learning
        ? "learning"
        : "review";
  return JSON.stringify({ type: "tau.flashcard-review", usage, notes: notes ?? null });
}

export function flashcardUsageBounds(
  decks: readonly PlanDeckLike[],
  config: FlashcardScheduleConfig,
  nowMs: number
) {
  const global = studyDayBounds(nowMs, config.dayCutoffHour);
  const byDeck = new Map(
    decks.map(deck => [
      deck.id,
      studyDayBounds(nowMs, resolveDeckSchedule(config, deck.meta).dayCutoffHour),
    ])
  );
  return {
    global,
    byDeck,
    startMs: Math.min(global.startMs, ...[...byDeck.values()].map(b => b.startMs)),
    nextStartMs: Math.max(global.nextStartMs, ...[...byDeck.values()].map(b => b.nextStartMs)),
  };
}

export function aggregateFlashcardTodayUsage(
  rows: readonly FlashcardReviewUsageRow[],
  decks: readonly PlanDeckLike[],
  config: FlashcardScheduleConfig,
  nowMs: number
): FlashcardTodayUsage {
  const bounds = flashcardUsageBounds(decks, config, nowMs);
  const fresh = new Set<number>();
  const reviewed = new Set<number>();
  const byDeck = new Map<number, { fresh: Set<number>; reviewed: Set<number> }>();
  const bySubtree = new Map(
    decks.map(deck => [deck.id, { fresh: new Set<number>(), reviewed: new Set<number>() }])
  );
  const ancestors = new Map(decks.map(deck => [deck.id, getDeckAncestors(decks, deck.id)]));
  const kindInDay = (row: FlashcardReviewUsageRow, startMs: number) =>
    row.usageKind === "legacy"
      ? row.firstReviewTime >= startMs
        ? "new"
        : "review"
      : row.usageKind;
  for (const row of rows) {
    if (row.reviewTime >= bounds.global.startMs && row.reviewTime < bounds.global.nextStartMs) {
      const kind = kindInDay(row, bounds.global.startMs);
      if (kind === "new") fresh.add(row.cardId);
      if (kind === "review") reviewed.add(row.cardId);
    }
    for (const ancestor of ancestors.get(row.deckId) ?? []) {
      const day = bounds.byDeck.get(ancestor.id);
      const usage = bySubtree.get(ancestor.id);
      if (!day || !usage || row.reviewTime < day.startMs || row.reviewTime >= day.nextStartMs)
        continue;
      const kind = kindInDay(row, day.startMs);
      if (kind === "new") usage.fresh.add(row.cardId);
      if (kind === "review") usage.reviewed.add(row.cardId);
    }
    const day = bounds.byDeck.get(row.deckId) ?? bounds.global;
    if (row.reviewTime < day.startMs || row.reviewTime >= day.nextStartMs) continue;
    const usage = byDeck.get(row.deckId) ?? {
      fresh: new Set<number>(),
      reviewed: new Set<number>(),
    };
    const kind = kindInDay(row, day.startMs);
    if (kind === "new") usage.fresh.add(row.cardId);
    if (kind === "review") usage.reviewed.add(row.cardId);
    byDeck.set(row.deckId, usage);
  }
  return {
    dayStartMs: bounds.global.startMs,
    nextDayStartMs: bounds.global.nextStartMs,
    totalNewStudied: fresh.size,
    totalReviewed: reviewed.size,
    newByDeck: Object.fromEntries([...byDeck].map(([id, usage]) => [id, usage.fresh.size])),
    reviewedByDeck: Object.fromEntries([...byDeck].map(([id, usage]) => [id, usage.reviewed.size])),
    newBySubtree: Object.fromEntries([...bySubtree].map(([id, usage]) => [id, usage.fresh.size])),
    reviewedBySubtree: Object.fromEntries(
      [...bySubtree].map(([id, usage]) => [id, usage.reviewed.size])
    ),
  };
}
