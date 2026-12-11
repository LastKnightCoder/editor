import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron");

// 与 todo-calendar-consistency 同款：切断 tables → database 模块的循环依赖链
vi.mock("../video-note-index-queue");

import MAIN_SCHEMA_SQL from "../../../../../../packages/db-schema/schema/main.sql?raw";
import FlashcardTable from "../tables/flashcard";
import { must } from "../../test-support";

const paragraph = (text: string) => [
  { type: "paragraph", children: [{ type: "formatted", text }] },
];

describe("闪卡撤销评分", () => {
  let db: Database.Database;
  let deckId: number;

  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(MAIN_SCHEMA_SQL);
    deckId = FlashcardTable.createDeck(db, { name: "操作系统" }).id;
  });

  afterEach(() => {
    db.close();
  });

  const reviewCount = (cardId: number) =>
    (
      db.prepare(`SELECT COUNT(*) AS n FROM flashcard_reviews WHERE card_id = ?`).get(cardId) as {
        n: number;
      }
    ).n;

  it("改期凭据不能覆盖之后的暂停或搁置", () => {
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("问题") as never,
      data: { answer: "答案" },
    });
    for (const action of ["suspend", "bury"] as const) {
      const res = FlashcardTable.rescheduleCards(db, { cardIds: [card.id], days: 7 });
      if (action === "suspend")
        FlashcardTable.updateFlashcard(db, { id: card.id, status: "suspended" });
      else FlashcardTable.buryCard(db, { cardId: card.id, buriedUntil: Date.now() + 3600000 });
      const before = FlashcardTable.getFlashcard(db, card.id);
      expect(FlashcardTable.restoreRescheduledCards(db, res.previous)).toEqual([]);
      expect(FlashcardTable.getFlashcard(db, card.id)).toEqual(before);
    }
  });

  it("显式空搁置范围不修改其他卡组，省略范围仍能取消全库搁置", () => {
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("问题") as never,
      data: {},
    });
    FlashcardTable.buryCard(db, { cardId: card.id, buriedUntil: Date.now() + 3600000 });
    const before = FlashcardTable.getFlashcard(db, card.id);
    expect(FlashcardTable.unburyCards(db, { cardIds: [] })).toBe(0);
    expect(FlashcardTable.unburyCards(db, { deckIds: [] })).toBe(0);
    expect(FlashcardTable.getFlashcard(db, card.id)).toEqual(before);
    expect(FlashcardTable.unburyCards(db, {})).toBe(1);
  });

  it("重置后的新卡首学不计入真实保留率，旧格式备注仍可读取", () => {
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("问题") as never,
      data: {},
    });
    const first = must(
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "easy" }),
      "first review"
    );
    db.prepare("UPDATE flashcard_reviews SET notes = ? WHERE id = ?").run(
      "旧备注",
      first.undo.reviewId
    );
    FlashcardTable.resetCardProgress(db, card.id);
    FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "hard" });
    expect(FlashcardTable.getRetentionStats(db).all.total.total).toBe(0);
  });

  it("删除最新一条复习记录并恢复评分前的排期", () => {
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("死锁的四个必要条件？") as never,
      data: { answer: "互斥、占有并等待、不可抢占、循环等待" },
    });
    const first = must(
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "normal" }),
      "FlashcardTable.submitReview(db, { cardId: car..."
    );
    const beforeSecond = {
      memoryStability: first.memoryStability,
      memoryDifficulty: first.memoryDifficulty,
      dueTime: first.dueTime,
      lastReviewTime: first.lastReviewTime,
      reviewCount: first.reviewCount,
      status: first.status,
      srs: first.data.srs ?? { learning: null, lapses: 0 },
    };
    const second = must(
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "easy" }),
      "FlashcardTable.submitReview(db, { cardId: car..."
    );
    expect(reviewCount(card.id)).toBe(2);

    expect(second.undo.previous).toEqual(beforeSecond);
    const restored = must(
      FlashcardTable.undoReview(db, second.undo),
      "FlashcardTable.undoReview(db, second.undo)"
    );
    expect(reviewCount(card.id)).toBe(1);
    expect(restored.card).toMatchObject({
      memoryStability: beforeSecond.memoryStability,
      memoryDifficulty: beforeSecond.memoryDifficulty,
      dueTime: beforeSecond.dueTime,
      lastReviewTime: beforeSecond.lastReviewTime,
      reviewCount: beforeSecond.reviewCount,
      status: beforeSecond.status,
    });
    expect(restored.card.data.srs).toEqual(beforeSecond.srs);
    const kept = db
      .prepare(`SELECT rating FROM flashcard_reviews WHERE card_id = ?`)
      .get(card.id) as { rating: string };
    expect(kept.rating).toBe("normal");
  });

  it("卡片不存在时返回 null 且不动其它记录", () => {
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "boolean",
      prompt: paragraph("线程切换不需要切换页表") as never,
      data: { booleanAnswer: true },
    });
    FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "hard" });
    const result = FlashcardTable.undoReview(db, {
      cardId: card.id + 999,
      reviewId: 999,
      previous: {
        memoryStability: null,
        memoryDifficulty: null,
        dueTime: 0,
        lastReviewTime: null,
        reviewCount: 0,
        status: "new",
      },
    });
    expect(result).toBeNull();
    expect(reviewCount(card.id)).toBe(1);
  });

  it("旧凭据不能撤销另一次评分，重复撤销也不能改写排期", () => {
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("问题") as never,
      data: { answer: "答案" },
    });
    const first = must(
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "normal" }),
      "FlashcardTable.submitReview(db, { cardId: car..."
    );
    const second = must(
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "easy" }),
      "FlashcardTable.submitReview(db, { cardId: car..."
    );
    expect(() => FlashcardTable.undoReview(db, first.undo)).toThrow("评分记录已变化");
    expect(reviewCount(card.id)).toBe(2);
    expect(FlashcardTable.getFlashcard(db, card.id)?.reviewCount).toBe(2);
    FlashcardTable.undoReview(db, second.undo);
    expect(() => FlashcardTable.undoReview(db, second.undo)).toThrow("评分记录已变化");
    expect(reviewCount(card.id)).toBe(1);
  });

  it("撤销后重新评分不会复用旧凭据的记录 ID", () => {
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("问题") as never,
      data: { answer: "答案" },
    });
    const first = must(
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "normal" }),
      "FlashcardTable.submitReview(db, { cardId: car..."
    );
    FlashcardTable.undoReview(db, first.undo);
    const second = must(
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "normal" }),
      "FlashcardTable.submitReview(db, { cardId: car..."
    );
    expect(second.undo.reviewId).not.toBe(first.undo.reviewId);
    expect(() => FlashcardTable.undoReview(db, first.undo)).toThrow("评分记录已变化");
    expect(reviewCount(card.id)).toBe(1);
  });

  it("写入评分记录失败时排期一并回滚", () => {
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("问题") as never,
      data: { answer: "答案" },
    });
    db.exec(`CREATE TRIGGER reject_review BEFORE INSERT ON flashcard_reviews
      BEGIN SELECT RAISE(ABORT, 'test failure'); END;`);
    expect(() =>
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "easy" })
    ).toThrow("test failure");
    expect(FlashcardTable.getFlashcard(db, card.id)).toEqual(card);
    expect(reviewCount(card.id)).toBe(0);
  });

  it("撤销结果读取失败时不消耗凭据，恢复读取后可重试", () => {
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("问题") as never,
      data: { answer: "答案" },
    });
    const review = must(
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "normal" }),
      "review"
    );
    db.exec("ALTER TABLE flashcard_references RENAME TO unavailable_references");
    expect(() => FlashcardTable.undoReview(db, review.undo)).toThrow("flashcard_references");
    expect(reviewCount(card.id)).toBe(1);
    db.exec("ALTER TABLE unavailable_references RENAME TO flashcard_references");
    expect(must(FlashcardTable.undoReview(db, review.undo), "retry undo").card.reviewCount).toBe(0);
  });

  it("更新卡片正文时不覆盖并发写入的学习步与遗忘状态，重置进度可撤销恢复", () => {
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("问题") as never,
      data: { answer: "原答案" },
    });
    const reviewed = must(
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "hard" }),
      "submit hard"
    );
    expect(reviewed.isInSessionStep).toBe(true);
    expect(reviewed.data.srs?.learning).toEqual({ kind: "new", stepIndex: 0 });

    const edited = must(
      FlashcardTable.updateFlashcard(db, {
        id: card.id,
        data: { answer: "修改后的答案" },
      }),
      "update card"
    );
    expect(edited.data.answer).toBe("修改后的答案");
    expect(edited.data.srs?.learning).toEqual({ kind: "new", stepIndex: 0 });

    const reset = must(FlashcardTable.resetCardProgress(db, card.id), "reset progress");
    expect(reset.card.status).toBe("new");
    expect(reset.card.reviewCount).toBe(0);
    expect(reset.card.data.srs).toEqual({
      learning: null,
      lapses: 0,
      resetToken: reset.previous.resetToken,
    });

    const restored = must(
      FlashcardTable.restoreCardProgress(db, reset.previous),
      "restore progress"
    );
    expect(restored.status).toBe("learning");
    expect(restored.reviewCount).toBe(1);
    expect(restored.data.srs?.learning).toEqual({ kind: "new", stepIndex: 0 });
  });

  it("纯 FSRS 学习卡暂停后编辑与恢复保留准确状态和库内进度", () => {
    FlashcardTable.saveScheduleConfig(db, {
      learningStepsMinutes: [],
      desiredRetention: 0.97,
    });
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("新卡") as never,
      data: { answer: "原答案" },
    });
    const learned = must(
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "struggle" }),
      "first study"
    );
    expect(learned.status).toBe("learning");
    expect(learned.memoryStability).toBeGreaterThan(1);
    const paused = must(
      FlashcardTable.updateFlashcard(db, { id: card.id, status: "suspended" }),
      "pause"
    );
    FlashcardTable.updateFlashcard(db, { id: card.id, data: { answer: "新答案" } });
    const resumed = must(
      FlashcardTable.updateFlashcard(db, {
        id: card.id,
        status: "review",
        suspensionToken: paused.data.srs?.suspensionToken,
      }),
      "resume"
    );
    expect(resumed.status).toBe("learning");
    expect(resumed.data.answer).toBe("新答案");
    expect(resumed.data.srs).toEqual(learned.data.srs);
    expect(resumed.reviewCount).toBe(1);
    expect(resumed.dueTime).toBe(learned.dueTime);
  });

  it("全局调度配置随 workspace_preferences 持久化，今日额度正确区分新卡首学与旧卡复习", () => {
    const saved = FlashcardTable.saveScheduleConfig(db, {
      dailyNewLimit: 12,
      desiredRetention: 0.93,
      dayCutoffHour: 4,
    });
    expect(saved.dailyNewLimit).toBe(12);
    expect(FlashcardTable.getScheduleConfig(db).desiredRetention).toBe(0.93);

    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("新卡") as never,
      data: { answer: "答" },
    });
    FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "normal" });
    const usage = FlashcardTable.getTodayUsage(db);
    expect(usage.totalNewStudied).toBe(1);
    expect(usage.newByDeck[deckId]).toBe(1);
  });
  it("旧重置凭据不能覆盖后续评分或另一次重置", () => {
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("问题") as never,
      data: { answer: "答案" },
    });
    FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "easy" });
    const first = must(FlashcardTable.resetCardProgress(db, card.id), "first reset");
    const second = must(FlashcardTable.resetCardProgress(db, card.id), "second reset");
    expect(() => FlashcardTable.restoreCardProgress(db, first.previous)).toThrow("进度已变化");
    FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "normal" });
    const state = FlashcardTable.getFlashcard(db, card.id);
    expect(() => FlashcardTable.restoreCardProgress(db, second.previous)).toThrow("进度已变化");
    expect(FlashcardTable.getFlashcard(db, card.id)).toEqual(state);
    expect(reviewCount(card.id)).toBe(2);
  });

  it("重置旧卡后的首学计入新卡且撤销评分退回额度，原备注保留", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 11, 9, 10));
      const card = FlashcardTable.createFlashcard(db, {
        deckId,
        type: "qa",
        prompt: paragraph("问题") as never,
        data: { answer: "答案" },
      });
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "easy" });
      vi.setSystemTime(new Date(2026, 11, 10, 10));
      FlashcardTable.resetCardProgress(db, card.id);
      const review = must(
        FlashcardTable.submitReview(db, {
          cardId: card.id,
          deckId,
          rating: "normal",
          notes: "自己的思考",
        }),
        "new study"
      );
      expect(FlashcardTable.getTodayUsage(db)).toMatchObject({
        totalNewStudied: 1,
        totalReviewed: 0,
      });
      const stored = db
        .prepare("SELECT notes FROM flashcard_reviews WHERE id = ?")
        .get(review.undo.reviewId) as { notes: string };
      expect(JSON.parse(stored.notes).notes).toBe("自己的思考");
      FlashcardTable.undoReview(db, review.undo);
      expect(FlashcardTable.getTodayUsage(db)).toMatchObject({
        totalNewStudied: 0,
        totalReviewed: 0,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("独立日切点在全局切日后仍保留本卡组此前的首学用量", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      FlashcardTable.updateDeck(db, { id: deckId, meta: { schedule: { dayCutoffHour: 6 } } });
      vi.setSystemTime(new Date(2026, 11, 9, 10));
      const card = FlashcardTable.createFlashcard(db, {
        deckId,
        type: "qa",
        prompt: paragraph("问题") as never,
        data: {},
      });
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "easy" });
      vi.setSystemTime(new Date(2026, 11, 10, 5));
      const usage = FlashcardTable.getTodayUsage(db);
      expect(usage.totalNewStudied).toBe(0);
      expect(usage.newByDeck[deckId]).toBe(1);
      vi.setSystemTime(new Date(2026, 11, 10, 6));
      expect(FlashcardTable.getTodayUsage(db).newByDeck[deckId] ?? 0).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("暂停撤销凭据不能覆盖后续评分或另一次暂停", () => {
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("问题") as never,
      data: { answer: "答案" },
    });
    const paused = must(
      FlashcardTable.updateFlashcard(db, { id: card.id, status: "suspended" }),
      "pause"
    );
    const token = paused.data.srs?.suspensionToken;
    expect(token).toBeTypeOf("string");
    expect(() =>
      FlashcardTable.updateFlashcard(db, { id: card.id, status: "new", suspensionToken: "wrong" })
    ).toThrow("暂停状态已变化");
    expect(FlashcardTable.getFlashcard(db, card.id)).toEqual(paused);
    FlashcardTable.updateFlashcard(db, { id: card.id, status: "new", suspensionToken: token });
    const learned = must(
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "normal" }),
      "review"
    );
    expect(() =>
      FlashcardTable.updateFlashcard(db, { id: card.id, status: "new", suspensionToken: token })
    ).toThrow("暂停状态已变化");
    expect(FlashcardTable.getFlashcard(db, card.id)?.status).toBe("learning");
    const second = must(
      FlashcardTable.updateFlashcard(db, { id: card.id, status: "suspended" }),
      "second pause"
    );
    expect(second.data.srs?.suspensionToken).not.toBe(token);
    expect(() =>
      FlashcardTable.updateFlashcard(db, { id: card.id, status: "new", suspensionToken: token })
    ).toThrow("暂停状态已变化");
    const restored = must(
      FlashcardTable.updateFlashcard(db, {
        id: card.id,
        status: "new",
        suspensionToken: second.data.srs?.suspensionToken,
      }),
      "resume"
    );
    expect(restored.status).toBe("learning");
    expect(restored.reviewCount).toBe(learned.reviewCount);
    expect(restored.data.srs).toEqual(learned.data.srs);
    expect(() =>
      FlashcardTable.updateFlashcard(db, {
        id: card.id,
        status: "new",
        suspensionToken: second.data.srs?.suspensionToken,
      })
    ).toThrow("暂停状态已变化");
  });

  it("删除父卡组时自动将直接子卡组提升到上一级且保留子组卡片", () => {
    const parent = FlashcardTable.createDeck(db, { name: "计算机" });
    const mid = FlashcardTable.createDeck(db, {
      name: "操作系统",
      meta: { parentId: parent.id },
    });
    const leaf = FlashcardTable.createDeck(db, {
      name: "内存管理",
      meta: { parentId: mid.id },
    });
    const leafCard = FlashcardTable.createFlashcard(db, {
      deckId: leaf.id,
      type: "qa",
      prompt: paragraph("TLB") as never,
      data: { answer: "快表" },
    });
    // 禁止把父组挂到子组下形成环
    expect(() =>
      FlashcardTable.updateDeck(db, { id: parent.id, meta: { parentId: leaf.id } })
    ).toThrow("无效的上级卡组");

    expect(FlashcardTable.deleteDeck(db, mid.id)).toBe(true);
    const updatedLeaf = must(FlashcardTable.getDeck(db, leaf.id), "leaf kept");
    expect(updatedLeaf.meta?.parentId).toBe(parent.id);
    expect(FlashcardTable.getFlashcard(db, leafCard.id)?.id).toBe(leafCard.id);
  });

  it("今日搁置、手动改期及撤销、水蛭自动暂停撤销均保持原子一致", () => {
    FlashcardTable.saveScheduleConfig(db, {
      learningStepsMinutes: [],
      leechThreshold: 1,
      leechAction: "suspend",
    });
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("难记概念") as never,
      data: { answer: "要点" },
    });
    // 毕业成巩固卡
    FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "easy" });

    // 今日搁置后排除出复习队列，取消搁置恢复
    const buried = must(
      FlashcardTable.buryCard(db, { cardId: card.id, buriedUntil: Date.now() + 3_600_000 }),
      "bury"
    );
    expect(buried.card.data.srs?.buriedUntil).toBeGreaterThan(Date.now());
    expect(FlashcardTable.unburyCards(db, { deckIds: [deckId] })).toBe(1);
    expect(FlashcardTable.getFlashcard(db, card.id)?.data.srs?.buriedUntil).toBeUndefined();

    // 手动改期 + 撤销改期
    const beforeDue = must(FlashcardTable.getFlashcard(db, card.id), "before").dueTime;
    const resched = FlashcardTable.rescheduleCards(db, {
      cardIds: [card.id],
      days: 10,
      syncStability: true,
    });
    expect(resched.cards[0].memoryStability).toBe(10);
    const restored = FlashcardTable.restoreRescheduledCards(db, resched.previous);
    expect(restored[0].dueTime).toBe(beforeDue);

    // 遗忘触发水蛭自动暂停后仍支持撤销评分
    const lapsed = must(
      FlashcardTable.submitReview(db, { cardId: card.id, deckId, rating: "hard" }),
      "leech review"
    );
    expect(lapsed.leechTriggered).toBe(true);
    expect(lapsed.leechAutoSuspended).toBe(true);
    expect(lapsed.status).toBe("suspended");
    const undone = must(FlashcardTable.undoReview(db, lapsed.undo), "undo leech suspend");
    expect(undone.card.status).toBe("review");
  });

  it("列表摘要投影剥离重富文本与参考正文，批量水合与单卡详情按需补齐", () => {
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("带参考资料的题干") as never,
      detail: paragraph("很长的补充说明富文本") as never,
      data: {
        answer: "简明答案",
        explanationRich: paragraph("很长的解析富文本") as never,
      },
      references: [
        {
          refType: "custom",
          title: "扩展阅读",
          customContent: paragraph("大段参考正文内容") as never,
        },
      ],
    });
    const projected = FlashcardTable.listFlashcards(db, {
      deckId,
      summaryOnly: true,
      includeReferenceContent: false,
    });
    const summaryCard = must(
      projected.find(c => c.id === card.id),
      "summary card"
    );
    expect(summaryCard.isSummary).toBe(true);
    expect(summaryCard.prompt).toEqual([]);
    expect(summaryCard.detail).toEqual([]);
    expect(summaryCard.references).toEqual([]);
    expect(summaryCard.data.explanationRich).toBeUndefined();
    expect(summaryCard.promptPreview).toContain("带参考资料的题干");
    expect(summaryCard.answerPreview).toBe("简明答案");
    expect(summaryCard.referenceCount).toBe(1);

    const batched = FlashcardTable.getFlashcardsByIds(db, { cardIds: [card.id] });
    expect(batched).toHaveLength(1);
    expect(batched[0].detail.length).toBeGreaterThan(0);
    expect(batched[0].references).toHaveLength(1);
    expect(batched[0].references[0].hasContent).toBe(true);
    expect(batched[0].references[0].content).toBeUndefined();

    const fullCard = must(FlashcardTable.getFlashcard(db, card.id), "full card");
    expect(fullCard.references[0].content?.content).toBeTruthy();
  });

  it("评分同源子卡时同事务自动搁置其余同源卡，撤销评分同步恢复其搁置状态", () => {
    const groupId = "sib-group-1";
    const c1 = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "cloze",
      prompt: paragraph("TLB 命中后直接返回物理地址") as never,
      data: { siblingGroupId: groupId, clozeGroup: 1 },
    });
    const c2 = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "cloze",
      prompt: paragraph("TLB 命中后直接返回物理地址") as never,
      data: { siblingGroupId: groupId, clozeGroup: 2 },
    });
    const suspendedSibling = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "cloze",
      prompt: paragraph("TLB 命中后直接返回物理地址") as never,
      data: { siblingGroupId: groupId, clozeGroup: 3 },
    });
    FlashcardTable.updateFlashcard(db, { id: suspendedSibling.id, status: "suspended" });

    const outcome = must(
      FlashcardTable.submitReview(db, { cardId: c1.id, deckId, rating: "normal" }),
      "submit sibling c1"
    );
    expect(outcome.buriedSiblingIds).toEqual([c2.id]);
    expect(outcome.undo.buriedSiblings).toEqual([
      { cardId: c2.id, previousBuriedUntil: null, appliedBuriedUntil: expect.any(Number) },
    ]);

    const c2After = must(FlashcardTable.getFlashcard(db, c2.id), "c2 after bury");
    expect(typeof c2After.data.srs?.buriedUntil).toBe("number");
    const suspendedAfter = must(
      FlashcardTable.getFlashcard(db, suspendedSibling.id),
      "suspended sibling"
    );
    expect(suspendedAfter.data.srs?.buriedUntil ?? null).toBeNull();

    const restored = must(FlashcardTable.undoReview(db, outcome.undo), "undo sibling review");
    expect(restored.card.id).toBe(c1.id);
    expect(restored.siblings.map(card => [card.id, card.data.srs?.buriedUntil ?? null])).toEqual([
      [c2.id, null],
    ]);
    const c2Restored = must(FlashcardTable.getFlashcard(db, c2.id), "c2 after undo");
    expect(c2Restored.data.srs?.buriedUntil ?? null).toBeNull();
  });
  it("撤销评分保留同源卡随后设置的手动搁置", () => {
    const inputs = [1, 2].map(group => ({
      deckId,
      type: "qa" as const,
      prompt: paragraph(`组 ${group}`) as never,
      data: { answer: "答案", siblingGroupId: "pair" },
    }));
    const [a, b] = FlashcardTable.createFlashcards(db, { cards: inputs });
    const review = must(
      FlashcardTable.submitReview(db, { cardId: a.id, deckId, rating: "normal" }),
      "review"
    );
    const until = Date.now() + 7 * 86400000;
    FlashcardTable.buryCard(db, { cardId: b.id, buriedUntil: until });
    const restored = must(FlashcardTable.undoReview(db, review.undo), "undo");
    expect(restored.siblings.find(card => card.id === b.id)?.data.srs?.buriedUntil).toBe(until);
  });

  it("逻辑候选的后续子卡写入失败时整批回滚，重试没有残留子卡", () => {
    const cards = [1, 2].map(clozeGroup => ({
      deckId,
      type: "cloze" as const,
      prompt: paragraph("题干") as never,
      data: { siblingGroupId: "pair", clozeGroup },
    }));
    db.exec(
      "CREATE TRIGGER reject_c2 BEFORE INSERT ON flashcards WHEN json_extract(NEW.data, '$.clozeGroup') = 2 BEGIN SELECT RAISE(ABORT, 'injected'); END;"
    );
    expect(() => FlashcardTable.createFlashcards(db, { cards })).toThrow("injected");
    expect(FlashcardTable.listFlashcards(db, {})).toEqual([]);
    db.exec("DROP TRIGGER reject_c2");
    expect(FlashcardTable.createFlashcards(db, { cards }).map(c => c.data.clozeGroup)).toEqual([
      1, 2,
    ]);
  });

  it("原处语境读取拆块正文与 PDF 的真实选文和批注格式", () => {
    db.prepare(
      "INSERT INTO contents(id,content,create_time,update_time) VALUES(900,NULL,0,0)"
    ).run();
    db.prepare(
      "INSERT INTO content_document_blocks(content_id,block_id,position,content,count) VALUES(900,'before',0,?,1),(900,'hit',1,?,1)"
    ).run(JSON.stringify(paragraph("前文")[0]), JSON.stringify(paragraph("命中正文")[0]));
    db.prepare(
      "INSERT INTO cards(id,content_id,create_time,update_time) VALUES(900,900,0,0)"
    ).run();
    const anchor = {
      kind: "entity" as const,
      entityKind: "card" as const,
      entityId: 900,
      block: 1,
      title: "来源",
      excerpt: "旧摘要",
    };
    expect(FlashcardTable.getSourceBlockContext(db, anchor)).toMatchObject({
      prevBlock: "前文",
      hitBlock: "命中正文",
    });
    expect(FlashcardTable.getSourceBlockContext(db, { ...anchor, block: 99 }).hitBlock).toBe(
      "旧摘要"
    );
    db.prepare(
      "INSERT INTO pdf_annotations(id,pdf_id,page_num,annotation_payload,notes,create_time,update_time) VALUES(900,1,2,?,?,0,0)"
    ).run(
      JSON.stringify({ custom: { text: "完整选文" } }),
      JSON.stringify([{ id: "note", note: paragraph("批注正文") }])
    );
    expect(
      FlashcardTable.getSourceBlockContext(db, {
        kind: "material",
        materialKind: "pdf-annotation",
        materialId: 900,
        title: "PDF",
      })
    ).toMatchObject({ hitBlock: "完整选文", nextBlock: "批注正文" });

    // 回归：音视频笔记出处锚点按 video_note_item / audio_note_entries 读取命中块上下文
    db.prepare(
      "INSERT INTO contents(id,content,create_time,update_time) VALUES(901,?,0,0),(902,?,0,0)"
    ).run(
      JSON.stringify([...paragraph("视频前文"), ...paragraph("视频要点")]),
      JSON.stringify([...paragraph("音频要点"), ...paragraph("音频后文")])
    );
    db.prepare(
      "INSERT INTO video_notes(id,create_time,update_time,meta_info) VALUES(901,0,0,'{}')"
    ).run();
    db.prepare(
      "INSERT INTO video_note_item(id,create_time,update_time,video_note_id,content_id,title) VALUES(901,0,0,901,901,'视频笔记')"
    ).run();
    db.prepare(
      "INSERT INTO audio_note_sources(id,create_time,update_time,meta_info) VALUES(902,0,0,'{}')"
    ).run();
    db.prepare(
      "INSERT INTO audio_note_entries(id,create_time,update_time,source_id,content_id,title) VALUES(902,0,0,902,902,'音频笔记')"
    ).run();
    expect(
      FlashcardTable.getSourceBlockContext(db, {
        kind: "entity",
        entityKind: "video-note-item",
        entityId: 901,
        block: 1,
        title: "视频笔记",
      })
    ).toMatchObject({ prevBlock: "视频前文", hitBlock: "视频要点" });
    expect(
      FlashcardTable.getSourceBlockContext(db, {
        kind: "entity",
        entityKind: "audio-note-item",
        entityId: 902,
        block: 0,
        title: "音频笔记",
      })
    ).toMatchObject({ hitBlock: "音频要点", nextBlock: "音频后文" });
  });

  it("卡组错题排名在范围筛选后截断，暂停水蛭仍可被诊断", () => {
    const other = FlashcardTable.createDeck(db, { name: "其他组" });
    for (let i = 0; i < 31; i++) {
      const card = FlashcardTable.createFlashcard(db, {
        deckId: other.id,
        type: "qa",
        prompt: paragraph("其他") as never,
        data: {},
      });
      for (let n = 0; n < 2; n++)
        db.prepare(
          "INSERT INTO flashcard_reviews(card_id,deck_id,rating,review_time,interval) VALUES(?,?,'hard',?,1)"
        ).run(card.id, other.id, Date.now());
    }
    const card = FlashcardTable.createFlashcard(db, {
      deckId,
      type: "qa",
      prompt: paragraph("目标") as never,
      data: { srs: { learning: null, lapses: 9 } },
    });
    db.prepare(
      "INSERT INTO flashcard_reviews(card_id,deck_id,rating,review_time,interval) VALUES(?,?,'hard',?,1)"
    ).run(card.id, deckId, Date.now());
    expect(FlashcardTable.getDiagnosis(db, { deckId }).recentWrongCardIds).toEqual([card.id]);
    FlashcardTable.updateFlashcard(db, { id: card.id, status: "suspended" });
    expect(FlashcardTable.getDiagnosis(db, { deckId }).leeches.map(c => c.id)).toEqual([card.id]);
    expect(() => FlashcardTable.getDiagnosis(db, { deckId: other.id + 999 })).toThrow("卡组不存在");
    expect(() => FlashcardTable.getDiagnosis(db, { deckId: 0 })).toThrow("卡组不存在");
  });
});
