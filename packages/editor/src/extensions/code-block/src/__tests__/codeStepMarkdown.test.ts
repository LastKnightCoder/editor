import { describe, expect, it } from "vitest";
import { createMarkdownProcessor } from "@tau/markdown";
import { codeBlockCodec, codeBlockV2Codec } from "../extensions/code-block/markdown";
import type { CodeBlockV2Element } from "../types";

const processor = createMarkdownProcessor({ codecs: [codeBlockV2Codec] });

describe("代码步骤 Markdown", () => {
  it("普通围栏导入一个步骤，不伪造根源码字段映射", () => {
    const nodes = processor.importFromMarkdown("```ts\nconst n = 1;\n```");
    expect(nodes[0]).toMatchObject({
      type: "code-block",
      children: [{ type: "code-step", code: "const n = 1;" }],
    });
    expect(nodes[0]).not.toHaveProperty("code");
    const exported = processor.getMarkdownWithPositions(nodes);
    expect(exported.markdown).toContain("const n = 1;");
    expect(
      exported.positionMap.getMappings().filter(mapping => mapping.type === "element")
    ).toHaveLength(1);
  });

  it("多步源码、标题、高亮和代码内围栏完整往返，导出不含当前查看步骤", () => {
    const block: CodeBlockV2Element = {
      type: "code-block",
      language: "typescript",
      uuid: "block",
      filename: "demo.ts",
      children: [
        {
          type: "code-step",
          code: "first\n```nested\nend",
          title: "起点",
          highlightLines: "1",
          children: [{ type: "formatted", text: "" }],
        },
        {
          type: "code-step",
          code: "second\n中文",
          title: "终点",
          highlightLines: "2",
          children: [{ type: "formatted", text: "" }],
        },
      ],
    };
    const markdown = processor.getMarkdown([block]);
    expect(markdown.startsWith("````typescript")).toBe(true);
    const restored = processor.importFromMarkdown(markdown)[0] as CodeBlockV2Element;
    expect(restored.children).toEqual(block.children);
    expect(restored.filename).toBe("demo.ts");
    expect(restored).not.toHaveProperty("magicMove");
    expect(restored).not.toHaveProperty("activeStep");
  });

  it("旧格式步骤拒绝导入，不隐式转换或生成恢复副本", () => {
    const oldProcessor = createMarkdownProcessor({ codecs: [codeBlockCodec] });
    const source = {
      type: "code-block",
      language: "text",
      uuid: "old",
      code: "根源码",
      magicMove: {
        v: 1,
        activeStep: 0,
        steps: [{ id: "first", code: "步骤源码" }],
      },
      children: [{ type: "formatted", text: "" }],
    } as const;
    const markdown = oldProcessor.getMarkdown([source] as never);
    const old = oldProcessor.importFromMarkdown(markdown)[0];
    expect(old).toMatchObject({ code: "根源码", magicMove: { steps: [{ code: "步骤源码" }] } });
    expect(() => processor.importFromMarkdown(markdown)).toThrow("不支持此代码步骤版本");
  });

  it("不能识别的步骤版本和损坏载荷拒绝导入，不丢弃为普通源码", () => {
    const encode = (value: unknown) => btoa(JSON.stringify(value));
    for (const payload of [
      { v: 3, steps: [] },
      { v: 2, steps: [] },
      { v: 1, activeStep: 0, steps: [{ code: 7 }] },
    ]) {
      expect(() =>
        processor.importFromMarkdown(`\`\`\`ts smm=${encode(payload)}\nsource\n\`\`\``)
      ).toThrow();
    }
  });

  it("自动换行与行号的单独设置随围栏标记往返，未设置的项不留字段", () => {
    const base: CodeBlockV2Element = {
      type: "code-block",
      language: "ts",
      uuid: "block",
      children: [
        { type: "code-step", code: "const a = 1;", children: [{ type: "formatted", text: "" }] },
      ],
    };
    const roundTrip = (display: Pick<CodeBlockV2Element, "wrap" | "lineNumbers">) => {
      const markdown = processor.getMarkdown([{ ...base, ...display }]);
      const restored = processor.importFromMarkdown(markdown)[0] as CodeBlockV2Element;
      return { markdown, wrap: restored.wrap, lineNumbers: restored.lineNumbers };
    };

    expect(roundTrip({ wrap: true, lineNumbers: false })).toEqual({
      markdown: expect.stringContaining("```ts wrap noLineNumbers\n"),
      wrap: true,
      lineNumbers: false,
    });
    expect(roundTrip({ wrap: false, lineNumbers: true })).toEqual({
      markdown: expect.stringContaining("```ts noWrap lineNumbers\n"),
      wrap: false,
      lineNumbers: true,
    });
    expect(roundTrip({})).toEqual({
      markdown: expect.stringContaining("```ts\nconst a = 1;\n```"),
      wrap: undefined,
      lineNumbers: undefined,
    });
  });
});
