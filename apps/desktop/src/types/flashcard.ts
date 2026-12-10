import type { IContent } from "./content";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import type { Descendant } from "slate";
import type { VLCitationTarget } from "@/utils/vlCitation";
import type {
  CustomStudyFilter,
  CustomStudyOrder,
  CustomStudyPreset,
  DeckTreeNode,
  FlashcardDeckScheduleOverride,
  FlashcardLeechAction,
  FlashcardScheduleConfig,
  FlashcardSrsState,
  FlashcardTodayUsage,
} from "@tau/shared/flashcard-schedule";
import type {
  FlashcardRetentionStats,
  RetentionBucket,
  RetentionWindowStats,
} from "@tau/shared/flashcard-analytics";

export type {
  CustomStudyFilter,
  CustomStudyOrder,
  CustomStudyPreset,
  DeckTreeNode,
  FlashcardDeckScheduleOverride,
  FlashcardLeechAction,
  FlashcardRetentionStats,
  FlashcardScheduleConfig,
  FlashcardSrsState,
  FlashcardTodayUsage,
  RetentionBucket,
  RetentionWindowStats,
};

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

export interface FlashcardBlank {
  id: string;
  placeholder: string;
  answer: string;
  alternativeAnswers?: string[];
}

export interface FlashcardData {
  options?: FlashcardOption[];
  blanks?: FlashcardBlank[];
  answer?: string;
  /** 问答题富文本参考答案（存在时优先于 answer 展示，answer 同步存纯文本摘要） */
  answerRich?: Descendant[];
  booleanAnswer?: boolean;
  explanation?: string;
  /** 富文本解析（存在时优先于 explanation 展示，explanation 同步存纯文本摘要） */
  explanationRich?: Descendant[];
  hint?: string;
  referenceNotes?: string;
  /** 学习步状态与累计遗忘次数（由调度事务维护，内容编辑保留原值） */
  srs?: FlashcardSrsState;
  /** Notebook 测验题目对应的原文溯源坐标列表 */
  citations?: VLCitationTarget[];
  /** 来自 Notebook 测验的源题 ID，用于同牌组防重复导入 */
  sourceQuizItemId?: number;
}

export type FlashcardReferenceType = "content" | "custom";

export interface FlashcardReference {
  id: number;
  cardId: number;
  // 统一存储 contentId（来自 contents 表）
  // 对于 content 类型：引用已有内容的 contentId
  // 对于 custom 类型：新创建的 content 记录的 id
  contentId: number;
  // 引用类型：引用已有内容 或 自定义内容
  refType: FlashcardReferenceType;
  // 标题快照（用于快速显示，即使原内容被删除）
  title: string;
  createTime: number;
  updateTime: number;

  // 查询时携带的完整内容（来自 contents 表）；列表摘要态为 undefined，按需加载后填充，源内容已删为 null
  content?: IContent | null;
  /** 列表摘要态标明源正文是否仍存在，避免预拉整篇 Slate JSON */
  hasContent?: boolean;
}

export interface FlashcardReferenceInput {
  // 对于 content 类型：传入已有内容的 contentId
  // 对于 custom 类型：传入富文本内容，后端会创建 content 记录并返回 contentId
  refType: FlashcardReferenceType;
  contentId?: number; // content 类型时必填
  title: string;
  customContent?: Descendant[]; // custom 类型时必填
  contracts?: ContentContractDictionary;
}

export interface FlashcardDeckStats {
  totalCards: number;
  dueCount: number;
  learningCount: number;
  newCount: number;
  lastReviewedTime: number | null;
}

export interface FlashcardDeck {
  id: number;
  name: string;
  description: string;
  coverColor: string;
  emoji: string;
  sortOrder: number;
  meta: Record<string, unknown> | null;
  createTime: number;
  updateTime: number;
  stats?: FlashcardDeckStats;
}

export interface CreateFlashcardDeckInput {
  name: string;
  description?: string;
  coverColor?: string;
  emoji?: string;
  sortOrder?: number;
  meta?: Record<string, unknown> | null;
}

