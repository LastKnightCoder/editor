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

export type FlashcardLeechAction = "tag" | "suspend";

export const MAX_DECK_DEPTH = 3;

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
  /** 水蛭卡遗忘阈值（0 表示关闭提醒，默认 8 次） */
  leechThreshold: number;
  /** 触发水蛭卡后的动作：仅标记提醒，或自动暂停 */
  leechAction: FlashcardLeechAction;
  /** 同日复习任一同源子卡（分组填空/双向卡）时，自动搁置其余同源卡至次日切点 */
  burySiblings: boolean;
  /** 复习正面自动朗读（TTS） */
  ttsAutoPlayFront: boolean;
  /** 复习翻面自动朗读（TTS） */
  ttsAutoPlayBack: boolean;
  /** 朗读语速（0.7..1.6，默认 1.0） */
  ttsRate: number;
}

export type FlashcardDeckScheduleOverride = Partial<FlashcardScheduleConfig>;

export interface FlashcardLearningState {
  kind: "new" | "relearn";
  stepIndex: number;
}

export interface FlashcardSrsState {
  learning: FlashcardLearningState | null;
  lapses: number;
  /** 今日搁置截止时间戳（毫秒，通常为下一学习日切点） */
  buriedUntil?: number | null;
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
  /** 按每个祖先自己的学习日窗口统计整棵子树，不能相加不同日切点的直接用量。 */
  newBySubtree?: Record<number, number>;
  reviewedBySubtree?: Record<number, number>;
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
  leechThreshold: 8,
  leechAction: "tag",
  burySiblings: true,
  ttsAutoPlayFront: false,
  ttsAutoPlayBack: false,
  ttsRate: 1,
};

