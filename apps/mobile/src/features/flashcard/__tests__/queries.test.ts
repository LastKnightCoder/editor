import { describe, expect, it, vi } from "vitest";
import { DEFAULT_FLASHCARD_SCHEDULE, type PlanCardLike } from "@tau/shared/flashcard-schedule";
import type { Flashcard } from "../types";
import { fetchPlannedReviewBatch } from "../queries";

const transport = vi.hoisted(() => ({
  schedule: vi.fn(),
  decks: vi.fn(),
  candidates: vi.fn(),
  usage: vi.fn(),
  cards: vi.fn(),
}));
vi.mock("../../../services/tauri", () => ({
  flashcardGetSchedule: transport.schedule,
  flashcardListDecks: transport.decks,
  flashcardPlanCandidates: transport.candidates,
  flashcardTodayUsage: transport.usage,
  flashcardGetCards: transport.cards,
}));

describe("移动复习预算分批", () => {
  it("仅本组复习不水合子卡组卡片", async () => {
    const now = Date.now();
    transport.schedule.mockResolvedValue(DEFAULT_FLASHCARD_SCHEDULE);
    transport.decks.mockResolvedValue([{ id: 1 }, { id: 2, meta: { parentId: 1 } }]);
    transport.candidates.mockResolvedValue(
      [1, 2].map(id => ({ id, deckId: id, status: "new", dueTime: now, memoryStability: null }))
    );
    transport.usage.mockResolvedValue({
      totalNewStudied: 0,
      totalReviewed: 0,
      newByDeck: {},
      reviewedByDeck: {},
    });
    transport.cards.mockImplementation(async (ids: number[]) =>
      ids.map(id => ({ id, status: "new" }))
    );
    expect((await fetchPlannedReviewBatch(1, 0, 20, false)).map(card => card.id)).toEqual([1]);
    expect((await fetchPlannedReviewBatch(1, 0, 20, true)).map(card => card.id)).toEqual([1, 2]);
  });
  it("前两百张超过旧卡额度时仍能取到后面的新卡，并随用量续批", async () => {
    const now = Date.now();
    const reviews: PlanCardLike[] = Array.from({ length: 220 }, (_, i) => ({
      id: i + 1,
      deckId: 1,
      status: "review",
      dueTime: now - 86_400_000,
      memoryStability: 5,
    }));
    const fresh: PlanCardLike[] = Array.from({ length: 30 }, (_, i) => ({
      id: 1000 + i,
      deckId: 1,
      status: "new",
      dueTime: now - 1000,
      memoryStability: null,
    }));
    transport.schedule.mockResolvedValue(DEFAULT_FLASHCARD_SCHEDULE);
    transport.decks.mockResolvedValue([{ id: 1 }]);
    transport.candidates.mockResolvedValue([...reviews, ...fresh]);
    transport.usage.mockResolvedValue({
      totalNewStudied: 0,
      totalReviewed: 200,
      newByDeck: {},
      reviewedByDeck: { 1: 200 },
    });
    transport.cards.mockImplementation(async (ids: number[]) =>
      ids.map(id => {
        const candidate = fresh.find(c => c.id === id);
        if (!candidate) throw new Error("missing card");
        return {
          ...candidate,
          type: "qa",
          prompt: [],
          detail: [],
          data: { answer: "A" },
          tags: [],
          difficulty: "standard",
          lastReviewTime: null,
          reviewCount: 0,
          memoryDifficulty: null,
          createTime: now,
          updateTime: now,
          references: [],
        } satisfies Flashcard;
      })
    );
    const batch = await fetchPlannedReviewBatch(-1, 10, 20);
    expect(batch.map(card => card.id)).toEqual(fresh.slice(0, 20).map(card => card.id));
    transport.candidates.mockResolvedValue([...reviews, ...fresh.slice(20)]);
    transport.usage.mockResolvedValue({
      totalNewStudied: 20,
      totalReviewed: 200,
      newByDeck: { 1: 20 },
      reviewedByDeck: { 1: 200 },
    });
    const next = await fetchPlannedReviewBatch(-1, 10, 20);
    expect(next.map(card => card.id)).toEqual(fresh.slice(20).map(card => card.id));
    transport.usage.mockResolvedValue({
      totalNewStudied: 30,
      totalReviewed: 200,
      newByDeck: { 1: 30 },
      reviewedByDeck: { 1: 200 },
    });
    expect(await fetchPlannedReviewBatch(-1, 10, 20)).toEqual([]);
  });
});
