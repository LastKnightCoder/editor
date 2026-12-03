import { expect, it } from "vitest";
import { getEditorText } from "../editor";
import type { Descendant } from "slate";
import type { FormattedText } from "@tau/editor";

const text = (value: string): FormattedText => ({ type: "formatted", text: value });

it("预览在跨节点截断时保留正文顺序与空文本边界", () => {
  const content: Descendant[] = [
    { type: "paragraph", children: [text(""), text("甲乙")] },
    { type: "paragraph", children: [text("丙丁戊")] },
  ];
  expect(getEditorText(content, 3)).toBe("甲乙丙");
  expect(getEditorText(content, 0)).toBe("");
  expect(getEditorText([], 3)).toBe("");
});

it("负数、非整数与无界长度沿用原有截断语义", () => {
  const content: Descendant[] = [{ type: "paragraph", children: [text("abc"), text("def")] }];
  expect(getEditorText(content, -2)).toBe("abcd");
  expect(getEditorText(content, 2.9)).toBe("ab");
  expect(getEditorText(content, Infinity)).toBe("abcdef");
  expect(getEditorText(content, NaN)).toBe("");
});
