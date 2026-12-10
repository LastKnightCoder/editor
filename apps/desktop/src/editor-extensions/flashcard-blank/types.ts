import type { Descendant } from "slate";

export interface FlashcardBlankElement {
  type: "flashcard-blank";
  blankId: string;
  placeholder: string;
  answer: string;
  alternativeAnswers?: string[];
  /** 分组填空组号（1..6，默认 1） */
  group?: number;
  uuid: string;
  children: Descendant[];
}