function clampTtsRate(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.round(Math.min(1.6, Math.max(0.7, value)) * 100) / 100;
}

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
    leechThreshold: clampInt(obj.leechThreshold, DEFAULT_FLASHCARD_SCHEDULE.leechThreshold, 0, 50),
    leechAction:
      obj.leechAction === "suspend" || obj.leechAction === "tag"
        ? obj.leechAction
        : DEFAULT_FLASHCARD_SCHEDULE.leechAction,
    burySiblings:
      typeof obj.burySiblings === "boolean"
        ? obj.burySiblings
        : DEFAULT_FLASHCARD_SCHEDULE.burySiblings,
    ttsAutoPlayFront:
      typeof obj.ttsAutoPlayFront === "boolean"
        ? obj.ttsAutoPlayFront
        : DEFAULT_FLASHCARD_SCHEDULE.ttsAutoPlayFront,
    ttsAutoPlayBack:
      typeof obj.ttsAutoPlayBack === "boolean"
        ? obj.ttsAutoPlayBack
        : DEFAULT_FLASHCARD_SCHEDULE.ttsAutoPlayBack,
    ttsRate: clampTtsRate(obj.ttsRate, DEFAULT_FLASHCARD_SCHEDULE.ttsRate),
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
  if (typeof obj.leechThreshold === "number" && Number.isFinite(obj.leechThreshold)) {
    out.leechThreshold = clampInt(
      obj.leechThreshold,
      DEFAULT_FLASHCARD_SCHEDULE.leechThreshold,
      0,
      50
    );
  }
  if (obj.leechAction === "tag" || obj.leechAction === "suspend") {
    out.leechAction = obj.leechAction;
  }
  if (typeof obj.burySiblings === "boolean") {
    out.burySiblings = obj.burySiblings;
  }
  if (typeof obj.ttsAutoPlayFront === "boolean") {
    out.ttsAutoPlayFront = obj.ttsAutoPlayFront;
  }
  if (typeof obj.ttsAutoPlayBack === "boolean") {
    out.ttsAutoPlayBack = obj.ttsAutoPlayBack;
  }
  if (typeof obj.ttsRate === "number" && Number.isFinite(obj.ttsRate)) {
    out.ttsRate = clampTtsRate(obj.ttsRate, DEFAULT_FLASHCARD_SCHEDULE.ttsRate);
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
  const buriedUntil =
    typeof record.buriedUntil === "number" &&
    Number.isFinite(record.buriedUntil) &&
    record.buriedUntil > 0
      ? Math.round(record.buriedUntil)
      : undefined;
  return {
    learning,
    lapses,
    ...(buriedUntil != null ? { buriedUntil } : {}),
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
  const buriedUntil =
    typeof srs.buriedUntil === "number" && Number.isFinite(srs.buriedUntil) && srs.buriedUntil > 0
      ? Math.round(srs.buriedUntil)
      : undefined;
  return {
    ...base,
    srs: {
      learning: srs.learning ? { ...srs.learning } : null,
      lapses: Math.max(0, Math.round(srs.lapses)),
      ...(buriedUntil != null ? { buriedUntil } : {}),
      ...(srs.resetToken ? { resetToken: srs.resetToken } : {}),
      ...(srs.suspensionToken ? { suspensionToken: srs.suspensionToken } : {}),
      ...(srs.suspendedStatus ? { suspendedStatus: srs.suspendedStatus } : {}),
    },
  };
}

export function isCardBuried(card: { data?: unknown }, nowMs: number): boolean {
  const buriedUntil = extractCardSrs(card.data).buriedUntil;
  return typeof buriedUntil === "number" && buriedUntil > nowMs;
}

export function isCardLeech(card: { data?: unknown }, threshold: number): boolean {
  if (threshold <= 0) return false;
  return extractCardSrs(card.data).lapses >= threshold;
}

/** 首次达到阈值以及此后每增加 4 次遗忘触发水蛭卡提醒 */
export function didTriggerLeech(
  prevLapses: number,
  nextLapses: number,
  threshold: number
): boolean {
  if (threshold <= 0 || nextLapses <= prevLapses || nextLapses < threshold) return false;
  if (prevLapses < threshold) return true;
  return (nextLapses - threshold) % 4 === 0;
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
  data?: unknown;
}

export interface PlanDeckLike {
  id: number;
  meta?: unknown;
  sortOrder?: number;
}

export function getLeechCardIds(
  cards: readonly PlanCardLike[],
  decks: readonly PlanDeckLike[],
  globalConfig: FlashcardScheduleConfig
): number[] {
  const thresholds = new Map(
    decks.map(deck => [deck.id, resolveDeckSchedule(globalConfig, deck.meta).leechThreshold])
  );
  return cards
    .filter(card => isCardLeech(card, thresholds.get(card.deckId) ?? globalConfig.leechThreshold))
    .map(card => card.id);
}

/* ---------- 层级卡组纯函数（meta.parentId，零 Schema 变更） ---------- */

export function extractDeckParentId(meta: unknown): number | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const raw = (meta as Record<string, unknown>).parentId;
  return typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : null;
}

export function withDeckParentId(
  meta: unknown,
  parentId: number | null
): Record<string, unknown> | null {
  const base =
    meta && typeof meta === "object" && !Array.isArray(meta)
      ? { ...(meta as Record<string, unknown>) }
      : {};
  if (parentId != null && Number.isInteger(parentId) && parentId > 0) {
    base.parentId = parentId;
  } else {
    delete base.parentId;
  }
  return Object.keys(base).length > 0 ? base : null;
}

export function getDeckAncestors<T extends PlanDeckLike>(decks: readonly T[], deckId: number): T[] {
  const byId = new Map(decks.map(d => [d.id, d]));
  const chain: T[] = [];
  const seen = new Set<number>();
  let cur = byId.get(deckId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    const pid = extractDeckParentId(cur.meta);
    cur = pid != null ? byId.get(pid) : undefined;
  }
  return chain;
}

