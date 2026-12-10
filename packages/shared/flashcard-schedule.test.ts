import { normalizeDeckScheduleOverride, normalizeScheduleConfig } from "./flashcard-schedule";
import { describe, expect, it } from "vitest";
import scheduleFixture from "./flashcard-schedule.fixture.json";
import {
  DEFAULT_FLASHCARD_SCHEDULE,
  MINUTE_MS,
  alignDueToStudyDay,
  applyDeterministicFuzz,
  buildTodayPlan,
  parseStepsInput,
  resolveDeckSchedule,
  resumedCardStatus,
  orderReviewSessionCards,
  scheduleCardReview,
  studyDayBounds,
  type FlashcardScheduleConfig,
} from "./flashcard-schedule";

const BASE_NOW = new Date(2026, 11, 10, 10, 0, 0, 0).getTime();

describe("闪卡学习步与 FSRS 统一调度", () => {
  it("生产调度的记忆更新与双精度 FSRS 跨端参考一致", () => {
    for (const item of scheduleFixture.memoryUpdates) {
      const rating = item.rating;
      if (rating !== "hard" && rating !== "struggle" && rating !== "normal" && rating !== "easy")
        throw new Error("invalid fixture rating");
      const result = scheduleCardReview(
        {
          id: 123,
          status: "review",
          reviewCount: 4,
          memoryStability: item.memoryStability,
          memoryDifficulty: item.memoryDifficulty,
          lastReviewTime: BASE_NOW - item.elapsedDays * 86_400_000,
        },
        rating,
        BASE_NOW,
        { ...DEFAULT_FLASHCARD_SCHEDULE, learningStepsMinutes: [], relearnStepsMinutes: [] }
      );
      expect(result.stability).toBe(item.stability);
      expect(result.difficulty).toBe(item.difficulty);
    }
  });

  it("重学毕业在整数和半天边界遵守跨端排期契约", () => {
    for (const { stability, intervalDays } of scheduleFixture.relearnGraduation) {
      const result = scheduleCardReview(
        {
          id: 123,
          status: "learning",
          reviewCount: 4,
          memoryStability: stability,
          memoryDifficulty: 4,
          lastReviewTime: BASE_NOW - 600_000,
          srs: { learning: { kind: "relearn", stepIndex: 0 }, lapses: 1 },
        },
        "normal",
        BASE_NOW,
        { ...DEFAULT_FLASHCARD_SCHEDULE, enableFuzz: false }
      );
      expect(result.status).toBe("review");
      expect(result.intervalMs).toBe(intervalDays * 86_400_000);
      expect(result.dueTime).toBe(alignDueToStudyDay(BASE_NOW, intervalDays, 4).dueTime);
    }
  });

  it("新卡走完学习步 [1m, 10m] 才毕业进入巩固，Again 始终重置到第 0 步", () => {
    const cfg: FlashcardScheduleConfig = {
      ...DEFAULT_FLASHCARD_SCHEDULE,
      learningStepsMinutes: [1, 10],
      enableFuzz: false,
    };

    const step1 = scheduleCardReview(
      {
        id: 1,
        status: "new",
        reviewCount: 0,
        memoryStability: null,
        memoryDifficulty: null,
        lastReviewTime: null,
      },
      "normal",
      BASE_NOW,
      cfg
    );
    expect(step1.status).toBe("learning");
    expect(step1.isInSessionStep).toBe(true);
    expect(step1.intervalMs).toBe(10 * MINUTE_MS);
    expect(step1.srs.learning).toEqual({ kind: "new", stepIndex: 1 });

    // 在第 1 步答 Again，退回第 0 步（1m）
    const backToStart = scheduleCardReview(
      {
        id: 1,
        status: step1.status,
        reviewCount: 1,
        memoryStability: step1.stability,
        memoryDifficulty: step1.difficulty,
        lastReviewTime: BASE_NOW,
        srs: step1.srs,
      },
      "hard",
      BASE_NOW + 10 * MINUTE_MS,
      cfg
    );
    expect(backToStart.isInSessionStep).toBe(true);
    expect(backToStart.intervalMs).toBe(1 * MINUTE_MS);
    expect(backToStart.srs.learning).toEqual({ kind: "new", stepIndex: 0 });

    // 从末步（stepIndex=1）答 Good，毕业进入 review 并按学习日切点对齐
    const graduated = scheduleCardReview(
      {
        id: 1,
        status: step1.status,
        reviewCount: 1,
        memoryStability: step1.stability,
        memoryDifficulty: step1.difficulty,
        lastReviewTime: BASE_NOW,
        srs: step1.srs,
      },
      "normal",
      BASE_NOW + 10 * MINUTE_MS,
      cfg
    );
    expect(graduated.status).toBe("review");
    expect(graduated.isInSessionStep).toBe(false);
    expect(graduated.srs.learning).toBeNull();
    expect(new Date(graduated.dueTime).getHours()).toBe(cfg.dayCutoffHour);
  });

  it("巩固卡点忘记时累加 lapses 并进入遗忘重学步，重学末步答 Good 毕业回巩固", () => {
    const cfg: FlashcardScheduleConfig = {
      ...DEFAULT_FLASHCARD_SCHEDULE,
      relearnStepsMinutes: [10],
      enableFuzz: false,
    };
    const lapsed = scheduleCardReview(
      {
        id: 2,
        status: "review",
        reviewCount: 4,
        memoryStability: 12,
        memoryDifficulty: 5,
        lastReviewTime: BASE_NOW - 10 * 86_400_000,
        srs: { learning: null, lapses: 1 },
      },
      "hard",
      BASE_NOW,
      cfg
    );
    expect(lapsed.status).toBe("learning");
    expect(lapsed.isInSessionStep).toBe(true);
    expect(lapsed.intervalMs).toBe(10 * MINUTE_MS);
    expect(lapsed.srs).toEqual({ learning: { kind: "relearn", stepIndex: 0 }, lapses: 2 });

    const reGrad = scheduleCardReview(
      {
        id: 2,
        status: lapsed.status,
        reviewCount: 5,
        memoryStability: lapsed.stability,
        memoryDifficulty: lapsed.difficulty,
        lastReviewTime: BASE_NOW,
        srs: lapsed.srs,
      },
      "normal",
      BASE_NOW + 10 * MINUTE_MS,
      cfg
    );
    expect(reGrad.status).toBe("review");
    expect(reGrad.isInSessionStep).toBe(false);
    expect(reGrad.srs).toEqual({ learning: null, lapses: 2 });
  });

  it("提高期望保留率会缩短巩固卡下次间隔，且受 maxIntervalDays 截断", () => {
    const baseCard = {
      id: 3,
      status: "review" as const,
      reviewCount: 5,
      memoryStability: 30,
      memoryDifficulty: 4,
      lastReviewTime: BASE_NOW - 25 * 86_400_000,
    };
    const r85 = scheduleCardReview(baseCard, "normal", BASE_NOW, {
      ...DEFAULT_FLASHCARD_SCHEDULE,
      desiredRetention: 0.85,
      enableFuzz: false,
      maxIntervalDays: 365,
    });
    const r95 = scheduleCardReview(baseCard, "normal", BASE_NOW, {
      ...DEFAULT_FLASHCARD_SCHEDULE,
      desiredRetention: 0.95,
      enableFuzz: false,
      maxIntervalDays: 365,
    });
    const capped = scheduleCardReview(baseCard, "easy", BASE_NOW, {
      ...DEFAULT_FLASHCARD_SCHEDULE,
      desiredRetention: 0.85,
      enableFuzz: false,
      maxIntervalDays: 40,
    });
    expect(r95.intervalMs).toBeLessThan(r85.intervalMs);
    expect(capped.intervalMs).toBeLessThanOrEqual(40 * 86_400_000);
  });

  it("学习日切点在凌晨 04:00 时，凌晨 02:30 仍归属前一个学习日", () => {
    const lateNight = new Date(2026, 11, 10, 2, 30, 0, 0).getTime();
    const bounds = studyDayBounds(lateNight, 4);
    expect(new Date(bounds.startMs).getDate()).toBe(9);
    expect(new Date(bounds.startMs).getHours()).toBe(4);
    expect(new Date(bounds.nextStartMs).getDate()).toBe(10);
    expect(new Date(bounds.nextStartMs).getHours()).toBe(4);

    // 晚 23:00 评 1 天间隔，对齐到次日 04:00 即可复习，不必等满 24 小时
    const night = new Date(2026, 11, 10, 23, 0, 0, 0).getTime();
    const aligned = alignDueToStudyDay(night, 1, 4);
    const dueDate = new Date(aligned.dueTime);
    expect(dueDate.getDate()).toBe(11);
    expect(dueDate.getHours()).toBe(4);
  });

  it("确定性 Fuzz 同一 seed 输出稳定，且不越过最大间隔", () => {
    const a = applyDeterministicFuzz(20, 12345, 365);
    const b = applyDeterministicFuzz(20, 12345, 365);
    expect(a).toBe(b);
    expect(a).toBeGreaterThanOrEqual(19);
    expect(a).toBeLessThanOrEqual(21);
    expect(applyDeterministicFuzz(20, 12345, 18)).toBe(18);
  });

  it("步长字符串解析兼容中英文逗号与小时单位", () => {
    expect(parseStepsInput("1m, 10m，1h")).toEqual([1, 10, 60]);
    expect(parseStepsInput("")).toEqual([]);
  });
});

