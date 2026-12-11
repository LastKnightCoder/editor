// 闪卡领域类型：与桌面端 apps/desktop/src/types/flashcard.ts 及 Rust 侧
// flashcard_types.rs（serde camelCase）保持一致。prompt/detail 为 Slate JSON，
// 由 RichRenderer 渲染，判分逻辑见 reviewFlow.ts。

export type FlashcardType = "single-choice" | "multiple-choice" | "cloze" | "qa" | "boolean";

export type FlashcardDifficulty = "foundation" | "standard" | "advanced";

export type FlashcardStatus = "new" | "learning" | "review" | "suspended";

export type FlashcardReviewRating = "easy" | "normal" | "struggle" | "hard";

export interface FlashcardOption {
  id: string;
  label: string;
  isCorrect: boolean;
  explanation?: string;
}

import type {
  FlashcardLeechAction,
  FlashcardScheduleConfig,
  FlashcardSrsState,
  FlashcardTodayUsage,
  PlanCardLike,
} from "@tau/shared/flashcard-schedule";
import type {
  FlashcardRetentionStats,
  RetentionBucket,
  RetentionWindowStats,
} from "@tau/shared/flashcard-analytics";
import type { FlashcardReversibleMeta } from "@tau/shared/flashcard-variants";
import type { FlashcardSourceAnchor } from "@tau/shared/flashcard-source-anchor";

export type {
  FlashcardLeechAction,
  FlashcardRetentionStats,
  FlashcardReversibleMeta,
  FlashcardScheduleConfig,
  FlashcardSourceAnchor,
  FlashcardSrsState,
  FlashcardTodayUsage,
  RetentionBucket,
  RetentionWindowStats,
};

export interface FlashcardPlanCard extends PlanCardLike {
  tags: string[];
  difficulty: FlashcardDifficulty;
  data: { srs?: FlashcardSrsState };
}

export interface FlashcardCitation {
  projectId: number;
  resourceId: number;
  resourceName?: string;
  startLine?: number;
  endLine?: number;
  startSeconds?: number;
  endSeconds?: number;
  excerpt?: string;
}

export interface FlashcardData {
  options?: FlashcardOption[];
  blanks?: {
    id: string;
    placeholder: string;
    answer: string;
    alternativeAnswers?: string[];
    group?: number;
  }[];
  answer?: string;
  answerRich?: unknown[];
  booleanAnswer?: boolean;
  explanation?: string;
  explanationRich?: unknown[];
  hint?: string;
  referenceNotes?: string;
  srs?: FlashcardSrsState;
  citations?: FlashcardCitation[];
  sourceAnchor?: FlashcardSourceAnchor;
  siblingGroupId?: string;
  clozeGroup?: number;
  reversiblePair?: FlashcardReversibleMeta;
}

export interface FlashcardDeckStats {
  totalCards: number;
  dueCards: number;
  newCards: number;
  learningCards: number;
  lastReviewedTime: number | null;
}

export interface FlashcardDeck {
  id: number;
  name: string;
  description: string;
  coverColor: string;
  emoji: string;
  sortOrder: number;
  meta: unknown;
  createTime: number;
  updateTime: number;
  stats?: FlashcardDeckStats;
}

export interface FlashcardReferenceContent {
  id: number;
  content: unknown[];
  createTime: number;
  updateTime: number;
  count: number;
  refCount: number;
}

export interface FlashcardReference {
  id: number;
  cardId: number;
  contentId: number;
  refType: "content" | "custom";
  title: string;
  createTime: number;
  updateTime: number;
  content?: FlashcardReferenceContent | null;
}

/** 单日复习统计（dayStart 由前端按本地时区计算） */
export interface FlashcardReviewDayStats {
  dayStart: number;
  count: number;
  easy: number;
  normal: number;
  struggle: number;
  hard: number;
}

export interface Flashcard {
  id: number;
  deckId: number;
  type: FlashcardType;
  prompt: unknown[];
  detail: unknown[];
  data: FlashcardData;
  tags: string[];
  difficulty: FlashcardDifficulty;
  dueTime: number;
  lastReviewTime: number | null;
  reviewCount: number;
  /** FSRS 记忆状态（稳定性/难度），null = 新卡未学 */
  memoryStability: number | null;
  memoryDifficulty: number | null;
  status: FlashcardStatus;
  referenceSummary?: string | null;
  references: FlashcardReference[];
  createTime: number;
  updateTime: number;
}

export interface FlashcardUndoPrevious {
  memoryStability: number | null;
  memoryDifficulty: number | null;
  dueTime: number;
  lastReviewTime: number | null;
  reviewCount: number;
  status: FlashcardStatus;
  srs?: FlashcardSrsState;
}

export interface FlashcardUndoReviewPayload {
  cardId: number;
  reviewId: number;
  previous: FlashcardUndoPrevious;
  leechAutoSuspended?: boolean;
  buriedSiblings?: Array<{
    cardId: number;
    previousBuriedUntil: number | null;
    appliedBuriedUntil?: number;
  }>;
}

export interface FlashcardUndoReviewResult {
  card: Flashcard;
  siblings: Flashcard[];
}

export interface FlashcardReviewResult extends Flashcard {
  undo: FlashcardUndoReviewPayload;
  isInSessionStep: boolean;
  leechTriggered?: boolean;
  leechAutoSuspended?: boolean;
  buriedSiblingIds?: number[];
}

export interface FlashcardBuryResult {
  card: Flashcard;
  previousBuriedUntil: number | null;
}

export interface FlashcardRescheduleResult {
  cards: Flashcard[];
  previous: FlashcardProgressSnapshot[];
}

export interface FlashcardProgressSnapshot {
  resetToken: string;
  cardId: number;
  memoryStability: number | null;
  memoryDifficulty: number | null;
  dueTime: number;
  lastReviewTime: number | null;
  reviewCount: number;
  status: FlashcardStatus;
  srs: FlashcardSrsState;
}

export interface FlashcardResetProgressResult {
  card: Flashcard;
  previous: FlashcardProgressSnapshot;
}

export interface FlashcardDiagnosisLeechItem {
  id: number;
  deckId: number;
  deckName: string;
  type: FlashcardType;
  promptPreview: string;
  lapses: number;
  reviewCount: number;
  stability: number | null;
  status: FlashcardStatus;
  tags: string[];
  sourceAnchor: FlashcardSourceAnchor | null;
}

export interface FlashcardDiagnosisReport {
  scopeDeckId: number | null;
  scopeDeckName: string | null;
  windowDays: number;
  targetRetention: number;
  retention: import("@tau/shared/flashcard-analytics").FlashcardRetentionStats;
  leechThreshold: number;
  leeches: FlashcardDiagnosisLeechItem[];
  recentWrongCardIds: number[];
  recentWrongCards: Array<{
    id: number;
    deckId: number;
    deckName: string;
    promptPreview: string;
    wrongCount: number;
    lapses: number;
  }>;
  weakTags: Array<{ tag: string; wrongCount: number; leechCount: number }>;
}
