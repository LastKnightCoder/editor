import { expect, it } from "vitest";
import { decodeTauMarkdown } from "@tau/markdown";
import { assertNoMarkdownInEditedTauText, isBlankTauDocument } from "../tau-raw-text-guard";

const rawParagraph = (text: string, json = false) =>
  [
    ':::tau {"type":"paragraph"}',
    `\`\`\`tau-text${json ? "-json" : ""} {"type":"formatted"}`,
    json ? JSON.stringify(text) : text,
    "```",
    ":::",
  ].join("\n");

// Agent 的自动换行及相邻英文曾绕过正则，让格式符号继续进入原始文本。
it.each([
  "**foo\nbar**",
  "~~foo\nbar~~",
  "**foo*bar**",
  "prefix:styled-text[red]{color=red}",
  "Heading\n===",
  "---",
  "\\\\**bold**",
  "第一段\n\n第二段",
  String.raw`\[label](https://example.com)`,
])("拒绝新增原始文本中的有效 Markdown：%s", text => {
  expect(() => assertNoMarkdownInEditedTauText("", rawParagraph(text))).toThrow(
    expect.objectContaining({ code: "RAW_TEXT_MARKDOWN_REJECTED" })
  );
});

it.each([
  " plain corrected ",
  "普通文本\n软换行",
  String.raw`\*\*literal\*\*`,
  String.raw`prefix\:styled-text[red]{color=red}`,
  String.raw`\[label](/document)`,
])("允许纯文本修正和已转义的格式符号：%s", text => {
  expect(() =>
    assertNoMarkdownInEditedTauText(rawParagraph(" old "), rawParagraph(text))
  ).not.toThrow();
});

it("原文未改动的字面量按多重集放行，但新增同文副本仍拒绝", () => {
  const original = rawParagraph("**literal**");
  expect(() => assertNoMarkdownInEditedTauText(original, original)).not.toThrow();
  expect(() => assertNoMarkdownInEditedTauText(original, original + "\n" + original)).toThrow(
    expect.objectContaining({ code: "RAW_TEXT_MARKDOWN_REJECTED" })
  );
});

it("CRLF、动态围栏与 JSON 字符串不影响扫描，字段及 tau-md 内的代码示例不参与护栏", () => {
  const prefix = [
    ':::tau {"type":"blockquote"}',
    '````tau-field {"key":"example"}',
    rawParagraph("## 字段示例"),
    "````",
    "`````tau-md",
    "````markdown",
    rawParagraph("## 代码示例"),
    "````",
    "`````",
    ":::",
  ]
    .join("\n")
    .replace(/\n/g, "\r\n");
  expect(() => assertNoMarkdownInEditedTauText("", prefix)).not.toThrow();
  const source = prefix + "\r\n" + rawParagraph("**bad\nformat**", true).replace(/\n/g, "\r\n");
  expect(() =>
    decodeTauMarkdown(rawParagraph("**bad\nformat**", true), { fragment: true })
  ).not.toThrow();
  expect(() => assertNoMarkdownInEditedTauText("", source)).toThrow(
    expect.objectContaining({ code: "RAW_TEXT_MARKDOWN_REJECTED" })
  );
  const code = rawParagraph("## code\n**literal**", true).replace('"paragraph"', '"code-block"');
  expect(() => assertNoMarkdownInEditedTauText("", code)).not.toThrow();
});

it("空白放行只接受无自定义数据的空段落", () => {
  const empty = { type: "paragraph", children: [{ type: "formatted", text: "" }] };
  expect(isBlankTauDocument([])).toBe(true);
  expect(isBlankTauDocument([empty])).toBe(true);
  for (const node of [
    { ...empty, color: "red" },
    { ...empty, align: "center" },
    { ...empty, custom: false },
    { ...empty, type: "plugin-node" },
    { ...empty, children: [{ type: "formatted", text: "", bold: true }] },
  ])
    expect(isBlankTauDocument([node])).toBe(false);
});
