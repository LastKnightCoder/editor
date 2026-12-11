import { readContractDictionaries } from "../content-contract-store";
import { basename } from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import log from "electron-log";
import { fallbackCommandContext, type CommandContext } from "@tau/rpc";
import type { Descendant } from "slate";
import {
  FlashcardDeck,
  FlashcardDeckStats,
  CreateFlashcardDeckInput,
  UpdateFlashcardDeckInput,
  Flashcard,
  CreateFlashcardInput,
  UpdateFlashcardInput,
  FlashcardReference,
  FlashcardReferenceInput,
  FlashcardReviewPayload,
  FlashcardReviewResult,
  FlashcardUndoReviewPayload,
  FlashcardUndoReviewResult,
  FlashcardQueueRequest,
  FlashcardReviewRating,
  FlashcardReviewStats,
  ImportQuizFlashcardsInput,
  ImportQuizFlashcardsResult,
} from "@/types";
import ContentTable from "./content";
import {
  FLASHCARD_SCHEDULE_PREF_KEY,
  computeRescheduleOutcome,
  didTriggerLeech,
  extractCardSrs,
  extractDeckParentId,
  getDeckSubtreeIds,
  isCardBuried,
  isCardLeech,
  normalizeScheduleConfig,
  resolveDeckSchedule,
  scheduleCardReview,
  studyDayBounds,
  validateDeckParent,
  withCardSrs,
  withDeckParentId,
  type FlashcardScheduleConfig,
  type FlashcardTodayUsage,
} from "@tau/shared/flashcard-schedule";
import { extractSiblingGroupId } from "@tau/shared/flashcard-variants";
import {
  extractSourceAnchor,
  formatSourceAnchorLocation,
  type FlashcardSourceAnchor,
} from "@tau/shared/flashcard-source-anchor";
import {
  computeTrueRetention,
  type FlashcardRetentionStats,
} from "@tau/shared/flashcard-analytics";
import type {
  FlashcardBuryResult,
  FlashcardDiagnosisLeechItem,
  FlashcardDiagnosisReport,
  FlashcardProgressSnapshot,
  FlashcardRescheduleResult,
  FlashcardResetProgressResult,
  FlashcardReviewDayStats,
  FlashcardSourceContextSnippet,
} from "@/types";

import REVIEW_USAGE_SQL from "@tau/shared/flashcard-review-usage.sql?raw";
import {
  aggregateFlashcardTodayUsage,
  encodeFlashcardReviewNotes,
  flashcardUsageBounds,
  type FlashcardReviewUsageRow,
} from "@tau/shared/flashcard-review-usage";

type DeckRow = {
  id: number;
  name: string;
  description: string;
  cover_color: string;
  emoji: string;
  sort_order: number;
  meta: string | null;
  create_time: number;
  update_time: number;
};

type CardRow = {
  id: number;
  deck_id: number;
  type: string;
  prompt: string;
  detail: string;
  data: string;
  tags: string;
  difficulty: string;
  due_time: number;
  last_review_time: number | null;
  review_count: number;
  memory_stability: number | null;
  memory_difficulty: number | null;
  status: string;
  reference_summary: string | null;
  create_time: number;
  update_time: number;
};

type ReferenceRow = {
  id: number;
  card_id: number;
  content_id: number;
  ref_type: string;
  title: string;
  create_time: number;
  update_time: number;
};

const DEFAULT_COLOR = "#2563eb";
const DEFAULT_EMOJI = "🧠";

class FlashcardTable {
  /** 写命令成功后通知其它窗口（渲染端据此失效 ["flashcards"] 查询，见 features/flashcards/queries.ts） */
  private static changed(db: Database.Database, ctx: CommandContext) {
    ctx.broadcastOthers("flashcards:changed", { databaseName: basename(db.name) });
  }

  static getListenEvents() {
    return {
      "flashcard:list-decks": this.listDecks.bind(this),
      "flashcard:get-deck": this.getDeck.bind(this),
      "flashcard:create-deck": this.createDeck.bind(this),
      "flashcard:update-deck": this.updateDeck.bind(this),
      "flashcard:delete-deck": this.deleteDeck.bind(this),
      "flashcard:list-cards": this.listFlashcards.bind(this),
      "flashcard:get-cards-by-ids": this.getFlashcardsByIds.bind(this),
      "flashcard:get-card": this.getFlashcard.bind(this),
      "flashcard:create-card": this.createFlashcard.bind(this),
      "flashcard:create-cards": this.createFlashcards.bind(this),
      "flashcard:import-quiz": this.importQuizFlashcards.bind(this),
      "flashcard:update-card": this.updateFlashcard.bind(this),
      "flashcard:delete-card": this.deleteFlashcard.bind(this),
      "flashcard:get-review-queue": this.getReviewQueue.bind(this),
      "flashcard:submit-review": this.submitReview.bind(this),
      "flashcard:undo-review": this.undoReview.bind(this),
      "flashcard:review-stats": this.getReviewStats.bind(this),
      "flashcard:daily-stats": this.getDailyReviewStats.bind(this),
      "flashcard:get-schedule": this.getScheduleConfig.bind(this),
      "flashcard:save-schedule": this.saveScheduleConfig.bind(this),
      "flashcard:today-usage": this.getTodayUsage.bind(this),
      "flashcard:reset-card-progress": this.resetCardProgress.bind(this),
      "flashcard:restore-card-progress": this.restoreCardProgress.bind(this),
      "flashcard:bury-card": this.buryCard.bind(this),
      "flashcard:unbury-cards": this.unburyCards.bind(this),
      "flashcard:reschedule-cards": this.rescheduleCards.bind(this),
      "flashcard:restore-rescheduled": this.restoreRescheduledCards.bind(this),
      "flashcard:retention-stats": this.getRetentionStats.bind(this),
      "flashcard:get-source-context": this.getSourceBlockContext.bind(this),
      "flashcard:get-diagnosis": this.getDiagnosis.bind(this),
      "flashcard:list-siblings": this.listSiblings.bind(this),
      "flashcard:compute-semantic-dedup": this.computeSemanticDedup.bind(this),
    };
  }

  private static parseJSON<T>(value: string | null | undefined, fallback: T): T {
    if (!value) return fallback;
    try {
      return JSON.parse(value) as T;
    } catch (error) {
      log.error("[FlashcardTable] Failed to parse JSON", error);
      return fallback;
    }
  }

  private static mapDeckRow(row: DeckRow, stats?: FlashcardDeckStats): FlashcardDeck {
    return {
      id: row.id,
      name: row.name,
      description: row.description || "",
      coverColor: row.cover_color || DEFAULT_COLOR,
      emoji: row.emoji || DEFAULT_EMOJI,
      sortOrder: row.sort_order ?? 0,
      meta: this.parseJSON<Record<string, unknown> | null>(row.meta, null),
      createTime: row.create_time,
      updateTime: row.update_time,
      stats,
    };
  }

  private static mapReferenceRow(
    row: ReferenceRow,
    content?: {
      id: number;
      content: Descendant[];
      createTime: number;
      updateTime: number;
      count: number;
      refCount: number;
    } | null
  ): FlashcardReference {
    return {
      id: row.id,
      cardId: row.card_id,
      contentId: row.content_id,
      refType: row.ref_type as FlashcardReference["refType"],
      title: row.title,
      createTime: row.create_time,
      updateTime: row.update_time,
      content: content || undefined,
    };
  }

  private static mapCardRow(row: CardRow, references: FlashcardReference[]): Flashcard {
    let prompt: Descendant[];
    try {
      prompt = JSON.parse(row.prompt);
      if (!Array.isArray(prompt)) {
        // Fallback: wrap plain text in Descendant structure
        prompt = [
          {
            type: "paragraph",
            children: [{ type: "formatted", text: row.prompt || "" }],
          },
        ];
      }
    } catch {
      // Fallback: wrap plain text in Descendant structure
      prompt = [
        {
          type: "paragraph",
          children: [{ type: "formatted", text: row.prompt || "" }],
        },
      ];
    }

    let detail: Descendant[];
    try {
      detail = JSON.parse(row.detail);
      if (!Array.isArray(detail)) {
        detail = [
          {
            type: "paragraph",
            children: [{ type: "formatted", text: row.detail || "" }],
          },
        ];
      }
    } catch {
      detail = [
        {
          type: "paragraph",
          children: [{ type: "formatted", text: row.detail || "" }],
        },
      ];
    }

    return {
      id: row.id,
      deckId: row.deck_id,
      type: row.type as Flashcard["type"],
      prompt,
      detail,
      data: this.parseJSON(row.data, {
        options: [],
        blanks: [],
        answer: "",
      }),
      tags: this.parseJSON<string[]>(row.tags, []),
      difficulty: (row.difficulty || "standard") as Flashcard["difficulty"],
      dueTime: row.due_time,
      lastReviewTime: row.last_review_time ?? null,
      reviewCount: row.review_count ?? 0,
      memoryStability: row.memory_stability ?? null,
      memoryDifficulty: row.memory_difficulty ?? null,
      status: (row.status || "new") as Flashcard["status"],
      referenceSummary: row.reference_summary ?? null,
      references,
      createTime: row.create_time,
      updateTime: row.update_time,
    };
  }

