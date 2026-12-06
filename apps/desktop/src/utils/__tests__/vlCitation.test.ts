import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkPdfCitation from "@/utils/remark-pdf-citation";
import { describe, expect, it } from "vitest";
import { Node } from "slate";
import { parseMindMapList } from "@/components/ChatSidebar/MindMapRenderer/parseMindMapList";
import type { MindMapNodeData } from "@/components/MindMap/types";
import remarkVlCitation from "@/utils/remark-vl-citation";
import { getMarkdown, importFromMarkdown } from "@/utils/markdown";
import {
  buildVLCitationDirective,
  formatVLCitationDirective,
  formatVLCitationLocation,
  parseVLCitationDirective,
  sanitizeVLCitationsInMarkdown,
  stripVLCitationDirectives,
} from "@/utils/vlCitation";

type AstNode = {
  type: string;
  value?: string;
  data?: { hName?: string; hProperties?: Record<string, string> };
  children?: AstNode[];
};

const runPlugin = (text: string): AstNode[] => {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMath)
    .use(remarkPdfCitation)
    .use(remarkVlCitation);
  const tree = processor.runSync(processor.parse(text));
  const nodes: AstNode[] = [];
  const collect = (node: AstNode) => {
    nodes.push(node);
    node.children?.forEach(collect);
  };
  collect(tree);
  return nodes;
};

describe("vlCitation 与 remarkVlCitation", () => {
  it("buildVLCitationDirective 输出经 remarkVlCitation 解析能还原完整定位属性", () => {
    const directive = buildVLCitationDirective({
      resourceId: 12,
      resourceName: "Raft 论文.pdf",
      startLine: 45,
      endLine: 52,
      startOffset: 300,
      endOffset: 420,
      snippet: "Leader [选举] 与 {日志复制} 的安全保证",
    });

    const nodes = runPlugin(`核心结论见 ${directive}。`);
    const citation = nodes.find(node => node.type === "vlCitationReference");

    expect(citation?.data?.hName).toBe("span");
    expect(citation?.data?.hProperties).toMatchObject({
      className: "vl-citation",
      "data-resource-id": "12",
      "data-start-line": "45",
      "data-end-line": "52",
      "data-start-offset": "300",
      "data-end-offset": "420",
      "data-label": "Raft 论文 L45–52",
    });
    expect(citation?.data?.hProperties?.["data-preview-text"]).toContain("Leader （选举）");
  });

  it("支持音视频 timeMs 定位并跳过无效 resourceId", () => {
    const mediaDirective = buildVLCitationDirective({
      resourceId: 7,
      resourceName: "MIT 6.824.mp4",
      timeMs: 754_000,
      snippet: "split brain 场景分析",
    });
    const nodes = runPlugin(`${mediaDirective} 以及 :vlref[坏引用]{resourceId=0 startLine=2}`);
    const citations = nodes.filter(node => node.type === "vlCitationReference");

    expect(citations).toHaveLength(1);
    expect(citations[0]?.data?.hProperties).toMatchObject({
      "data-resource-id": "7",
      "data-time-ms": "754000",
    });
    expect(formatVLCitationLocation({ timeMs: 754_000 })).toBe("12:34");
    expect(nodes.some(node => node.type === "text" && node.value?.includes(":vlref[坏引用]"))).toBe(
      true
    );
  });
});

// 引用必须经过真实 Markdown 分词；手工 text AST 无法覆盖摘要被拆成多节点的回归。
it("含代码、强调、公式和链接的摘要仍保持可定位引用", () => {
  for (const snippet of [
    "包含 `code` 的内容",
    "重点 **strong** 内容",
    "公式 $a+b$ 内容",
    "https://example.com 文档",
    "括号 (x) 与换行\n下一行",
  ]) {
    const directive = buildVLCitationDirective({
      databaseName: "库 a.db",
      projectId: 2,
      resourceId: 7,
      snippet,
    });
    const references = runPlugin(directive).filter(node => node.type === "vlCitationReference");
    expect(references).toHaveLength(1);
    expect(references[0]?.data?.hProperties?.["data-preview-text"]).toBe(
      snippet.replace(/\s+/g, " ")
    );
    expect(references[0]?.data?.hProperties?.["data-database-name"]).toBe(
      encodeURIComponent("库 a.db")
    );
  }
});
it("代码与链接标签里的指令保持字面内容，已有 PDF 引用仍可解析", () => {
  const directive = buildVLCitationDirective({ resourceId: 7, snippet: "reference text" });
  const nodes = runPlugin(
    "```\n" +
      directive +
      "\n```\n\n`" +
      directive +
      "`\n\n[" +
      directive +
      "](https://example.com)\n\n:pdfref[第2页｜已有引用]{page=2}"
  );
  expect(nodes.filter(node => node.type === "vlCitationReference")).toHaveLength(0);
  expect(nodes.filter(node => node.type === "pdfCitationReference")).toHaveLength(1);
});

