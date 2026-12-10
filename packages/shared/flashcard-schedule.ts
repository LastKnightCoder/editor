/**
 * 闪卡 P0 调度配置、学习步骤状态机、学习日切点与每日限额预算（桌面与移动共用）。
 *
 * 设计契约：
 * - 学习步骤与遗忘重学步骤状态保存在卡片 `data.srs` 中，后端与移动端 Rust
 *   按同一套规则推进，保证两端同一张卡的调度结果一致且向后兼容旧库。
 * - 长间隔（≥ 1 天）可开启确定性 Fuzz（按 cardId + reviewCount 派生的整数哈希）
 *   并按学习日切点对齐到目标日起点，避免批量新卡同天扎堆且次日晨起整批释放。
 */

import {
  FSRS_DAY_MS,
  FSRS_DESIRED_RETENTION,
  clampRetention,
  fsrsElapsedDays,
  fsrsGradeOf,
  fsrsIntervalDays,
  fsrsIntervalMs,
  fsrsSchedule,
  fsrsStatusAfter,
  type FsrsMemoryState,
} from "./fsrs-schedule";

export const FLASHCARD_SCHEDULE_PREF_KEY = "flashcards.schedule";

export const MINUTE_MS = 60_000;

export type FlashcardQueueOrder = "review-first" | "mix" | "new-first";

export type FlashcardRatingKey = "hard" | "struggle" | "normal" | "easy";

export type FlashcardStatusKey = "new" | "learning" | "review" | "suspended";

export interface FlashcardScheduleConfig {
  dailyNewLimit: number;
  dailyReviewLimit: number;
  queueOrder: FlashcardQueueOrder;
  /** 本地时区学习日切点小时（0..12，默认 4 表示 04:00） */
  dayCutoffHour: number;
  /** 新卡学习步（分钟），空数组表示直接走 FSRS */
  learningStepsMinutes: number[];
  /** 遗忘重学步（分钟），空数组表示直接走 FSRS */
  relearnStepsMinutes: number[];
  /** FSRS-6 目标保留率（0.75..0.97） */
  desiredRetention: number;
  /** 是否为 ≥ 2.5 天间隔启用确定性微调抖动 */
  enableFuzz: boolean;
  /** 最大间隔上限（天） */
  maxIntervalDays: number;
  /** 无其他到期卡时，自动提前取出多少分钟内到期的学习卡 */
  learnAheadMinutes: number;
}

export type FlashcardDeckScheduleOverride = Partial<FlashcardScheduleConfig>;

export interface FlashcardLearningState {
  kind: "new" | "relearn";
  stepIndex: number;
}

export interface FlashcardSrsState {
  learning: FlashcardLearningState | null;
  lapses: number;
  resetToken?: string;
  suspensionToken?: string;
  suspendedStatus?: "new" | "learning" | "review";
}

export interface FlashcardTodayUsage {
  /** 本学习日起点（毫秒） */
  dayStartMs: number;
  /** 下一学习日起点（毫秒） */
  nextDayStartMs: number;
  /** 全局今日已学新卡数 */
  totalNewStudied: number;
  /** 全局今日已复习旧卡数 */
  totalReviewed: number;
  /** 按卡组拆分的今日已学新卡数（键为 deckId 字符串或数字） */
  newByDeck: Record<number, number>;
  /** 按卡组拆分的今日已复习旧卡数 */
  reviewedByDeck: Record<number, number>;
}

export const DEFAULT_FLASHCARD_SCHEDULE: FlashcardScheduleConfig = {
  dailyNewLimit: 20,
  dailyReviewLimit: 200,
  queueOrder: "review-first",
  dayCutoffHour: 4,
  learningStepsMinutes: [1, 10],
  relearnStepsMinutes: [10],
  desiredRetention: FSRS_DESIRED_RETENTION,
  enableFuzz: true,
  maxIntervalDays: 365,
  learnAheadMinutes: 20,
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function normalizeSteps(value: unknown, fallback: number[]): number[] {
  if (!Array.isArray(value)) return [...fallback];
  const cleaned = value
    .map(v => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : NaN))
    .filter(v => Number.isFinite(v) && v >= 1 && v <= 1440)
    .slice(0, 6);
  return cleaned;
}