export interface UpdateFlashcardDeckInput extends Partial<CreateFlashcardDeckInput> {
  id: number;
}

export interface Flashcard {
  id: number;
  deckId: number;
  type: FlashcardType;
  prompt: Descendant[];
  detail: Descendant[];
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
  /** 列表轻量摘要模式标记（不携带 detail/answerRich/explanationRich 与参考资料正文） */
  isSummary?: boolean;
  /** 摘要模式下的纯文本题干预览（填空显示为 ＿＿） */
  promptPreview?: string;
  /** 摘要模式下的纯文本答案预览 */
  answerPreview?: string;
  /** 摘要模式下的参考资料数量 */
  referenceCount?: number;
  createTime: number;
  updateTime: number;
}

export interface CreateFlashcardInput {
  deckId: number;
  type: FlashcardType;
  prompt: Descendant[];
  detail?: Descendant[];
  data: FlashcardData;
  tags?: string[];
  difficulty?: FlashcardDifficulty;
  references?: FlashcardReferenceInput[];
}

export interface ImportQuizFlashcardsInput {
  targetDeck: { kind: "existing"; deckId: number } | { kind: "create"; name: string };
  cards: Array<Omit<CreateFlashcardInput, "deckId" | "references">>;
}

export interface ImportQuizFlashcardsResult {
  deck: FlashcardDeck;
  createdDeck: boolean;
  importedIds: number[];
  skippedCount: number;
}

export interface UpdateFlashcardInput extends Partial<Omit<CreateFlashcardInput, "deckId">> {
  id: number;
  deckId?: number;
  status?: FlashcardStatus;
  suspensionToken?: string;
}

export interface FlashcardReview {
  id: number;
  cardId: number;
  deckId: number;
  rating: FlashcardReviewRating;
  reviewTime: number;
  interval: number;
  /** 该次评分后的 FSRS 记忆状态快照 */
  stability: number;
  difficulty: number;
  notes?: string | null;
}

export interface FlashcardReviewPayload {
  cardId: number;
  deckId: number;
  rating: FlashcardReviewRating;
  notes?: string;
}

/** 撤销凭据由主进程评分事务返回，只能撤销仍为最新的那条记录。 */
export interface FlashcardUndoReviewPayload {
  cardId: number;
  reviewId: number;
  /** 本次评分是否因触发水蛭卡阈值而自动暂停（撤销时允许从 suspended 还原） */
  leechAutoSuspended?: boolean;
  previous: Pick<
    Flashcard,
    "memoryStability" | "memoryDifficulty" | "dueTime" | "lastReviewTime" | "reviewCount" | "status"
  > & {
    srs?: FlashcardSrsState;
  };
}

export interface FlashcardReviewResult extends Flashcard {
  undo: FlashcardUndoReviewPayload;
  /** 本次评分是否落在短时学习/重学步内（提示前端排入本轮重考） */
  isInSessionStep: boolean;
  /** 本次遗忘是否达到水蛭卡提醒阈值 */
  leechTriggered?: boolean;
  /** 触发水蛭卡规则且配置为自动暂停 */
  leechAutoSuspended?: boolean;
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

export interface FlashcardReviewDayStats {
  dayStart: number;
  count: number;
  easy: number;
  normal: number;
  struggle: number;
  hard: number;
}

export interface FlashcardQueueRequest {
  deckId?: number | null;
  limit?: number;
  includeUpcoming?: boolean;
  statuses?: FlashcardStatus[];
}

/** 统计页聚合结果：窗口内评分分布 + 未来 7 天（含今日）逐日到期数 */
export interface FlashcardReviewStats {
  ratings: Record<FlashcardReviewRating, number>;
  total: number;
  dueBuckets: number[];
}

/**
 * AI 评判结果
 */
export type { AIJudgementResult } from "@tau/ai/flashcards";

/**
 * AI 评判状态
 */
export type AIJudgementStatus = "idle" | "loading" | "success" | "error";
