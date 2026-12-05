import type { Descendant } from "slate";
import { describe, expect, it, vi } from "vitest";

import { createMarkdownProcessor } from "../index.ts";
import type { MarkdownCodec } from "../index.ts";
import { paragraphCodec } from "./fixtures.ts";

// 宿主自定义的行内元素：:mention[名字]{id=1}
const mentionCodec: MarkdownCodec = {
  type: "mention",
  directives: {
    mention: attributes =>
      ({
        type: "mention",
        id: Number(attributes.id),
        children: [{ type: "formatted", text: "" }],
      }) as unknown as Descendant,
  },
  serializer: {
    toMarkdown: element => `:mention{id=${element.id}}`,
  },
};

describe("createMarkdownProcessor codecs", () => {
  it.each([false, true])("目标规范化贡献先于自身规则，codec 前后位置不影响：%s", reverse => {
    const own = vi.fn(() => null);
    const order: string[] = [];
    const replacement = [
      { type: "external", children: [{ type: "formatted", text: "接管" }] },
    ] as unknown as Descendant[];
    const target = { ...paragraphCodec, normalize: own };
    const contributors: MarkdownCodec[] = [
      {
        type: "first",
        normalizeFor: {
          paragraph: () => {
            order.push("first");
            return null;
          },
        },
      },
      {
        type: "second",
        normalizeFor: {
          paragraph: () => {
            order.push("second");
            return replacement;
          },
        },
      },
      {
        type: "third",
        normalizeFor: {
          paragraph: () => {
            order.push("third");
            return [];
          },
        },
      },
    ];
    const codecs = reverse ? [...contributors, target] : [target, ...contributors];
    const processor = createMarkdownProcessor({ codecs });
    expect(processor.importFromMarkdown("正文")).toEqual(replacement);
    expect(order).toEqual(["first", "second"]);
    expect(own).not.toHaveBeenCalled();
  });

  it("空数组是删除；未认领时回到自身规则，不同处理器的贡献互不泄漏", () => {
    const own = vi.fn(() => null);
    const target = { ...paragraphCodec, normalize: own };
    const remove: MarkdownCodec = { type: "external", normalizeFor: { paragraph: () => [] } };
    expect(
      createMarkdownProcessor({ codecs: [target, remove] }).importFromMarkdown("正文")
    ).toEqual([{ type: "paragraph", children: [{ type: "formatted", text: "" }] }]);
    expect(own).not.toHaveBeenCalled();
    const pass: MarkdownCodec = { type: "external", normalizeFor: { paragraph: () => null } };
    const ordinary = createMarkdownProcessor({ codecs: [target, pass] }).importFromMarkdown("正文");
    expect(ordinary).toEqual([
      { type: "paragraph", children: [{ type: "formatted", text: "正文" }] },
    ]);
    expect(own).toHaveBeenCalled();
    expect(
      createMarkdownProcessor({ codecs: [paragraphCodec] }).importFromMarkdown("正文")
    ).toEqual(ordinary);
  });

  it("无 codec 的处理器不认识宿主类型：directive 按原样退化为文本", () => {
    const value = createMarkdownProcessor().importFromMarkdown(":mention{id=1}");
    expect(JSON.stringify(value)).not.toContain('"mention"');
  });

  it("注入 codec 后导入导出往返", () => {
    const md = createMarkdownProcessor({ codecs: [paragraphCodec, mentionCodec] });
    const value = md.importFromMarkdown("你好 :mention{id=7}");
    expect(JSON.stringify(value)).toContain('"type":"mention"');
    expect(md.getMarkdown(value).trim()).toBe("你好 :mention{id=7}");
  });

  it("调用时传入的 customDirectives 覆盖处理器级 codec", () => {
    const md = createMarkdownProcessor({ codecs: [mentionCodec] });
    const value = md.importFromMarkdown(":mention{id=7}", [], {
      customDirectives: { mention: () => null },
    });
    expect(JSON.stringify(value)).not.toContain('"mention"');
  });

  it("不同处理器互不影响：一个注入的序列化器不会泄漏到另一个", () => {
    const value = [
      {
        type: "paragraph",
        children: [{ type: "mention", id: 1, children: [{ type: "formatted", text: "" }] }],
      },
    ] as unknown as Descendant[];
    expect(
      createMarkdownProcessor({ codecs: [paragraphCodec, mentionCodec] }).getMarkdown(value)
    ).toContain(":mention");
    // 同样的值交给只有 paragraph 的处理器：mention 不认识，走 ER-006 兜底而不是泄漏出指令文本
    expect(createMarkdownProcessor({ codecs: [paragraphCodec] }).getMarkdown(value)).not.toContain(
      ":mention{id=1}"
    );
  });

  it("isVoid 的 codec 在导入、导出两个方向都记元素级映射", () => {
    const md = createMarkdownProcessor({
      codecs: [
        {
          type: "attachment",
          isVoid: true,
          directives: {
            attachment: () =>
              ({
                type: "attachment",
                children: [{ type: "formatted", text: "" }],
              }) as unknown as Descendant,
          },
          serializer: { isBlock: true, toMarkdown: () => ":::attachment\n:::" },
        },
      ],
    });
    const imported = md.importFromMarkdownWithPositions("前文\n\n:::attachment\n:::\n\n后文\n");
    const index = imported.content.findIndex(
      node => (node as { type?: string }).type === "attachment"
    );
    expect(imported.positionMap.getElementMappingBySlatePath([index])?.isVoid).toBe(true);
    const exported = md.getMarkdownWithPositions(imported.content);
    expect(exported.positionMap.getElementMappingBySlatePath([index])?.isVoid).toBe(true);
  });

  it("带标签的 void textDirective 不会向 positionMap 写入残留子节点文本映射", () => {
    // 回归：void textDirective（如 :vlref / :chat-ref）递归读取 [...] 标签供 normalize 消费时，
    // 不应把临时子文本写入 positionMap，否则 normalize 压回空叶子后会遗留失真的 slateLength。
    const md = createMarkdownProcessor({
      codecs: [
        paragraphCodec,
        {
          type: "cite",
          isVoid: true,
          directives: {
            cite: attrs =>
              ({
                type: "cite",
                id: attrs.id ?? "",
                children: [],
              }) as unknown as Descendant,
          },
          normalize: element => {
            const label = element.children
              .map(child => (typeof child.text === "string" ? child.text : ""))
              .join("");
            if (!label && element.children.length === 1) return null;
            return [{ ...element, label, children: [{ type: "formatted", text: "" }] }];
          },
          serializer: {
            toMarkdown: element => `:cite[${element.label ?? ""}]{id=${element.id ?? ""}}`,
          },
        },
      ],
    });

    const imported = md.importFromMarkdownWithPositions(":cite[来源标签]{id=7}\n\n后文\n");
    expect(imported.content[0]).toMatchObject({
      type: "paragraph",
      children: [
        {
          type: "cite",
          id: "7",
          label: "来源标签",
          children: [{ type: "formatted", text: "" }],
        },
      ],
    });
    expect(imported.positionMap.getElementMappingBySlatePath([0, 0])).toMatchObject({
      type: "element",
      elementType: "cite",
      isVoid: true,
    });
    expect(imported.positionMap.markdownToSlate({ line: 0, ch: 5 })).toEqual({
      path: [0, 0],
      offset: 0,
    });
    // 空行落入最近文本节点兜底时，不应命中 void 内部被压回空叶子的陈旧子文本映射 [0, 0, 0]
    expect(imported.positionMap.markdownToSlate({ line: 1, ch: 0 })).toEqual({
      path: [1, 0],
      offset: 0,
    });
  });
});

it("directive 处理器收到未解码的源码，嵌套导入不改变外层来源", () => {
  const sources: string[] = [];
  const md = createMarkdownProcessor({
    codecs: [
      paragraphCodec,
      {
        type: "cite",
        isVoid: true,
        directives: {
          cite: (_attrs, context) => {
            if (!context) throw new Error("缺少 directive 源码上下文");
            sources.push(context.source);
            if (sources.length === 1) md.importFromMarkdown(":cite[内层]{id=2}");
            return { type: "formatted", text: "引用" };
          },
        },
      },
    ],
  });
  md.importFromMarkdown(':cite[A\\|B]{id="1"} :cite[C\\[D\\]]{id=3}');
  expect(sources).toEqual([':cite[A\\|B]{id="1"}', ":cite[内层]{id=2}", ":cite[C\\[D\\]]{id=3}"]);
});
