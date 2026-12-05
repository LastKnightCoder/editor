import type { IContent } from "./content";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import type { Descendant } from "slate";
import type { VLCitationTarget } from "@/utils/vlCitation";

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
  booleanAnswer?: boolean;
  explanation?: string;
  hint?: string;
  referenceNotes?: string;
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

  // 查询时携带的完整内容（来自 contents 表）
  // 如果内容被删除，此字段为 null
  content?: IContent | null;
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
  previous: Pick<
    Flashcard,
    "memoryStability" | "memoryDifficulty" | "dueTime" | "lastReviewTime" | "reviewCount" | "status"
  >;
}

export interface FlashcardReviewResult extends Flashcard {
  undo: FlashcardUndoReviewPayload;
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