export function getDeckSubtreeIds(decks: readonly PlanDeckLike[], deckId: number): number[] {
  const childrenByParent = new Map<number, number[]>();
  for (const d of decks) {
    const pid = extractDeckParentId(d.meta);
    if (pid == null) continue;
    const list = childrenByParent.get(pid) ?? [];
    list.push(d.id);
    childrenByParent.set(pid, list);
  }
  const out: number[] = [];
  const seen = new Set<number>();
  const walk = (id: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push(id);
    for (const childId of childrenByParent.get(id) ?? []) walk(childId);
  };
  walk(deckId);
  return out;
}

export function getDeckSubtreeHeight(decks: readonly PlanDeckLike[], deckId: number): number {
  const childrenByParent = new Map<number, number[]>();
  for (const d of decks) {
    const pid = extractDeckParentId(d.meta);
    if (pid == null) continue;
    const list = childrenByParent.get(pid) ?? [];
    list.push(d.id);
    childrenByParent.set(pid, list);
  }
  const seen = new Set<number>();
  const height = (id: number): number => {
    if (seen.has(id)) return 0;
    seen.add(id);
    const children = childrenByParent.get(id) ?? [];
    if (children.length === 0) return 1;
    let best = 0;
    for (const c of children) best = Math.max(best, height(c));
    return 1 + best;
  };
  return height(deckId);
}

export function validateDeckParent(
  decks: readonly PlanDeckLike[],
  deckId: number | null,
  nextParentId: number | null
): { ok: true } | { ok: false; reason: "self" | "cycle" | "missing" | "max-depth" } {
  if (nextParentId == null) return { ok: true };
  if (deckId != null && nextParentId === deckId) return { ok: false, reason: "self" };
  const byId = new Map(decks.map(d => [d.id, d]));
  if (!byId.has(nextParentId)) return { ok: false, reason: "missing" };
  if (deckId != null) {
    const subtree = new Set(getDeckSubtreeIds(decks, deckId));
    if (subtree.has(nextParentId)) return { ok: false, reason: "cycle" };
  }
  const parentDepth = getDeckAncestors(decks, nextParentId).length;
  const movingHeight = deckId != null ? getDeckSubtreeHeight(decks, deckId) : 1;
  if (parentDepth + movingHeight > MAX_DECK_DEPTH) {
    return { ok: false, reason: "max-depth" };
  }
  return { ok: true };
}

export interface DeckTreeNode<T extends PlanDeckLike = PlanDeckLike> {
  deck: T;
  parentId: number | null;
  /** 0 = 顶层，1 = 二级，2 = 三级 */
  depth: number;
  childIds: number[];
  subtreeIds: number[];
  hasChildren: boolean;
}

