import { expect, it } from "vitest";
import type { VLQuizItem } from "@/types";
import { desktopLocaleSource } from "@/app/i18n/runtime";
import { notebookTranslator, notebookNumber } from "@/features/vibe-learning/i18n";
import { buildQuizAskAiQuote, formatQuizAnswerSummary } from "../quizCitations";

const item = (type: VLQuizItem["type"], data: VLQuizItem["data"]): VLQuizItem => ({
  id: 1,
  quizSetId: 1,
  type,
  data,
  prompt: [],
  detail: [],
  tags: [],
  difficulty: "standard",
  sortOrder: 0,
  createTime: 0,
  updateTime: 0,
});
const labels = { trueLabel: "true", falseLabel: "false", unansweredLabel: "empty" };

it("填空复盘按题干空位对账，逆序填写和漏填不会移动答案位置", () => {
  const question = item("cloze", {});
  question.prompt = [
    {
      type: "paragraph",
      children: [
        {
          type: "flashcard-blank",
          blankId: "a",
          answer: "first",
          placeholder: "",
          uuid: "a",
          children: [{ type: "formatted", text: "" }],
        },
        {
          type: "flashcard-blank",
          blankId: "b",
          answer: "second",
          placeholder: "",
          uuid: "b",
          children: [{ type: "formatted", text: "" }],
        },
      ],
    },
  ];
  expect(formatQuizAnswerSummary(question, { b: "second", a: "first" }, labels)).toEqual({
    userLabel: "first / second",
    correctLabel: "first / second",
  });
  expect(formatQuizAnswerSummary(question, { b: "second" }, labels)).toEqual({
    userLabel: "empty / second",
    correctLabel: "first / second",
  });
  question.prompt = [];
  question.data.blanks = [{ id: "b", answer: "second", placeholder: "" }];
  expect(formatQuizAnswerSummary(question, { b: "second" }, labels).userLabel).toBe("second");
});

it.each([
  [
    "single-choice",
    {
      options: [
        { id: "a", label: "A", isCorrect: true },
        { id: "b", label: "B", isCorrect: false },
      ],
    },
    "b",
    "B",
    "A",
  ],
  [
    "multiple-choice",
    {
      options: [
        { id: "a", label: "A", isCorrect: true },
        { id: "b", label: "B", isCorrect: true },
      ],
    },
    ["b", "a"],
    "A；B",
    "A；B",
  ],
  ["boolean", { booleanAnswer: true }, false, "false", "true"],
  ["qa", { answer: "reference" }, "my answer", "my answer", "reference"],
] as const)(
  "%s 复盘与问 AI 使用同一份答案语义",
  (type, data, userAnswer, userLabel, correctLabel) => {
    const question = item(type, structuredClone(data) as VLQuizItem["data"]);
    expect(formatQuizAnswerSummary(question, userAnswer, labels)).toEqual({
      userLabel,
      correctLabel,
    });
    const quote = buildQuizAskAiQuote({
      quizSetName: "quiz",
      questionIndex: 0,
      item: question,
      userAnswer,
      resources: [],
      labels,
    });
    expect(quote.text).toContain(userLabel);
    expect(quote.text).toContain(correctLabel);
  }
);

it("问 AI 的题号和字段模板跟随三语词典，换语不改变答案内容", () => {
  const original = desktopLocaleSource.getSnapshot();
  try {
    for (const locale of ["zh-CN", "zh-TW", "en-US"]) {
      desktopLocaleSource.setLocale(locale);
      const quote = buildQuizAskAiQuote({
        quizSetName: "quiz",
        questionIndex: 2,
        item: item("qa", { answer: "reference", explanation: "evidence" }),
        userAnswer: "my answer",
        resources: [],
        labels,
      });
      expect(quote.locationLabel).toBe(
        notebookTranslator.t("quiz.quoteLocation", { number: notebookNumber(3) })
      );
      expect(quote.text.split("\n")).toEqual([
        notebookTranslator.t("quiz.quoteQuestion", { number: notebookNumber(3), prompt: "" }),
        notebookTranslator.t("quiz.quoteUserAnswer", { answer: "my answer" }),
        notebookTranslator.t("quiz.quoteCorrectAnswer", { answer: "reference" }),
        notebookTranslator.t("quiz.quoteExplanation", { explanation: "evidence" }),
      ]);
    }
  } finally {
    desktopLocaleSource.setLocale(original);
  }
});
