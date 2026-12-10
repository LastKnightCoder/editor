import { describe, expect, it } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import { visit } from "unist-util-visit";
import { createMarkdownProcessor } from "@tau/markdown";
import { desktopMarkdownCodecs } from "../markdown-codecs";
import { buildEbookCitationMarkdown } from "../ebookCitation";
import remarkEbookCitation from "../remark-ebook-citation";

const codec = desktopMarkdownCodecs.find(codec => codec.type === "ebook-ref")!;
const processor = createMarkdownProcessor({ codecs: [codec] });

describe("电子书引用跨编辑器与对话的定位契约", () => {
  it("包含特殊字符的出处节点往返后保留 CFI、来源库和标注身份", () => {
    const node = {
      type: "ebook-ref",
      bookId: 7,
      chapterIndex: 2,
      annotationId: 9,
      databaseName: "book shelf & 100%.db",
      label: "[第三章] *引用* `x` & '示例'",
      cfi: "epubcfi(/6/4!/4/2[id's%25]:0)",
      children: [{ type: "formatted", text: "" }],
    };
    const markdown = codec.serializer!.toMarkdown!(node, "", {
      elementToMarkdown: () => "",
      leafToMarkdown: () => "",
    } as never);
    const imported = processor.importFromMarkdown(markdown);
    expect(imported[0]).toMatchObject({ children: [node] });
  });

  it("MCP 引用导入后仍携带原始 CFI，含代码和强调的摘要保持可点击", async () => {
    const cfi = "epubcfi(/6/4!/4/2/1:0)";
    const markdown = buildEbookCitationMarkdown({
      bookId: 7,
      chapterIndex: 2,
      cfi,
      chapterTitle: "第三章",
      previewText: "value `x` and *y*",
    });
    expect(processor.importFromMarkdown(markdown)[0]).toMatchObject({
      children: [expect.objectContaining({ cfi })],
    });
    const parser = unified().use(remarkParse).use(remarkEbookCitation);
    const tree = await parser.run(parser.parse(markdown));
    const references: unknown[] = [];
    visit(tree, "ebookCitationReference", node => references.push(node));
    expect(references).toMatchObject([
      { data: { hProperties: { "data-cfi": cfi, "data-book-id": "7" } } },
    ]);
  });

  it("读取已有带引号的原始 CFI 时不把引号或属性文本带进定位串", async () => {
    const cfi = "epubcfi(/6/4!/4/2/1:0)";
    const parser = unified().use(remarkParse).use(remarkEbookCitation);
    const tree = await parser.run(
      parser.parse(`:ebookref[第三章]{bookId=7 chapterIndex=2 cfi="${cfi}" label="书中引用"}`)
    );
    const references: unknown[] = [];
    visit(tree, "ebookCitationReference", node => references.push(node));
    expect(references).toMatchObject([{ data: { hProperties: { "data-cfi": cfi } } }]);
  });
});