it("表格中的引用摘要保留管道符而不拆分列", () => {
  const directive = buildVLCitationDirective({
    resourceId: 7,
    resourceName: "A|B.md",
    snippet: "比较 A|B 的内容",
  });
  const nodes = runPlugin("| 来源 |\n| --- |\n| " + directive + " |");
  const references = nodes.filter(node => node.type === "vlCitationReference");
  expect(references).toHaveLength(1);
  expect(references[0]?.data?.hProperties?.["data-preview-text"]).toBe("比较 A|B 的内容");
});

it("复用解析器时上一段的引用位置不会把后续代码识别成引用", () => {
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkVlCitation);
  const directive = buildVLCitationDirective({ resourceId: 7, snippet: "reference text" });
  processor.runSync(processor.parse(directive));
  const tree = processor.runSync(processor.parse("`" + directive + "`"));
  expect(tree).toMatchObject({
    children: [{ type: "paragraph", children: [{ type: "inlineCode", value: directive }] }],
  });
});

it("转义的引用冒号保持字面文本，邻接的真实引用仍可点击", () => {
  const directive = buildVLCitationDirective({ resourceId: 7, snippet: "reference text" });
  const nodes = runPlugin("\\" + directive + "\n\n" + directive);
  expect(nodes.filter(node => node.type === "vlCitationReference")).toHaveLength(1);
  expect(nodes.some(node => node.type === "text" && node.value?.includes(directive))).toBe(true);
});

describe("parseVLCitationDirective / sanitizeVLCitationsInMarkdown / stripVLCitationDirectives", () => {
  it("解析指令并补齐缺省库与项目归属，拒绝非法 resourceId", () => {
    const parsed = parseVLCitationDirective(
      ":vlref[Raft L10–20｜Leader 选举规则]{resourceId=5 startLine=10 endLine=20}",
      { databaseName: "main.db", projectId: 3 }
    );
    expect(parsed).toEqual({
      databaseName: "main.db",
      projectId: 3,
      resourceId: 5,
      startLine: 10,
      endLine: 20,
      label: "Raft L10–20",
      previewText: "Leader 选举规则",
    });

    expect(parseVLCitationDirective(":vlref[坏引用]{resourceId=0}")).toBeNull();
    expect(parseVLCitationDirective(":vlref[缺ID]{startLine=2}")).toBeNull();
  });

  it("清洗 Markdown 时保留白名单引用、剔除幻觉引用，并跳过围栏代码块与行内代码", () => {
    const input = [
      "合法引用 :vlref[论文 L12｜结论]{resourceId=10 startLine=12} 与幻觉 :vlref[伪造]{resourceId=99 startLine=1}。",
      "行内代码 `:vlref[示例]{resourceId=99}` 不应被改写。",
      "```md",
      ":vlref[代码块示例]{resourceId=99 startLine=2}",
      "```",
    ].join("\n");

    const sanitized = sanitizeVLCitationsInMarkdown(input, {
      allowedResourceIds: [10],
      databaseName: "study.db",
      projectId: 8,
    });

    expect(sanitized).toContain(
      ":vlref[论文 L12｜结论]{resourceId=10 databaseName=study.db projectId=8 startLine=12}"
    );
    expect(sanitized).not.toContain(":vlref[伪造]");
    expect(sanitized).toContain("`:vlref[示例]{resourceId=99}`");
    expect(sanitized).toContain(":vlref[代码块示例]{resourceId=99 startLine=2}");
  });

  it("stripVLCitationDirectives 清除引用并收敛标点前多余空格", () => {
    expect(
      stripVLCitationDirectives("Raft 保证强一致性 :vlref[论文 L5]{resourceId=1 startLine=5} 。")
    ).toBe("Raft 保证强一致性。");
  });

  it.each(["", " :vlref[资料]{resourceId=1}"])(
    "清除引用后保存再读取思维导图仍保留父子层级（引用：%s）",
    citation => {
      // 回归：保存前压缩连续空格曾抹掉列表缩进，生成过程正常、产物却报多个根节点。
      const source = [
        "- 哲学史",
        `  - 古希腊${citation}`,
        `    - 柏拉图${citation}`,
        `  - 近代${citation}`,
        `    - 康德${citation}`,
      ].join("\n");
      const saved = importFromMarkdown(stripVLCitationDirectives(source));
      const tree = parseMindMapList(getMarkdown(saved));
      const outline = (node: MindMapNodeData | null): unknown =>
        node && {
          text: node.text.map(child => Node.string(child)).join("\n"),
          children: node.children?.map(outline) ?? [],
        };

      expect(outline(tree)).toEqual({
        text: "哲学史",
        children: [
          { text: "古希腊", children: [{ text: "柏拉图", children: [] }] },
          { text: "近代", children: [{ text: "康德", children: [] }] },
        ],
      });
    }
  );
});

