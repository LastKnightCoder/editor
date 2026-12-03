import type { Descendant } from "slate";
import { describe, expect, it } from "vitest";
import { createMarkdownProcessor, decodeTauMarkdown, encodeTauMarkdown } from "@tau/markdown";
import { editorMarkdownCodecs } from "@tau/editor/markdown";
import { detailCodec } from "@tau/editor/extensions/detail/markdown";
import { codeBlockCodec } from "@tau/editor/extensions/code-block/markdown";
import { calloutCodec } from "@tau/editor/extensions/callout/markdown";

import { columnsMarkdownCodecs } from "../markdown";

describe("columns Markdown 与 Tau Markdown 编解码", () => {
  const processor = createMarkdownProcessor({
    codecs: [
      ...editorMarkdownCodecs,
      calloutCodec,
      detailCodec,
      codeBlockCodec,
      ...columnsMarkdownCodecs,
    ],
  });

  it("空首列保留且后续段落的源码位置对齐", () => {
    const source = "::::columns\n:::column\n\n:::\n:::column\nright\n:::\n::::";
    const parsed = processor.importFromMarkdownWithPositions(source);
    expect(parsed.content[0]).toMatchObject({
      children: [{ children: [{ type: "paragraph" }] }, { children: [{ type: "paragraph" }] }],
    });
    const result = processor.getMarkdownWithPositions(parsed.content);
    for (const mapper of [parsed.positionMap, result.positionMap]) {
      expect(mapper.slateToMarkdown({ path: [0, 1, 0, 0], offset: 2 })).toEqual({ line: 5, ch: 2 });
    }
    expect(processor.importFromMarkdown(result.markdown)).toEqual(parsed.content);
  });

  it("普通文字中的指令同名词保持原文", () => {
    const input = "value :column and :columns end";
    expect(processor.getMarkdown(processor.importFromMarkdown(input)).trim()).toBe(input);
  });

  it("外层详情和列内含缩进冒号的代码在导出后保留内容与层级", () => {
    const src = [
      "::::::::detail{title=D}",
      ":::::::columns",
      "::::::column",
      "```js",
      "a",
      "  ::::",
      "z",
      "```",
      "::::::",
      ":::column",
      "右",
      ":::",
      ":::::::",
      "",
      "尾段",
      "::::::::",
    ].join("\n");
    const parsed = processor.importFromMarkdown(src);
    const restored = processor.importFromMarkdown(processor.getMarkdown(parsed));
    expect(restored).toMatchObject([
      {
        type: "detail",
        children: [
          {
            type: "columns",
            children: [
              { children: [{ code: "a\n  ::::\nz" }] },
              { children: [{ type: "paragraph" }] },
            ],
          },
          { type: "paragraph", children: [{ text: "尾段" }] },
        ],
      },
    ]);
  });

  it("均分多列导出省略 weight，且导入导出严格往返", () => {
    const source = [
      "::::columns",
      ":::column",
      "左列正文",
      ":::",
      ":::column",
      "右列第一段",
      "",
      "右列第二段",
      ":::",
      "::::",
    ].join("\n");

    const parsed = processor.importFromMarkdown(source);
    expect(parsed).toEqual([
      {
        type: "columns",
        children: [
          {
            type: "column",
            children: [{ type: "paragraph", children: [{ type: "formatted", text: "左列正文" }] }],
          },
          {
            type: "column",
            children: [
              { type: "paragraph", children: [{ type: "formatted", text: "右列第一段" }] },
              { type: "paragraph", children: [{ type: "formatted", text: "右列第二段" }] },
            ],
          },
        ],
      },
    ]);

    const exported = processor.getMarkdown(parsed);
    expect(exported).not.toContain("weight=");
    expect(processor.importFromMarkdown(exported)).toEqual(parsed);
  });

  it("非均分列保留 weight 属性并可往返解析", () => {
    const doc: Descendant[] = [
      {
        type: "columns",
        children: [
          {
            type: "column",
            weight: 1.5,
            children: [{ type: "paragraph", children: [{ type: "formatted", text: "宽列" }] }],
          },
          {
            type: "column",
            weight: 0.5,
            children: [{ type: "paragraph", children: [{ type: "formatted", text: "窄列" }] }],
          },
        ],
      },
    ];

    const md = processor.getMarkdown(doc);
    expect(md).toContain(":::column{weight=1.5}");
    expect(md).toContain(":::column{weight=0.5}");
    expect(processor.importFromMarkdown(md)).toEqual(doc);
  });

  it("列内嵌套 callout 时自动加长冒号围栏，避免闭合歧义", () => {
    const doc: Descendant[] = [
      {
        type: "columns",
        children: [
          {
            type: "column",
            children: [
              {
                type: "callout",
                calloutType: "tip",
                title: "提示",
                children: [
                  { type: "paragraph", children: [{ type: "formatted", text: "嵌套内容" }] },
                ],
              },
            ],
          },
          {
            type: "column",
            children: [{ type: "paragraph", children: [{ type: "formatted", text: "右列" }] }],
          },
        ],
      },
    ];

    const md = processor.getMarkdown(doc);
    expect(md).toContain(":::::columns");
    expect(md).toContain("::::column");
    expect(processor.importFromMarkdown(md)).toEqual(doc);
  });

  it("Tau Markdown v1 完整保留 columns / column 的 collabId 与 weight", () => {
    const doc = [
      {
        type: "columns",
        collabId: "cols-1",
        children: [
          {
            type: "column",
            collabId: "col-1",
            weight: 1.4,
            children: [
              {
                type: "paragraph",
                collabId: "p-1",
                children: [{ type: "formatted", text: "示例文本" }],
              },
            ],
          },
          {
            type: "column",
            collabId: "col-2",
            weight: 0.6,
            children: [
              {
                type: "paragraph",
                collabId: "p-2",
                children: [{ type: "formatted", text: "示例文本" }],
              },
            ],
          },
        ],
      },
    ];

    const encoded = encodeTauMarkdown(doc, { processor });
    const decoded = decodeTauMarkdown(encoded, { processor });
    expect(decoded.content).toEqual(doc);
  });
});
