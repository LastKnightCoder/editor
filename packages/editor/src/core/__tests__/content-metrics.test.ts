import { describe, expect, it } from "vitest";
import { createContentMetrics } from "@tau/db-schema/content-metrics";
import { editorMetricRules } from "../../../content-metrics";
import { createEditorKit } from "../kit/EditorKit";
import styledText from "../../extensions/styled-text/src";
import kbd from "../../extensions/kbd/src";
import { inlineMathExtension } from "../../extensions/math/src";
const getContentLength = createContentMetrics(editorMetricRules).count;
import wordCases from "../../../../db-schema/fixtures/editor-word-count.json";

describe("getContentLength", () => {
  it.each(wordCases)("跨端字数：$text", ({ text, count }) => {
    expect(getContentLength([{ type: "formatted", text }])).toBe(count);
  });
  it("统计 formatted 文本字数（中英文混排）", () => {
    expect(getContentLength([{ type: "formatted", text: "你好 world" }])).toBeGreaterThan(0);
  });

  it("代码块与公式计入字数", () => {
    const length = getContentLength([
      { type: "code-block", code: "const a = 1" },
      { type: "inline-math", tex: "E=mc^2" },
    ]);
    expect(length).toBeGreaterThan(0);
  });

  it("tabs 所有面板沿当前 children 子树统计", () => {
    const length = getContentLength([
      {
        type: "tabs",
        activeKey: "a",
        children: [
          {
            type: "tab-pane",
            tabKey: "a",
            title: "一",
            children: [{ type: "formatted", text: "激活内容" }],
          },
          {
            type: "tab-pane",
            tabKey: "b",
            title: "二",
            children: [{ type: "formatted", text: "后台内容" }],
          },
        ],
      } as never,
    ]);
    expect(length).toBe(getContentLength([{ type: "formatted", text: "激活内容后台内容" }]));
  });

  it("空内容为 0", () => {
    expect(getContentLength([])).toBe(0);
    expect(getContentLength([{ type: "paragraph", children: [] }])).toBe(0);
  });
});

it("新版代码步骤、PlantUML 与嵌套表格都进入同一口径", () => {
  const content = [
    {
      type: "code-block",
      children: [
        { type: "code-step", code: "你好", children: [{ text: "" }] },
        { type: "code-step", code: "世界", children: [{ text: "" }] },
      ],
    },
    { type: "plantuml", content: "图表", children: [{ text: "" }] },
    {
      type: "table",
      children: [
        { type: "table-row", children: [{ type: "table-cell", children: [{ text: "正文" }] }] },
      ],
    },
  ];
  expect(getContentLength(content)).toBe(8);
});

it("折叠列表补算隐藏子树，展开后不重复统计旧快照", () => {
  const visible = { type: "paragraph", children: [{ text: "当前" }] };
  const hidden = { type: "paragraph", children: [{ text: "隐藏" }] };
  const snapshot = { type: "paragraph", children: [{ text: "过时" }] };
  expect(
    getContentLength([
      { type: "list-item", isFold: true, children: [visible], allContent: [snapshot, hidden] },
    ])
  ).toBe(4);
  expect(
    getContentLength([
      {
        type: "list-item",
        isFold: false,
        children: [visible, hidden],
        allContent: [snapshot, hidden],
      },
    ])
  ).toBe(4);
});

it("插件字段可跨进程序列化，实例隔离且快照不能被外部修改", () => {
  const rules = [{ type: "quiz", textFields: ["question", "answers[].text"] }];
  const first = createContentMetrics(JSON.parse(JSON.stringify(rules)));
  const second = createContentMetrics();
  const node = {
    type: "quiz",
    question: "天空是什么颜色",
    answers: [{ text: "蓝色" }],
    internalId: "不计入",
  };
  expect(first.count([node])).toBe(9);
  expect(second.count([node])).toBe(0);
  rules[0].textFields.push("internalId");
  expect(first.count([node])).toBe(9);
  first.setRules([]);
  expect(first.revision).toBe(1);
  expect(first.count([node])).toBe(0);
});

it("非法或重复规则不能替换已生效的快照", () => {
  const metrics = createContentMetrics([{ type: "source", textFields: ["source"] }]);
  for (const rules of [
    [{ type: "source", textFields: ["__proto__.secret"] }],
    [{ type: "source", textFields: ["children[].text"] }],
    [
      { type: "source", textFields: [] },
      { type: "source", textFields: [] },
    ],
  ])
    expect(() => metrics.setRules(rules)).toThrow();
  expect(metrics.count([{ type: "source", source: "正文" }])).toBe(2);
  expect(metrics.revision).toBe(0);
});

it("重建快照、原地改字与撤销后仍按当前文本计数", () => {
  // 正文输入会重建快照，导入等调用方也可能复用并修改节点。
  const metrics = createContentMetrics([{ type: "code-block", textFields: ["code"] }]);
  const leaf = { text: "你好 world" };
  const code = { type: "code-block", code: "" };
  expect(metrics.count([leaf, code])).toBe(3);
  expect(metrics.count([structuredClone(leaf), { ...code }])).toBe(3);
  leaf.text = "正文";
  code.code = "新代码";
  expect(metrics.count([leaf, code])).toBe(5);
  leaf.text = "你好 world";
  code.code = "";
  expect(metrics.count([leaf, code])).toBe(3);
});

describe("extractText", () => {
  const extractText = createContentMetrics(editorMetricRules).extractText;

  it("节点声明为行内时跨格式、按键和公式连续匹配，块之间仍保留边界", () => {
    const kit = createEditorKit({ extensions: [styledText, kbd, inlineMathExtension] });
    const text = extractText(
      [
        {
          type: "paragraph",
          children: [
            { text: "注意" },
            { type: "styled-text", children: [{ text: "力" }] },
            { type: "kbd", children: [{ text: "残留" }] },
            { type: "inline-math", tex: "x", children: [{ text: "" }] },
            { text: "结束" },
          ],
        },
        { type: "paragraph", children: [{ text: "下一段" }] },
      ],
      kit.assembly.elementKinds
    );
    expect(text).toBe("注意力残留x结束\n下一段");
  });

  it("同行带格式叶子直接拼接不插多余空格，块级与公式/代码/折叠子树分段落输出", () => {
    const text = extractText([
      {
        type: "paragraph",
        children: [{ text: "注意" }, { text: "力", bold: true }, { text: "残留" }],
      },
      { type: "block-math", tex: "softmax(QK^T)", children: [{ text: "" }] },
      { type: "code-block", code: "const focus = 90;", children: [{ text: "" }] },
      {
        type: "list-item",
        isFold: true,
        children: [{ type: "paragraph", children: [{ text: "主项" }] }],
        allContent: [
          { type: "paragraph", children: [{ text: "旧快照" }] },
          { type: "paragraph", children: [{ text: "隐藏子项" }] },
        ],
      },
    ]);
    expect(text).toContain("注意力残留");
    expect(text).toContain("softmax(QK^T)");
    expect(text).toContain("const focus = 90;");
    expect(text).toContain("主项");
    expect(text).toContain("隐藏子项");
    expect(text).not.toContain("旧快照");
  });
});
