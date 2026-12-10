// 复习判分与填空提取的纯函数（移植自桌面 ReviewModal 的 checkAnswer /
// extractBlanksFromContent，独立成模块便于单测）。调度写库在 Rust 侧，这里只判对错。

import {
  isClozeBlankAccepted,
  judgeClozeBlank,
  type ClozeJudgeVerdict,
  type ClozeReviewMode,
} from "@tau/shared/flashcard-cloze";
import type { Flashcard } from "./types";

/** 填空元素（嵌在 prompt 富文本里的行内节点） */
export interface BlankNode {
  blankId: string;
  answer: string;
  placeholder: string;
  alternativeAnswers?: string[];
  group?: number;
}

/** 用户的逐题型作答 */
export interface ReviewAnswer {
  singleChoice?: string;
  multipleChoice?: string[];
  cloze?: Record<string, string>;
  qa?: string;
  boolean?: boolean;
}

/** 从 Slate JSON 递归提取 flashcard-blank 行内元素（指定 activeGroup 时仅返回该组填空） */
export function extractBlanks(prompt: unknown[], activeGroup?: number): BlankNode[] {
  const blanks: BlankNode[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const record = node as Record<string, unknown>;
    if (record.type === "flashcard-blank" && typeof record.blankId === "string") {
      blanks.push({
        blankId: record.blankId,
        answer: typeof record.answer === "string" ? record.answer : "",
        placeholder: typeof record.placeholder === "string" ? record.placeholder : "",
        alternativeAnswers: Array.isArray(record.alternativeAnswers)
          ? (record.alternativeAnswers as string[])
          : undefined,
        group: typeof record.group === "number" ? record.group : 1,
      });
      return;
    }
    if (Array.isArray(record.children)) {
      record.children.forEach(walk);
    }
  };
  prompt.forEach(walk);
  if (activeGroup != null) {
    const filtered = blanks.filter(b => (b.group ?? 1) === activeGroup);
    if (filtered.length > 0) return filtered;
  }
  return blanks;
}

/** 单个填空的判定（精确 / 模糊 / 错误） */
export function getBlankVerdict(
  blank: BlankNode,
  userValue: string | undefined,
  fuzzy = true
): ClozeJudgeVerdict {
  return judgeClozeBlank(blank, userValue ?? "", { fuzzy });
}

/** 单个填空的判定（供整体判分与背面逐空高亮共用） */
export function isBlankCorrect(
  blank: BlankNode,
  userValue: string | undefined,
  fuzzy = true
): boolean {
  return isClozeBlankAccepted(blank, userValue ?? "", { fuzzy });
}

function checkCloze(card: Flashcard, answer: ReviewAnswer, fuzzy = true): boolean {
  const blanks = extractBlanks(card.prompt, card.data.clozeGroup);
  if (blanks.length === 0) return true;
  return blanks.every(blank => isBlankCorrect(blank, answer.cloze?.[blank.blankId], fuzzy));
}

/** 问答题及「点击揭晓」模式的填空题由用户自评（或 AI 评判），不预判对错。 */
export function checkAnswer(
  card: Flashcard,
  answer: ReviewAnswer,
  options?: { fuzzyCloze?: boolean; clozeMode?: ClozeReviewMode }
): boolean | null {
  switch (card.type) {
    case "single-choice": {
      const correct = card.data.options?.find(option => option.isCorrect);
      return !!correct && answer.singleChoice === correct.id;
    }
    case "multiple-choice": {
      const correctIds = new Set((card.data.options ?? []).filter(o => o.isCorrect).map(o => o.id));
      const userIds = new Set(answer.multipleChoice ?? []);
      return correctIds.size === userIds.size && [...correctIds].every(id => userIds.has(id));
    }
    case "cloze":
      if (options?.clozeMode === "reveal") return null;
      return checkCloze(card, answer, options?.fuzzyCloze ?? true);
    case "boolean":
      return answer.boolean === card.data.booleanAnswer;
    case "qa":
      return null;
    default:
      return false;
  }
}

/**
 * 该题型在当前作答下能否提交。问答题和点击揭晓模式的填空允许直接翻面自评；
 * 打字模式的填空要求全部空填完以减少误提交。
 */
export function canSubmitAnswer(
  card: Flashcard,
  answer: ReviewAnswer,
  options?: { clozeMode?: ClozeReviewMode }
): boolean {
  switch (card.type) {
    case "single-choice":
      return !!answer.singleChoice;
    case "multiple-choice":
      return (answer.multipleChoice?.length ?? 0) > 0;
    case "cloze":
      if (options?.clozeMode === "reveal") return true;
      return extractBlanks(card.prompt, card.data.clozeGroup).every(
        blank => !!answer.cloze?.[blank.blankId]?.trim()
      );
    case "boolean":
      return answer.boolean !== undefined;
    case "qa":
      return true;
    default:
      return false;
  }
}