it("清洗拒绝显式跨来源与范围外引用，只为缺失身份补齐当前来源", () => {
  // 回归：跨库的同号资源曾被重写为当前库，跳转到错误原文。
  const scope = { databaseName: "中文 资料.db", projectId: 3, allowedResourceIds: [1] };
  const output = sanitizeVLCitationsInMarkdown(
    [
      ":vlref[保留]{resourceId=1}",
      ":vlref[跨库]{resourceId=1 databaseName=other.db}",
      ":vlref[跨项目]{resourceId=1 projectId=4}",
      ":vlref[无效]{resourceId=1x}",
      ":vlref[越界]{resourceId=2}",
    ].join(" "),
    scope
  );
  expect(output.trim()).toBe(formatVLCitationDirective({ ...scope, resourceId: 1, label: "保留" }));
  expect(
    sanitizeVLCitationsInMarkdown(":vlref[来源]{resourceId=1}", {
      ...scope,
      allowedResourceIds: [],
    })
  ).toBe("");
});

it.each([
  "``literal ` :vlref[示例]{resourceId=99} ``",
  "> ```md\n> :vlref[示例]{resourceId=99}\n> ```",
  "    :vlref[示例]{resourceId=99}",
  "\\:vlref[示例]{resourceId=99}",
  "`跨行\n:vlref[示例]{resourceId=99}`",
])("代码和转义字面量不参与引用清洗：%s", source => {
  expect(
    sanitizeVLCitationsInMarkdown(source, {
      databaseName: "main.db",
      projectId: 1,
      allowedResourceIds: [],
    })
  ).toBe(source);
});

it("未闭合的引号属性不能产生部分解析的引用目标", () => {
  expect(parseVLCitationDirective(':vlref[A]{resourceId="1}')).toBeNull();
  expect(parseVLCitationDirective(":vlref[A]{resourceId='1}")).toBeNull();
});

it("带 PDF 页码与标注 ID 的 :vlref 往返序列化与 remark 解析保留完整坐标", () => {
  const directive = buildVLCitationDirective({
    databaseName: "study.db",
    projectId: 9,
    resourceId: 14,
    resourceName: "Attention.pdf",
    page: 6,
    annotationId: 88,
    snippet: "Self-Attention connects all positions with O(1) operations",
  });
  expect(directive).toContain("P6");
  expect(directive).toContain("page=6");
  expect(directive).toContain("annotationId=88");

  const parsed = parseVLCitationDirective(directive);
  expect(parsed).toMatchObject({
    databaseName: "study.db",
    projectId: 9,
    resourceId: 14,
    page: 6,
    annotationId: 88,
  });
  if (!parsed) throw new Error("expected parsed citation");

  const roundTrip = parseVLCitationDirective(formatVLCitationDirective(parsed));
  expect(roundTrip).toMatchObject({
    databaseName: "study.db",
    projectId: 9,
    resourceId: 14,
    page: 6,
    annotationId: 88,
  });

  const nodes = runPlugin(directive);
  const citationNode = nodes.find(node => node.type === "vlCitationReference");
  expect(citationNode?.data?.hProperties).toMatchObject({
    "data-resource-id": "14",
    "data-page": "6",
    "data-annotation-id": "88",
  });
});
