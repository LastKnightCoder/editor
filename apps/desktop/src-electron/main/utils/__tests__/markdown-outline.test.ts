import { describe, expect, it } from "vitest";
import { compactMarkdownOutline, extractMarkdownOutline } from "../markdown-outline";
import { smartChunkWithRanges, VL_INDEX_CHUNK_OPTIONS } from "../smart-chunk";

describe("markdown-outline 与标题感知分块", () => {
  it("围栏只由同类且足长的纯标记行闭合，保留合法缩进标题与标题中的井号", () => {
    const md = [
      "   # C#",
      "````md",
      "```javascript",
      "# 伪标题",
      "```",
      "````",
      "   ## 子节 ###",
      "~~~",
      "~~~language",
      "# 伪标题二",
      "~~~",
      "    ```",
      "# 真标题",
    ].join("\r\n");
    expect(extractMarkdownOutline(md).sections.map(section => section.headingPath)).toEqual([
      "C#",
      "C# > 子节",
      "真标题",
    ]);
  });

  it("媒体生成的包装标题不屏蔽时间轴，并能定位百分钟时间戳", () => {
    const md = [
      "# 课程",
      "",
      "## 转录内容",
      "",
      "**[100:00]** 开始",
      "讲解。".repeat(1000),
      "**[1:45:00]** 结束",
    ].join("\n");
    const outline = extractMarkdownOutline(md);
    expect(outline.mode).toBe("transcript");
    expect(outline.sections[0]?.timeMs).toBe(6_000_000);
    expect(outline.sections.at(-1)?.timeMs).toBe(6_300_000);
    expect(extractMarkdownOutline("# 示例\n```\n[01:00] 代码\n```").mode).toBe("headings");
  });

  it("大纲分页遵守返回预算且不改变原章节范围，可继续取回后续章节", () => {
    const full = extractMarkdownOutline(
      Array.from({ length: 30 }, (_, i) => `# ${i} ${"标题".repeat(80)}\n正文`).join("\n")
    );
    const recovered: number[] = [];
    let startSection = 0;
    do {
      const page = compactMarkdownOutline(full, { startSection });
      expect(JSON.stringify(page).length).toBeLessThanOrEqual(2000);
      expect(page.sections.length).toBeGreaterThan(0);
      for (const section of page.sections) {
        const original = full.sections.find(item => item.startLine === section.startLine);
        expect(section.endLine).toBe(original?.endLine);
        expect(section.charCount).toBe(original?.charCount);
        recovered.push(section.startLine);
      }
      if (page.nextSection === undefined) break;
      expect(page.nextSection).toBeGreaterThan(startSection);
      startSection = page.nextSection;
    } while (startSection < full.sections.length);
    expect(recovered).toEqual(full.sections.map(section => section.startLine));
  });

  it.each([
    "a".repeat(1600),
    `\r\n# 第一章\r\n${"甲".repeat(1300)}\r\n\r\n# 第二章\r\n${"乙".repeat(230)}\r\n`,
    `# 代码\n\n\`\`\`js\n${"x".repeat(4000)}\n\`\`\`\n尾巴`,
  ])("overlap 与尾块合并后每一块仍精确对应原文范围", raw => {
    const chunks = smartChunkWithRanges(raw, VL_INDEX_CHUNK_OPTIONS);
    expect(chunks.length).toBeGreaterThan(0);
    for (const chunk of chunks) {
      expect(chunk.text).toBe(raw.slice(chunk.startOffset, chunk.endOffset));
      expect(chunk.charCount).toBe(chunk.text.length);
      expect(chunk.startLine).toBe(raw.slice(0, chunk.startOffset).split("\n").length);
      expect(chunk.endLine).toBe(raw.slice(0, chunk.endOffset).split("\n").length);
      expect(chunk.endOffset).toBeLessThanOrEqual(raw.length);
    }
  });

  it("合并尾块后按合并正文确定章节，较长的新章节不会沿用上一块路径", () => {
    const raw = `# A\n${"甲".repeat(790)}\n\n# B\n${"乙".repeat(920)}`;
    const chunks = smartChunkWithRanges(raw, VL_INDEX_CHUNK_OPTIONS);
    expect(chunks.at(-1)?.headingPath).toBe("B");
  });

  it("空文档和超长单行的大纲规模与原文一致", () => {
    expect(extractMarkdownOutline("")).toMatchObject({
      totalLines: 0,
      totalChars: 0,
      sections: [],
    });
    const singleLine = "字".repeat(40000);
    const section = extractMarkdownOutline(singleLine).sections[0];
    expect(section).toMatchObject({ startLine: 1, endLine: 1, charCount: singleLine.length });
  });

  it("提取多层 ATX 标题并跳过 fenced code block 内的伪标题", () => {
    const md = [
      "# 分布式系统导论",
      "概述段落。",
      "",
      "## 1. 一致性协议",
      "```python",
      "# 这不是标题，只是代码注释",
      "## 也不是标题",
      "```",
      "",
      "### 1.1 Leader 选举",
      "选举超时与随机退避。",
      "",
      "## 2. 日志复制",
      "多数派提交规则。",
    ].join("\n");

    const outline = extractMarkdownOutline(md);

    expect(outline.mode).toBe("headings");
    expect(outline.totalLines).toBe(14);
    expect(outline.sections.map(s => [s.level, s.headingPath, s.startLine, s.endLine])).toEqual([
      [1, "分布式系统导论", 1, 14],
      [2, "分布式系统导论 > 1. 一致性协议", 4, 12],
      [3, "分布式系统导论 > 1. 一致性协议 > 1.1 Leader 选举", 10, 12],
      [2, "分布式系统导论 > 2. 日志复制", 13, 14],
    ]);
  });

  it("无标题逐字稿自动回落到时间轴分段并提取 timeMs", () => {
    const lines: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      const mm = String(Math.floor((i * 15) / 60)).padStart(2, "0");
      const ss = String((i * 15) % 60).padStart(2, "0");
      lines.push(
        `[${mm}:${ss}] 第 ${i + 1} 段逐字稿内容，讲解共识机制与网络分区恢复细节。`.repeat(3)
      );
    }
    const outline = extractMarkdownOutline(lines.join("\n"));

    expect(outline.mode).toBe("transcript");
    expect(outline.sections.length).toBeGreaterThan(1);
    expect(outline.sections[0]?.timeMs).toBe(0);
    expect(outline.sections[1]?.timeMs).toBeGreaterThan(0);
  });

  it("显式指定深度时只保留对应层级并标记 truncated", () => {
    const md = Array.from({ length: 12 }, (_, idx) =>
      [
        `# 章 ${idx + 1}`,
        `## 节 ${idx + 1}.1`,
        `### 小节 ${idx + 1}.1.1`,
        `### 小节 ${idx + 1}.1.2`,
      ].join("\n")
    ).join("\n");

    const full = extractMarkdownOutline(md);
    const compacted = compactMarkdownOutline(full, { maxDepth: 1, maxSections: 15 });

    expect(compacted.truncated).toBe(true);
    expect(compacted.sections.length).toBeLessThanOrEqual(15);
    expect(compacted.sections.every(section => section.level === 1)).toBe(true);
  });

  it("标题感知切块保持完整标题开头、正确归属 headingPath 且偏移与原文严格一致", () => {
    const sec1 = `# 第一章\n\n${"系统架构设计原则与核心抽象说明。".repeat(75)}`;
    const sec2 = `## 1.2 存储引擎\n\n${"预写日志与快照压缩机制细节说明。".repeat(75)}`;
    const sec3 = `### 1.2.1 崩溃恢复\n\n${"重启回放检查点与幂等校验逻辑。".repeat(75)}`;
    const raw = `${sec1}\n\n${sec2}\n\n${sec3}`;

    const chunks = smartChunkWithRanges(raw, VL_INDEX_CHUNK_OPTIONS);

    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const chunk of chunks) {
      expect(raw.slice(chunk.startOffset, chunk.endOffset)).toBe(chunk.text);
      expect(chunk.text.endsWith("#")).toBe(false);
    }
    const recoveryChunk = chunks.find(c => c.text.includes("崩溃恢复"));
    expect(recoveryChunk?.headingPath).toBe("第一章 > 1.2 存储引擎 > 1.2.1 崩溃恢复");
  });
});