/** 解析逗号分隔的步长输入（如 "1m, 10m" 或 "1, 10"），返回分钟数组 */
export function parseStepsInput(raw: string): number[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const parts = trimmed.split(/[,，\s]+/).filter(Boolean);
  const out: number[] = [];
  for (const part of parts) {
    const match = /^(\d+(?:\.\d+)?)\s*(m|min|h|hr)?$/i.exec(part);
    if (!match) continue;
    const num = Number(match[1]);
    if (!Number.isFinite(num) || num <= 0) continue;
    const unit = (match[2] ?? "m").toLowerCase();
    const minutes = unit.startsWith("h") ? Math.round(num * 60) : Math.round(num);
    if (minutes >= 1 && minutes <= 1440) out.push(minutes);
  }
  return out.slice(0, 6);
}

export function formatStepsInput(steps: readonly number[]): string {
  return steps.map(m => (m >= 60 && m % 60 === 0 ? `${m / 60}h` : `${m}m`)).join(", ");
}

export function normalizeScheduleConfig(raw: unknown): FlashcardScheduleConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_FLASHCARD_SCHEDULE };
  }
  const obj = raw as Record<string, unknown>;
  const order = obj.queueOrder;
  return {
    dailyNewLimit: clampInt(obj.dailyNewLimit, DEFAULT_FLASHCARD_SCHEDULE.dailyNewLimit, 0, 500),
    dailyReviewLimit: clampInt(
      obj.dailyReviewLimit,
      DEFAULT_FLASHCARD_SCHEDULE.dailyReviewLimit,
      10,
      2000
    ),
    queueOrder:
      order === "review-first" || order === "mix" || order === "new-first"
        ? order
        : DEFAULT_FLASHCARD_SCHEDULE.queueOrder,
    dayCutoffHour: clampInt(obj.dayCutoffHour, DEFAULT_FLASHCARD_SCHEDULE.dayCutoffHour, 0, 12),
    learningStepsMinutes:
      obj.learningStepsMinutes !== undefined
        ? normalizeSteps(obj.learningStepsMinutes, DEFAULT_FLASHCARD_SCHEDULE.learningStepsMinutes)
        : [...DEFAULT_FLASHCARD_SCHEDULE.learningStepsMinutes],
    relearnStepsMinutes:
      obj.relearnStepsMinutes !== undefined
        ? normalizeSteps(obj.relearnStepsMinutes, DEFAULT_FLASHCARD_SCHEDULE.relearnStepsMinutes)
        : [...DEFAULT_FLASHCARD_SCHEDULE.relearnStepsMinutes],
    desiredRetention:
      typeof obj.desiredRetention === "number"
        ? Math.round(clampRetention(obj.desiredRetention) * 100) / 100
        : DEFAULT_FLASHCARD_SCHEDULE.desiredRetention,
    enableFuzz:
      typeof obj.enableFuzz === "boolean" ? obj.enableFuzz : DEFAULT_FLASHCARD_SCHEDULE.enableFuzz,
    maxIntervalDays: clampInt(
      obj.maxIntervalDays,
      DEFAULT_FLASHCARD_SCHEDULE.maxIntervalDays,
      30,
      36500
    ),
    learnAheadMinutes: clampInt(
      obj.learnAheadMinutes,
      DEFAULT_FLASHCARD_SCHEDULE.learnAheadMinutes,
      0,
      60
    ),
  };
}

