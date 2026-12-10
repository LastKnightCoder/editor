import { expect, it } from "vitest";
import { expandFlashcardDraft } from "./flashcard-variants";
const richText = (text: string) => [{ type: "paragraph", children: [{ type: "formatted", text }] }];
const plainText = (nodes: ReturnType<typeof richText>) =>
  nodes.map(n => n.children.map(c => c.text).join("")).join("\n");
it("双向候选的题干与富文本答案同时对调", () => {
  const prompt = richText("术语");
  const answerRich = richText("定义");
  const variants = expandFlashcardDraft(
    { type: "qa", prompt, data: { answer: "定义", answerRich } },
    { reversible: true, textToNodes: richText, plainText }
  );
  expect(
    variants.map(c => [plainText(c.prompt), c.data.answer, plainText(c.data.answerRich)])
  ).toEqual([
    ["术语", "定义", "定义"],
    ["定义", "术语", "术语"],
  ]);
});

it("分组子卡共享来源和题面，只有考察组不同", () => {
  const prompt = [
    {
      type: "paragraph",
      children: [
        { type: "flashcard-blank", blankId: "a", group: 1, answer: "A" },
        { type: "flashcard-blank", blankId: "b", group: 1, answer: "B" },
        { type: "flashcard-blank", blankId: "c", group: 2, answer: "C" },
      ],
    },
  ];
  const sourceAnchor = { kind: "web-url", url: "https://example.com" };
  const variants = expandFlashcardDraft(
    { type: "cloze", prompt, data: { sourceAnchor } },
    { textToNodes: () => prompt, plainText: () => "" }
  );
  const groups = variants.map(
    card => card.data as typeof card.data & { clozeGroup?: number; siblingGroupId?: string }
  );
  expect(groups.map(data => data.clozeGroup)).toEqual([1, 2]);
  expect(groups[0].siblingGroupId).toEqual(expect.any(String));
  expect(groups[1].siblingGroupId).toBe(groups[0].siblingGroupId);
  expect(variants.map(card => card.prompt)).toEqual([prompt, prompt]);
  expect(variants.map(card => card.data.sourceAnchor)).toEqual([sourceAnchor, sourceAnchor]);
});

it("双向候选没有可作题面的答案时在写入前拒绝派生", () => {
  expect(() =>
    expandFlashcardDraft(
      { type: "qa", prompt: richText("题干"), data: { answer: " " } },
      { reversible: true, textToNodes: richText, plainText }
    )
  ).toThrow("参考答案");
});
