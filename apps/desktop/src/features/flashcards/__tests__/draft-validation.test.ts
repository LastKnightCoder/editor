import { extractPlainText, isEmptyContent } from "@/utils/flashcard";
import { describe, expect, it } from "vitest";
import type { FlashcardDraft } from "@/services/flashcard-creation";
import type { Flashcard } from "@/types";
import { assertFlashcardDraft } from "../validateDraft";
import { changeFormType, emptyForm, validate } from "../editorModel";
import { parseFlashcardResponse } from "../generation/parse";
import { judgeAnswer } from "../model";

const blank = {
  type: "flashcard-blank",
  blankId: "capital",
  answer: "Paris",
  children: [{ text: "Paris" }],
};
const draftWith = (nodes: object[]): FlashcardDraft => ({
  type: "cloze",
  prompt: [{ type: "paragraph", children: nodes }] as FlashcardDraft["prompt"],
  data: {},
});

describe("填空草稿与表单校验", () => {
  it.each([
    ["缺少标识", { ...blank, blankId: undefined }],
    ["空标识", { ...blank, blankId: " " }],
    ["缺少答案", { ...blank, answer: undefined }],
    ["空答案", { ...blank, answer: " " }],
    ["非文本答案", { ...blank, answer: 123 }],
    ["错误备选答案容器", { ...blank, alternativeAnswers: "巴黎" }],
    ["非文本备选答案", { ...blank, alternativeAnswers: [null] }],
    ["空备选答案", { ...blank, alternativeAnswers: [" "] }],
  ])("%s 在插件、模型和编辑保存入口均被拒绝", (_name, node) => {
    const draft = draftWith([node]);
    expect(() => assertFlashcardDraft(draft)).toThrow("填空");
    expect(() => parseFlashcardResponse(JSON.stringify([draft]))).toThrow("填空");
    expect(validate({ ...emptyForm(1, "cloze"), prompt: draft.prompt })?.message).toMatch(/填空/);
  });

  it("拒绝嵌套在不同段落中的重复填空标识", () => {
    const draft = draftWith([blank]);
    draft.prompt.push({
      type: "blockquote",
      children: draftWith([{ ...blank }]).prompt,
    } as FlashcardDraft["prompt"][number]);
    expect(() => assertFlashcardDraft(draft)).toThrow("标识不能重复");
    expect(() => parseFlashcardResponse(JSON.stringify([draft]))).toThrow("标识不能重复");
  });

  it("有效富文本与模型文本填空保留正常判分和备选答案", () => {
    const rich = draftWith([{ ...blank, alternativeAnswers: ["巴黎"] }]);
    expect(() => assertFlashcardDraft(rich)).not.toThrow();
    expect(judgeAnswer(rich as Flashcard, { cloze: { capital: " PARIS " } })).toBe(true);
    expect(judgeAnswer(rich as Flashcard, { cloze: { capital: "巴黎" } })).toBe(true);
    expect(judgeAnswer(rich as Flashcard, { cloze: { capital: "伦敦" } })).toBe(false);
    expect(
      parseFlashcardResponse(
        JSON.stringify([{ type: "cloze", prompt: "法国首都是{{blank:巴黎}}", data: {} }])
      )
    ).toHaveLength(1);
  });
});

describe("富文本答案保全", () => {
  it("公式和图片是实际内容，公式参与纯文本双写，空段落仍可清除", () => {
    const math = [
      { type: "block-math", tex: "E=mc^2", children: [{ text: "" }] },
    ] as Flashcard["prompt"];
    const image = [
      { type: "image", url: "test.png", children: [{ text: "" }] },
    ] as Flashcard["prompt"];
    expect(isEmptyContent(math)).toBe(false);
    expect(isEmptyContent(image)).toBe(false);
    expect(extractPlainText(math)).toBe("E=mc^2");
    expect(isEmptyContent(emptyForm(1, "qa").prompt)).toBe(true);
  });

  it("换题型重建专属答案但保留富文本解析", () => {
    const explanationRich = [
      { type: "paragraph", children: [{ text: "分析", bold: true }] },
    ] as Flashcard["prompt"];
    const form = {
      ...emptyForm(1, "qa"),
      data: { answer: "旧答案", explanation: "分析", explanationRich },
    };
    const changed = changeFormType(form, "boolean");
    expect(changed.data.answer).toBeUndefined();
    expect(changed.data.explanationRich).toEqual(explanationRich);
    expect(changed.data.explanation).toBe("分析");
  });
});
