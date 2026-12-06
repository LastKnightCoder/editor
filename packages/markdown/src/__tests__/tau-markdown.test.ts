import { describe, expect, it } from "vitest";
import { createMarkdownProcessor } from "../processor.ts";
import { encodeTauMarkdown, decodeTauMarkdown, getTauMarkdownWithPositions } from "../tau/index.ts";
import { serializeUnknownBlock, serializeUnknownInline } from "../unknownNode.ts";
import { editorMarkdownCodecs } from "@tau/editor/markdown";
import { headerCodec } from "@tau/editor/extensions/header/markdown";
import { listMarkdownCodecs } from "@tau/editor/extensions/list/markdown";
import { codeBlockV2Codec } from "@tau/editor/extensions/code-block/markdown";
import { calloutCodec } from "@tau/editor/extensions/callout/markdown";
import { textFormattingCodec } from "@tau/editor/extensions/text-formatting/markdown";
import type { Descendant } from "slate";

const processor = createMarkdownProcessor({
  codecs: [...editorMarkdownCodecs],
  textCodecs: [textFormattingCodec],
});
const richProcessor = createMarkdownProcessor({
  codecs: [
    ...editorMarkdownCodecs,
    headerCodec,
    ...listMarkdownCodecs,
    codeBlockV2Codec,
    calloutCodec,
  ],
  textCodecs: [textFormattingCodec],
});
const contractPayload = {
  type: "tau.contract-payload",
  format: 1,
  children: [],
  node: { type: "paragraph", collabId: "forged", tauContract: "forged-contract", children: [] },
  contracts: {},
};
const content = (value: unknown) => value as Descendant[];
const cell = (text: string, extra = {}) => ({
  type: "table-cell",
  collabId: "cell-" + text,
  tauContract: "cell-contract",
  ...extra,
  children: [{ type: "formatted", text }],
});
const fixture = () =>
  content([
    {
      type: "table",
      collabId: "table",
      tauContract: "table-contract",
      align: [null, "center"],
      future: { rating: -0, names: ["甲", null, true] },
      children: [
        {
          type: "table-row",
          color: "blue",
          collabId: "row-a",
          tauContract: "row-contract",
          children: [cell("任务 A", { rowSpan: 2 }), cell("进行中")],
        },
        {
          type: "table-row",
          color: "green",
          collabId: "row-b",
          tauContract: "row-contract",
          children: [cell(""), cell("完成", { future: { badge: "?" } })],
        },
      ],
    },
  ]);
const options = {
  processor,
  metadata: { contracts: { example: { type: "table", dataVersion: 1 } } },
};