  private static getDeckStatsMap(db: Database.Database): Map<number, FlashcardDeckStats> {
    const now = Date.now();
    const rows = db
      .prepare(
        `
      SELECT
        deck_id,
        COUNT(*) AS total_cards,
        SUM(CASE WHEN review_count = 0 THEN 1 ELSE 0 END) AS new_cards,
        SUM(CASE WHEN due_time <= ? AND status != 'suspended' AND (json_extract(data, '$.srs.buriedUntil') IS NULL OR json_extract(data, '$.srs.buriedUntil') <= ?) THEN 1 ELSE 0 END) AS due_cards,
        SUM(CASE WHEN status = 'learning' THEN 1 ELSE 0 END) AS learning_cards,
        MAX(last_review_time) AS last_review_time
      FROM flashcards
      GROUP BY deck_id
    `
      )
      .all(now, now) as {
      deck_id: number;
      total_cards: number;
      new_cards: number | null;
      due_cards: number | null;
      learning_cards: number | null;
      last_review_time: number | null;
    }[];

    const statsMap = new Map<number, FlashcardDeckStats>();
    rows.forEach(row => {
      statsMap.set(row.deck_id, {
        totalCards: row.total_cards ?? 0,
        newCount: row.new_cards ?? 0,
        dueCount: row.due_cards ?? 0,
        learningCount: row.learning_cards ?? 0,
        lastReviewedTime: row.last_review_time ?? null,
      });
    });
    return statsMap;
  }

  private static getReferencesByCardIds(
    db: Database.Database,
    cardIds: number[],
    includeContent = true
  ): Record<number, FlashcardReference[]> {
    if (!cardIds.length) return {};
    const placeholders = cardIds.map(() => "?").join(",");

    if (!includeContent) {
      const rows = db
        .prepare(
          `SELECT
            fr.*,
            CASE WHEN c.id IS NOT NULL THEN 1 ELSE 0 END AS has_content
          FROM flashcard_references fr
          LEFT JOIN content_snapshots c ON fr.content_id = c.id
          WHERE fr.card_id IN (${placeholders})`
        )
        .all(...cardIds) as Array<ReferenceRow & { has_content: number }>;

      return rows.reduce<Record<number, FlashcardReference[]>>((acc, row) => {
        if (!acc[row.card_id]) acc[row.card_id] = [];
        acc[row.card_id].push({
          id: row.id,
          cardId: row.card_id,
          contentId: row.content_id,
          refType: row.ref_type as FlashcardReference["refType"],
          title: row.title,
          createTime: row.create_time,
          updateTime: row.update_time,
          hasContent: row.has_content === 1,
        });
        return acc;
      }, {});
    }

    // LEFT JOIN content_snapshots to get full content data
    const rows = db
      .prepare(
        `SELECT
          fr.*,
          c.id as content_db_id,
          c.content as content_data,
          c.create_time as content_create_time,
          c.update_time as content_update_time,
          c.count as content_count,
          c.ref_count as content_ref_count,
          d.contract_ids as content_contracts,
          d.revision as content_revision
        FROM flashcard_references fr
        LEFT JOIN content_snapshots c ON fr.content_id = c.id
        LEFT JOIN content_documents d ON d.content_id = c.id
        WHERE fr.card_id IN (${placeholders})`
      )
      .all(...cardIds) as Array<
      ReferenceRow & {
        content_db_id: number | null;
        content_data: string | null;
        content_create_time: number | null;
        content_update_time: number | null;
        content_count: number | null;
        content_ref_count: number | null;
        content_contracts: string | null;
        content_revision: string | null;
      }
    >;

    const dictionaries = readContractDictionaries(
      db,
      rows.map(row => row.content_contracts ?? "[]")
    );
    return rows.reduce<Record<number, FlashcardReference[]>>((acc, row, index) => {
      if (!acc[row.card_id]) {
        acc[row.card_id] = [];
      }

      let content = null;
      const {
        content_create_time: createTime,
        content_update_time: updateTime,
        content_count: count,
        content_ref_count: refCount,
        content_contracts: contracts,
        content_revision: revision,
      } = row;
      const contentRowComplete =
        createTime !== null &&
        updateTime !== null &&
        count !== null &&
        refCount !== null &&
        (!contracts || revision !== null);
      if (row.content_db_id && row.content_data && contentRowComplete) {
        try {
          content = {
            id: row.content_db_id,
            content: JSON.parse(row.content_data),
            createTime,
            updateTime,
            count,
            refCount,
            ...(contracts ? { contracts: dictionaries[index], revision } : {}),
          };
        } catch (e) {
          log.error("[FlashcardTable] Failed to parse content data", e);
        }
      }

      acc[row.card_id].push(this.mapReferenceRow(row, content));
      return acc;
    }, {});
  }

