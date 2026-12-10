import { DEFAULT_FLASHCARD_SCHEDULE, MINUTE_MS } from "@tau/shared/flashcard-schedule";
import { createI18nRuntime, createLocaleStore } from "@tau/i18n";
import { flashcardsMessages } from "../i18n";
import { dueText, formatSpan } from "../format";
import type { Flashcard } from "@/types";
import { afterAll, describe, expect, it } from "vitest";
import {
  DAY_MS,
  HOUR_MS,
  deckStats,
  judgeAnswer,
  nextInterval,
  previewSchedule,
  resumedStatus,
  reviewQueue,
  scoreToRating,
  sectionOf,
  suggestRating,
} from "../model";

const runtime = createI18nRuntime({ localeSource: createLocaleStore("zh-CN") });
const context = { locale: "zh-CN", t: runtime.get(flashcardsMessages).t };
afterAll(() => runtime.dispose());

const NOW = new Date(2026, 8, 24, 14, 20).getTime();

let seq = 0;
function card(patch: Partial<Flashcard> = {}): Flashcard {
  seq += 1;
  return {
    id: seq,
    deckId: 1,
    type: "qa",
    prompt: [{ type: "paragraph", children: [{ type: "formatted", text: "q" }] }] as never,
    detail: [],
    data: {},
    tags: [],
    difficulty: "standard",
    dueTime: NOW,
    lastReviewTime: null,
    reviewCount: 0,
    memoryStability: null,
    memoryDifficulty: null,
    status: "new",
    references: [],
    createTime: NOW,
    updateTime: NOW,
    ...patch,
  };
}

describe("排期预估（与主进程 calculateSchedule 同式，学习步 + FSRS-6）", () => {
  const PURE_FSRS = {
    ...DEFAULT_FLASHCARD_SCHEDULE,
    learningStepsMinutes: [],
    relearnStepsMinutes: [],
    enableFuzz: false,
  };

  it("新卡默认走学习步 [1m, 10m]，Easy 直接毕业进入巩固", () => {
    const c = card();
    expect(previewSchedule(c, "hard", DEFAULT_FLASHCARD_SCHEDULE, NOW)).toMatchObject({
      intervalMs: 1 * MINUTE_MS,
      isInSessionStep: true,
      status: "learning",
    });
    expect(previewSchedule(c, "normal", DEFAULT_FLASHCARD_SCHEDULE, NOW)).toMatchObject({
      intervalMs: 10 * MINUTE_MS,
      isInSessionStep: true,
      status: "learning",
    });
    expect(previewSchedule(c, "easy", DEFAULT_FLASHCARD_SCHEDULE, NOW)).toMatchObject({
      isInSessionStep: false,
      status: "review",
    });
  });

  it("关闭学习步与 Fuzz 时，巩固卡按 FSRS-6 记忆状态推进（对齐整天切点）", () => {
    const c = card({
      status: "review",
      reviewCount: 3,
      memoryStability: 5,
      memoryDifficulty: 5,
      lastReviewTime: NOW - 3 * DAY_MS,
    });
    expect(nextInterval(c, "normal", NOW, PURE_FSRS)).toBe(13 * DAY_MS);
    expect(nextInterval(c, "easy", NOW, PURE_FSRS)).toBe(21 * DAY_MS);
    expect(nextInterval(c, "hard", NOW, PURE_FSRS)).toBeLessThan(DAY_MS);
  });

  it("当天再评（elapsed=0）走 FSRS 短期分支：好评分不降低稳定性", () => {
    const c = card({
      status: "review",
      reviewCount: 3,
      memoryStability: 5,
      memoryDifficulty: 5,
      lastReviewTime: NOW - HOUR_MS,
    });
    expect(previewSchedule(c, "normal", PURE_FSRS, NOW).stability).toBeGreaterThanOrEqual(5);
  });

  it("间隔文案", () => {
    expect(formatSpan(6 * 60_000, context)).toBe("6 分钟");
    expect(formatSpan(15 * HOUR_MS, context)).toBe("15 小时");
    expect(formatSpan(5 * DAY_MS, context)).toBe("5 天");
    expect(formatSpan(78 * DAY_MS, context)).toBe("3 个月");
  });
});

