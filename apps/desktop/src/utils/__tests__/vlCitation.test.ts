import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkPdfCitation from "@/utils/remark-pdf-citation";
import { describe, expect, it } from "vitest";
import remarkVlCitation from "@/utils/remark-vl-citation";
import { buildVLCitationDirective, formatVLCitationLocation } from "@/utils/vlCitation";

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
