import { describe, expect, it } from "vitest";
import type { Descendant } from "slate";
import type { ICard } from "@/types";
import { splitHighlightSegments } from "@/utils/highlight";
import { mergeCardSearch } from "../searchModel";

const paragraph = (text: string) =>
  ({ type: "paragraph", children: [{ text }] }) as unknown as Descendant;

const card = (id: number, patch: Partial<ICard> = {}): ICard => ({
  id,
  contentId: id,
  content: [],
  count: 0,
  create_time: id * 1000,
  update_time: id * 1000,
  tags: [],
  linkCount: 0,
  isTop: false,
  ...patch,
});

describe("mergeCardSearch", () => {
  it("合并主进程混合召回与本地即时匹配，并受传入候选集（标签范围）约束", () => {
    const visibleHit = card(1, {
      aiTitle: "心智模型入门",
      content: [paragraph("多元心智模型框架")],
    });
    const deepRemoteHit = card(2, {
      content: [paragraph("读书笔记开头")],
    });
    const localUnindexedHit = card(3, {
      content: [paragraph("刚写完还没入索引的心智模型")],
    });
    const tagOnlyHit = card(4, {
      tags: ["读书/心智模型"],
      content: [paragraph("正文未提关键词")],
    });
    const unrelated = card(5, { content: [paragraph("无关卡片")] });

    // 远程返回了不在候选集内的 id=99（如被侧栏标签排除），合并时必须过滤掉
    const result = mergeCardSearch(
      [visibleHit, deepRemoteHit, localUnindexedHit, tagOnlyHit, unrelated],
      "心智模型",
      [
        { id: 99, snippet: "标签外的卡片也提到了心智模型" },
        { id: 2, snippet: "第四段补充：如何迁移心智模型到新领域" },
        { id: 1, snippet: "多元心智模型框架" },
      ]
    );

    expect(result.cards.map(item => item.id)).toEqual([1, 2, 4, 3]);
    expect(result.snippets.has(1)).toBe(false);
    expect(result.snippets.get(2)).toContain("心智模型");
    expect(result.snippets.has(4)).toBe(false);
  });

  it("关键词落在预览第 4 块之后时提取正文摘录，前 3 块已命中则不重复附加摘录", () => {
    const overflowCard = card(1, {
      content: [
        paragraph("第一段"),
        paragraph("第二段"),
        paragraph("第三段"),
        paragraph("第四段提到了间隔重复算法"),
      ],
    });
    const topCard = card(2, {
      content: [paragraph("第一段就有间隔重复"), paragraph("第二段")],
    });

    const result = mergeCardSearch([overflowCard, topCard], "间隔重复", null);

    expect(result.snippets.get(1)).toContain("间隔重复");
    expect(result.snippets.has(2)).toBe(false);
  });

  it("纯语义召回无字面重合时仍保留主进程排序并清洗 Markdown 摘录", () => {
    const semanticA = card(10, { content: [paragraph("记笔记的长期复利")] });
    const semanticB = card(11, { content: [paragraph("双链与主题整理")] });

    const result = mergeCardSearch([semanticB, semanticA], "知识管理", [
      { id: 10, snippet: "## **长期沉淀** [点击查看](https://example.com)" },
      { id: 11, snippet: "建立主题索引网络" },
    ]);

    expect(result.cards.map(item => item.id)).toEqual([10, 11]);
    expect(result.snippets.get(10)).toBe("长期沉淀 点击查看");
  });
});

describe("splitHighlightSegments", () => {
  it("安全转义正则元字符并按完整词优先切分高亮片段", () => {
    const segments = splitHighlightSegments("C++ 与 c++17 语法", "c++");
    expect(segments).toEqual([
      { text: "C++", matched: true },
      { text: " 与 ", matched: false },
      { text: "c++", matched: true },
      { text: "17 语法", matched: false },
    ]);
  });
});
