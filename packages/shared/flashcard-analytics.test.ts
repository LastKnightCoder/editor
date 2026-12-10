import { describe, expect, it } from "vitest";
import { FSRS_DAY_MS } from "./fsrs-schedule";
import { buildDueForecast, computeTrueRetention } from "./flashcard-analytics";
import {
  DEFAULT_FLASHCARD_SCHEDULE,
  buildCustomStudyQueue,
  buildDeckTree,
  buildTodayPlan,
  computeRescheduleOutcome,
  didTriggerLeech,
  getLeechCardIds,
  studyDayBounds,
  validateDeckParent,
  withCardSrs,
  withDeckParentId,
} from "./flashcard-schedule";

describe("真实保留率与负荷预测（flashcard-analytics）", () => {
  const now = new Date(2026, 11, 10, 12, 0, 0, 0).getTime();

  it("重置后的首学与学习步不继承旧历史的巩固样本", () => {
    const rows = [
      {
        cardId: 1,
        deckId: 1,
        rating: "easy",
        reviewTime: now - 3 * FSRS_DAY_MS,
        interval: 30 * FSRS_DAY_MS,
      },
      {
        cardId: 1,
        deckId: 1,
        rating: "hard",
        reviewTime: now - 2 * FSRS_DAY_MS,
        interval: 2 * FSRS_DAY_MS,
        usageKind: "new" as const,
      },
      {
        cardId: 1,
        deckId: 1,
        rating: "normal",
        reviewTime: now - FSRS_DAY_MS,
        interval: 3 * FSRS_DAY_MS,
        usageKind: "learning" as const,
      },
      {
        cardId: 1,
        deckId: 1,
        rating: "normal",
        reviewTime: now,
        interval: 7 * FSRS_DAY_MS,
        usageKind: "review" as const,
      },
    ];
    const stats = computeTrueRetention(rows, now);
    expect(stats.all.total).toEqual({ pass: 1, fail: 0, total: 1, rate: 100 });
    expect(stats.recentWrongCardIds).toEqual([1]);
  });

  it("次日切点到期的卡归明天，切点前一毫秒仍归今天", () => {
    const { nextStartMs } = studyDayBounds(now, 4);
    const card = { deckId: 1, status: "review" as const, memoryStability: 2 };
    const buckets = buildDueForecast(
      [
        { ...card, id: 1, dueTime: nextStartMs - 1 },
        { ...card, id: 2, dueTime: nextStartMs },
      ],
      now,
      7,
      4
    );
    expect(buckets.slice(0, 2)).toEqual([1, 1]);
  });

  it("剔除新卡首评与分钟级学习步，按前次间隔正确区分幼年卡(<21d)与成熟卡(>=21d)", () => {
    const rows = [
      // 卡 1：新卡首评(10m) → 学习步毕业(2d) → 幼年巩固答对(7d) → 幼年巩固答错(10m)
      {
        cardId: 1,
        deckId: 1,
        rating: "normal",
        reviewTime: now - 15 * FSRS_DAY_MS,
        interval: 600_000,
      },
      {
        cardId: 1,
        deckId: 1,
        rating: "normal",
        reviewTime: now - 15 * FSRS_DAY_MS + 600_000,
        interval: 2 * FSRS_DAY_MS,
      },
      {
        cardId: 1,
        deckId: 1,
        rating: "normal",
        reviewTime: now - 13 * FSRS_DAY_MS,
        interval: 7 * FSRS_DAY_MS,
      },
      {
        cardId: 1,
        deckId: 1,
        rating: "hard",
        reviewTime: now - 2 * FSRS_DAY_MS,
        interval: 600_000,
      },
      // 卡 2：成熟卡(前次间隔 30d) 近 7 天内答对
      {
        cardId: 2,
        deckId: 1,
        rating: "normal",
        reviewTime: now - 35 * FSRS_DAY_MS,
        interval: 30 * FSRS_DAY_MS,
      },
      {
        cardId: 2,
        deckId: 1,
        rating: "easy",
        reviewTime: now - 3 * FSRS_DAY_MS,
        interval: 60 * FSRS_DAY_MS,
      },
      // 卡 3：另一卡组的成熟卡答错
      {
        cardId: 3,
        deckId: 2,
        rating: "normal",
        reviewTime: now - 40 * FSRS_DAY_MS,
        interval: 25 * FSRS_DAY_MS,
      },
      {
        cardId: 3,
        deckId: 2,
        rating: "hard",
        reviewTime: now - 1 * FSRS_DAY_MS,
        interval: 600_000,
      },
    ];

    const all = computeTrueRetention(rows, now);
    expect(all["7d"].young).toEqual({ pass: 0, fail: 1, total: 1, rate: 0 });
    expect(all["7d"].mature).toEqual({ pass: 1, fail: 1, total: 2, rate: 50 });
    expect(all["30d"].young).toEqual({ pass: 1, fail: 1, total: 2, rate: 50 });
    expect(all.recentWrongCardIds.sort()).toEqual([1, 3]);

    // 按卡组过滤只看卡组 1
    const deck1Only = computeTrueRetention(rows, now, new Set([1]));
    expect(deck1Only["7d"].mature).toEqual({ pass: 1, fail: 0, total: 1, rate: 100 });
    expect(deck1Only.recentWrongCardIds).toEqual([1]);
  });

  it("未来 30/90 天预测排除已暂停与今日搁置卡片，逾期卡归入第 0 天", () => {
    const cards = [
      {
        id: 1,
        deckId: 1,
        status: "review" as const,
        dueTime: now - 2 * FSRS_DAY_MS,
        memoryStability: 5,
      },
      {
        id: 2,
        deckId: 1,
        status: "review" as const,
        dueTime: now + 5 * FSRS_DAY_MS,
        memoryStability: 10,
      },
      {
        id: 3,
        deckId: 1,
        status: "review" as const,
        dueTime: now + 25 * FSRS_DAY_MS,
        memoryStability: 30,
      },
      { id: 4, deckId: 1, status: "suspended" as const, dueTime: now, memoryStability: 5 },
      {
        id: 5,
        deckId: 1,
        status: "review" as const,
        dueTime: now,
        memoryStability: 5,
        data: withCardSrs({}, { learning: null, lapses: 0, buriedUntil: now + FSRS_DAY_MS }),
      },
    ];
    const forecast30 = buildDueForecast(cards, now, 30, 4);
    expect(forecast30).toHaveLength(30);
    expect(forecast30[0]).toBe(1);
    expect(forecast30[5]).toBe(1);
    expect(forecast30[25]).toBe(1);
    expect(forecast30.reduce((a, b) => a + b, 0)).toBe(3);
  });
});