  private static replaceReferences(
    db: Database.Database,
    cardId: number,
    references?: FlashcardReferenceInput[]
  ): FlashcardReference[] {
    // 旧引用延后释放：先挂上新引用再减旧计数，避免新旧引用同一 content 时被提前回收
    const releaseOldReferences = this.detachReferences(db, [cardId]);
    if (!references || references.length === 0) {
      releaseOldReferences();
      return [];
    }

    const stmt = db.prepare(`
      INSERT INTO flashcard_references (card_id, content_id, ref_type, title, create_time, update_time)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const now = Date.now();

    const inserted = references.map(ref => {
      let contentId: number;

      // 对于 custom 类型：创建新的 content 记录
      if (ref.refType === "custom") {
        if (!ref.customContent) {
          throw new Error("customContent is required for custom reference type");
        }
        const result = ContentTable.createContent(db, {
          content: ref.customContent,
          contracts: ref.contracts,
          count: 0,
          refCount: 1,
        });
        contentId = result;
      } else {
        // 对于 content 类型：使用传入的 contentId
        if (!ref.contentId) {
          throw new Error("contentId is required for content reference type");
        }
        contentId = ref.contentId;
        // 增加被引用内容的 refCount
        ContentTable.incrementRefCount(db, contentId);
      }

      const res = stmt.run(cardId, contentId, ref.refType, ref.title, now, now);

      return {
        id: Number(res.lastInsertRowid),
        cardId,
        contentId,
        refType: ref.refType,
        title: ref.title,
        createTime: now,
        updateTime: now,
      };
    });
    releaseOldReferences();
    return inserted;
  }

  /**
   * 删除指定卡片的全部引用行，返回释放其 content 引用计数的回调。
   * 释放走 ContentTable.deleteContent：计数减一，归零后保留正文。
   */
  private static detachReferences(db: Database.Database, cardIds: number[]): () => void {
    if (!cardIds.length) return () => {};
    const placeholders = cardIds.map(() => "?").join(",");
    const rows = db
      .prepare(`SELECT content_id FROM flashcard_references WHERE card_id IN (${placeholders})`)
      .all(...cardIds) as { content_id: number }[];
    db.prepare(`DELETE FROM flashcard_references WHERE card_id IN (${placeholders})`).run(
      ...cardIds
    );
    return () => {
      rows.forEach(row => ContentTable.deleteContent(db, row.content_id));
    };
  }

  private static updateReferenceSummary(db: Database.Database, cardId: number) {
    const titles = db
      .prepare(`SELECT title FROM flashcard_references WHERE card_id = ? ORDER BY update_time DESC`)
      .all(cardId) as { title: string }[];
    const summary = titles
      .slice(0, 3)
      .map(item => item.title)
      .join(" · ");
    db.prepare(`UPDATE flashcards SET reference_summary = ? WHERE id = ?`).run(
      summary || null,
      cardId
    );
  }

  static listDecks(db: Database.Database): FlashcardDeck[] {
    const decks = db
      .prepare(`SELECT * FROM flashcard_decks ORDER BY sort_order ASC, update_time DESC`)
      .all() as DeckRow[];
    const statsMap = this.getDeckStatsMap(db);
    return decks.map(deck =>
      this.mapDeckRow(
        deck,
        statsMap.get(deck.id) ?? {
          totalCards: 0,
          dueCount: 0,
          learningCount: 0,
          newCount: 0,
          lastReviewedTime: null,
        }
      )
    );
  }

  /** 统计页聚合：窗口内评分分布（flashcard_reviews GROUP BY rating）+ 未来 7 天（含今日）到期分桶 */
  static getReviewStats(
    db: Database.Database,
    params: { since?: number } = {}
  ): FlashcardReviewStats {
    const since = params.since ?? 0;
    const ratingRows = db
      .prepare(
        `SELECT rating, COUNT(*) AS count FROM flashcard_reviews WHERE review_time >= ? GROUP BY rating`
      )
      .all(since) as { rating: string; count: number }[];
    const ratings: FlashcardReviewStats["ratings"] = {
      easy: 0,
      normal: 0,
      struggle: 0,
      hard: 0,
    };
    let total = 0;
    for (const row of ratingRows) {
      if (row.rating in ratings) {
        ratings[row.rating as keyof typeof ratings] = row.count;
        total += row.count;
      }
    }

    // 到期分桶按本地日历日归属（DST 切换日不用 86400000 整除）
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    const start = dayStart.getTime();
    const dueRows = db
      .prepare(`SELECT due_time FROM flashcards WHERE due_time >= ? AND due_time < ?`)
      .all(start, start + 7 * 86_400_000) as { due_time: number }[];
    const dueBuckets = new Array<number>(7).fill(0);
    for (const row of dueRows) {
      const d = new Date(row.due_time);
      const idx = Math.round(
        (new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - start) / 86_400_000
      );
      if (idx >= 0 && idx < 7) dueBuckets[idx] += 1;
    }
    return { ratings, total, dueBuckets };
  }

  /** 按本地日历日聚合复习历史（供热力图消费，与移动端 flashcard_review_stats 同口径） */
  static getDailyReviewStats(
    db: Database.Database,
    params: { dayStarts: number[] }
  ): FlashcardReviewDayStats[] {
    const DAY_MS = 86_400_000;
    const rawStarts = Array.isArray(params?.dayStarts) ? params.dayStarts : [];
    const sorted = [...new Set(rawStarts)].sort((a, b) => a - b);
    const byDay = new Map<number, FlashcardReviewDayStats>();
    for (const dayStart of sorted) {
      byDay.set(dayStart, { dayStart, count: 0, easy: 0, normal: 0, struggle: 0, hard: 0 });
    }
    if (sorted.length > 0) {
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const rows = db
        .prepare(
          `SELECT rating, review_time FROM flashcard_reviews WHERE review_time >= ? AND review_time < ?`
        )
        .all(first, last + DAY_MS + 3_600_000) as { rating: string; review_time: number }[];
      for (const row of rows) {
        let lo = 0;
        let hi = sorted.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (sorted[mid] <= row.review_time) lo = mid + 1;
          else hi = mid;
        }
        if (lo === 0) continue;
        const stat = byDay.get(sorted[lo - 1]);
        if (!stat) continue;
        if (
          row.rating === "easy" ||
          row.rating === "normal" ||
          row.rating === "struggle" ||
          row.rating === "hard"
        ) {
          stat[row.rating] += 1;
          stat.count += 1;
        }
      }
    }
    return rawStarts.map(
      dayStart =>
        byDay.get(dayStart) ?? { dayStart, count: 0, easy: 0, normal: 0, struggle: 0, hard: 0 }
    );
  }

  /** 工作区级闪卡调度配置（存 workspace_preferences，随主库双端同步） */
  static getScheduleConfig(db: Database.Database): FlashcardScheduleConfig {
    const row = db
      .prepare(`SELECT value FROM workspace_preferences WHERE key = ?`)
      .get(FLASHCARD_SCHEDULE_PREF_KEY) as { value: string } | undefined;
    if (!row?.value) return normalizeScheduleConfig(null);
    return normalizeScheduleConfig(this.parseJSON<unknown>(row.value, null));
  }

  static saveScheduleConfig(
    db: Database.Database,
    patch: Partial<FlashcardScheduleConfig>,
    ctx: CommandContext = fallbackCommandContext
  ): FlashcardScheduleConfig {
    const current = this.getScheduleConfig(db);
    const next = normalizeScheduleConfig({ ...current, ...patch });
    const now = Date.now();
    db.prepare(
      `INSERT INTO workspace_preferences (key, value, update_time) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, update_time = excluded.update_time`
    ).run(FLASHCARD_SCHEDULE_PREF_KEY, JSON.stringify(next), now);
    this.changed(db, ctx);
    return next;
  }

  /** 按当前学习日切点聚合今日已学新卡数（首评落在今天）与已复习旧卡数 */
  static getTodayUsage(
    db: Database.Database,
    params: { nowMs?: number } = {}
  ): FlashcardTodayUsage {
    const config = this.getScheduleConfig(db);
    const nowMs = params.nowMs ?? Date.now();
    const decks = this.listDecks(db);
    const bounds = flashcardUsageBounds(decks, config, nowMs);
    const rows = db
      .prepare(REVIEW_USAGE_SQL)
      .all(bounds.startMs, bounds.nextStartMs) as FlashcardReviewUsageRow[];
    return aggregateFlashcardTodayUsage(rows, decks, config, nowMs);
  }

  static getDeck(db: Database.Database, deckId: number): FlashcardDeck | null {
    const row = db.prepare(`SELECT * FROM flashcard_decks WHERE id = ?`).get(deckId) as
      | DeckRow
      | undefined;
    if (!row) return null;
    const stats = this.getDeckStatsMap(db).get(deckId);
    return this.mapDeckRow(row, stats);
  }

  static createDeck(
    db: Database.Database,
    payload: CreateFlashcardDeckInput,
    ctx: CommandContext = fallbackCommandContext
  ): FlashcardDeck {
    const parentId = extractDeckParentId(payload.meta);
    if (parentId != null) {
      const check = validateDeckParent(this.listDecks(db), null, parentId);
      if (!check.ok) throw new Error(`无效的上级卡组（${check.reason}）`);
    }
    const now = Date.now();
    const stmt = db.prepare(`
      INSERT INTO flashcard_decks (name, description, cover_color, emoji, sort_order, meta, create_time, update_time)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const res = stmt.run(
      payload.name,
      payload.description ?? "",
      payload.coverColor ?? DEFAULT_COLOR,
      payload.emoji ?? DEFAULT_EMOJI,
      payload.sortOrder ?? 0,
      payload.meta ? JSON.stringify(payload.meta) : null,
      now,
      now
    );
    const createdId = Number(res.lastInsertRowid);
    this.changed(db, ctx);
    return this.getDeck(db, createdId) as FlashcardDeck;
  }

  static updateDeck(
    db: Database.Database,
    payload: UpdateFlashcardDeckInput,
    ctx: CommandContext = fallbackCommandContext
  ): FlashcardDeck | null {
    const existing = this.getDeck(db, payload.id);
    if (!existing) return null;
    if (payload.meta !== undefined) {
      const nextParentId = extractDeckParentId(payload.meta);
      const check = validateDeckParent(this.listDecks(db), payload.id, nextParentId);
      if (!check.ok) throw new Error(`无效的上级卡组（${check.reason}）`);
    }
    const now = Date.now();
    db.prepare(
      `UPDATE flashcard_decks 
       SET name = ?, description = ?, cover_color = ?, emoji = ?, sort_order = ?, meta = ?, update_time = ?
       WHERE id = ?`
    ).run(
      payload.name ?? existing.name,
      payload.description ?? existing.description,
      payload.coverColor ?? existing.coverColor,
      payload.emoji ?? existing.emoji,
      payload.sortOrder ?? existing.sortOrder,
      payload.meta !== undefined
        ? payload.meta === null
          ? null
          : JSON.stringify(payload.meta)
        : existing.meta
          ? JSON.stringify(existing.meta)
          : null,
      now,
      payload.id
    );
    this.changed(db, ctx);
    return this.getDeck(db, payload.id);
  }

  static deleteDeck(
    db: Database.Database,
    deckId: number,
    ctx: CommandContext = fallbackCommandContext
  ): boolean {
    const deleted = db.transaction(() => {
      const targetRow = db.prepare(`SELECT meta FROM flashcard_decks WHERE id = ?`).get(deckId) as
        | { meta: string | null }
        | undefined;
      if (!targetRow) return false;
      const promotedParentId = extractDeckParentId(
        this.parseJSON<Record<string, unknown> | null>(targetRow.meta, null)
      );
      // 将直接子卡组上提到被删卡组的上一级，避免误删整棵学科子树
      const allDecks = db
        .prepare(`SELECT id, meta FROM flashcard_decks WHERE id != ?`)
        .all(deckId) as {
        id: number;
        meta: string | null;
      }[];
      const now = Date.now();
      const updateChild = db.prepare(
        `UPDATE flashcard_decks SET meta = ?, update_time = ? WHERE id = ?`
      );
      for (const child of allDecks) {
        const meta = this.parseJSON<Record<string, unknown> | null>(child.meta, null);
        if (extractDeckParentId(meta) !== deckId) continue;
        const nextMeta = withDeckParentId(meta, promotedParentId);
        updateChild.run(nextMeta ? JSON.stringify(nextMeta) : null, now, child.id);
      }

      const cardRows = db.prepare(`SELECT id FROM flashcards WHERE deck_id = ?`).all(deckId) as {
        id: number;
      }[];
      const cardIds = cardRows.map(row => row.id);
      if (cardIds.length) {
        this.detachReferences(db, cardIds)();
        const placeholders = cardIds.map(() => "?").join(",");
        db.prepare(`DELETE FROM flashcard_reviews WHERE card_id IN (${placeholders})`).run(
          ...cardIds
        );
      }
      db.prepare(`DELETE FROM flashcards WHERE deck_id = ?`).run(deckId);
      const result = db.prepare(`DELETE FROM flashcard_decks WHERE id = ?`).run(deckId);
      return result.changes > 0;
    })();
    if (deleted) this.changed(db, ctx);
    return deleted;
  }

  private static extractPlainText(nodes: unknown, blankToken?: string): string {
    if (!Array.isArray(nodes)) return "";
    const parts: string[] = [];
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      const el = node as { type?: string; text?: string; answer?: string; children?: unknown[] };
      if (el.type === "flashcard-blank") {
        if (blankToken !== undefined) parts.push(blankToken);
        else if (typeof el.answer === "string" && el.answer) parts.push(el.answer);
        return;
      }
      if (typeof el.text === "string") {
        parts.push(el.text);
        return;
      }
      if (Array.isArray(el.children)) {
        for (const child of el.children) walk(child);
      }
    };
    for (const item of nodes) walk(item);
    return parts.join("").replace(/\s+/g, " ").trim();
  }