describe("队列与分段", () => {
  it("暂停的卡不入队，按到期时间与稳定性排序（低稳定优先），可限定卡组", () => {
    const a = card({ dueTime: NOW - 2 * HOUR_MS, memoryStability: 3, status: "review" });
    const b = card({ dueTime: NOW - 2 * HOUR_MS, memoryStability: 1, status: "learning" });
    const c = card({ dueTime: NOW - DAY_MS, status: "suspended" });
    const d = card({ dueTime: NOW + HOUR_MS, status: "review" });
    const e = card({ dueTime: NOW - 10 * 60_000, deckId: 2 });
    expect(reviewQueue([a, b, c, d, e], NOW).map(x => x.id)).toEqual([b.id, a.id, e.id]);
    expect(reviewQueue([a, b, c, d, e], NOW, 2).map(x => x.id)).toEqual([e.id]);
  });

  it("到期文案与分段", () => {
    expect(dueText(card({ dueTime: NOW - 2 * DAY_MS, status: "review" }), NOW, context)).toEqual({
      text: "逾期 2 天",
      tone: "late",
    });
    expect(dueText(card({ dueTime: NOW - HOUR_MS, status: "review" }), NOW, context).text).toBe(
      "现在"
    );
    expect(dueText(card({ dueTime: NOW + 2 * HOUR_MS, status: "review" }), NOW, context).text).toBe(
      "今天 16:20"
    );
    expect(sectionOf(card({ dueTime: NOW + 2 * HOUR_MS, status: "review" }), NOW)).toBe("today");
    expect(sectionOf(card({ dueTime: NOW + 3 * DAY_MS, status: "review" }), NOW)).toBe("week");
    expect(sectionOf(card({ dueTime: NOW + 9 * DAY_MS, status: "review" }), NOW)).toBe("later");
    expect(sectionOf(card({ status: "suspended" }), NOW)).toBe("suspended");
  });

  it("卡组统计：到期含新卡，预报不含新卡与暂停", () => {
    const stats = deckStats(
      [
        card({ status: "new" }),
        card({ status: "review", dueTime: NOW - HOUR_MS }),
        card({ status: "learning", dueTime: NOW + HOUR_MS }),
        card({ status: "review", dueTime: NOW + DAY_MS }),
        card({ status: "suspended", dueTime: NOW - HOUR_MS }),
      ],
      NOW
    );
    expect(stats).toMatchObject({
      total: 5,
      due: 2,
      fresh: 1,
      learning: 1,
      review: 2,
      suspended: 1,
      laterToday: 1,
    });
    expect(stats.forecast).toEqual([2, 1, 0, 0, 0, 0, 0]);
  });

  it("暂停恢复按稳定性还原状态", () => {
    expect(resumedStatus(card({ reviewCount: 0 }))).toBe("new");
    expect(resumedStatus(card({ reviewCount: 2, memoryStability: 0.5 }))).toBe("learning");
    expect(resumedStatus(card({ reviewCount: 5, memoryStability: 5 }))).toBe("review");
  });
});

describe("作答判定与推荐评分", () => {
  const options = [
    { id: "a", label: "A", isCorrect: true },
    { id: "b", label: "B", isCorrect: true },
    { id: "c", label: "C", isCorrect: false },
  ];

  it("多选需完全一致", () => {
    const c = card({ type: "multiple-choice", data: { options } });
    expect(judgeAnswer(c, { multi: ["b", "a"] })).toBe(true);
    expect(judgeAnswer(c, { multi: ["a"] })).toBe(false);
  });

  it("填空忽略大小写与首尾空白，接受备选答案", () => {
    const prompt = [
      {
        type: "paragraph",
        children: [
          { type: "formatted", text: "由 " },
          {
            type: "flashcard-blank",
            blankId: "x",
            answer: "MMU",
            alternativeAnswers: ["内存管理单元"],
            children: [],
          },
          { type: "formatted", text: " 完成" },
        ],
      },
    ] as never;
    const c = card({ type: "cloze", prompt });
    expect(judgeAnswer(c, { cloze: { x: " mmu " } })).toBe(true);
    expect(judgeAnswer(c, { cloze: { x: "内存管理单元" } })).toBe(true);
    expect(judgeAnswer(c, { cloze: { x: "TLB" } })).toBe(false);
  });

  it("客观题按对错推荐，问答题按 AI 分数推荐，未评判不推荐", () => {
    const single = card({ type: "single-choice", data: { options } });
    expect(suggestRating(single, true, null)).toBe("normal");
    expect(suggestRating(single, false, null)).toBe("hard");
    const qa = card({ type: "qa" });
    expect(suggestRating(qa, null, null)).toBeNull();
    expect(suggestRating(qa, null, 5)).toBe("struggle");
    expect([9, 6, 4, 3].map(scoreToRating)).toEqual(["easy", "normal", "struggle", "hard"]);
  });
});
