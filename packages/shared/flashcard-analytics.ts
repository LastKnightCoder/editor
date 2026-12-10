/**
 * 闪卡学习诊断纯函数（真实保留率 + 7/30/90 天到期负荷预测），桌面与移动共用。
 *
 * 真实保留率（True Retention）口径：
 * - 仅统计跨天巩固阶段的评分（同一张卡上一次评分写入的间隔 ≥ 1 天），
 *   剔除新卡首评与同轮分钟级学习步，避免学习步重考失真。
 * - 前次间隔 < 21 天为幼年卡（young），≥ 21 天为成熟卡（mature）。
 * - 评分为 struggle / normal / easy 记为通过（pass），hard 记为遗忘（fail）。
 */

import { FSRS_DAY_MS } from "./fsrs-schedule";
import {
  DEFAULT_FLASHCARD_SCHEDULE,
  isCardBuried,
  studyDayBounds,
  type PlanCardLike,
} from "./flashcard-schedule";

export const MATURE_INTERVAL_MS = 21 * FSRS_DAY_MS;
export const MIN_RETENTION_SAMPLE = 10;

export interface RetentionBucket {
  pass: number;
  fail: number;
  total: number;
  /** 百分比整数（0..100），样本不足（< MIN_RETENTION_SAMPLE）时仍提供 raw 数值，是否展示由 UI 判断，或 total===0 返回 null */
  rate: number | null;
}

export interface RetentionWindowStats {
  young: RetentionBucket;
  mature: RetentionBucket;
  total: RetentionBucket;
}

export interface FlashcardRetentionStats {
  "7d": RetentionWindowStats;
  "30d": RetentionWindowStats;
  all: RetentionWindowStats;
  /** 近 7 天内评过「忘记（hard）」的不重复卡片 ID（供自定义学习「近期错题」使用） */
  recentWrongCardIds: number[];
}

export interface ReviewHistoryRow {
  cardId: number;
  deckId: number;
  rating: string;
  reviewTime: number;
  /** 本次评分后写入的下次间隔（毫秒） */
  interval: number;
  usageKind?: "new" | "review" | "learning" | "legacy";
}

function emptyBucket(): RetentionBucket {
  return { pass: 0, fail: 0, total: 0, rate: null };
}

function emptyWindow(): RetentionWindowStats {
  return { young: emptyBucket(), mature: emptyBucket(), total: emptyBucket() };
}

function finalizeBucket(bucket: RetentionBucket): RetentionBucket {
  const total = bucket.pass + bucket.fail;
  return {
    pass: bucket.pass,
    fail: bucket.fail,
    total,
    rate: total > 0 ? Math.round((bucket.pass / total) * 100) : null,
  };
}

function finalizeWindow(win: RetentionWindowStats): RetentionWindowStats {
  return {
    young: finalizeBucket(win.young),
    mature: finalizeBucket(win.mature),
    total: finalizeBucket(win.total),
  };
}

export function computeTrueRetention(
  rows: readonly ReviewHistoryRow[],
  nowMs: number,
  deckIds?: ReadonlySet<number>
): FlashcardRetentionStats {
  const cutoff7d = nowMs - 7 * FSRS_DAY_MS;
  const cutoff30d = nowMs - 30 * FSRS_DAY_MS;
  const win7 = emptyWindow();
  const win30 = emptyWindow();
  const winAll = emptyWindow();
  const recentWrong = new Set<number>();

  // 按卡片时间顺序回放，用上一次评分的 interval 判定本次是否为巩固态复习
  const byCard = new Map<number, ReviewHistoryRow[]>();
  for (const row of rows) {
    const list = byCard.get(row.cardId) ?? [];
    list.push(row);
    byCard.set(row.cardId, list);
  }

  for (const cardRows of byCard.values()) {
    cardRows.sort((a, b) => a.reviewTime - b.reviewTime);
    let prevIntervalMs: number | null = null;
    for (const row of cardRows) {
      const inScope = !deckIds || deckIds.has(row.deckId);
      if (inScope && row.rating === "hard" && row.reviewTime >= cutoff7d) {
        recentWrong.add(row.cardId);
      }

      if (
        inScope &&
        (row.usageKind == null || row.usageKind === "legacy" || row.usageKind === "review") &&
        prevIntervalMs != null &&
        prevIntervalMs >= FSRS_DAY_MS
      ) {
        const isPass =
          row.rating === "easy" || row.rating === "normal" || row.rating === "struggle";
        const isFail = row.rating === "hard";
        if (isPass || isFail) {
          const isMature = prevIntervalMs >= MATURE_INTERVAL_MS;
          const record = (win: RetentionWindowStats) => {
            const target = isMature ? win.mature : win.young;
            if (isPass) {
              target.pass += 1;
              win.total.pass += 1;
            } else {
              target.fail += 1;
              win.total.fail += 1;
            }
          };
          record(winAll);
          if (row.reviewTime >= cutoff30d) record(win30);
          if (row.reviewTime >= cutoff7d) record(win7);
        }
      }
      prevIntervalMs = row.interval;
    }
  }

  return {
    "7d": finalizeWindow(win7),
    "30d": finalizeWindow(win30),
    all: finalizeWindow(winAll),
    recentWrongCardIds: [...recentWrong],
  };
}

/** 计算未来 N 天（7 / 30 / 90）每个学习日的到期复习量，逾期卡归入第 0 天 */
export function buildDueForecast(
  cards: readonly PlanCardLike[],
  nowMs: number,
  days: number,
  dayCutoffHour: number = DEFAULT_FLASHCARD_SCHEDULE.dayCutoffHour
): number[] {
  const count = Math.max(1, Math.min(365, Math.round(days)));
  const buckets = new Array<number>(count).fill(0);
  const { startMs } = studyDayBounds(nowMs, dayCutoffHour);
  const baseDate = new Date(startMs);
  const dayStarts: number[] = [];
  for (let i = 0; i <= count; i++) {
    dayStarts.push(
      new Date(
        baseDate.getFullYear(),
        baseDate.getMonth(),
        baseDate.getDate() + i,
        dayCutoffHour,
        0,
        0,
        0
      ).getTime()
    );
  }
  const horizonEnd = dayStarts[count];

  for (const card of cards) {
    if (card.status === "suspended" || isCardBuried(card, nowMs)) continue;
    if (card.dueTime >= horizonEnd) continue;
    if (card.dueTime < dayStarts[1]) {
      buckets[0] += 1;
      continue;
    }
    // 二分找落入的本地学习日（DST 切换日不漂移）
    let lo = 1;
    let hi = count;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (dayStarts[mid] <= card.dueTime) lo = mid + 1;
      else hi = mid;
    }
    const idx = Math.max(0, Math.min(count - 1, lo - 1));
    buckets[idx] += 1;
  }

  return buckets;
}