export function normalizeDeckScheduleOverride(raw: unknown): FlashcardDeckScheduleOverride | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const out: FlashcardDeckScheduleOverride = {};
  if (typeof obj.dailyNewLimit === "number" && Number.isFinite(obj.dailyNewLimit)) {
    out.dailyNewLimit = clampInt(
      obj.dailyNewLimit,
      DEFAULT_FLASHCARD_SCHEDULE.dailyNewLimit,
      0,
      500
    );
  }
  if (typeof obj.dailyReviewLimit === "number" && Number.isFinite(obj.dailyReviewLimit)) {
    out.dailyReviewLimit = clampInt(
      obj.dailyReviewLimit,
      DEFAULT_FLASHCARD_SCHEDULE.dailyReviewLimit,
      10,
      2000
    );
  }
  if (
    obj.queueOrder === "review-first" ||
    obj.queueOrder === "mix" ||
    obj.queueOrder === "new-first"
  ) {
    out.queueOrder = obj.queueOrder;
  }
  if (typeof obj.dayCutoffHour === "number" && Number.isFinite(obj.dayCutoffHour)) {
    out.dayCutoffHour = clampInt(
      obj.dayCutoffHour,
      DEFAULT_FLASHCARD_SCHEDULE.dayCutoffHour,
      0,
      12
    );
  }
  if (Array.isArray(obj.learningStepsMinutes)) {
    out.learningStepsMinutes = normalizeSteps(
      obj.learningStepsMinutes,
      DEFAULT_FLASHCARD_SCHEDULE.learningStepsMinutes
    );
  }
  if (Array.isArray(obj.relearnStepsMinutes)) {
    out.relearnStepsMinutes = normalizeSteps(
      obj.relearnStepsMinutes,
      DEFAULT_FLASHCARD_SCHEDULE.relearnStepsMinutes
    );
  }
  if (typeof obj.desiredRetention === "number" && Number.isFinite(obj.desiredRetention)) {
    out.desiredRetention = Math.round(clampRetention(obj.desiredRetention) * 100) / 100;
  }
  if (typeof obj.enableFuzz === "boolean") {
    out.enableFuzz = obj.enableFuzz;
  }
  if (typeof obj.maxIntervalDays === "number" && Number.isFinite(obj.maxIntervalDays)) {
    out.maxIntervalDays = clampInt(
      obj.maxIntervalDays,
      DEFAULT_FLASHCARD_SCHEDULE.maxIntervalDays,
      30,
      36500
    );
  }
  if (typeof obj.learnAheadMinutes === "number" && Number.isFinite(obj.learnAheadMinutes)) {
    out.learnAheadMinutes = clampInt(
      obj.learnAheadMinutes,
      DEFAULT_FLASHCARD_SCHEDULE.learnAheadMinutes,
      0,
      60
    );
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function extractDeckScheduleOverride(meta: unknown): FlashcardDeckScheduleOverride | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  return normalizeDeckScheduleOverride((meta as Record<string, unknown>).schedule);
}

export function resolveDeckSchedule(
  globalConfig: FlashcardScheduleConfig,
  deckMeta: unknown
): FlashcardScheduleConfig {
  const override = extractDeckScheduleOverride(deckMeta);
  if (!override) return globalConfig;
  return normalizeScheduleConfig({ ...globalConfig, ...override });
}

export function extractCardSrs(data: unknown): FlashcardSrsState {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { learning: null, lapses: 0 };
  }
  const srs = (data as Record<string, unknown>).srs;
  if (!srs || typeof srs !== "object" || Array.isArray(srs)) {
    return { learning: null, lapses: 0 };
  }
  const record = srs as Record<string, unknown>;
  const lapses = clampInt(record.lapses, 0, 0, 100_000);
  const rawLearning = record.learning;
  let learning: FlashcardLearningState | null = null;
  if (rawLearning && typeof rawLearning === "object" && !Array.isArray(rawLearning)) {
    const lr = rawLearning as Record<string, unknown>;
    if (lr.kind === "new" || lr.kind === "relearn") {
      learning = {
        kind: lr.kind,
        stepIndex: clampInt(lr.stepIndex, 0, 0, 20),
      };
    }
  }
  return {
    learning,
    lapses,
    ...(typeof record.resetToken === "string" ? { resetToken: record.resetToken } : {}),
    ...(typeof record.suspensionToken === "string"
      ? { suspensionToken: record.suspensionToken }
      : {}),
    ...(record.suspendedStatus === "new" ||
    record.suspendedStatus === "learning" ||
    record.suspendedStatus === "review"
      ? { suspendedStatus: record.suspendedStatus }
      : {}),
  };
}

export function withCardSrs<T extends Record<string, unknown>>(
  data: T | null | undefined,
  srs: FlashcardSrsState
): T & { srs: FlashcardSrsState } {
  const base = data && typeof data === "object" && !Array.isArray(data) ? data : ({} as T);
  return {
    ...base,
    srs: {
      learning: srs.learning ? { ...srs.learning } : null,
      lapses: Math.max(0, Math.round(srs.lapses)),
      ...(srs.resetToken ? { resetToken: srs.resetToken } : {}),
      ...(srs.suspensionToken ? { suspensionToken: srs.suspensionToken } : {}),
      ...(srs.suspendedStatus ? { suspendedStatus: srs.suspendedStatus } : {}),
    },
  };
}

export function resumedCardStatus(card: {
  reviewCount: number;
  memoryStability: number | null;
  data?: unknown;
}): FlashcardStatusKey {
  const srs = extractCardSrs(card.data);
  if (srs.suspendedStatus) return srs.suspendedStatus;
  if (srs.learning) return "learning";
  if (card.reviewCount === 0 || card.memoryStability == null) return "new";
  return card.memoryStability >= 1 ? "review" : "learning";
}

