import { expect, it } from "vitest";
import { getEditorText, getInlineElementText } from "../editor";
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

it("纯文本与行内提取保留引用标签且不暴露定位语法", () => {
  const citation = {
    type: "vl-citation" as const,
    label: "论文 L10",
    resourceId: 1,
    children: [text("")],
  };
  const content: Descendant[] = [
    { type: "paragraph", children: [text("结论"), citation, text("。后文")] },
  ];
  expect(getEditorText(content, 100)).toBe("结论[论文 L10]。后文");
  expect(getEditorText(content, 5)).toBe("结论[论文");
  expect(getInlineElementText(citation)).toBe("[论文 L10]");
});
