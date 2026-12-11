import { bindDatabaseCommands, currentCommandScope } from "@/services/command-context";
import { invoke } from "@/electron";
import {
  FlashcardReferenceInput,
  FlashcardDeck,
  CreateFlashcardDeckInput,
  UpdateFlashcardDeckInput,
  Flashcard,
  CreateFlashcardInput,
  UpdateFlashcardInput,
  FlashcardReviewPayload,
  FlashcardReviewResult,
  FlashcardUndoReviewPayload,
  FlashcardUndoReviewResult,
  FlashcardQueueRequest,
  FlashcardReviewStats,
  FlashcardReviewDayStats,
  FlashcardScheduleConfig,
  FlashcardTodayUsage,
  FlashcardProgressSnapshot,
  FlashcardResetProgressResult,
  FlashcardBuryResult,
  FlashcardRescheduleResult,
  FlashcardRetentionStats,
  FlashcardSourceAnchor,
  FlashcardSourceContextSnippet,
  FlashcardDiagnosisReport,
  ImportQuizFlashcardsInput,
  ImportQuizFlashcardsResult,
} from "@/types";

export function listFlashcardDecks(): Promise<FlashcardDeck[]> {
  return invoke("flashcard:list-decks");
}

export function getFlashcardDeck(id: number): Promise<FlashcardDeck | null> {
  return invoke("flashcard:get-deck", id);
}

export function createFlashcardDeck(payload: CreateFlashcardDeckInput): Promise<FlashcardDeck> {
  return invoke("flashcard:create-deck", payload);
}

export function updateFlashcardDeck(
  payload: UpdateFlashcardDeckInput
): Promise<FlashcardDeck | null> {
  return invoke("flashcard:update-deck", payload);
}

export function deleteFlashcardDeck(id: number): Promise<boolean> {
  return invoke("flashcard:delete-deck", id);
}

export function listFlashcards(params?: {
  deckId?: number;
  search?: string;
  tag?: string;
  limit?: number;
  statuses?: Flashcard["status"][];
  includeReferenceContent?: boolean;
  summaryOnly?: boolean;
}): Promise<Flashcard[]> {
  return invoke("flashcard:list-cards", params ?? {});
}

export function getFlashcardsByIds(
  cardIds: number[],
  options?: { includeReferenceContent?: boolean }
): Promise<Flashcard[]> {
  return invoke("flashcard:get-cards-by-ids", {
    cardIds,
    includeReferenceContent: options?.includeReferenceContent ?? false,
  });
}

export function getFlashcard(id: number): Promise<Flashcard | null> {
  return invoke("flashcard:get-card", id);
}

export function importQuizFlashcards(
  payload: ImportQuizFlashcardsInput
): Promise<ImportQuizFlashcardsResult> {
  return invoke("flashcard:import-quiz", payload);
}

async function prepareReferences(references: FlashcardReferenceInput[] | undefined) {
  if (!references?.some(reference => reference.refType === "custom")) return references;
  const { prepareNewContent } = await import("@/services/editorKit");
  return Promise.all(
    references.map(async reference => {
      if (reference.refType !== "custom" || !reference.customContent) return reference;
      const document = await prepareNewContent(reference.customContent, reference.contracts);
      return { ...reference, customContent: document.content, contracts: document.contracts };
    })
  );
}

export async function createFlashcard(payload: CreateFlashcardInput): Promise<Flashcard> {
  const command = bindDatabaseCommands({ invoke }, currentCommandScope());
  return command.invoke("flashcard:create-card", {
    ...payload,
    references: await prepareReferences(payload.references),
  });
}

export async function createFlashcards(cards: CreateFlashcardInput[]): Promise<Flashcard[]> {
  const command = bindDatabaseCommands({ invoke }, currentCommandScope());
  const prepared = await Promise.all(
    cards.map(async card => ({ ...card, references: await prepareReferences(card.references) }))
  );
  return command.invoke("flashcard:create-cards", { cards: prepared });
}

