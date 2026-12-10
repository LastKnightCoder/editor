import type { PluginFlashcardDraft } from "@tau/plugins";
import { assertContentNodes } from "@tau/plugins/content-input";
import { extractBlanks } from "./reviewFlow";
import { isEditorContentEmpty } from "../cards/editorContentUtils";

type MobileFlashcardDraftInput = Omit<PluginFlashcardDraft, "prompt" | "detail"> & {
  prompt: unknown[];
  detail?: unknown[];
};

export function validateMobileFlashcard(input: MobileFlashcardDraftInput & { deckId: number }) {
  if (!Number.isSafeInteger(input.deckId) || input.deckId <= 0) throw new Error("卡组编号无效");
  validateMobileFlashcardDraft(input);
}

export function validateMobileFlashcardDraft(input: MobileFlashcardDraftInput) {
  assertContentNodes(input.prompt);
  if (input.detail !== undefined) assertContentNodes(input.detail);
  if (isEditorContentEmpty(input.prompt)) throw new Error("请填写题干");
  if (
    input.difficulty !== undefined &&
    !["foundation", "standard", "advanced"].includes(input.difficulty)
  )
    throw new Error("闪卡难度无效");
  if (
    input.tags !== undefined &&
    (!Array.isArray(input.tags) || input.tags.some(tag => typeof tag !== "string"))
  )
    throw new Error("闪卡标签无效");
  const data = input.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("闪卡答案无效");
  for (const key of ["answer", "hint", "explanation", "referenceNotes"] as const)
    if (data[key] !== undefined && typeof data[key] !== "string") throw new Error("闪卡答案无效");
  switch (input.type) {
    case "qa":
      if (!data.answer?.trim()) throw new Error("请填写参考答案");
      break;
    case "boolean":
      if (typeof data.booleanAnswer !== "boolean") throw new Error("判断题答案无效");
      break;
    case "single-choice":
    case "multiple-choice": {
      const options = data.options;
      if (
        !Array.isArray(options) ||
        options.length < 2 ||
        options.some(
          option =>
            !option ||
            typeof option.id !== "string" ||
            !option.id.trim() ||
            typeof option.label !== "string" ||
            !option.label.trim() ||
            typeof option.isCorrect !== "boolean"
        )
      )
        throw new Error("至少提供两个有效选项");
      if (new Set(options.map(option => option.id)).size !== options.length)
        throw new Error("选项编号重复");
      const correct = options.filter(option => option.isCorrect).length;
      if (!correct || (input.type === "single-choice" && correct !== 1))
        throw new Error("正确答案数量无效");
      break;
    }
    case "cloze": {
      const blanks = extractBlanks(input.prompt);
      if (
        !blanks.length ||
        blanks.some(
          blank =>
            !blank.blankId ||
            !blank.answer.trim() ||
            blank.alternativeAnswers?.some(answer => typeof answer !== "string" || !answer.trim())
        ) ||
        new Set(blanks.map(blank => blank.blankId)).size !== blanks.length
      )
        throw new Error("请设置有效且编号不重复的填空");
      break;
    }
    default:
      throw new Error("闪卡题型无效");
  }
}