export function buildDeckTree<T extends PlanDeckLike>(decks: readonly T[]): DeckTreeNode<T>[] {
  const byId = new Map(decks.map(d => [d.id, d]));
  const childrenMap = new Map<number | null, T[]>();
  const resolvedParent = new Map<number, number | null>();

  for (const deck of decks) {
    let pid = extractDeckParentId(deck.meta);
    if (pid == null || pid === deck.id || !byId.has(pid)) {
      pid = null;
    } else {
      // 防御性破环：若外部写入导致闭环则提升为顶层
      const ancestors = new Set<number>([deck.id]);
      let cur: number | null = pid;
      while (cur != null) {
        if (ancestors.has(cur)) {
          pid = null;
          break;
        }
        ancestors.add(cur);
        const pDeck = byId.get(cur);
        const next = pDeck ? extractDeckParentId(pDeck.meta) : null;
        cur = next != null && byId.has(next) ? next : null;
      }
    }
    resolvedParent.set(deck.id, pid);
    const list = childrenMap.get(pid) ?? [];
    list.push(deck);
    childrenMap.set(pid, list);
  }

  const nodes: DeckTreeNode<T>[] = [];
  const walk = (parentId: number | null, depth: number): number[] => {
    const collected: number[] = [];
    for (const deck of childrenMap.get(parentId) ?? []) {
      const idx = nodes.length;
      const children = childrenMap.get(deck.id) ?? [];
      nodes.push({
        deck,
        parentId: resolvedParent.get(deck.id) ?? null,
        depth,
        childIds: children.map(c => c.id),
        subtreeIds: [deck.id],
        hasChildren: children.length > 0,
      });
      const descendantIds = walk(deck.id, depth + 1);
      nodes[idx].subtreeIds = [deck.id, ...descendantIds];
      collected.push(deck.id, ...descendantIds);
    }
    return collected;
  };
  walk(null, 0);
  return nodes;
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
  /** 今日已搁置的卡片 ID（明日切点自动恢复） */
  buriedIds: number[];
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
  /** 含所有子卡组的聚合计划（子组先守自身限额，父组上限兜底） */
  bySubtree: Map<number, DeckTodayPlan>;
  reviewIds: number[];
  learningIds: number[];
  newIds: number[];
  queueIds: number[];
  buriedIds: number[];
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

function takeRoundRobin<T>(groups: readonly (readonly T[])[], limit: number): T[] {
  const picked: T[] = [];
  const cursors = groups.map(() => 0);
  while (picked.length < limit) {
    let progressed = false;
    for (let i = 0; i < groups.length && picked.length < limit; i++) {
      if (cursors[i] < groups[i].length) {
        picked.push(groups[i][cursors[i]++]);
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return picked;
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
  const buriedByDeck = new Map<number, number[]>();
  const allBuriedIds: number[] = [];
  for (const card of cards) {
    if (card.status === "suspended") continue;
    if (isCardBuried(card, nowMs)) {
      allBuriedIds.push(card.id);
      const blist = buriedByDeck.get(card.deckId) ?? [];
      blist.push(card.id);
      buriedByDeck.set(card.deckId, blist);
      continue;
    }
    const list = cardsByDeck.get(card.deckId) ?? [];
    list.push(card);
    cardsByDeck.set(card.deckId, list);
  }

  const byDeck = new Map<number, DeckTodayPlan>();
  const deckOwnNewPoolCount = new Map<number, number>();
  const deckAllLearning = new Map<number, PlanCardLike[]>();
  const deckPickedReviews = new Map<number, PlanCardLike[]>();
  const deckPickedNew = new Map<number, PlanCardLike[]>();
  const globalDeckNew = new Map<number, PlanCardLike[]>();
  const globalExtraForDeck = (deck: PlanDeckLike) =>
    extractDeckScheduleOverride(deck.meta)?.dailyNewLimit == null
      ? Math.max(0, extraNew.global ?? 0)
      : 0;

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
    const buriedIds = buriedByDeck.get(deck.id) ?? [];

    deckOwnNewPoolCount.set(deck.id, allNew.length);
    deckAllLearning.set(deck.id, learning);
    deckPickedReviews.set(deck.id, pickedReviews);
    deckPickedNew.set(deck.id, pickedNew);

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
      buriedIds,
      remainingNewPool: Math.max(0, allNew.length - pickedNew.length),
      dailyNewCap,
      newStudiedToday: newStudied,
      reviewedToday: reviewed,
    });

    // 临时全库追加只扩充继承的默认配额，显式覆写在每一级仍然有效。
    globalDeckNew.set(deck.id, allNew.slice(0, allowedNew + globalExtraForDeck(deck)));
  }

  // 子树聚合计划（Anki v3 口径：严格自底向上逐层截断——子卡组先守各自及中间父组限额，顶层父组再按轮转兜底）
  const treeNodes = buildDeckTree(decks);
  const bySubtree = new Map<number, DeckTodayPlan>();
  const subtreePickedReviews = new Map<number, PlanCardLike[]>();
  const subtreePickedNew = new Map<number, PlanCardLike[]>();
  const globalSubtreeNew = new Map<number, PlanCardLike[]>();
  const subtreeLearning = new Map<number, PlanCardLike[]>();
  const subtreeBuried = new Map<number, number[]>();
  const subtreeNewPoolCount = new Map<number, number>();

  for (let i = treeNodes.length - 1; i >= 0; i--) {
    const node = treeNodes[i];
    const ownPlan = byDeck.get(node.deck.id);
    if (!ownPlan) continue;
    if (!node.hasChildren) {
      bySubtree.set(node.deck.id, ownPlan);
      subtreeLearning.set(node.deck.id, deckAllLearning.get(node.deck.id) ?? []);
      subtreePickedReviews.set(node.deck.id, deckPickedReviews.get(node.deck.id) ?? []);
      subtreePickedNew.set(node.deck.id, deckPickedNew.get(node.deck.id) ?? []);
      globalSubtreeNew.set(node.deck.id, globalDeckNew.get(node.deck.id) ?? []);
      subtreeBuried.set(node.deck.id, buriedByDeck.get(node.deck.id) ?? []);
      subtreeNewPoolCount.set(node.deck.id, deckOwnNewPoolCount.get(node.deck.id) ?? 0);
      continue;
    }

    const subLearning: PlanCardLike[] = [...(deckAllLearning.get(node.deck.id) ?? [])];
    const subReviews: PlanCardLike[] = [...(deckPickedReviews.get(node.deck.id) ?? [])];
    const subNewGroups: PlanCardLike[][] = [];
    const globalNewGroups: PlanCardLike[][] = [globalDeckNew.get(node.deck.id) ?? []];
    const ownNew = deckPickedNew.get(node.deck.id) ?? [];
    if (ownNew.length > 0) subNewGroups.push(ownNew);
    const subBuried: number[] = [...(buriedByDeck.get(node.deck.id) ?? [])];
    let subNewStudied = usage?.newByDeck[node.deck.id] ?? 0;
    let subReviewed = usage?.reviewedByDeck[node.deck.id] ?? 0;
    let subTotalNewInPool = deckOwnNewPoolCount.get(node.deck.id) ?? 0;

    // 仅从直接子卡组已截断的 bySubtree 向上汇总，确保 3 层嵌套时中间父卡组上限生效
    for (const childId of node.childIds) {
      const childPlan = bySubtree.get(childId);
      if (!childPlan) continue;
      subLearning.push(...(subtreeLearning.get(childId) ?? []));
      subReviews.push(...(subtreePickedReviews.get(childId) ?? []));
      const childNew = subtreePickedNew.get(childId) ?? [];
      if (childNew.length > 0) subNewGroups.push(childNew);
      globalNewGroups.push(globalSubtreeNew.get(childId) ?? []);
      subBuried.push(...(subtreeBuried.get(childId) ?? []));
      subNewStudied += childPlan.newStudiedToday;
      subReviewed += childPlan.reviewedToday;
      subTotalNewInPool += subtreeNewPoolCount.get(childId) ?? 0;
    }
    subNewStudied = usage?.newBySubtree?.[node.deck.id] ?? subNewStudied;
    subReviewed = usage?.reviewedBySubtree?.[node.deck.id] ?? subReviewed;

    subLearning.sort((a, b) => a.dueTime - b.dueTime);
    subReviews.sort(
      (a, b) => a.dueTime - b.dueTime || (a.memoryStability ?? 0) - (b.memoryStability ?? 0)
    );

    const parentExtra = extraNew.byDeck?.[node.deck.id] ?? 0;
    const parentNewCap = ownPlan.config.dailyNewLimit + parentExtra;
    const parentAllowedNew = Math.max(0, parentNewCap - subNewStudied);
    const parentAllowedReview = Math.max(0, ownPlan.config.dailyReviewLimit - subReviewed);

    const pickedSubNew = takeRoundRobin(subNewGroups, parentAllowedNew);
    globalSubtreeNew.set(
      node.deck.id,
      takeRoundRobin(
        globalNewGroups,
        Math.max(0, parentNewCap + globalExtraForDeck(node.deck) - subNewStudied)
      )
    );

    const cappedReviews = subReviews.slice(0, parentAllowedReview);
    const learningIds = subLearning.map(c => c.id);
    const reviewIds = cappedReviews.map(c => c.id);
    const newIds = pickedSubNew.map(c => c.id);

    subtreeLearning.set(node.deck.id, subLearning);
    subtreePickedReviews.set(node.deck.id, cappedReviews);
    subtreePickedNew.set(node.deck.id, pickedSubNew);
    subtreeBuried.set(node.deck.id, subBuried);
    subtreeNewPoolCount.set(node.deck.id, subTotalNewInPool);

    bySubtree.set(node.deck.id, {
      deckId: node.deck.id,
      config: ownPlan.config,
      learningIds,
      reviewIds,
      newIds,
      queueIds: mergeOrderedQueue(
        subLearning.filter(c => c.dueTime <= nowMs).map(c => c.id),
        reviewIds,
        newIds,
        ownPlan.config.queueOrder,
        subLearning.filter(c => c.dueTime > nowMs).map(c => c.id)
      ),
      buriedIds: subBuried,
      remainingNewPool: Math.max(0, subTotalNewInPool - newIds.length),
      dailyNewCap: parentNewCap,
      newStudiedToday: subNewStudied,
      reviewedToday: subReviewed,
    });
  }

  const roots = treeNodes.filter(node => node.parentId == null);
  const allLearning = roots.flatMap(node => subtreeLearning.get(node.deck.id) ?? []);
  const allReviews = roots.flatMap(node => subtreePickedReviews.get(node.deck.id) ?? []);
  allLearning.sort((a, b) => a.dueTime - b.dueTime);
  allReviews.sort(
    (a, b) => a.dueTime - b.dueTime || (a.memoryStability ?? 0) - (b.memoryStability ?? 0)
  );

  const totalNewStudied = usage?.totalNewStudied ?? 0;
  const totalReviewed = usage?.totalReviewed ?? 0;
  const globalNewCap = globalConfig.dailyNewLimit + (extraNew.global ?? 0);
  const globalAllowedNew = Math.max(0, globalNewCap - totalNewStudied);
  const globalAllowedReview = Math.max(0, globalConfig.dailyReviewLimit - totalReviewed);

  const pickedGlobalNew = takeRoundRobin(
    roots.map(node => globalSubtreeNew.get(node.deck.id) ?? []),
    globalAllowedNew
  );

  const totalNewInLibrary = cards.filter(c => c.status === "new" && !isCardBuried(c, nowMs)).length;
  const learningIds = allLearning.map(c => c.id);
  const reviewIds = allReviews.slice(0, globalAllowedReview).map(c => c.id);
  const newIds = pickedGlobalNew.map(c => c.id);

  return {
    byDeck,
    bySubtree,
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
    buriedIds: allBuriedIds,
    remainingNewPool: Math.max(0, totalNewInLibrary - newIds.length),
    dailyNewCap: globalNewCap,
    newStudiedToday: totalNewStudied,
    reviewedToday: totalReviewed,
  };
}

/* ---------- 自定义学习 / 手动改期 ---------- */

export type CustomStudyPreset = "cram" | "recent-wrong" | "leech" | "tag" | "ahead";

export type CustomStudyOrder = "weakest" | "random" | "due";

export interface CustomStudyFilter {
  preset: CustomStudyPreset;
  deckId: number | null;
  includeSubdecks?: boolean;
  tags: string[];
  difficulty?: "foundation" | "standard" | "advanced" | null;
  order: CustomStudyOrder;
  /** 0 表示不限制数量 */
  limit: number;
  practiceOnly: boolean;
  /** ahead 预设提前天数（默认 3 天） */
  aheadDays?: number;
}

export interface CustomStudyCardLike extends PlanCardLike {
  tags?: readonly string[];
  difficulty?: string;
}

export function buildCustomStudyQueue(
  cards: readonly CustomStudyCardLike[],
  decks: readonly PlanDeckLike[],
  filter: CustomStudyFilter,
  nowMs: number,
  config: FlashcardScheduleConfig = DEFAULT_FLASHCARD_SCHEDULE,
  recentWrongIds?: ReadonlySet<number>
): number[] {
  const scopeDeckIds =
    filter.deckId != null
      ? new Set(
          filter.includeSubdecks === false
            ? [filter.deckId]
            : getDeckSubtreeIds(decks, filter.deckId)
        )
      : null;
  const aheadDays = Math.max(1, Math.min(30, filter.aheadDays ?? 3));
  const aheadCutoff = nowMs + aheadDays * FSRS_DAY_MS;
  const leechIds =
    filter.preset === "leech" ? new Set(getLeechCardIds(cards, decks, config)) : null;

  let matched = cards.filter(card => {
    if (card.status === "suspended" || isCardBuried(card, nowMs)) return false;
    if (scopeDeckIds && !scopeDeckIds.has(card.deckId)) return false;
    if (filter.difficulty && card.difficulty !== filter.difficulty) return false;
    if (filter.tags.length > 0) {
      const cardTags = card.tags ?? [];
      if (!filter.tags.some(t => cardTags.includes(t))) return false;
    }
    if (filter.preset === "recent-wrong") {
      if (recentWrongIds) return recentWrongIds.has(card.id);
      return extractCardSrs(card.data).lapses > 0;
    }
    if (filter.preset === "leech") {
      return leechIds?.has(card.id) ?? false;
    }
    if (filter.preset === "ahead") {
      return card.status === "review" && card.dueTime > nowMs && card.dueTime <= aheadCutoff;
    }
    return true;
  });

  if (filter.order === "weakest") {
    matched = [...matched].sort((a, b) => {
      const la = extractCardSrs(a.data).lapses;
      const lb = extractCardSrs(b.data).lapses;
      return (
        lb - la || (a.memoryStability ?? -1) - (b.memoryStability ?? -1) || a.dueTime - b.dueTime
      );
    });
  } else if (filter.order === "due") {
    matched = [...matched].sort((a, b) => a.dueTime - b.dueTime || a.id - b.id);
  } else {
    matched = [...matched];
    for (let i = matched.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = matched[i];
      matched[i] = matched[j];
      matched[j] = tmp;
    }
  }

  const sliced = filter.limit > 0 ? matched.slice(0, filter.limit) : matched;
  return sliced.map(c => c.id);
}

export interface RescheduleOutcome {
  dueTime: number;
  status: FlashcardStatusKey;
  memoryStability: number | null;
  memoryDifficulty: number | null;
  srs: FlashcardSrsState;
}

/** 手动改期：days=0 设为立即到期；days>=1 对齐到目标学习日切点，清除搁置与学习步 */
export function computeRescheduleOutcome(
  card: {
    status: FlashcardStatusKey;
    memoryStability: number | null;
    memoryDifficulty: number | null;
    reviewCount: number;
    data?: unknown;
  },
  days: number,
  nowMs: number,
  config: FlashcardScheduleConfig = DEFAULT_FLASHCARD_SCHEDULE,
  syncStability = false
): RescheduleOutcome {
  const clampedDays = clampInt(days, 0, 0, 3650);
  const prevSrs = extractCardSrs(card.data);
  const nextSrs: FlashcardSrsState = {
    ...prevSrs,
    learning: null,
    buriedUntil: undefined,
  };

  if (clampedDays === 0) {
    const status: FlashcardStatusKey =
      card.status === "suspended"
        ? "suspended"
        : card.reviewCount > 0 || card.memoryStability != null
          ? "review"
          : "new";
    return {
      dueTime: nowMs,
      status,
      memoryStability: card.memoryStability,
      memoryDifficulty: card.memoryDifficulty,
      srs: nextSrs,
    };
  }

  const { dueTime } = alignDueToStudyDay(nowMs, clampedDays, config.dayCutoffHour);
  const status: FlashcardStatusKey = card.status === "suspended" ? "suspended" : "review";
  const memoryStability = syncStability ? clampedDays : card.memoryStability;
  const memoryDifficulty =
    syncStability && card.memoryDifficulty == null ? 5 : card.memoryDifficulty;

  return {
    dueTime,
    status,
    memoryStability,
    memoryDifficulty,
    srs: nextSrs,
  };
}