export async function updateFlashcard(payload: UpdateFlashcardInput): Promise<Flashcard | null> {
  const command = bindDatabaseCommands({ invoke }, currentCommandScope());
  return command.invoke("flashcard:update-card", {
    ...payload,
    references: await prepareReferences(payload.references),
  });
}

export function deleteFlashcard(id: number): Promise<boolean> {
  return invoke("flashcard:delete-card", id);
}

export function getFlashcardReviewQueue(params?: FlashcardQueueRequest): Promise<Flashcard[]> {
  return invoke("flashcard:get-review-queue", params ?? {});
}

export function submitFlashcardReview(
  payload: FlashcardReviewPayload
): Promise<FlashcardReviewResult | null> {
  return invoke("flashcard:submit-review", payload);
}

export function undoFlashcardReview(
  payload: FlashcardUndoReviewPayload
): Promise<FlashcardUndoReviewResult | null> {
  return invoke("flashcard:undo-review", payload);
}

/** 统计页聚合：since（毫秒时间戳）以来的评分分布 + 未来 7 天到期分桶 */
export function getFlashcardReviewStats(params?: {
  since?: number;
}): Promise<FlashcardReviewStats> {
  return invoke("flashcard:review-stats", params ?? {});
}

export function getFlashcardDailyStats(dayStarts: number[]): Promise<FlashcardReviewDayStats[]> {
  return invoke("flashcard:daily-stats", { dayStarts });
}

export function getFlashcardSchedule(): Promise<FlashcardScheduleConfig> {
  return invoke("flashcard:get-schedule");
}

export function saveFlashcardSchedule(
  patch: Partial<FlashcardScheduleConfig>
): Promise<FlashcardScheduleConfig> {
  return invoke("flashcard:save-schedule", patch);
}

export function getFlashcardTodayUsage(params?: { nowMs?: number }): Promise<FlashcardTodayUsage> {
  return invoke("flashcard:today-usage", params ?? {});
}

export function resetFlashcardProgress(
  cardId: number
): Promise<FlashcardResetProgressResult | null> {
  return invoke("flashcard:reset-card-progress", cardId);
}

export function restoreFlashcardProgress(
  snapshot: FlashcardProgressSnapshot
): Promise<Flashcard | null> {
  return invoke("flashcard:restore-card-progress", snapshot);
}

export function buryFlashcard(
  cardId: number,
  buriedUntil: number | null
): Promise<FlashcardBuryResult | null> {
  return invoke("flashcard:bury-card", { cardId, buriedUntil });
}

export function unburyFlashcards(params?: {
  cardIds?: number[];
  deckIds?: number[];
}): Promise<number> {
  return invoke("flashcard:unbury-cards", params ?? {});
}

export function rescheduleFlashcards(payload: {
  cardIds: number[];
  days: number;
  syncStability?: boolean;
}): Promise<FlashcardRescheduleResult> {
  return invoke("flashcard:reschedule-cards", payload);
}

export function restoreRescheduledFlashcards(
  snapshots: FlashcardProgressSnapshot[]
): Promise<Flashcard[]> {
  return invoke("flashcard:restore-rescheduled", snapshots);
}

export function getFlashcardRetentionStats(params?: {
  deckIds?: number[];
}): Promise<FlashcardRetentionStats> {
  return invoke("flashcard:retention-stats", params ?? {});
}

export function getFlashcardSourceContext(
  anchor: FlashcardSourceAnchor
): Promise<FlashcardSourceContextSnippet> {
  return invoke("flashcard:get-source-context", anchor);
}

export function getFlashcardDiagnosis(params?: {
  deckId?: number;
  windowDays?: number;
}): Promise<FlashcardDiagnosisReport> {
  return invoke("flashcard:get-diagnosis", params ?? {});
}

export function listFlashcardSiblings(siblingGroupId: string): Promise<Flashcard[]> {
  return invoke("flashcard:list-siblings", siblingGroupId);
}

export function computeFlashcardSemanticDedup(params: {
  candidates: Array<{ id: string; text: string }>;
  existing: Array<{ id: number; text: string }>;
}): Promise<Record<string, Record<number, number>>> {
  return invoke("flashcard:compute-semantic-dedup", params);
}