describe("P1 层级卡组、今日搁置、水蛭触发、自定义学习与手动改期", () => {
  const now = new Date(2026, 11, 10, 12, 0, 0, 0).getTime();

  it("层级卡组校验禁止自环、后代成环与超过 3 层，并正确构建聚合树", () => {
    const decks = [
      { id: 1, meta: null },
      { id: 2, meta: withDeckParentId(null, 1) },
      { id: 3, meta: withDeckParentId(null, 2) },
      { id: 4, meta: null },
    ];
    expect(validateDeckParent(decks, 1, 1)).toEqual({ ok: false, reason: "self" });
    expect(validateDeckParent(decks, 1, 3)).toEqual({ ok: false, reason: "cycle" });
    expect(validateDeckParent(decks, 4, 3)).toEqual({ ok: false, reason: "max-depth" });
    expect(validateDeckParent(decks, 4, 2)).toEqual({ ok: true });

    const tree = buildDeckTree(decks);
    expect(tree.map(n => [n.deck.id, n.depth, n.subtreeIds])).toEqual([
      [1, 0, [1, 2, 3]],
      [2, 1, [2, 3]],
      [3, 2, [3]],
      [4, 0, [4]],
    ]);
  });

  it("父卡组子树计划：子组各自守限额，再由父卡组上限轮转兜底，同时跳过今日搁置卡", () => {
    const decks = [
      { id: 1, meta: { schedule: { dailyNewLimit: 3 } } },
      { id: 2, meta: { parentId: 1, schedule: { dailyNewLimit: 2 } } },
      { id: 3, meta: { parentId: 1, schedule: { dailyNewLimit: 2 } } },
    ];
    const cards = [
      { id: 11, deckId: 2, status: "new" as const, dueTime: now, memoryStability: null },
      { id: 12, deckId: 2, status: "new" as const, dueTime: now, memoryStability: null },
      { id: 13, deckId: 2, status: "new" as const, dueTime: now, memoryStability: null },
      { id: 21, deckId: 3, status: "new" as const, dueTime: now, memoryStability: null },
      { id: 22, deckId: 3, status: "new" as const, dueTime: now, memoryStability: null },
      {
        id: 23,
        deckId: 3,
        status: "review" as const,
        dueTime: now - 1000,
        memoryStability: 5,
        data: withCardSrs({}, { learning: null, lapses: 0, buriedUntil: now + FSRS_DAY_MS }),
      },
    ];
    const plan = buildTodayPlan(cards, decks, null, DEFAULT_FLASHCARD_SCHEDULE, now);
    expect(plan.byDeck.get(2)?.newIds).toEqual([11, 12]);
    expect(plan.byDeck.get(3)?.newIds).toEqual([21, 22]);
    expect(plan.byDeck.get(3)?.buriedIds).toEqual([23]);
    // 父组上限 3，轮转从子组 2 和子组 3 各取后截断到 3 张
    expect(plan.bySubtree.get(1)?.newIds).toEqual([11, 21, 12]);
    expect(plan.bySubtree.get(1)?.buriedIds).toEqual([23]);
  });

  it("3 层嵌套树严格逐层截断：祖父不得绕过中间父卡组上限", () => {
    const decks = [
      { id: 1, meta: { schedule: { dailyNewLimit: 10 } } },
      { id: 2, meta: { parentId: 1, schedule: { dailyNewLimit: 2 } } },
      { id: 3, meta: { parentId: 2, schedule: { dailyNewLimit: 5 } } },
    ];
    const cards = [1, 2, 3, 4, 5].map(id => ({
      id,
      deckId: 3,
      status: "new" as const,
      dueTime: now - 1000,
      memoryStability: null,
      createTime: id,
    }));
    const plan = buildTodayPlan(cards, decks, null, DEFAULT_FLASHCARD_SCHEDULE, now);
    expect(plan.byDeck.get(3)?.newIds).toHaveLength(5);
    expect(plan.bySubtree.get(2)?.newIds).toHaveLength(2);
    // 祖父上限虽为 10，但只能从中间父卡组（上限 2）向上拿到 2 张
    expect(plan.bySubtree.get(1)?.newIds).toEqual([1, 2]);
    expect(plan.newIds).toEqual([1, 2]);
    expect(
      buildTodayPlan(cards, decks, null, DEFAULT_FLASHCARD_SCHEDULE, now, { global: 10 }).newIds
    ).toEqual([1, 2]);
    const reviewCards = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1,
      deckId: 3,
      status: "review" as const,
      dueTime: now - 1000,
      memoryStability: 3,
    }));
    const reviewDecks = [
      { id: 1, meta: { schedule: { dailyReviewLimit: 50 } } },
      { id: 2, meta: { parentId: 1, schedule: { dailyReviewLimit: 10 } } },
      { id: 3, meta: { parentId: 2, schedule: { dailyReviewLimit: 30 } } },
    ];
    expect(
      buildTodayPlan(reviewCards, reviewDecks, null, DEFAULT_FLASHCARD_SCHEDULE, now).reviewIds
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("水蛭诊断与专练都按卡片所在卡组的阈值判断，零阈值关闭检测", () => {
    const decks = [{ id: 1, meta: { schedule: { leechThreshold: 3 } } }, { id: 2 }];
    const config = { ...DEFAULT_FLASHCARD_SCHEDULE, leechThreshold: 0 };
    const cards = [1, 2].map(id => ({
      id,
      deckId: id,
      status: "review" as const,
      dueTime: now,
      memoryStability: 3,
      data: { srs: { learning: null, lapses: 4 } },
    }));
    expect(getLeechCardIds(cards, decks, config)).toEqual([1]);
    expect(
      buildCustomStudyQueue(
        cards,
        decks,
        { preset: "leech", deckId: null, tags: [], order: "due", limit: 0, practiceOnly: true },
        now,
        config
      )
    ).toEqual([1]);
  });

  it("水蛭触发、自定义学习筛选与手动改期按契约工作", () => {
    expect(didTriggerLeech(7, 8, 8)).toBe(true);
    expect(didTriggerLeech(8, 9, 8)).toBe(false);
    expect(didTriggerLeech(11, 12, 8)).toBe(true);
    expect(didTriggerLeech(7, 8, 0)).toBe(false);

    const decks = [
      { id: 1, meta: null },
      { id: 2, meta: { parentId: 1 } },
    ];
    const cards = [
      {
        id: 1,
        deckId: 2,
        status: "review" as const,
        dueTime: now + 5 * FSRS_DAY_MS,
        memoryStability: 4,
        tags: ["内存"],
        data: withCardSrs({}, { learning: null, lapses: 9 }),
      },
      {
        id: 2,
        deckId: 2,
        status: "review" as const,
        dueTime: now + 2 * FSRS_DAY_MS,
        memoryStability: 12,
        tags: ["调度"],
        data: withCardSrs({}, { learning: null, lapses: 1 }),
      },
    ];

    expect(
      buildCustomStudyQueue(
        cards,
        decks,
        { preset: "leech", deckId: 1, tags: [], order: "weakest", limit: 20, practiceOnly: true },
        now,
        DEFAULT_FLASHCARD_SCHEDULE
      )
    ).toEqual([1]);

    expect(
      buildCustomStudyQueue(
        cards,
        decks,
        {
          preset: "ahead",
          deckId: 1,
          tags: [],
          order: "due",
          limit: 20,
          practiceOnly: false,
          aheadDays: 3,
        },
        now,
        DEFAULT_FLASHCARD_SCHEDULE
      )
    ).toEqual([2]);

    const resched = computeRescheduleOutcome(
      { status: "learning", memoryStability: 2, memoryDifficulty: null, reviewCount: 1 },
      7,
      now,
      DEFAULT_FLASHCARD_SCHEDULE,
      true
    );
    expect(resched.status).toBe("review");
    expect(resched.memoryStability).toBe(7);
    expect(resched.memoryDifficulty).toBe(5);
    expect(new Date(resched.dueTime).getHours()).toBe(4);
  });
});