describe("Tau Markdown 可逆协议", () => {
  it("保留身份、契约、颜色、合并、未知属性及没有 codec 的完整节点", () => {
    const original = fixture();
    const source = encodeTauMarkdown(original, options);
    const decoded = decodeTauMarkdown(source, options);
    expect(decoded.content).toEqual(original);
    expect(decoded.metadata).toEqual(options.metadata);
    expect(encodeTauMarkdown(decoded.content, { ...options, metadata: decoded.metadata })).toBe(
      source
    );
  });

  it("只修改行属性时保留其余所有原生信息", () => {
    const original = fixture();
    const source = encodeTauMarkdown(original, options);
    const changed = source.replace('"color":"blue"', '"color":"red"');
    const expected = fixture();
    const table = expected[0];
    if (!("children" in table)) throw new Error("缺少表格");
    Object.assign(table.children[0], { color: "red" });
    expect(decodeTauMarkdown(changed, options).content).toEqual(expected);
  });

  it("行容器重排时内容、身份与颜色一起移动", () => {
    const original = fixture();
    const { markdown, positionMap } = getTauMarkdownWithPositions(original, options);
    const ranges = [0, 1].map(index => positionMap.getElementMappingBySlatePath([0, index]));
    const lines = markdown.split("\n");
    if (!ranges[0] || !ranges[1]) throw new Error("缺少行位置");
    const a = ranges[0],
      b = ranges[1];
    const changed = [
      ...lines.slice(0, a.mdStartLine),
      ...lines.slice(b.mdStartLine, b.mdEndLine + 1),
      ...lines.slice(a.mdEndLine + 1, b.mdStartLine),
      ...lines.slice(a.mdStartLine, a.mdEndLine + 1),
      ...lines.slice(b.mdEndLine + 1),
    ].join("\n");
    const expected = fixture();
    const table = expected[0];
    if (!("children" in table)) throw new Error("缺少表格");
    table.children.reverse();
    expect(decodeTauMarkdown(changed, options).content).toEqual(expected);
  });

  it.each([
    "",
    "  前后空白  ",
    "\u0000\t\r\n尾行\n",
    "\u200b\u200c\u200d\ufeff",
    "中文 😀 e\u0301 \u2028",
    "孤立代理：\ud800 / \udc00 / 正常😀",
    ":::tau {}\n:::\n\u0060\u0060\u0060tau-text\n\u0060\u0060\u0060\u0060\n末尾",
    "**这是普通字符而非加粗** | :tau-node[字面量]",
  ])("字面量文本边界往返保真：%j", text => {
    const original = content([
      {
        type: "future-node",
        collabId: "node",
        source: "a\n" + text,
        children: [{ type: "formatted", text, futureMark: { value: 2 } }],
      },
    ]);
    const source = encodeTauMarkdown(original, options);
    expect(decodeTauMarkdown(source, options).content).toEqual(original);
  });

  it("能无损表达的行内 Markdown 仍支持修改格式和文字", () => {
    const original = content([
      {
        type: "paragraph",
        collabId: "p",
        children: [{ type: "formatted", text: "原文", bold: true }],
      },
    ]);
    const source = encodeTauMarkdown(original, options);
    const changed = source.replace("**原文**", "*新文*");
    expect(changed).not.toBe(source);
    expect(decodeTauMarkdown(changed, options).content).toEqual([
      {
        type: "paragraph",
        collabId: "p",
        children: [{ type: "formatted", text: "新文", italic: true }],
      },
    ]);
  });

  it("未知 marks 与相邻同格式叶子边界不被行内 codec 合并或删除", () => {
    const original = content([
      {
        type: "paragraph",
        children: [
          { type: "formatted", text: "同" },
          { type: "formatted", text: "格式" },
          { type: "formatted", text: "未知", tracking: { value: 2 } },
        ],
      },
    ]);
    expect(decodeTauMarkdown(encodeTauMarkdown(original, options), options).content).toEqual(
      original
    );
  });

  it("多行文字、Unicode 与源码字段保留双向位置", () => {
    const text = "甲😀\r\n乙\u200b\n末尾";
    const original = content([
      {
        type: "code-block",
        collabId: "code",
        code: "const value = 1;\nvalue++;",
        children: [{ type: "formatted", text, future: true }],
      },
    ]);
    const { positionMap, markdown } = getTauMarkdownWithPositions(original, options);
    for (let offset = 0; offset <= text.length; offset++) {
      const source = positionMap.slateToMarkdown({ path: [0, 0], offset });
      if (!source) throw new Error("文字位置缺失");
      expect(positionMap.markdownToSlate(source)).toEqual({ path: [0, 0], offset });
    }
    const mapping = positionMap.getElementMappingBySlatePath([0]);
    expect(mapping?.propertyMappings?.code).toMatchObject({ mdStartCh: 0 });
    expect(decodeTauMarkdown(markdown, options).content).toEqual(original);
  });

  it("JSON 字符串载体的代理字符仍有准确字符映射", () => {
    const text = "\ud800中文😀\n尾";
    const { positionMap } = getTauMarkdownWithPositions(
      content([
        {
          type: "paragraph",
          children: [{ type: "formatted", text }],
        },
      ])
    );
    for (let offset = 0; offset <= text.length; offset++) {
      const source = positionMap.slateToMarkdown({ path: [0, 0], offset });
      if (!source) throw new Error("JSON 字符边界缺失");
      expect(positionMap.markdownToSlate(source)).toEqual({ path: [0, 0], offset });
    }
  });

  it("属性中的原型键按普通数据保存且不污染对象原型", () => {
    const node = JSON.parse('{"type":"future","__proto__":{"polluted":true},"children":[]}');
    const original = content([node]);
    const restored = decodeTauMarkdown(encodeTauMarkdown(original));
    expect(restored.content).toEqual(original);
    expect(Reflect.get({}, "polluted")).toBeUndefined();
  });

  it("拒绝未知版本、损坏围栏、重复属性和静默降级", () => {
    const source = encodeTauMarkdown(fixture(), options);
    expect(() =>
      decodeTauMarkdown(source.replace("tau-markdown:1", "tau-markdown:999"), options)
    ).toThrow();
    expect(() => decodeTauMarkdown(source.slice(0, source.lastIndexOf(":::")), options)).toThrow();
    expect(() =>
      decodeTauMarkdown(source.replace('"color":"blue"', '"color":"blue","color":"red"'), options)
    ).toThrow();
    expect(() => decodeTauMarkdown("| 普通 | Markdown |", options)).toThrow();
    expect(() => decodeTauMarkdown(source + "\n未编码的正文", options)).toThrow();
  });

  it("在编码与解码入口执行容量和深度边界", () => {
    const original = content([
      { type: "paragraph", children: [{ type: "formatted", text: "文本" }] },
    ]);
    const source = encodeTauMarkdown(original);
    expect(() => encodeTauMarkdown(original, { limits: { maxChars: 8 } })).toThrow();
    expect(() => decodeTauMarkdown(source, { limits: { maxNodes: 1 } })).toThrow();
    const nested = content([
      { type: "a", children: [{ type: "b", children: [{ type: "c", children: [] }] }] },
    ]);
    expect(() => encodeTauMarkdown(nested, { limits: { maxDepth: 1 } })).toThrow();
    expect(() =>
      decodeTauMarkdown(encodeTauMarkdown(nested), { limits: { maxDepth: 1 } })
    ).toThrow();
  });

  it.each([
    { name: "默认参数", encodeOptions: undefined },
    { name: "带处理器", encodeOptions: options },
  ])("$name：空纯文本段落编码为 tau-inline 并保真往返", ({ encodeOptions }) => {
    const empty = content([
      { type: "paragraph", collabId: "p-empty", children: [{ type: "formatted", text: "" }] },
    ]);
    const source = encodeTauMarkdown(empty, encodeOptions);
    expect(source).toContain("```tau-inline");
    expect(source).not.toContain("tau-text");
    const { positionMap } = getTauMarkdownWithPositions(empty, encodeOptions);
    expect(positionMap.slateToMarkdown({ path: [0, 0], offset: 0 })).toMatchObject({ ch: 0 });
    expect(decodeTauMarkdown(source, encodeOptions).content).toEqual(empty);

    const marked = content([
      {
        type: "paragraph",
        collabId: "p-marked",
        children: [{ type: "formatted", text: "", bold: true }],
      },
    ]);
    const markedSource = encodeTauMarkdown(marked, encodeOptions);
    expect(markedSource).toContain('```tau-text {"type":"formatted","bold":true}');
    expect(decodeTauMarkdown(markedSource, encodeOptions).content).toEqual(marked);
  });

  it("仅在 allowBlockMarkdown 开启时展开 tau-md，支持容器新旧混编与动态反引号", () => {
    const mixed = [
      "<!-- tau-markdown:1 -->",
      "",
      ':::tau {"type":"blockquote","collabId":"bq-1"}',
      ':::tau {"type":"paragraph","collabId":"p-old"}',
      "```tau-inline",
      "保留的旧段落",
      "```",
      ":::",
      "",
      "````tau-md",
      "## 新增标题",
      "",
      "- **要点**",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      ':::tip{title="注意"}',
      "列内提示",
      ":::",
      "````",
      ":::",
    ].join("\n");

    expect(() => decodeTauMarkdown(mixed, { ...options, processor: richProcessor })).toThrow();

    const decoded = decodeTauMarkdown(mixed, {
      ...options,
      processor: richProcessor,
      allowBlockMarkdown: true,
    });
    expect(decoded.content).toMatchObject([
      {
        type: "blockquote",
        collabId: "bq-1",
        children: [
          { type: "paragraph", collabId: "p-old", children: [{ text: "保留的旧段落" }] },
          { type: "header", level: 2, children: [{ text: "新增标题" }] },
          {
            type: "bulleted-list",
            children: [
              {
                type: "list-item",
                children: [{ type: "paragraph", children: [{ text: "要点", bold: true }] }],
              },
            ],
          },
          {
            type: "code-block",
            language: "TypeScript",
            children: [{ type: "code-step", code: "const x = 1;" }],
          },
          {
            type: "callout",
            title: "注意",
            children: [{ type: "paragraph", children: [{ text: "列内提示" }] }],
          },
        ],
      },
    ]);
  });

  it("tau-md 拒绝非法属性、空内容、嵌套 Tau 语法、段落内嵌套及超预算展开", () => {
    const decodeSugar = (source: string, extra = {}) =>
      decodeTauMarkdown(source, { ...options, allowBlockMarkdown: true, ...extra });

    expect(() =>
      decodeSugar('<!-- tau-markdown:1 -->\n```tau-md {"a":1}\n# 标题\n```\n')
    ).toThrow();
    expect(() => decodeSugar("<!-- tau-markdown:1 -->\n```tau-md\n   \n```\n")).toThrow();
    expect(() =>
      decodeSugar('<!-- tau-markdown:1 -->\n````tau-md\n:::tau {"type":"paragraph"}\n:::\n````\n')
    ).toThrow();
    expect(() =>
      decodeSugar(
        '<!-- tau-markdown:1 -->\n:::tau {"type":"paragraph"}\n```tau-md\n## 标题\n```\n:::\n'
      )
    ).toThrow();
    expect(() =>
      decodeSugar("<!-- tau-markdown:1 -->\n```tau-md\n# 一\n\n# 二\n```\n", {
        limits: { maxNodes: 2 },
      })
    ).toThrow();
  });

  it.each([
    '# 标题\n\n:::tau {"type":"paragraph"}\n:::',
    "# 标题\n\n<!-- tau-markdown:999 -->",
    "```tau-md\n## 内层标题\n```",
    '# 标题\n\n```tau-text-json\n"**字面量**"\n```',
    serializeUnknownBlock(contractPayload),
    serializeUnknownInline(contractPayload),
  ])("tau-md 拒绝正文任意位置的保留 Tau 语法：%s", body => {
    const source = ["`````tau-md", body, "`````"].join("\n");
    expect(() =>
      decodeTauMarkdown(source, {
        processor: richProcessor,
        fragment: true,
        allowBlockMarkdown: true,
      })
    ).toThrow(/不能嵌套 Tau/);
  });

  it.each(["paragraph", "header", "styled-text", "link", "code-block"])(
    "tau-md 不允许穿过 %s 祖先或行内容器展开块",
    type => {
      const source = [
        `:::tau {"type":"${type}"}`,
        ':::tau {"type":"future-wrapper"}',
        "```tau-md",
        "## 非法标题",
        "```",
        ":::",
        ":::",
      ].join("\n");
      const restrictedProcessor = createMarkdownProcessor({
        codecs: [
          ...editorMarkdownCodecs,
          { type: "styled-text", inlineWrapperDirective: "styled-text" },
          { type: "link", serializer: { toMarkdown: (_node, children) => children } },
          { type: "code-block", isVoid: true },
        ],
      });
      expect(() =>
        decodeTauMarkdown(source, {
          processor: restrictedProcessor,
          fragment: true,
          allowBlockMarkdown: true,
        })
      ).toThrow(/不能放在/);
    }
  );

  it("tau-md 允许代码围栏和行内代码中的 Tau 示例，预算仍按实际子树与所在深度计算", () => {
    const source = [
      ':::tau {"type":"blockquote"}',
      "`````tau-md",
      "`:::tau` 示例",
      "",
      "````markdown",
      ':::tau {"type":"paragraph"}',
      "```tau-text",
      "**示例**",
      "```",
      ":::",
      "````",
      "`````",
      ":::",
    ].join("\n");
    const decode = (limits = {}) =>
      decodeTauMarkdown(source, {
        processor: richProcessor,
        fragment: true,
        allowBlockMarkdown: true,
        limits,
      });
    expect(decode().content).toMatchObject([
      {
        type: "blockquote",
        children: [
          { type: "paragraph" },
          {
            type: "code-block",
            children: [{ type: "code-step", code: expect.stringContaining("```tau-text") }],
          },
        ],
      },
    ]);
    expect(() => decode({ maxDepth: 2 })).toThrow(/层级超限/);
    expect(() => decode({ maxNodes: 3 })).toThrow(/节点数量/);
  });

  it.each(["collabId", "tauContract"])("tau-md 拒绝 codec 展开结果携带 %s", key => {
    const importing = createMarkdownProcessor({
      codecs: [
        {
          type: "injected",
          importNode: node =>
            node.type === "heading" ? { type: "paragraph", [key]: "forged", children: [] } : null,
        },
      ],
    });
    expect(() =>
      decodeTauMarkdown("```tau-md\n# 标题\n```", {
        processor: importing,
        fragment: true,
        allowBlockMarkdown: true,
      })
    ).toThrow(/不能包含 collabId 或 tauContract/);
  });
});