  private static extractClozeAnswers(nodes: unknown): string {
    if (!Array.isArray(nodes)) return "";
    const out: string[] = [];
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      const el = node as { type?: string; answer?: string; children?: unknown[] };
      if (el.type === "flashcard-blank" && typeof el.answer === "string" && el.answer) {
        out.push(el.answer);
        return;
      }
      if (Array.isArray(el.children)) {
        for (const child of el.children) walk(child);
      }
    };
    for (const item of nodes) walk(item);
    return out.join("；");
  }

  private static mapSummaryRow(row: Omit<CardRow, "detail">, referenceCount: number): Flashcard {
    const promptNodes = this.parseJSON<unknown[]>(row.prompt, []);
    const rawData = this.parseJSON<Flashcard["data"]>(row.data, {});
    const promptPreview = this.extractPlainText(promptNodes, "＿＿").slice(0, 240);

    let answerPreview = "";
    switch (row.type) {
      case "single-choice":
      case "multiple-choice":
        answerPreview = (rawData.options ?? [])
          .filter(o => o.isCorrect)
          .map(o => o.label)
          .join("；");
        break;
      case "cloze":
        answerPreview = this.extractClozeAnswers(promptNodes);
        break;
      case "boolean":
        answerPreview = "";
        break;
      default:
        answerPreview = (rawData.answer ?? "").trim() || this.extractPlainText(rawData.answerRich);
        break;
    }

    const summaryData: Flashcard["data"] = {};
    if (rawData.srs) summaryData.srs = rawData.srs;
    if (row.type === "boolean") summaryData.booleanAnswer = rawData.booleanAnswer ?? true;
    if (rawData.siblingGroupId) summaryData.siblingGroupId = rawData.siblingGroupId;
    if (typeof rawData.clozeGroup === "number") summaryData.clozeGroup = rawData.clozeGroup;
    if (rawData.reversiblePair) summaryData.reversiblePair = rawData.reversiblePair;
    if (rawData.sourceAnchor) summaryData.sourceAnchor = rawData.sourceAnchor;

    return {
      id: row.id,
      deckId: row.deck_id,
      type: row.type as Flashcard["type"],
      prompt: [],
      detail: [],
      data: summaryData,
      tags: this.parseJSON<string[]>(row.tags, []),
      difficulty: (row.difficulty || "standard") as Flashcard["difficulty"],
      dueTime: row.due_time,
      lastReviewTime: row.last_review_time ?? null,
      reviewCount: row.review_count ?? 0,
      memoryStability: row.memory_stability ?? null,
      memoryDifficulty: row.memory_difficulty ?? null,
      status: (row.status || "new") as Flashcard["status"],
      referenceSummary: row.reference_summary ?? null,
      references: [],
      isSummary: true,
      promptPreview,
      answerPreview: answerPreview.slice(0, 200),
      referenceCount,
      createTime: row.create_time,
      updateTime: row.update_time,
    };
  }

  private static getReferenceCounts(db: Database.Database, cardIds: number[]): Map<number, number> {
    const map = new Map<number, number>();
    if (!cardIds.length) return map;
    const rows = db
      .prepare(`SELECT card_id, COUNT(*) AS cnt FROM flashcard_references GROUP BY card_id`)
      .all() as Array<{ card_id: number; cnt: number }>;
    for (const r of rows) map.set(r.card_id, r.cnt);
    return map;
  }

  static listFlashcards(
    db: Database.Database,
    params: {
      deckId?: number;
      search?: string;
      tag?: string;
      limit?: number;
      statuses?: Flashcard["status"][];
      includeReferenceContent?: boolean;
      summaryOnly?: boolean;
    } = {}
  ): Flashcard[] {
    const conditions: string[] = ["1=1"];
    const values: Array<string | number> = [];

    if (typeof params.deckId === "number") {
      conditions.push("deck_id = ?");
      values.push(params.deckId);
    }

    if (params.statuses && params.statuses.length > 0) {
      const placeholders = params.statuses.map(() => "?").join(",");
      conditions.push(`status IN (${placeholders})`);
      values.push(...params.statuses);
    }

    if (params.tag) {
      conditions.push("tags LIKE ?");
      values.push(`%${params.tag}%`);
    }

    if (params.search) {
      conditions.push("(prompt LIKE ? OR detail LIKE ?)");
      values.push(`%${params.search}%`, `%${params.search}%`);
    }

    if (params.summaryOnly) {
      let sql = `SELECT id, deck_id, type, prompt, data, tags, difficulty, due_time, last_review_time, review_count, memory_stability, memory_difficulty, status, reference_summary, create_time, update_time FROM flashcards WHERE ${conditions.join(" AND ")} ORDER BY update_time DESC`;
      if (params.limit) {
        sql += " LIMIT ?";
        values.push(params.limit);
      }
      const rows = db.prepare(sql).all(...values) as Omit<CardRow, "detail">[];
      const refCounts = this.getReferenceCounts(
        db,
        rows.map(row => row.id)
      );
      return rows.map(row => this.mapSummaryRow(row, refCounts.get(row.id) ?? 0));
    }

    let sql = `SELECT * FROM flashcards WHERE ${conditions.join(" AND ")} ORDER BY update_time DESC`;
    if (params.limit) {
      sql += " LIMIT ?";
      values.push(params.limit);
    }

    const rows = db.prepare(sql).all(...values) as CardRow[];
    const referenceMap = this.getReferencesByCardIds(
      db,
      rows.map(row => row.id),
      params.includeReferenceContent !== false
    );
    return rows.map(row => this.mapCardRow(row, referenceMap[row.id] ?? []));
  }

  /** 按 ID 批量加载完整卡片（复习队列按需拉取，默认不预拉参考资料正文，由 ReferenceDrawer 按需补齐） */
  static getFlashcardsByIds(
    db: Database.Database,
    params: { cardIds: number[]; includeReferenceContent?: boolean }
  ): Flashcard[] {
    const ids = [...new Set((params.cardIds ?? []).filter(id => Number.isInteger(id) && id > 0))];
    if (!ids.length) return [];
    const out: Flashcard[] = [];
    const includeRefContent = params.includeReferenceContent === true;
    // 分块避免超长 IN 子句触发 SQLite 变量数上限
    const CHUNK = 400;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const slice = ids.slice(i, i + CHUNK);
      const placeholders = slice.map(() => "?").join(",");
      const rows = db
        .prepare(`SELECT * FROM flashcards WHERE id IN (${placeholders})`)
        .all(...slice) as CardRow[];
      const referenceMap = this.getReferencesByCardIds(
        db,
        rows.map(r => r.id),
        includeRefContent
      );
      for (const row of rows) {
        out.push(this.mapCardRow(row, referenceMap[row.id] ?? []));
      }
    }
    return out;
  }

  static importQuizFlashcards(
    db: Database.Database,
    payload: ImportQuizFlashcardsInput,
    ctx: CommandContext = fallbackCommandContext
  ): ImportQuizFlashcardsResult {
    const result = db
      .transaction(() => {
        if (payload.cards.length === 0) throw new Error("没有可导入的测验题");
        // 批量操作提交后再广播，回滚不能留下虚假的成功通知。
        const quiet: CommandContext = {
          broadcastOthers: () => undefined,
          broadcastAll: () => undefined,
        };
        let deck: FlashcardDeck | null;
        let createdDeck = false;
        if (payload.targetDeck.kind === "existing") {
          deck = this.getDeck(db, payload.targetDeck.deckId);
        } else {
          const name = payload.targetDeck.name.trim();
          if (!name) throw new Error("牌组名称不能为空");
          const matched = this.listDecks(db).find(
            d => d.name.trim().toLowerCase() === name.toLowerCase()
          );
          deck = matched ?? this.createDeck(db, { name }, quiet);
          createdDeck = !matched;
        }
        if (!deck) throw new Error("目标牌组不存在，请重新选择");

        const rows = db.prepare("SELECT data FROM flashcards WHERE deck_id = ?").all(deck.id) as {
          data: string;
        }[];
        const imported = new Set(
          rows.flatMap(row => {
            const data = this.parseJSON<Flashcard["data"]>(row.data, {});
            return typeof data.sourceQuizItemId === "number" ? [data.sourceQuizItemId] : [];
          })
        );
        const importedIds: number[] = [];
        let skippedCount = 0;
        for (const card of payload.cards) {
          const id = card.data?.sourceQuizItemId;
          if (!Number.isSafeInteger(id) || id === undefined || id <= 0) {
            throw new Error("测验题来源 ID 无效");
          }
          if (imported.has(id)) {
            skippedCount += 1;
            continue;
          }
          this.createFlashcard(db, { ...card, deckId: deck.id, references: [] }, quiet);
          imported.add(id);
          importedIds.push(id);
        }
        const updatedDeck = this.getDeck(db, deck.id);
        if (!updatedDeck) throw new Error("目标牌组不存在，请重新选择");
        return { deck: updatedDeck, createdDeck, importedIds, skippedCount };
      })
      .immediate();
    if (result.createdDeck || result.importedIds.length > 0) {
      ctx.broadcastAll("flashcards:changed", { databaseName: basename(db.name) });
    }
    return result;
  }

  static getFlashcard(db: Database.Database, cardId: number): Flashcard | null {
    const row = db.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(cardId) as
      | CardRow
      | undefined;
    if (!row) return null;
    const references = this.getReferencesByCardIds(db, [cardId])[cardId] ?? [];
    return this.mapCardRow(row, references);
  }

  static createFlashcard(
    db: Database.Database,
    payload: CreateFlashcardInput,
    ctx: CommandContext = fallbackCommandContext
  ): Flashcard {
    const now = Date.now();
    const stmt = db.prepare(`
      INSERT INTO flashcards (
        deck_id, type, prompt, detail, data, tags, difficulty,
        due_time, last_review_time, review_count, memory_stability, memory_difficulty, status,
        reference_summary, create_time, update_time
      ) VALUES (
        @deckId, @type, @prompt, @detail, @data, @tags, @difficulty,
        @dueTime, @lastReviewTime, @reviewCount, @memoryStability, @memoryDifficulty, @status,
        @referenceSummary, @createTime, @updateTime
      )
    `);

    const promptJson = JSON.stringify(payload.prompt);
    const detailJson = JSON.stringify(
      payload.detail ?? [{ type: "paragraph", children: [{ type: "formatted", text: "" }] }]
    );

    const res = stmt.run({
      deckId: payload.deckId,
      type: payload.type,
      prompt: promptJson,
      detail: detailJson,
      data: JSON.stringify(payload.data ?? {}),
      tags: JSON.stringify(payload.tags ?? []),
      difficulty: payload.difficulty ?? "standard",
      dueTime: now,
      lastReviewTime: null,
      reviewCount: 0,
      memoryStability: null,
      memoryDifficulty: null,
      status: "new",
      referenceSummary: null,
      createTime: now,
      updateTime: now,
    });
    const cardId = Number(res.lastInsertRowid);
    this.replaceReferences(db, cardId, payload.references);
    this.updateReferenceSummary(db, cardId);
    this.changed(db, ctx);
    return this.getFlashcard(db, cardId) as Flashcard;
  }

  static createFlashcards(
    db: Database.Database,
    payload: { cards: CreateFlashcardInput[] },
    ctx: CommandContext = fallbackCommandContext
  ): Flashcard[] {
    if (!payload.cards.length) return [];
    const quiet: CommandContext = {
      broadcastAll: () => undefined,
      broadcastOthers: () => undefined,
    };
    const cards = db.transaction(() =>
      payload.cards.map(input => this.createFlashcard(db, input, quiet))
    )();
    this.changed(db, ctx);
    return cards;
  }

  static updateFlashcard(
    db: Database.Database,
    payload: UpdateFlashcardInput,
    ctx: CommandContext = fallbackCommandContext
  ): Flashcard | null {
    const existingRow = db.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(payload.id) as
      | CardRow
      | undefined;
    if (!existingRow) return null;
    const now = Date.now();

    const promptJson = payload.prompt ? JSON.stringify(payload.prompt) : existingRow.prompt;
    const detailJson = payload.detail ? JSON.stringify(payload.detail) : existingRow.detail;
    const existingData = this.parseJSON<Record<string, unknown>>(existingRow.data, {});
    const srs = extractCardSrs(existingData);
    let nextStatus = payload.status ?? existingRow.status;
    if (nextStatus === "suspended" && existingRow.status !== "suspended") {
      if (
        existingRow.status === "new" ||
        existingRow.status === "learning" ||
        existingRow.status === "review"
      ) {
        srs.suspendedStatus = existingRow.status;
        srs.suspensionToken = randomUUID();
      }
    } else if (payload.status !== undefined && nextStatus !== "suspended") {
      if (existingRow.status !== "suspended" || srs.suspensionToken !== payload.suspensionToken) {
        throw new Error("暂停状态已变化，无法恢复");
      }
      nextStatus = srs.suspendedStatus ?? nextStatus;
      delete srs.suspendedStatus;
      delete srs.suspensionToken;
    }
    if (nextStatus !== existingRow.status) delete srs.resetToken;
    // 内容编辑始终保留库中最新的学习步与遗忘次数，防止覆盖并发复习进度
    const nextDataJson =
      payload.data || payload.status !== undefined
        ? JSON.stringify(withCardSrs(payload.data ? { ...payload.data } : existingData, srs))
        : existingRow.data;

    db.prepare(
      `UPDATE flashcards SET
        deck_id = ?,
        type = ?,
        prompt = ?,
        detail = ?,
        data = ?,
        tags = ?,
        difficulty = ?,
        status = ?,
        update_time = ?
       WHERE id = ?`
    ).run(
      payload.deckId ?? existingRow.deck_id,
      payload.type ?? existingRow.type,
      promptJson,
      detailJson,
      nextDataJson,
      payload.tags ? JSON.stringify(payload.tags) : existingRow.tags,
      payload.difficulty ?? existingRow.difficulty,
      nextStatus,
      now,
      payload.id
    );

    if (payload.references) {
      this.replaceReferences(db, payload.id, payload.references);
      this.updateReferenceSummary(db, payload.id);
    }

    this.changed(db, ctx);
    return this.getFlashcard(db, payload.id);
  }

  static deleteFlashcard(
    db: Database.Database,
    cardId: number,
    ctx: CommandContext = fallbackCommandContext
  ): boolean {
    this.detachReferences(db, [cardId])();
    db.prepare(`DELETE FROM flashcard_reviews WHERE card_id = ?`).run(cardId);
    const result = db.prepare(`DELETE FROM flashcards WHERE id = ?`).run(cardId);
    const deleted = result.changes > 0;
    if (deleted) this.changed(db, ctx);
    return deleted;
  }

  static getReviewQueue(db: Database.Database, params: FlashcardQueueRequest = {}): Flashcard[] {
    const now = Date.now();
    const conditions = [];
    const values: Array<string | number> = [];

    if (typeof params.deckId === "number") {
      conditions.push("deck_id = ?");
      values.push(params.deckId);
    }

    if (params.statuses && params.statuses.length > 0) {
      const placeholders = params.statuses.map(() => "?").join(",");
      conditions.push(`status IN (${placeholders})`);
      values.push(...params.statuses);
    } else {
      // 暂停的卡不进复习队列（未显式指定状态时）
      conditions.push("status != 'suspended'");
    }

    if (!params.includeUpcoming) {
      conditions.push("due_time <= ?");
      values.push(now);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    let sql = `
      SELECT * FROM flashcards
      ${whereClause}
      ORDER BY
        CASE WHEN due_time <= ${now} THEN 0 ELSE 1 END,
        due_time ASC,
        memory_stability ASC
    `;
    if (params.limit) {
      sql += " LIMIT ?";
      values.push(params.limit);
    }

    const rows = db.prepare(sql).all(...values) as CardRow[];
    const referenceMap = this.getReferencesByCardIds(
      db,
      rows.map(row => row.id)
    );
    return rows
      .map(row => this.mapCardRow(row, referenceMap[row.id] ?? []))
      .filter(card => !isCardBuried(card, now));
  }

  /** 统一调度（学习步 + FSRS-6 + Fuzz + 日切点对齐，与移动端 Rust 同式） */
  private static calculateSchedule(
    db: Database.Database,
    row: CardRow,
    rating: FlashcardReviewRating,
    now: number
  ) {
    const globalConfig = this.getScheduleConfig(db);
    const deckRow = db.prepare(`SELECT meta FROM flashcard_decks WHERE id = ?`).get(row.deck_id) as
      | { meta: string | null }
      | undefined;
    const deckMeta = this.parseJSON<Record<string, unknown> | null>(deckRow?.meta, null);
    const config = resolveDeckSchedule(globalConfig, deckMeta);
    const existingData = this.parseJSON<Record<string, unknown>>(row.data, {});
    const srs = extractCardSrs(existingData);
    return {
      config,
      existingData,
      previousSrs: srs,
      outcome: scheduleCardReview(
        {
          id: row.id,
          status: (row.status || "new") as Flashcard["status"],
          reviewCount: row.review_count ?? 0,
          memoryStability: row.memory_stability ?? null,
          memoryDifficulty: row.memory_difficulty ?? null,
          lastReviewTime: row.last_review_time ?? null,
          srs,
        },
        rating,
        now,
        config
      ),
    };
  }

  static submitReview(
    db: Database.Database,
    payload: FlashcardReviewPayload,
    ctx: CommandContext = fallbackCommandContext
  ): FlashcardReviewResult | null {
    const result = db.transaction(() => {
      const row = db.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(payload.cardId) as
        | CardRow
        | undefined;
      if (!row) return null;

      const now = Date.now();
      const { config, existingData, previousSrs, outcome } = this.calculateSchedule(
        db,
        row,
        payload.rating,
        now
      );
      const { stability, difficulty, dueTime, intervalMs, status, srs, isInSessionStep } = outcome;
      const leechTriggered =
        payload.rating === "hard" &&
        didTriggerLeech(previousSrs.lapses, srs.lapses, config.leechThreshold);
      const leechAutoSuspended = leechTriggered && config.leechAction === "suspend";
      const finalStatus = leechAutoSuspended ? "suspended" : status;
      const finalSrs = leechAutoSuspended
        ? {
            ...srs,
            suspendedStatus: status as "new" | "learning" | "review",
            suspensionToken: randomUUID(),
          }
        : srs;
      const nextData = JSON.stringify(withCardSrs(existingData, finalSrs));

      db.prepare(
        `UPDATE flashcards SET
        due_time = ?,
        last_review_time = ?,
        review_count = review_count + 1,
        memory_stability = ?,
        memory_difficulty = ?,
        status = ?,
        data = ?,
        update_time = ?
       WHERE id = ?`
      ).run(dueTime, now, stability, difficulty, finalStatus, nextData, now, payload.cardId);

      const review = db
        .prepare(
          `INSERT INTO flashcard_reviews (card_id, deck_id, rating, review_time, interval, stability, difficulty, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          payload.cardId,
          row.deck_id,
          payload.rating,
          now,
          intervalMs,
          stability,
          difficulty,
          encodeFlashcardReviewNotes(
            {
              status: row.status,
              memoryStability: row.memory_stability,
              data: existingData,
            },
            payload.notes
          )
        );
      const reviewId = Number(review.lastInsertRowid);

      // 同日自动搁置同源子卡（分组 Cloze / 双向卡），防同日互相剧透；快照进 undo 一并可撤销
      const buriedSiblings: Array<{
        cardId: number;
        previousBuriedUntil: number | null;
        appliedBuriedUntil: number;
      }> = [];
      const siblingGroupId = extractSiblingGroupId(existingData);
      if (config.burySiblings !== false && siblingGroupId) {
        const nextDayStartMs = studyDayBounds(now, config.dayCutoffHour).nextStartMs;
        const candidateRows = db
          .prepare(
            `SELECT id, data FROM flashcards
             WHERE id != ? AND status != 'suspended' AND data LIKE ?`
          )
          .all(payload.cardId, `%${siblingGroupId}%`) as Array<{ id: number; data: string }>;
        const buryStmt = db.prepare(`UPDATE flashcards SET data = ?, update_time = ? WHERE id = ?`);
        for (const sib of candidateRows) {
          const sibData = this.parseJSON<Record<string, unknown>>(sib.data, {});
          if (extractSiblingGroupId(sibData) !== siblingGroupId) continue;
          const sibSrs = extractCardSrs(sibData);
          const prevBuried = sibSrs.buriedUntil ?? null;
          if (prevBuried != null && prevBuried >= nextDayStartMs) continue;
          const updatedSibData = JSON.stringify(
            withCardSrs(sibData, { ...sibSrs, buriedUntil: nextDayStartMs })
          );
          buryStmt.run(updatedSibData, now, sib.id);
          buriedSiblings.push({
            cardId: sib.id,
            previousBuriedUntil: prevBuried,
            appliedBuriedUntil: nextDayStartMs,
          });
        }
      }

      const updated = this.getFlashcard(db, payload.cardId);
      if (!updated) throw new Error(`复习后卡片读取失败：${payload.cardId}`);
      return {
        ...updated,
        isInSessionStep: leechAutoSuspended ? false : isInSessionStep,
        leechTriggered,
        leechAutoSuspended,
        ...(buriedSiblings.length > 0
          ? { buriedSiblingIds: buriedSiblings.map(item => item.cardId) }
          : {}),
        undo: {
          cardId: row.id,
          reviewId,
          ...(leechAutoSuspended ? { leechAutoSuspended: true } : {}),
          ...(buriedSiblings.length > 0 ? { buriedSiblings } : {}),
          previous: {
            memoryStability: row.memory_stability,
            memoryDifficulty: row.memory_difficulty,
            dueTime: row.due_time,
            lastReviewTime: row.last_review_time,
            reviewCount: row.review_count,
            status: row.status as Flashcard["status"],
            srs: previousSrs,
          },
        },
      };
    })();
    if (result) this.changed(db, ctx);
    return result;
  }

  /**
   * 仅撤销凭据指向的最新评分；校验、删除记录与恢复排期（含学习步状态）在同一事务中完成。
   */
  static undoReview(
    db: Database.Database,
    payload: FlashcardUndoReviewPayload,
    ctx: CommandContext = fallbackCommandContext
  ): FlashcardUndoReviewResult | null {
    const { previous } = payload;
    const undo = db.transaction(() => {
      const row = db.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(payload.cardId) as
        | CardRow
        | undefined;
      if (!row) return null;
      const latest = db
        .prepare(
          `SELECT id, review_time, stability, difficulty FROM flashcard_reviews
         WHERE card_id = ? ORDER BY id DESC LIMIT 1`
        )
        .get(payload.cardId) as
        | { id: number; review_time: number; stability: number; difficulty: number }
        | undefined;
      if (
        !latest ||
        latest.id !== payload.reviewId ||
        row.review_count !== previous.reviewCount + 1 ||
        row.last_review_time !== latest.review_time ||
        row.memory_stability !== latest.stability ||
        row.memory_difficulty !== latest.difficulty ||
        (row.status === "suspended" && !payload.leechAutoSuspended)
      ) {
        throw new Error("评分记录已变化，无法撤销");
      }
      const existingData = this.parseJSON<Record<string, unknown>>(row.data, {});
      const restoredSrs = previous.srs ?? { learning: null, lapses: 0 };
      const nextData = JSON.stringify(withCardSrs(existingData, restoredSrs));
      db.prepare(`DELETE FROM flashcard_reviews WHERE id = ? AND card_id = ?`).run(
        payload.reviewId,
        payload.cardId
      );
      db.prepare(
        `UPDATE flashcards SET
          due_time = ?,
          last_review_time = ?,
          review_count = ?,
          memory_stability = ?,
          memory_difficulty = ?,
          status = ?,
          data = ?,
          update_time = ?
         WHERE id = ?`
      ).run(
        previous.dueTime,
        previous.lastReviewTime,
        previous.reviewCount,
        previous.memoryStability,
        previous.memoryDifficulty,
        previous.status,
        nextData,
        Date.now(),
        payload.cardId
      );
      if (payload.buriedSiblings?.length) {
        const restoreSibStmt = db.prepare(
          `UPDATE flashcards SET data = ?, update_time = ? WHERE id = ?`
        );
        const nowRestore = Date.now();
        for (const item of payload.buriedSiblings) {
          const sibRow = db.prepare(`SELECT data FROM flashcards WHERE id = ?`).get(item.cardId) as
            | { data: string }
            | undefined;
          if (!sibRow) continue;
          const sibData = this.parseJSON<Record<string, unknown>>(sibRow.data, {});
          const sibSrs = extractCardSrs(sibData);
          if (
            item.appliedBuriedUntil === undefined ||
            sibSrs.buriedUntil !== item.appliedBuriedUntil
          )
            continue;
          const nextSibData = JSON.stringify(
            withCardSrs(sibData, { ...sibSrs, buriedUntil: item.previousBuriedUntil })
          );
          restoreSibStmt.run(nextSibData, nowRestore, item.cardId);
        }
      }
      const card = this.getFlashcard(db, payload.cardId);
      if (!card) throw new Error("撤销后卡片读取失败");
      const siblings = this.getFlashcardsByIds(db, {
        cardIds: payload.buriedSiblings?.map(item => item.cardId) ?? [],
      });
      return { card, siblings };
    });
    const result = undo();
    if (result) this.changed(db, ctx);
    return result;
  }

  /** 重置单卡记忆进度为新卡，保留复习历史记录并返回快照供 Toast 撤销 */
  static resetCardProgress(
    db: Database.Database,
    cardId: number,
    ctx: CommandContext = fallbackCommandContext
  ): FlashcardResetProgressResult | null {
    const result = db.transaction(() => {
      const row = db.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(cardId) as
        | CardRow
        | undefined;
      if (!row) return null;
      const existingData = this.parseJSON<Record<string, unknown>>(row.data, {});
      const previous: FlashcardProgressSnapshot = {
        resetToken: randomUUID(),
        cardId: row.id,
        memoryStability: row.memory_stability,
        memoryDifficulty: row.memory_difficulty,
        dueTime: row.due_time,
        lastReviewTime: row.last_review_time,
        reviewCount: row.review_count,
        status: row.status as Flashcard["status"],
        srs: extractCardSrs(existingData),
      };
      const now = Date.now();
      const nextData = JSON.stringify(
        withCardSrs(existingData, { learning: null, lapses: 0, resetToken: previous.resetToken })
      );
      db.prepare(
        `UPDATE flashcards SET
          due_time = ?,
          last_review_time = NULL,
          review_count = 0,
          memory_stability = NULL,
          memory_difficulty = NULL,
          status = 'new',
          data = ?,
          update_time = ?
         WHERE id = ?`
      ).run(now, nextData, now, cardId);
      const updated = this.getFlashcard(db, cardId);
      if (!updated) return null;
      return { card: updated, previous };
    })();
    if (result) this.changed(db, ctx);
    return result;
  }

  /** 撤销重置记忆进度，回写原快照 */
  static restoreCardProgress(
    db: Database.Database,
    snapshot: FlashcardProgressSnapshot,
    ctx: CommandContext = fallbackCommandContext
  ): Flashcard | null {
    const result = db.transaction(() => {
      const row = db.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(snapshot.cardId) as
        | CardRow
        | undefined;
      if (!row) return null;
      const existingData = this.parseJSON<Record<string, unknown>>(row.data, {});
      if (
        !snapshot.resetToken ||
        extractCardSrs(existingData).resetToken !== snapshot.resetToken ||
        row.status !== "new" ||
        row.review_count !== 0 ||
        row.last_review_time != null
      ) {
        throw new Error("卡片进度已变化，无法撤销重置");
      }
      const nextData = JSON.stringify(withCardSrs(existingData, snapshot.srs));
      db.prepare(
        `UPDATE flashcards SET
          due_time = ?,
          last_review_time = ?,
          review_count = ?,
          memory_stability = ?,
          memory_difficulty = ?,
          status = ?,
          data = ?,
          update_time = ?
         WHERE id = ?`
      ).run(
        snapshot.dueTime,
        snapshot.lastReviewTime,
        snapshot.reviewCount,
        snapshot.memoryStability,
        snapshot.memoryDifficulty,
        snapshot.status,
        nextData,
        Date.now(),
        snapshot.cardId
      );
      return this.getFlashcard(db, snapshot.cardId);
    })();
    if (result) this.changed(db, ctx);
    return result;
  }

  /** 今日搁置单卡（或取消搁置 buriedUntil=null） */
  static buryCard(
    db: Database.Database,
    payload: { cardId: number; buriedUntil: number | null },
    ctx: CommandContext = fallbackCommandContext
  ): FlashcardBuryResult | null {
    const result = db.transaction(() => {
      const row = db.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(payload.cardId) as
        | CardRow
        | undefined;
      if (!row) return null;
      const existingData = this.parseJSON<Record<string, unknown>>(row.data, {});
      const prevSrs = extractCardSrs(existingData);
      const previousBuriedUntil = prevSrs.buriedUntil ?? null;
      const nextData = JSON.stringify(
        withCardSrs(existingData, {
          ...prevSrs,
          buriedUntil: payload.buriedUntil ?? undefined,
          resetToken: undefined,
        })
      );
      db.prepare(`UPDATE flashcards SET data = ?, update_time = ? WHERE id = ?`).run(
        nextData,
        Date.now(),
        payload.cardId
      );
      const updated = this.getFlashcard(db, payload.cardId);
      if (!updated) return null;
      return { card: updated, previousBuriedUntil };
    })();
    if (result) this.changed(db, ctx);
    return result;
  }

  /** 批量取消今日搁置（支持按卡片 ID 或卡组 ID 集合） */
  static unburyCards(
    db: Database.Database,
    payload: { cardIds?: number[]; deckIds?: number[] },
    ctx: CommandContext = fallbackCommandContext
  ): number {
    const count = db.transaction(() => {
      let rows: Array<{ id: number; data: string }> = [];
      if (payload.cardIds !== undefined) {
        if (!payload.cardIds.length) return 0;
        const placeholders = payload.cardIds.map(() => "?").join(",");
        rows = db
          .prepare(`SELECT id, data FROM flashcards WHERE id IN (${placeholders})`)
          .all(...payload.cardIds) as Array<{ id: number; data: string }>;
      } else if (payload.deckIds !== undefined) {
        if (!payload.deckIds.length) return 0;
        const placeholders = payload.deckIds.map(() => "?").join(",");
        rows = db
          .prepare(`SELECT id, data FROM flashcards WHERE deck_id IN (${placeholders})`)
          .all(...payload.deckIds) as Array<{ id: number; data: string }>;
      } else {
        rows = db
          .prepare(
            `SELECT id, data FROM flashcards WHERE json_extract(data, '$.srs.buriedUntil') IS NOT NULL`
          )
          .all() as Array<{ id: number; data: string }>;
      }
      const now = Date.now();
      const stmt = db.prepare(`UPDATE flashcards SET data = ?, update_time = ? WHERE id = ?`);
      let changed = 0;
      for (const row of rows) {
        const existingData = this.parseJSON<Record<string, unknown>>(row.data, {});
        const prevSrs = extractCardSrs(existingData);
        if (prevSrs.buriedUntil == null) continue;
        const nextData = JSON.stringify(
          withCardSrs(existingData, { ...prevSrs, buriedUntil: undefined, resetToken: undefined })
        );
        stmt.run(nextData, now, row.id);
        changed += 1;
      }
      return changed;
    })();
    if (count > 0) this.changed(db, ctx);
    return count;
  }

  /** 手动改期（单卡或批量），返回改期前快照供 Toast 撤销 */
  static rescheduleCards(
    db: Database.Database,
    payload: { cardIds: number[]; days: number; syncStability?: boolean },
    ctx: CommandContext = fallbackCommandContext
  ): FlashcardRescheduleResult {
    const result = db.transaction(() => {
      const uniqueIds = [...new Set(payload.cardIds)].filter(id => Number.isInteger(id) && id > 0);
      if (uniqueIds.length === 0) return { cards: [], previous: [] };
      const globalConfig = this.getScheduleConfig(db);
      const deckMetaCache = new Map<number, Record<string, unknown> | null>();
      const getDeckConfig = (deckId: number) => {
        if (!deckMetaCache.has(deckId)) {
          const deckRow = db
            .prepare(`SELECT meta FROM flashcard_decks WHERE id = ?`)
            .get(deckId) as { meta: string | null } | undefined;
          deckMetaCache.set(
            deckId,
            this.parseJSON<Record<string, unknown> | null>(deckRow?.meta, null)
          );
        }
        return resolveDeckSchedule(globalConfig, deckMetaCache.get(deckId));
      };

      const now = Date.now();
      const previous: FlashcardProgressSnapshot[] = [];
      const updatedCards: Flashcard[] = [];
      const updateStmt = db.prepare(
        `UPDATE flashcards SET
          due_time = ?,
          memory_stability = ?,
          memory_difficulty = ?,
          status = ?,
          data = ?,
          update_time = ?
         WHERE id = ?`
      );

      for (const cardId of uniqueIds) {
        const row = db.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(cardId) as
          | CardRow
          | undefined;
        if (!row) continue;
        const existingData = this.parseJSON<Record<string, unknown>>(row.data, {});
        const prevSrs = extractCardSrs(existingData);
        const token = randomUUID();
        previous.push({
          resetToken: token,
          cardId: row.id,
          memoryStability: row.memory_stability,
          memoryDifficulty: row.memory_difficulty,
          dueTime: row.due_time,
          lastReviewTime: row.last_review_time,
          reviewCount: row.review_count,
          status: row.status as Flashcard["status"],
          srs: prevSrs,
        });
        const config = getDeckConfig(row.deck_id);
        const outcome = computeRescheduleOutcome(
          {
            status: (row.status || "new") as Flashcard["status"],
            memoryStability: row.memory_stability,
            memoryDifficulty: row.memory_difficulty,
            reviewCount: row.review_count,
            data: existingData,
          },
          payload.days,
          now,
          config,
          Boolean(payload.syncStability)
        );
        const nextData = JSON.stringify(
          withCardSrs(existingData, { ...outcome.srs, resetToken: token })
        );
        updateStmt.run(
          outcome.dueTime,
          outcome.memoryStability,
          outcome.memoryDifficulty,
          outcome.status,
          nextData,
          now,
          cardId
        );
        const card = this.getFlashcard(db, cardId);
        if (card) updatedCards.push(card);
      }

      return { cards: updatedCards, previous };
    })();
    if (result.cards.length > 0) this.changed(db, ctx);
    return result;
  }

  /** 撤销手动改期（单卡或批量），校验 token 防覆盖后续并发复习 */
  static restoreRescheduledCards(
    db: Database.Database,
    snapshots: FlashcardProgressSnapshot[],
    ctx: CommandContext = fallbackCommandContext
  ): Flashcard[] {
    const restored = db.transaction(() => {
      const out: Flashcard[] = [];
      const now = Date.now();
      const stmt = db.prepare(
        `UPDATE flashcards SET
          due_time = ?,
          last_review_time = ?,
          review_count = ?,
          memory_stability = ?,
          memory_difficulty = ?,
          status = ?,
          data = ?,
          update_time = ?
         WHERE id = ?`
      );
      for (const snap of snapshots) {
        const row = db.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(snap.cardId) as
          | CardRow
          | undefined;
        if (!row) continue;
        const existingData = this.parseJSON<Record<string, unknown>>(row.data, {});
        if (!snap.resetToken || extractCardSrs(existingData).resetToken !== snap.resetToken) {
          continue;
        }
        const nextData = JSON.stringify(withCardSrs(existingData, snap.srs));
        stmt.run(
          snap.dueTime,
          snap.lastReviewTime,
          snap.reviewCount,
          snap.memoryStability,
          snap.memoryDifficulty,
          snap.status,
          nextData,
          now,
          snap.cardId
        );
        const card = this.getFlashcard(db, snap.cardId);
        if (card) out.push(card);
      }
      return out;
    })();
    if (restored.length > 0) this.changed(db, ctx);
    return restored;
  }

  /** 真实保留率统计（幼年/成熟 × 7d/30d/all）与近 7 天错题 ID */
  static getRetentionStats(
    db: Database.Database,
    params: { deckIds?: number[] } = {}
  ): FlashcardRetentionStats {
    const rows = db
      .prepare(
        `SELECT card_id AS cardId, deck_id AS deckId, rating, review_time AS reviewTime, interval,
           CASE WHEN json_valid(notes) THEN
             CASE WHEN json_extract(notes, '$.type') = 'tau.flashcard-review'
               AND json_extract(notes, '$.usage') IN ('new', 'review', 'learning')
               THEN json_extract(notes, '$.usage') ELSE 'legacy' END
             ELSE 'legacy' END AS usageKind
         FROM flashcard_reviews
         ORDER BY card_id ASC, review_time ASC, id ASC`
      )
      .all() as Array<{
      cardId: number;
      deckId: number;
      rating: string;
      reviewTime: number;
      interval: number;
      usageKind: "new" | "review" | "learning" | "legacy";
    }>;
    const scope = params.deckIds?.length ? new Set(params.deckIds) : undefined;
    return computeTrueRetention(rows, Date.now(), scope);
  }

  /** 按 siblingGroupId 查询同源子卡（分组 Cloze / 双向正反卡） */
  static listSiblings(db: Database.Database, siblingGroupId: string): Flashcard[] {
    const trimmed = siblingGroupId?.trim();
    if (!trimmed) return [];
    const rows = db
      .prepare(`SELECT * FROM flashcards WHERE data LIKE ? ORDER BY id ASC`)
      .all(`%${trimmed}%`) as CardRow[];
    const matched = rows.filter(row => {
      const data = this.parseJSON<Record<string, unknown>>(row.data, {});
      return extractSiblingGroupId(data) === trimmed;
    });
    if (matched.length === 0) return [];
    const refsByCard = this.getReferencesByCardIds(
      db,
      matched.map(r => r.id),
      false
    );
    return matched.map(row => this.mapCardRow(row, refsByCard[row.id] ?? []));
  }

  /** 读取结构化出处锚点对应的原处块及前后语境（供复习翻面抽屉即时展示） */
  static getSourceBlockContext(
    db: Database.Database,
    anchor: FlashcardSourceAnchor
  ): FlashcardSourceContextSnippet {
    const locationLabel = formatSourceAnchorLocation(anchor) || undefined;
    const fallback: FlashcardSourceContextSnippet = {
      title: anchor.title,
      locationLabel,
      hitBlock: anchor.excerpt,
    };

    const readContentBlocks = (
      contentId: number,
      blockIndex?: number
    ): FlashcardSourceContextSnippet | null => {
      const content = ContentTable.getContentById(db, contentId);
      const nodes = content?.content;
      if (!Array.isArray(nodes) || nodes.length === 0) return null;
      if (
        blockIndex != null &&
        (!Number.isSafeInteger(blockIndex) || blockIndex < 0 || blockIndex >= nodes.length)
      )
        return null;
      const idx = blockIndex ?? 0;
      const textOf = (i: number) =>
        i >= 0 && i < nodes.length ? this.extractPlainText([nodes[i]], " ").trim() : "";
      const prevBlock = textOf(idx - 1) || undefined;
      const hitBlock = textOf(idx) || anchor.excerpt;
      const nextBlock = textOf(idx + 1) || undefined;
      return {
        title: anchor.title,
        locationLabel: locationLabel ?? `#${idx + 1}`,
        prevBlock,
        hitBlock,
        nextBlock,
      };
    };

    try {
      if (anchor.kind === "entity") {
        const tableMap: Record<typeof anchor.entityKind, string> = {
          card: "cards",
          article: "articles",
          "project-item": "project_item",
          "diary-moment": "diary_segments",
          "video-note-item": "video_note_item",
          "audio-note-item": "audio_note_entries",
        };
        const table = tableMap[anchor.entityKind];
        const row = db
          .prepare(`SELECT content_id FROM ${table} WHERE id = ?`)
          .get(anchor.entityId) as { content_id?: number } | undefined;
        if (row?.content_id) {
          return readContentBlocks(row.content_id, anchor.block) ?? fallback;
        }
        return fallback;
      }

      if (anchor.kind === "material") {
        if (anchor.materialKind === "pdf-annotation") {
          const row = db
            .prepare(`SELECT page_num, annotation_payload, notes FROM pdf_annotations WHERE id = ?`)
            .get(anchor.materialId) as
            | { page_num: number; annotation_payload: string; notes: string }
            | undefined;
          if (row) {
            const payload = this.parseJSON<Record<string, unknown>>(row.annotation_payload, {});
            const custom = payload.custom as { text?: string } | undefined;
            const selected = typeof custom?.text === "string" ? custom.text.trim() : "";
            const notes = this.parseJSON<Array<{ note?: Descendant[] }>>(row.notes, []);
            const noteText = Array.isArray(notes)
              ? notes
                  .map(note =>
                    Array.isArray(note.note) ? this.extractPlainText(note.note, " ") : ""
                  )
                  .filter(Boolean)
                  .join("\n")
              : "";
            return {
              title: anchor.title,
              locationLabel: row.page_num > 0 ? `P${row.page_num}` : locationLabel,
              hitBlock: selected || anchor.excerpt,
              nextBlock: noteText || undefined,
            };
          }
          return fallback;
        }
        if (anchor.materialKind === "web-clip") {
          const row = db
            .prepare(`SELECT content_id FROM web_clip WHERE id = ?`)
            .get(anchor.materialId) as { content_id?: number } | undefined;
          if (row?.content_id) {
            return readContentBlocks(row.content_id, 0) ?? fallback;
          }
          return fallback;
        }
      }
    } catch (error) {
      log.warn("[FlashcardTable] getSourceBlockContext fallback", error);
    }

    return fallback;
  }

  /** 只读薄弱点诊断聚合：真实保留率 + Top 水蛭卡 + 近 N 天高频错题 + 薄弱标签 */
  static getDiagnosis(
    db: Database.Database,
    params: { deckId?: number; windowDays?: number } = {}
  ): FlashcardDiagnosisReport {
    const decks = this.listDecks(db);
    const decksById = new Map(decks.map(d => [d.id, d]));
    const globalConfig = this.getScheduleConfig(db);
    const windowDays = Math.min(365, Math.max(7, Math.floor(params.windowDays ?? 30)));
    const scopeDeck = params.deckId !== undefined ? decksById.get(params.deckId) : null;
    if (params.deckId !== undefined && !scopeDeck)
      throw new Error("FLASHCARD_NOT_FOUND: 卡组不存在");
    const scopeDeckIds = scopeDeck ? getDeckSubtreeIds(decks, scopeDeck.id) : undefined;
    const scopeSet = scopeDeckIds ? new Set(scopeDeckIds) : null;

    const retention = this.getRetentionStats(db, scopeDeckIds ? { deckIds: scopeDeckIds } : {});
    const scopeConfig = scopeDeck
      ? resolveDeckSchedule(globalConfig, scopeDeck.meta)
      : globalConfig;

    const allCards = db
      .prepare(
        `SELECT id, deck_id, type, prompt, data, tags, status, review_count, memory_stability
         FROM flashcards`
      )
      .all() as Array<{
      id: number;
      deck_id: number;
      type: string;
      prompt: string;
      data: string;
      tags: string;
      status: string;
      review_count: number;
      memory_stability: number | null;
    }>;

    const cardMetaById = new Map<
      number,
      {
        deckId: number;
        deckName: string;
        type: Flashcard["type"];
        promptPreview: string;
        lapses: number;
        reviewCount: number;
        stability: number | null;
        status: Flashcard["status"];
        tags: string[];
        sourceAnchor: FlashcardSourceAnchor | null;
      }
    >();
    const leeches: FlashcardDiagnosisLeechItem[] = [];
    const tagStats = new Map<string, { wrongCount: number; leechCount: number }>();

    for (const row of allCards) {
      if (scopeSet && !scopeSet.has(row.deck_id)) continue;
      const deck = decksById.get(row.deck_id);
      const deckCfg = deck ? resolveDeckSchedule(globalConfig, deck.meta) : globalConfig;
      const data = this.parseJSON<Record<string, unknown>>(row.data, {});
      const srs = extractCardSrs(data);
      const tags = this.parseJSON<string[]>(row.tags, []);
      const promptNodes = this.parseJSON<Descendant[]>(row.prompt, []);
      const promptPreview = this.extractPlainText(promptNodes, "＿＿").slice(0, 180);
      const sourceAnchor = extractSourceAnchor(data);
      const deckName = deck?.name ?? `#${row.deck_id}`;
      const meta = {
        deckId: row.deck_id,
        deckName,
        type: row.type as Flashcard["type"],
        promptPreview,
        lapses: srs.lapses,
        reviewCount: row.review_count,
        stability: row.memory_stability,
        status: row.status as Flashcard["status"],
        tags,
        sourceAnchor,
      };
      cardMetaById.set(row.id, meta);

      if (isCardLeech({ data }, deckCfg.leechThreshold)) {
        leeches.push({
          id: row.id,
          ...meta,
        });
        for (const tag of tags) {
          const cur = tagStats.get(tag) ?? { wrongCount: 0, leechCount: 0 };
          cur.leechCount += 1;
          tagStats.set(tag, cur);
        }
      }
    }

    leeches.sort((a, b) => b.lapses - a.lapses || a.id - b.id);

    const sinceMs = Date.now() - Math.min(windowDays, 14) * 86_400_000;
    const wrongRows = db
      .prepare(
        `SELECT card_id AS cardId, COUNT(*) AS wrongCount
         FROM flashcard_reviews
         WHERE rating = 'hard' AND review_time >= ?
           AND card_id IN (SELECT id FROM flashcards WHERE status != 'suspended'${scopeDeckIds ? ` AND deck_id IN (${scopeDeckIds.map(() => "?").join(",")})` : ""})
         GROUP BY card_id
         ORDER BY wrongCount DESC, MAX(review_time) DESC
         LIMIT 30`
      )
      .all(sinceMs, ...(scopeDeckIds ?? [])) as Array<{ cardId: number; wrongCount: number }>;

    const recentWrongCards: FlashcardDiagnosisReport["recentWrongCards"] = [];
    for (const wr of wrongRows) {
      const meta = cardMetaById.get(wr.cardId);
      if (!meta || meta.status === "suspended") continue;
      recentWrongCards.push({
        id: wr.cardId,
        deckId: meta.deckId,
        deckName: meta.deckName,
        promptPreview: meta.promptPreview,
        wrongCount: wr.wrongCount,
        lapses: meta.lapses,
      });
      for (const tag of meta.tags) {
        const cur = tagStats.get(tag) ?? { wrongCount: 0, leechCount: 0 };
        cur.wrongCount += wr.wrongCount;
        tagStats.set(tag, cur);
      }
    }

    const weakTags = [...tagStats.entries()]
      .map(([tag, counts]) => ({ tag, ...counts }))
      .sort((a, b) => b.wrongCount + b.leechCount * 2 - (a.wrongCount + a.leechCount * 2))
      .slice(0, 10);

    return {
      scopeDeckId: scopeDeck?.id ?? null,
      scopeDeckName: scopeDeck?.name ?? null,
      windowDays,
      targetRetention: scopeConfig.desiredRetention,
      retention,
      leechThreshold: scopeConfig.leechThreshold,
      leeches: leeches.slice(0, 15),
      recentWrongCardIds: recentWrongCards.map(c => c.id),
      recentWrongCards: recentWrongCards.slice(0, 15),
      weakTags,
    };
  }

  /**
   * AI 制卡可选语义向量去重层：当用户已配置本地或插件嵌入模型时实时计算候选卡与目标子树已有卡的余弦相似度，
   * 未配置或推理不可用时静默返回空映射，由前端自动回退纯词面去重，不引入任何新表或阻塞制卡流程。
   */
  static async computeSemanticDedup(
    db: Database.Database,
    params?: {
      candidates?: Array<{ id: string; text: string }>;
      existing?: Array<{ id: number; text: string }>;
    }
  ): Promise<Record<string, Record<number, number>>> {
    const candidates = (params?.candidates ?? [])
      .filter(
        c => typeof c?.id === "string" && typeof c?.text === "string" && c.text.trim().length > 0
      )
      .slice(0, 30);
    const existing = (params?.existing ?? [])
      .filter(
        e => typeof e?.id === "number" && typeof e?.text === "string" && e.text.trim().length > 0
      )
      .slice(0, 80);
    if (candidates.length === 0 || existing.length === 0) return {};

    try {
      const [
        { default: userSettingModule },
        { resolveEmbeddingConfig },
        { default: embeddingService },
      ] = await Promise.all([
        import("../user-setting"),
        import("../../utils/embedding-config"),
        import("../embedding-service"),
      ]);
      const setting = await userSettingModule.getSettingSnapshot();
      const config = resolveEmbeddingConfig(setting);
      if (!config) return {};

      const texts = [
        ...candidates.map(c => c.text.trim().slice(0, 400)),
        ...existing.map(e => e.text.trim().slice(0, 400)),
      ];
      const vectors = await embeddingService.embedTexts(config, texts, {
        databaseName: basename(db.name),
        task: "flashcard-dedup",
        interactive: true,
      });
      if (vectors.length !== texts.length) return {};

      const candVecs = vectors.slice(0, candidates.length);
      const exVecs = vectors.slice(candidates.length);

      const norms = (vecs: number[][]) =>
        vecs.map(v => Math.sqrt(v.reduce((acc, x) => acc + x * x, 0)));
      const candNorms = norms(candVecs);
      const exNorms = norms(exVecs);

      const scores: Record<string, Record<number, number>> = {};
      for (let i = 0; i < candidates.length; i++) {
        const na = candNorms[i];
        if (!na) continue;
        const va = candVecs[i];
        const row: Record<number, number> = {};
        for (let j = 0; j < existing.length; j++) {
          const nb = exNorms[j];
          if (!nb) continue;
          const vb = exVecs[j];
          const len = Math.min(va.length, vb.length);
          let dot = 0;
          for (let k = 0; k < len; k++) dot += va[k] * vb[k];
          const cos = Math.max(0, Math.min(1, dot / (na * nb)));
          if (cos >= 0.35) row[existing[j].id] = Number(cos.toFixed(4));
        }
        if (Object.keys(row).length > 0) {
          scores[candidates[i].id] = row;
        }
      }
      return scores;
    } catch (error) {
      log.debug("[FlashcardTable] Semantic dedup skipped (embedding unavailable)", error);
      return {};
    }
  }
}

export default FlashcardTable;