export function cardSuspensionPatch(
  card: {
    status: FlashcardStatusKey;
    reviewCount: number;
    memoryStability: number | null;
    data?: unknown;
  },
  suspended: boolean
): { status: FlashcardStatusKey; suspensionToken?: string } {
  return suspended
    ? { status: "suspended" }
    : {
        status: resumedCardStatus(card),
        suspensionToken: extractCardSrs(card.data).suspensionToken,
      };
}

/** 计算给定时刻所属的本地学习日边界（[startMs, nextStartMs)） */
export function studyDayBounds(
  nowMs: number,
  dayCutoffHour: number = DEFAULT_FLASHCARD_SCHEDULE.dayCutoffHour
): { startMs: number; nextStartMs: number } {
  const cutoff = clampInt(dayCutoffHour, DEFAULT_FLASHCARD_SCHEDULE.dayCutoffHour, 0, 12);
  const d = new Date(nowMs);
  const todayCutoff = new Date(d.getFullYear(), d.getMonth(), d.getDate(), cutoff, 0, 0, 0);
  if (nowMs < todayCutoff.getTime()) {
    const prevCutoff = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, cutoff, 0, 0, 0);
    return { startMs: prevCutoff.getTime(), nextStartMs: todayCutoff.getTime() };
  }
  const nextCutoff = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, cutoff, 0, 0, 0);
  return { startMs: todayCutoff.getTime(), nextStartMs: nextCutoff.getTime() };
}

// 与 FSRS 记忆参数采用相同的八位小数精度，阈值判断前消除数学库的末位误差。
function normalizeIntervalDays(days: number): number {
  return Math.round(days * 100_000_000) / 100_000_000;
}

/**
 * 确定性 Fuzz（两端共用同一整数混合公式，保证 TS 与 Rust 输出逐值对齐）：
 * 仅对 ≥ 2.5 天间隔生效，最大幅度 ±5% 且不超过 ±7 天。
 */