describe("每日限额与卡组覆写预算规划", () => {
  it("全库临时额度释放继承默认配额之外的新卡且随首学消耗", () => {
    const cards = Array.from({ length: 30 }, (_, i) => ({
      id: i + 1,
      deckId: 1,
      status: "new" as const,
      dueTime: BASE_NOW,
      memoryStability: null,
    }));
    const usage = (n: number) => ({
      dayStartMs: 0,
      nextDayStartMs: 0,
      totalNewStudied: n,
      totalReviewed: 0,
      newByDeck: { 1: n },
      reviewedByDeck: {},
    });
    const plan = (n: number) =>
      buildTodayPlan(cards, [{ id: 1 }], usage(n), DEFAULT_FLASHCARD_SCHEDULE, BASE_NOW, {
        global: 10,
      });
    expect(plan(20).newIds).toHaveLength(10);
    expect(plan(25).newIds).toHaveLength(5);
    expect(plan(30).newIds).toEqual([]);
    expect(
      buildTodayPlan(
        cards,
        [{ id: 1, meta: { schedule: { dailyNewLimit: 0 } } }],
        usage(0),
        DEFAULT_FLASHCARD_SCHEDULE,
        BASE_NOW,
        { global: 10 }
      ).newIds
    ).toEqual([]);
  });

  it("卡组提前窗口在全库生效，但提前卡必须排在已到期卡和本轮新卡之后", () => {
    const cards = [
      {
        id: 1,
        deckId: 1,
        status: "learning" as const,
        dueTime: BASE_NOW + 30 * MINUTE_MS,
        memoryStability: 2,
      },
      {
        id: 2,
        deckId: 1,
        status: "review" as const,
        dueTime: BASE_NOW - MINUTE_MS,
        memoryStability: 3,
      },
      { id: 3, deckId: 1, status: "new" as const, dueTime: BASE_NOW, memoryStability: null },
    ];
    const plan = buildTodayPlan(
      cards,
      [{ id: 1, meta: { schedule: { learnAheadMinutes: 60 } } }],
      null,
      DEFAULT_FLASHCARD_SCHEDULE,
      BASE_NOW
    );
    expect(plan.queueIds).toEqual([2, 3, 1]);
    expect(plan.byDeck.get(1)?.queueIds).toEqual([2, 3, 1]);
    expect(orderReviewSessionCards(cards, BASE_NOW).map(c => c.id)).toEqual([2, 3, 1]);
    expect(orderReviewSessionCards(cards, BASE_NOW + 31 * MINUTE_MS).map(c => c.id)).toEqual([
      1, 2, 3,
    ]);
  });

  it("显式学习步决定恢复状态，稳定性超过一天也仍是学习卡", () => {
    expect(
      resumedCardStatus({
        reviewCount: 2,
        memoryStability: 12,
        data: { srs: { learning: { kind: "new", stepIndex: 1 }, lapses: 0 } },
      })
    ).toBe("learning");
    expect(
      resumedCardStatus({
        reviewCount: 2,
        memoryStability: 0.2,
        data: { srs: { learning: { kind: "relearn", stepIndex: 0 }, lapses: 1 } },
      })
    ).toBe("learning");
  });
  it("暂停前状态优先于纯 FSRS 卡的稳定性推断", () => {
    expect(
      resumedCardStatus({
        reviewCount: 2,
        memoryStability: 12,
        data: { srs: { learning: null, lapses: 0, suspendedStatus: "learning" } },
      })
    ).toBe("learning");
    expect(
      resumedCardStatus({
        reviewCount: 2,
        memoryStability: 0.2,
        data: { srs: { learning: null, lapses: 0, suspendedStatus: "review" } },
      })
    ).toBe("review");
  });
  it("卡组独立覆写生效且全局新卡预算按卡组轮转分配，暂停卡不入队", () => {
    const decks = [
      { id: 1, meta: { schedule: { dailyNewLimit: 2 } } },
      { id: 2, meta: null },
    ];
    const cards = [
      { id: 1, deckId: 1, status: "new" as const, dueTime: BASE_NOW, memoryStability: null },
      { id: 2, deckId: 1, status: "new" as const, dueTime: BASE_NOW, memoryStability: null },
      { id: 3, deckId: 1, status: "new" as const, dueTime: BASE_NOW, memoryStability: null },
      { id: 4, deckId: 2, status: "new" as const, dueTime: BASE_NOW, memoryStability: null },
      { id: 5, deckId: 2, status: "new" as const, dueTime: BASE_NOW, memoryStability: null },
      {
        id: 6,
        deckId: 1,
        status: "learning" as const,
        dueTime: BASE_NOW + 15 * MINUTE_MS,
        memoryStability: 0.5,
      },
      {
        id: 7,
        deckId: 1,
        status: "suspended" as const,
        dueTime: BASE_NOW - 1000,
        memoryStability: 5,
      },
    ];
    const globalCfg: FlashcardScheduleConfig = {
      ...DEFAULT_FLASHCARD_SCHEDULE,
      dailyNewLimit: 3,
      learnAheadMinutes: 20,
    };
    expect(resolveDeckSchedule(globalCfg, decks[0].meta).dailyNewLimit).toBe(2);

    const plan = buildTodayPlan(cards, decks, null, globalCfg, BASE_NOW);
    // 卡组 1 覆写限额为 2，剩 1 张进池
    expect(plan.byDeck.get(1)?.newIds).toEqual([1, 2]);
    expect(plan.byDeck.get(1)?.remainingNewPool).toBe(1);
    // 15 分钟后到期的学习卡落入 learnAhead=20m，提前入队
    expect(plan.learningIds).toEqual([6]);
    // 全局新卡上限 3，两卡组轮转取出 [1, 4, 2]，剩余新卡池 5 - 3 = 2
    expect(plan.newIds).toEqual([1, 4, 2]);
    expect(plan.remainingNewPool).toBe(2);
    expect(plan.queueIds).not.toContain(7);
  });
});

it("normalizes schedule fields (burySiblings & TTS) with backward-compatible defaults", () => {
  const legacy = normalizeScheduleConfig({ dailyNewLimit: 15 });
  expect(legacy.burySiblings).toBe(true);
  expect(legacy.ttsAutoPlayFront).toBe(false);
  expect(legacy.ttsRate).toBe(1);

  const override = normalizeDeckScheduleOverride({ burySiblings: false, ttsRate: 2.5 });
  expect(override).toEqual({ burySiblings: false, ttsRate: 1.6 });
  expect(DEFAULT_FLASHCARD_SCHEDULE.burySiblings).toBe(true);
});
