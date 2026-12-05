import { notebookTranslator, notebookNumber } from "@/features/vibe-learning/i18n";
import type { Descendant } from "slate";
import type { VLQuizItem } from "@/types";
import type { VLResource } from "@/types/vibe-learning";
import { formatVLCitationLocation } from "@/utils/vlCitation";
import type { NotebookChatQuote } from "../../ChatPanel";

export interface SuspendedQuizInfo {
  quizSetId: number;
  quizSetName: string;
  current: number;
  total: number;
  step: "testing" | "result";
}

/** 将测验题干富文本（含 flashcard-blank）提取为可读纯文本 */
export function formatQuizPromptPlainText(nodes: Descendant[], revealBlanks = false): string {
  const visit = (node: unknown): string => {
    if (!node || typeof node !== "object") return "";
    const record = node as {
      type?: string;
      text?: string;
      answer?: string;
      children?: unknown[];
    };
    if (record.type === "flashcard-blank") {
      return revealBlanks && record.answer ? `【${record.answer}】` : "____";
    }
    if (typeof record.text === "string") return record.text;
    if (Array.isArray(record.children)) return record.children.map(visit).join("");
    return "";
  };
  return nodes
    .map(visit)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function formatQuizAnswerSummary(
  item: VLQuizItem,
  userAnswer: unknown,
  labels: {
    trueLabel: string;
    falseLabel: string;
    unansweredLabel: string;
  }
): { userLabel: string; correctLabel: string } {
  const { data } = item;

  switch (item.type) {
    case "single-choice": {
      const options = data.options ?? [];
      const selected = options.find(opt => opt.id === userAnswer);
      const correct = options.find(opt => opt.isCorrect);
      return {
        userLabel: selected?.label || labels.unansweredLabel,
        correctLabel: correct?.label || "—",
      };
    }
    case "multiple-choice": {
      const options = data.options ?? [];
      const selectedIds = new Set(Array.isArray(userAnswer) ? userAnswer : []);
      const selected = options.filter(opt => selectedIds.has(opt.id)).map(opt => opt.label);
      const correct = options.filter(opt => opt.isCorrect).map(opt => opt.label);
      return {
        userLabel: selected.length > 0 ? selected.join("；") : labels.unansweredLabel,
        correctLabel: correct.length > 0 ? correct.join("；") : "—",
      };
    }
    case "boolean": {
      const userLabel =
        userAnswer === true
          ? labels.trueLabel
          : userAnswer === false
            ? labels.falseLabel
            : labels.unansweredLabel;
      const correctLabel = data.booleanAnswer ? labels.trueLabel : labels.falseLabel;
      return { userLabel, correctLabel };
    }
    case "cloze": {
      const answerMap =
        userAnswer && typeof userAnswer === "object" && !Array.isArray(userAnswer)
          ? (userAnswer as Record<string, unknown>)
          : {};
      const blanks: { blankId: string; answer: string }[] = [];
      const walk = (node: unknown) => {
        if (!node || typeof node !== "object") return;
        const record = node as {
          type?: string;
          blankId?: string;
          answer?: string;
          children?: unknown[];
        };
        if (record.type === "flashcard-blank" && record.blankId && record.answer !== undefined) {
          blanks.push({ blankId: record.blankId, answer: record.answer });
        }
        if (Array.isArray(record.children)) record.children.forEach(walk);
      };
      item.prompt.forEach(walk);
      const ordered = blanks.length
        ? blanks
        : (data.blanks ?? []).map(blank => ({ blankId: blank.id, answer: blank.answer }));
      const userValues = ordered.map(blank => {
        const value = answerMap[blank.blankId];
        return typeof value === "string" && value.trim() ? value.trim() : labels.unansweredLabel;
      });
      const correctList = ordered.map(blank => blank.answer);
      return {
        userLabel: userValues.length > 0 ? userValues.join(" / ") : labels.unansweredLabel,
        correctLabel: correctList.length > 0 ? correctList.join(" / ") : "—",
      };
    }
    case "qa": {
      const userStr = typeof userAnswer === "string" ? userAnswer.trim() : "";
      return {
        userLabel: userStr || labels.unansweredLabel,
        correctLabel: data.answer?.trim() || "—",
      };
    }
    default:
      return { userLabel: labels.unansweredLabel, correctLabel: "—" };
  }
}

export function buildQuizAskAiQuote(params: {
  quizSetName: string;
  questionIndex: number;
  item: VLQuizItem;
  userAnswer?: unknown;
  resources: readonly VLResource[];
  labels: {
    trueLabel: string;
    falseLabel: string;
    unansweredLabel: string;
  };
}): NotebookChatQuote {
  const { quizSetName, questionIndex, item, userAnswer, resources, labels } = params;
  const promptText = formatQuizPromptPlainText(item.prompt, false);
  const { userLabel, correctLabel } = formatQuizAnswerSummary(item, userAnswer, labels);

  const primaryCitation = item.data.citations?.[0];
  const matchedResource = primaryCitation
    ? resources.find(r => r.id === primaryCitation.resourceId)
    : undefined;
  const citationLoc = primaryCitation ? formatVLCitationLocation(primaryCitation) : undefined;

  const t = notebookTranslator.t;
  const number = notebookNumber(questionIndex + 1);
  const lines = [
    t("quiz.quoteQuestion", { number, prompt: promptText }),
    t("quiz.quoteUserAnswer", { answer: userLabel }),
    t("quiz.quoteCorrectAnswer", { answer: correctLabel }),
    ...(item.data.explanation?.trim()
      ? [t("quiz.quoteExplanation", { explanation: item.data.explanation.trim() })]
      : []),
  ];

  const locationParts = [
    t("quiz.quoteLocation", { number }),
    matchedResource?.name
      ? `${matchedResource.name}${citationLoc ? ` ${citationLoc}` : ""}`
      : citationLoc,
  ].filter(Boolean);

  return {
    ...(primaryCitation?.resourceId ? { resourceId: primaryCitation.resourceId } : {}),
    sourceName: quizSetName,
    locationLabel: locationParts.join(" · "),
    text: lines.join("\n").slice(0, 600),
  };
}
