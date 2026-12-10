import { describe, expect, it } from "vitest";
import {
  aggregateFlashcardTodayUsage,
  type FlashcardReviewUsageRow,
} from "./flashcard-review-usage";
import { DEFAULT_FLASHCARD_SCHEDULE } from "./flashcard-schedule";

const time = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
const row = (patch: Partial<FlashcardReviewUsageRow>): FlashcardReviewUsageRow => ({
  cardId: 1,
  deckId: 1,
  reviewTime: time(10, 5),
  firstReviewTime: time(9, 10),
  usageKind: "new",
  ...patch,
});

describe("学习日用量", () => {
  it("重置首学按评分事实计入新卡，学习步不消耗旧卡额度", () => {
    const usage = aggregateFlashcardTodayUsage(
      [row({}), row({ usageKind: "learning" }), row({ cardId: 2, usageKind: "learning" })],
      [{ id: 1 }],
      DEFAULT_FLASHCARD_SCHEDULE,
      time(10, 10)
    );
    expect(usage.totalNewStudied).toBe(1);
    expect(usage.totalReviewed).toBe(0);
    expect(usage.newByDeck[1]).toBe(1);
  });

  it("全局与独立卡组分别按各自日切点统计", () => {
    const usage = aggregateFlashcardTodayUsage(
      [row({ cardId: 1, reviewTime: time(9, 10) }), row({ cardId: 2, reviewTime: time(10, 5) })],
      [{ id: 1, meta: { schedule: { dayCutoffHour: 6 } } }],
      DEFAULT_FLASHCARD_SCHEDULE,
      time(10, 5)
    );
    expect(usage.totalNewStudied).toBe(1);
    expect(usage.newByDeck[1]).toBe(2);
  });

  it("旧历史仍按首次学习日兼容统计，重复学习只计一张", () => {
    const usage = aggregateFlashcardTodayUsage(
      [
        row({ usageKind: "legacy", firstReviewTime: time(10, 4) }),
        row({ usageKind: "legacy", firstReviewTime: time(10, 4) }),
        row({ cardId: 2, usageKind: "legacy" }),
      ],
      [{ id: 1 }],
      DEFAULT_FLASHCARD_SCHEDULE,
      time(10, 10)
    );
    expect(usage.totalNewStudied).toBe(1);
    expect(usage.totalReviewed).toBe(1);
  });
});
