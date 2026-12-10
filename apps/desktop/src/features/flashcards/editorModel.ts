import { FlashcardsError } from "./errors";
import type {
  Flashcard,
  FlashcardData,
  FlashcardDifficulty,
  FlashcardReferenceInput,
  FlashcardType,
} from "@/types";
import { createEmptyFlashcardData, isEmptyContent, textToDescendants } from "@/utils/flashcard";
import type { Descendant } from "slate";
import { blanksOf } from "./model";

export type FormReference = FlashcardReferenceInput & { formId: string };
export const createFormReference = (reference: FlashcardReferenceInput): FormReference => ({
  ...reference,
  formId: crypto.randomUUID(),
});

export interface FormState {
  deckId: number;
  type: FlashcardType;
  prompt: Descendant[];
  detail: Descendant[];
  data: FlashcardData;
  difficulty: FlashcardDifficulty;
  tags: string[];
  references: FormReference[];
}

export function emptyForm(deckId: number, type: FlashcardType): FormState {
  return {
    deckId,
    type,
    prompt: textToDescendants(""),
    detail: textToDescendants(""),
    data: createEmptyFlashcardData(type),
    difficulty: "standard",
    tags: [],
    references: [],
  };
}

export function formFromCard(card: Flashcard): FormState {
  return {
    deckId: card.deckId,
    type: card.type,
    prompt: card.prompt,
    detail: card.detail?.length ? card.detail : textToDescendants(""),
    data: card.data ?? createEmptyFlashcardData(card.type),
    difficulty: card.difficulty,
    tags: card.tags ?? [],
    references: (card.references ?? []).map(ref =>
      createFormReference({
        refType: ref.refType,
        title: ref.title,
        contentId: ref.refType === "content" ? ref.contentId : undefined,
        customContent: ref.refType === "custom" ? ref.content?.content : undefined,
        contracts: ref.refType === "custom" ? ref.content?.contracts : undefined,
      })
    ),
  };
}

export function changeFormType(form: FormState, type: FlashcardType): FormState {
  if (form.type === type) return form;
  return {
    ...form,
    type,
    data: {
      ...createEmptyFlashcardData(type),
      hint: form.data.hint,
      explanation: form.data.explanation,
      explanationRich: form.data.explanationRich,
    },
  };
}

export function validate(form: FormState): FlashcardsError | null {
  if (isEmptyContent(form.prompt))
    return new FlashcardsError("题干不能为空", "ui.thePromptCannotBeEmpty");
  if (form.type === "cloze") {
    const blanks = blanksOf(form.prompt);
    if (blanks.length === 0)
      return new FlashcardsError(
        "填空题至少需要一个填空：在题干里选中文字，用工具栏设为填空",
        "ui.clozeCardsNeedABlankSelectTextInThePrompt"
      );
    const ids = new Set<string>();
    for (const blank of blanks) {
      if (typeof blank.blankId !== "string" || !blank.blankId.trim())
        return new FlashcardsError("填空标识不能为空", "ui.blankIDCannotBeEmpty");
      if (ids.has(blank.blankId))
        return new FlashcardsError("填空标识不能重复", "ui.blankIDsMustBeUnique");
      ids.add(blank.blankId);
      if (typeof blank.answer !== "string" || !blank.answer.trim())
        return new FlashcardsError("填空答案不能为空", "ui.blankAnswerCannotBeEmpty");
      if (
        blank.alternativeAnswers !== undefined &&
        (!Array.isArray(blank.alternativeAnswers) ||
          blank.alternativeAnswers.some(answer => typeof answer !== "string" || !answer.trim()))
      )
        return new FlashcardsError(
          "填空备选答案必须是非空文本列表",
          "ui.alternativeAnswersMustBeAListOfNonemptyStrings"
        );
    }
  }
  if (form.type === "single-choice" || form.type === "multiple-choice") {
    const options = (form.data.options ?? []).filter(o => o.label.trim());
    if (options.length < 2)
      return new FlashcardsError("至少填写两个选项", "ui.enterAtLeastTwoOptions");
    if (!options.some(o => o.isCorrect))
      return new FlashcardsError("请标记正确答案", "ui.markTheCorrectAnswer");
  }
  return null;
}