export function applyDeterministicFuzz(
  intervalDays: number,
  seed: number,
  maxIntervalDays: number
): number {
  intervalDays = normalizeIntervalDays(intervalDays);
  if (intervalDays < 2.5) return intervalDays;
  const maxDelta = Math.min(7, Math.max(1, Math.round(intervalDays * 0.05)));
  // 无符号 32 位哈希（与 Rust u32::wrapping_mul / xor 同式）
  let x = (Math.trunc(seed) >>> 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  const span = maxDelta * 2 + 1;
  const offset = (x % span) - maxDelta;
  const rounded = Math.max(1, Math.round(intervalDays) + offset);
  return Math.min(maxIntervalDays, rounded);
}

/** 长间隔（≥ 1 天）按学习日切点对齐到目标学习日起点，保证次日晨起整批释放 */
export function alignDueToStudyDay(
  nowMs: number,
  intervalDays: number,
  dayCutoffHour: number
): { dueTime: number; intervalMs: number } {
  const wholeDays = Math.max(1, Math.round(normalizeIntervalDays(intervalDays)));
  const { startMs } = studyDayBounds(nowMs, dayCutoffHour);
  const startDate = new Date(startMs);
  const target = new Date(
    startDate.getFullYear(),
    startDate.getMonth(),
    startDate.getDate() + wholeDays,
    clampInt(dayCutoffHour, DEFAULT_FLASHCARD_SCHEDULE.dayCutoffHour, 0, 12),
    0,
    0,
    0
  );
  const dueTime = Math.max(nowMs + MINUTE_MS, target.getTime());
  return { dueTime, intervalMs: Math.max(FSRS_DAY_MS, wholeDays * FSRS_DAY_MS) };
}

export interface CardScheduleInput {
  id?: number;
  status: FlashcardStatusKey;
  reviewCount: number;
  memoryStability: number | null;
  memoryDifficulty: number | null;
  lastReviewTime: number | null;
  srs?: FlashcardSrsState;
}

export interface CardScheduleOutcome {
  stability: number;
  difficulty: number;
  dueTime: number;
  intervalMs: number;
  status: "learning" | "review";
  srs: FlashcardSrsState;
  /** true 表示本次评分停留在短时学习/重学步内，应在本轮队列中重排重考 */
  isInSessionStep: boolean;
}

function finalizeReviewDaySchedule(
  stability: number,
  difficulty: number,
  rawIntervalDays: number,
  nowMs: number,
  config: FlashcardScheduleConfig,
  seed: number,
  lapses: number
): CardScheduleOutcome {
  let days = normalizeIntervalDays(Math.min(config.maxIntervalDays, rawIntervalDays));
  if (days >= 1) {
    if (config.enableFuzz) {
      days = applyDeterministicFuzz(days, seed, config.maxIntervalDays);
    }
    const aligned = alignDueToStudyDay(nowMs, days, config.dayCutoffHour);
    return {
      stability,
      difficulty,
      dueTime: aligned.dueTime,
      intervalMs: aligned.intervalMs,
      status: "review",
      srs: { learning: null, lapses },
      isInSessionStep: false,
    };
  }
  const intervalMs = Math.max(MINUTE_MS, fsrsIntervalMs(days));
  return {
    stability,
    difficulty,
    dueTime: nowMs + intervalMs,
    intervalMs,
    status: fsrsStatusAfter(days),
    srs: { learning: null, lapses },
    isInSessionStep: false,
  };
}

function hardStepMinutes(steps: readonly number[], stepIndex: number): number {
  const cur = steps[Math.min(stepIndex, steps.length - 1)] ?? 10;
  if (stepIndex === 0 && steps.length === 1) return Math.max(1, Math.round(cur * 1.5));
  if (stepIndex === 0 && steps.length >= 2)
    return Math.max(1, Math.round((steps[0] + steps[1]) / 2));
  return cur;
}

/**
 * 统一调度引擎（学习步 + FSRS-6 + Fuzz + 日切点对齐）。
 * 桌面主进程与桌面/移动预览共调同一函数；移动端 Rust 同式对齐。
 */
export function scheduleCardReview(
  card: CardScheduleInput,
  rating: FlashcardRatingKey,
  nowMs: number,
  config: FlashcardScheduleConfig = DEFAULT_FLASHCARD_SCHEDULE
): CardScheduleOutcome {
  const memory: FsrsMemoryState | null =
    card.memoryStability != null && card.memoryDifficulty != null
      ? { stability: card.memoryStability, difficulty: card.memoryDifficulty }
      : null;
  const elapsedDays = fsrsElapsedDays(card.lastReviewTime, nowMs);
  const grade = fsrsGradeOf(rating);
  const fsrsOpts = {
    desiredRetention: config.desiredRetention,
    maxIntervalDays: config.maxIntervalDays,
  };
  const srs = card.srs ?? { learning: null, lapses: 0 };
  const seed = ((card.id ?? 0) * 31 + card.reviewCount + grade) | 0;

  const isFresh = card.status === "new" || memory == null;
  const activeLearning: FlashcardLearningState | null = isFresh
    ? config.learningStepsMinutes.length > 0
      ? { kind: "new", stepIndex: 0 }
      : null
    : srs.learning;

  // ── 路径 1：新卡 / 正在走新卡学习步 ──
  if (activeLearning?.kind === "new" && config.learningStepsMinutes.length > 0) {
    const steps = config.learningStepsMinutes;
    const fsrsNext = fsrsSchedule(memory, elapsedDays, grade, fsrsOpts);

    if (rating === "hard") {
      const intervalMs = steps[0] * MINUTE_MS;
      return {
        stability: fsrsNext.stability,
        difficulty: fsrsNext.difficulty,
        dueTime: nowMs + intervalMs,
        intervalMs,
        status: "learning",
        srs: { learning: { kind: "new", stepIndex: 0 }, lapses: srs.lapses },
        isInSessionStep: true,
      };
    }
    if (rating === "struggle") {
      const intervalMs = hardStepMinutes(steps, activeLearning.stepIndex) * MINUTE_MS;
      return {
        stability: fsrsNext.stability,
        difficulty: fsrsNext.difficulty,
        dueTime: nowMs + intervalMs,
        intervalMs,
        status: "learning",
        srs: {
          learning: { kind: "new", stepIndex: activeLearning.stepIndex },
          lapses: srs.lapses,
        },
        isInSessionStep: true,
      };
    }
    if (rating === "normal") {
      const nextStep = activeLearning.stepIndex + 1;
      if (nextStep < steps.length) {
        const intervalMs = steps[nextStep] * MINUTE_MS;
        return {
          stability: fsrsNext.stability,
          difficulty: fsrsNext.difficulty,
          dueTime: nowMs + intervalMs,
          intervalMs,
          status: "learning",
          srs: { learning: { kind: "new", stepIndex: nextStep }, lapses: srs.lapses },
          isInSessionStep: true,
        };
      }
      // 末步毕业：至少 1 天进入巩固态
      return finalizeReviewDaySchedule(
        fsrsNext.stability,
        fsrsNext.difficulty,
        Math.max(1, fsrsNext.intervalDays),
        nowMs,
        config,
        seed,
        srs.lapses
      );
    }
    // easy 直接毕业
    return finalizeReviewDaySchedule(
      fsrsNext.stability,
      fsrsNext.difficulty,
      Math.max(1, fsrsNext.intervalDays),
      nowMs,
      config,
      seed,
      srs.lapses
    );
  }

  // ── 路径 2：正在走遗忘重学步 ──
  if (activeLearning?.kind === "relearn" && config.relearnStepsMinutes.length > 0) {
    const steps = config.relearnStepsMinutes;
    const baseMem = memory ?? { stability: 1, difficulty: 5 };
    const fsrsNext = fsrsSchedule(baseMem, 0, grade, fsrsOpts);

    if (rating === "hard") {
      const intervalMs = steps[0] * MINUTE_MS;
      return {
        stability: fsrsNext.stability,
        difficulty: fsrsNext.difficulty,
        dueTime: nowMs + intervalMs,
        intervalMs,
        status: "learning",
        srs: { learning: { kind: "relearn", stepIndex: 0 }, lapses: srs.lapses },
        isInSessionStep: true,
      };
    }
    if (rating === "struggle") {
      const intervalMs = hardStepMinutes(steps, activeLearning.stepIndex) * MINUTE_MS;
      return {
        stability: fsrsNext.stability,
        difficulty: fsrsNext.difficulty,
        dueTime: nowMs + intervalMs,
        intervalMs,
        status: "learning",
        srs: {
          learning: { kind: "relearn", stepIndex: activeLearning.stepIndex },
          lapses: srs.lapses,
        },
        isInSessionStep: true,
      };
    }
    if (rating === "normal") {
      const nextStep = activeLearning.stepIndex + 1;
      if (nextStep < steps.length) {
        const intervalMs = steps[nextStep] * MINUTE_MS;
        return {
          stability: fsrsNext.stability,
          difficulty: fsrsNext.difficulty,
          dueTime: nowMs + intervalMs,
          intervalMs,
          status: "learning",
          srs: { learning: { kind: "relearn", stepIndex: nextStep }, lapses: srs.lapses },
          isInSessionStep: true,
        };
      }
      // 重学毕业回巩固：使用当前稳定度计算至少 1 天的复出间隔
      const gradDays = Math.max(1, fsrsIntervalDays(baseMem.stability, config.desiredRetention));
      return finalizeReviewDaySchedule(
        baseMem.stability,
        baseMem.difficulty,
        gradDays,
        nowMs,
        config,
        seed,
        srs.lapses
      );
    }
    // easy 直接重学毕业并给予更大步长
    const easyDays = Math.max(2, fsrsIntervalDays(fsrsNext.stability, config.desiredRetention));
    return finalizeReviewDaySchedule(
      fsrsNext.stability,
      fsrsNext.difficulty,
      easyDays,
      nowMs,
      config,
      seed,
      srs.lapses
    );
  }

  // ── 路径 3：巩固卡（或无学习步配置的新卡）常规 FSRS 调度 ──
  const fsrsNext = fsrsSchedule(memory, elapsedDays, grade, fsrsOpts);
  if (rating === "hard" && !isFresh) {
    const nextLapses = srs.lapses + 1;
    if (config.relearnStepsMinutes.length > 0) {
      const intervalMs = config.relearnStepsMinutes[0] * MINUTE_MS;
      return {
        stability: fsrsNext.stability,
        difficulty: fsrsNext.difficulty,
        dueTime: nowMs + intervalMs,
        intervalMs,
        status: "learning",
        srs: { learning: { kind: "relearn", stepIndex: 0 }, lapses: nextLapses },
        isInSessionStep: true,
      };
    }
    return finalizeReviewDaySchedule(
      fsrsNext.stability,
      fsrsNext.difficulty,
      fsrsNext.intervalDays,
      nowMs,
      config,
      seed,
      nextLapses
    );
  }

  return finalizeReviewDaySchedule(
    fsrsNext.stability,
    fsrsNext.difficulty,
    fsrsNext.intervalDays,
    nowMs,
    config,
    seed,
    srs.lapses
  );
}

/** 期望保留率相对 0.90 基准的预估日均负荷变化百分比（供设置弹窗直观参考） */
export function estimateWorkloadDeltaPercent(desiredRetention: number): number {
  const r = clampRetention(desiredRetention);
  const delta = Math.round((Math.pow(0.1 / (1 - r), 0.72) - 1) * 100);
  return Math.abs(delta) < 3 ? 0 : delta;
}

/* ---------- 每日限额队列预算 ---------- */

export interface PlanCardLike {
  id: number;
  deckId: number;
  status: FlashcardStatusKey;
  dueTime: number;
  memoryStability: number | null;
  createTime?: number;
}

export interface PlanDeckLike {
  id: number;
  meta?: unknown;
}

export interface DeckTodayPlan {
  deckId: number;
  /** 本卡组生效的调度配置 */
  config: FlashcardScheduleConfig;
  /** 今日待复习巩固卡 ID（受 dailyReviewLimit 约束） */
  reviewIds: number[];
  /** 学习中/重学卡 ID（含 learnAheadMinutes 内即将到期的卡片，不受上限拦截） */
  learningIds: number[];
  /** 今日可学新卡 ID（受卡组/全局新卡上限约束） */
  newIds: number[];
  /** 合并并按 queueOrder 排好的本卡组今日队列 */
  queueIds: number[];
  /** 今日未释放的新卡池余量 */
  remainingNewPool: number;
  /** 今日新卡上限（含临时追加） */
  dailyNewCap: number;
  /** 今日已学新卡数 */
  newStudiedToday: number;
  /** 今日已复习旧卡数 */
  reviewedToday: number;
}

export interface GlobalTodayPlan {
  byDeck: Map<number, DeckTodayPlan>;
  reviewIds: number[];
  learningIds: number[];
  newIds: number[];
  queueIds: number[];
  remainingNewPool: number;
  dailyNewCap: number;
  newStudiedToday: number;
  reviewedToday: number;
}

function mergeOrderedQueue(
  learningIds: number[],
  reviewIds: number[],
  newIds: number[],
  order: FlashcardQueueOrder,
  aheadIds: number[] = []
): number[] {
  if (order === "new-first") return [...learningIds, ...newIds, ...reviewIds, ...aheadIds];
  if (order === "review-first") return [...learningIds, ...reviewIds, ...newIds, ...aheadIds];
  // mix：在复习旧卡中均匀穿插新卡
  if (reviewIds.length === 0) return [...learningIds, ...newIds, ...aheadIds];
  if (newIds.length === 0) return [...learningIds, ...reviewIds, ...aheadIds];
  const merged: number[] = [...learningIds];
  const ratio = Math.max(1, Math.floor(reviewIds.length / newIds.length));
  let ri = 0;
  let ni = 0;
  while (ri < reviewIds.length || ni < newIds.length) {
    for (let k = 0; k < ratio && ri < reviewIds.length; k++) {
      merged.push(reviewIds[ri++]);
    }
    if (ni < newIds.length) merged.push(newIds[ni++]);
  }
  return [...merged, ...aheadIds];
}

/** 已到期与本轮新卡优先；未来学习卡仅在其余队列耗尽后提前取出。 */
export function orderReviewSessionCards<T extends PlanCardLike>(
  cards: readonly T[],
  nowMs: number
): T[] {
  return [...cards].sort((a, b) => {
    const aAhead = a.status === "learning" && a.dueTime > nowMs;
    const bAhead = b.status === "learning" && b.dueTime > nowMs;
    return Number(aAhead) - Number(bAhead) || (aAhead && bAhead ? a.dueTime - b.dueTime : 0);
  });
}

export function buildTodayPlan(
  cards: readonly PlanCardLike[],
  decks: readonly PlanDeckLike[],
  usage: FlashcardTodayUsage | null | undefined,
  globalConfig: FlashcardScheduleConfig,
  nowMs: number,
  extraNew: { global?: number; byDeck?: Readonly<Record<number, number>> } = {}
): GlobalTodayPlan {
  const cardsByDeck = new Map<number, PlanCardLike[]>();
  for (const card of cards) {
    if (card.status === "suspended") continue;
    const list = cardsByDeck.get(card.deckId) ?? [];
    list.push(card);
    cardsByDeck.set(card.deckId, list);
  }

  const byDeck = new Map<number, DeckTodayPlan>();
  const allLearning: PlanCardLike[] = [];
  const allReviews: PlanCardLike[] = [];
  const deckNewCandidates: Array<{ deckId: number; cards: PlanCardLike[] }> = [];

  for (const deck of decks) {
    const config = resolveDeckSchedule(globalConfig, deck.meta);
    const deckCards = cardsByDeck.get(deck.id) ?? [];
    const { nextStartMs: deckNextDay } = studyDayBounds(nowMs, config.dayCutoffHour);
    const deckLearnCutoff = nowMs + config.learnAheadMinutes * MINUTE_MS;

    const learning = deckCards
      .filter(c => c.status === "learning" && c.dueTime <= deckLearnCutoff)
      .sort((a, b) => a.dueTime - b.dueTime);
    const dueReviews = deckCards
      .filter(c => c.status === "review" && c.dueTime < deckNextDay && c.dueTime <= nowMs)
      .sort((a, b) => a.dueTime - b.dueTime || (a.memoryStability ?? 0) - (b.memoryStability ?? 0));
    const allNew = deckCards
      .filter(c => c.status === "new")
      .sort((a, b) => (a.createTime ?? a.dueTime) - (b.createTime ?? b.dueTime) || a.id - b.id);

    const newStudied = usage?.newByDeck[deck.id] ?? 0;
    const reviewed = usage?.reviewedByDeck[deck.id] ?? 0;
    const deckExtra = extraNew.byDeck?.[deck.id] ?? 0;
    const dailyNewCap = config.dailyNewLimit + deckExtra;
    const allowedNew = Math.max(0, dailyNewCap - newStudied);
    const allowedReview = Math.max(0, config.dailyReviewLimit - reviewed);

    const pickedReviews = dueReviews.slice(0, allowedReview);
    const pickedNew = allNew.slice(0, allowedNew);
    const learningIds = learning.map(c => c.id);
    const reviewIds = pickedReviews.map(c => c.id);
    const newIds = pickedNew.map(c => c.id);

    byDeck.set(deck.id, {
      deckId: deck.id,
      config,
      learningIds,
      reviewIds,
      newIds,
      queueIds: mergeOrderedQueue(
        learning.filter(c => c.dueTime <= nowMs).map(c => c.id),
        reviewIds,
        newIds,
        config.queueOrder,
        learning.filter(c => c.dueTime > nowMs).map(c => c.id)
      ),
      remainingNewPool: Math.max(0, allNew.length - pickedNew.length),
      dailyNewCap,
      newStudiedToday: newStudied,
      reviewedToday: reviewed,
    });

    allLearning.push(...learning);
    allReviews.push(...pickedReviews);
    // 全库追加额度可越过继承的默认上限，显式卡组覆写仍保持独立约束。
    const globalExtra =
      extractDeckScheduleOverride(deck.meta)?.dailyNewLimit == null
        ? Math.max(0, extraNew.global ?? 0)
        : 0;
    const globalCandidates = allNew.slice(0, allowedNew + globalExtra);
    if (globalCandidates.length > 0)
      deckNewCandidates.push({ deckId: deck.id, cards: globalCandidates });
  }

  allLearning.sort((a, b) => a.dueTime - b.dueTime);
  allReviews.sort(
    (a, b) => a.dueTime - b.dueTime || (a.memoryStability ?? 0) - (b.memoryStability ?? 0)
  );

  const totalNewStudied = usage?.totalNewStudied ?? 0;
  const totalReviewed = usage?.totalReviewed ?? 0;
  const globalNewCap = globalConfig.dailyNewLimit + (extraNew.global ?? 0);
  const globalAllowedNew = Math.max(0, globalNewCap - totalNewStudied);
  const globalAllowedReview = Math.max(0, globalConfig.dailyReviewLimit - totalReviewed);

  // 轮转从各卡组取今日新卡，避免第一个卡组独占全局新卡预算
  const pickedGlobalNew: PlanCardLike[] = [];
  const cursors = deckNewCandidates.map(() => 0);
  while (pickedGlobalNew.length < globalAllowedNew) {
    let progressed = false;
    for (
      let i = 0;
      i < deckNewCandidates.length && pickedGlobalNew.length < globalAllowedNew;
      i++
    ) {
      const list = deckNewCandidates[i].cards;
      if (cursors[i] < list.length) {
        pickedGlobalNew.push(list[cursors[i]++]);
        progressed = true;
      }
    }
    if (!progressed) break;
  }

  const totalNewInLibrary = cards.filter(c => c.status === "new").length;
  const learningIds = allLearning.map(c => c.id);
  const reviewIds = allReviews.slice(0, globalAllowedReview).map(c => c.id);
  const newIds = pickedGlobalNew.map(c => c.id);

  return {
    byDeck,
    learningIds,
    reviewIds,
    newIds,
    queueIds: mergeOrderedQueue(
      allLearning.filter(c => c.dueTime <= nowMs).map(c => c.id),
      reviewIds,
      newIds,
      globalConfig.queueOrder,
      allLearning.filter(c => c.dueTime > nowMs).map(c => c.id)
    ),
    remainingNewPool: Math.max(0, totalNewInLibrary - newIds.length),
    dailyNewCap: globalNewCap,
    newStudiedToday: totalNewStudied,
    reviewedToday: totalReviewed,
  };
}
