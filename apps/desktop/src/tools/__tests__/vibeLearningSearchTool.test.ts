import { beforeEach, describe, expect, it, vi } from "vitest";

const electronMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
  platform: "web",
}));

vi.mock("@/electron", () => electronMocks);

import {
  createBatchReadSearchHitsTool,
  createGrepResourceContentTool,
  createReadResourceLinesTool,
  createReadResourceRangeTool,
  createUnifiedVibeLearningTool,
  createVibeLearningSearchTool,
} from "@/tools/vibeLearningSearchTool";

const parse = (content: string) => JSON.parse(content) as Record<string, unknown>;

describe("vibeLearningSearchTool", () => {
  beforeEach(() => {
    electronMocks.invoke.mockReset();
  });

  it("search_resource_content 应返回 chunk 坐标信息且不包含 chapter 字段", async () => {
    electronMocks.invoke.mockResolvedValueOnce([
      {
        resourceId: 1,
        resourceName: "Transformer 原理",
        content: "Attention 通过 Query、Key、Value 计算权重。",
        displayContent: "Attention 通过 Query、Key、Value 计算权重。",
        searchContent: "attention query key value 计算 权重",
        score: 0.92,
        chunkIndex: 2,
        chunkLevel: "passage",
        chunkStartLine: 21,
        chunkEndLine: 44,
        startOffset: 100,
        endOffset: 168,
        charCount: 68,
        evidenceScore: 0.92,
        whyMatched: "命中正文内容，可继续补读上下文。",
        rrfScore: 0.77,
      },
    ]);

    const tool = createVibeLearningSearchTool(1, "main.db");
    const result = await tool.executor({
      query: "Attention 如何计算权重",
      limit: 5,
    });
    const payload = parse(String((result as { content: string }).content));
    const firstResult = (payload.results as Array<Record<string, unknown>>)[0];

    expect(tool.name).toBe("search_resource_content");
    expect(payload.success).toBe(true);
    expect(firstResult.resourceId).toBe(1);
    expect(firstResult.chunkIndex).toBe(2);
    expect(firstResult.chunkStartLine).toBe(21);
    expect(firstResult.chunkEndLine).toBe(44);
    expect(firstResult.startOffset).toBe(100);
    expect(firstResult.endOffset).toBe(168);
    expect(firstResult.charCount).toBe(68);
    expect(String(firstResult.citation)).toContain(":vlref[");
    expect(String(firstResult.citation)).toContain("resourceId=1");
    expect("chapterIndex" in firstResult).toBe(false);
    expect("chapterTitle" in firstResult).toBe(false);
  });

  it("grep_resource_content 应调用后端 grep 并返回精确匹配坐标", async () => {
    electronMocks.invoke.mockResolvedValueOnce({
      success: true,
      query: "Query",
      results: [
        {
          resourceId: 1,
          resourceName: "Transformer 原理",
          lineNumber: 21,
          startOffset: 100,
          endOffset: 105,
          matchedText: "Query",
          preview: "Attention 通过 Query、Key、Value 计算权重。",
        },
      ],
    });

    const tool = createGrepResourceContentTool(1, "main.db");
    const result = await tool.executor({
      query: "Query",
      isRegex: false,
      ignoreCase: true,
      limit: 10,
    });
    const payload = parse(String((result as { content: string }).content));
    const firstResult = (payload.results as Array<Record<string, unknown>>)[0];

    expect(electronMocks.invoke).toHaveBeenCalledWith("vl-grep-content", {
      projectId: 1,
      mainDbName: "main.db",
      query: "Query",
      isRegex: false,
      ignoreCase: true,
      limit: 10,
    });
    expect(payload.success).toBe(true);
    expect(firstResult.startOffset).toBe(100);
    expect(firstResult.endOffset).toBe(105);
    expect(firstResult.matchedText).toBe("Query");
  });

  it("read_resource_lines 应按行范围读取资源内容", async () => {
    electronMocks.invoke.mockResolvedValueOnce({
      success: true,
      resourceId: 1,
      resourceName: "Transformer 原理",
      startLine: 21,
      endLine: 44,
      totalLines: 120,
      content: "局部正文",
    });

    const tool = createReadResourceLinesTool(1, "main.db");
    const result = await tool.executor({
      resourceId: 1,
      startLine: 21,
      endLine: 44,
    });
    const payload = parse(String((result as { content: string }).content));

    expect(electronMocks.invoke).toHaveBeenCalledWith("vl-read-resource-lines", {
      maxChars: 12000,
      projectId: 1,
      resourceId: 1,
      mainDbName: "main.db",
      startLine: 21,
      endLine: 44,
    });
    expect(payload.content).toBe("局部正文");
  });

  it("read_resource_range 应按字符范围读取资源内容", async () => {
    electronMocks.invoke.mockResolvedValueOnce({
      success: true,
      resourceId: 1,
      resourceName: "Transformer 原理",
      startOffset: 100,
      endOffset: 168,
      totalChars: 1200,
      content: "局部正文",
    });

    const tool = createReadResourceRangeTool(1, "main.db");
    const result = await tool.executor({
      resourceId: 1,
      startOffset: 100,
      endOffset: 168,
    });
    const payload = parse(String((result as { content: string }).content));

    expect(electronMocks.invoke).toHaveBeenCalledWith("vl-read-resource-range", {
      maxChars: 12000,
      projectId: 1,
      resourceId: 1,
      mainDbName: "main.db",
      startOffset: 100,
      endOffset: 168,
    });
    expect(payload.startOffset).toBe(100);
    expect(payload.endOffset).toBe(168);
    expect(payload.content).toBe("局部正文");
  });

  it("batch_read_search_hits 应优先按字符范围批量补读上下文", async () => {
    electronMocks.invoke.mockResolvedValueOnce({
      success: true,
      resourceId: 1,
      resourceName: "Transformer 原理",
      startOffset: 80,
      endOffset: 188,
      totalChars: 1200,
      content: "字符范围正文",
    });

    const tool = createBatchReadSearchHitsTool(1, "main.db");
    const result = await tool.executor({
      hits: [
        {
          resourceId: 1,
          resourceName: "Transformer 原理",
          startOffset: 100,
          endOffset: 168,
          contextChars: 20,
        },
      ],
    });
    const payload = parse(String((result as { content: string }).content));

    expect(electronMocks.invoke).toHaveBeenCalledWith("vl-read-resource-range", {
      maxChars: 12000,
      projectId: 1,
      resourceId: 1,
      resourceName: "Transformer 原理",
      mainDbName: "main.db",
      startOffset: 80,
      endOffset: 188,
    });
    expect(payload.success).toBe(true);
    expect((payload.contexts as Array<Record<string, unknown>>)[0]?.content).toBe("字符范围正文");
  });

  it("batch_read_search_hits 应在缺少字符范围时按行范围批量补读上下文", async () => {
    electronMocks.invoke.mockResolvedValueOnce({
      success: true,
      resourceId: 1,
      resourceName: "Transformer 原理",
      startLine: 19,
      endLine: 46,
      totalLines: 120,
      content: "行范围正文",
    });

    const tool = createBatchReadSearchHitsTool(1, "main.db");
    const result = await tool.executor({
      hits: [
        {
          resourceId: 1,
          resourceName: "Transformer 原理",
          chunkStartLine: 21,
          chunkEndLine: 44,
          contextLines: 2,
        },
      ],
    });
    const payload = parse(String((result as { content: string }).content));

    expect(electronMocks.invoke).toHaveBeenCalledWith("vl-read-resource-lines", {
      maxChars: 12000,
      projectId: 1,
      resourceId: 1,
      resourceName: "Transformer 原理",
      mainDbName: "main.db",
      startLine: 19,
      endLine: 46,
    });
    expect(payload.success).toBe(true);
    expect((payload.contexts as Array<Record<string, unknown>>)[0]?.content).toBe("行范围正文");
  });

  it("长耗时的 Vibe Learning 检索与阅读工具应显式声明充足超时", () => {
    const readHeavyTools = [
      createVibeLearningSearchTool(1, "main.db"),
      createGrepResourceContentTool(1, "main.db"),
      createReadResourceLinesTool(1, "main.db"),
      createReadResourceRangeTool(1, "main.db"),
      createBatchReadSearchHitsTool(1, "main.db"),
    ];

    for (const tool of readHeavyTools) {
      expect(tool.execution?.timeoutMs).toBeNull();
    }
  });

  it("不再暴露已移除后端 IPC 的 read_search_hit_context 工具", async () => {
    const toolsModule = await import("@/tools/vibeLearningSearchTool");

    expect("createReadSearchHitContextTool" in toolsModule).toBe(false);
  });

  it("vibe_learning_query 缺少必需参数时应返回明确错误且不调用后端", async () => {
    const tool = createUnifiedVibeLearningTool(1, "main.db");
    const result = await tool.executor({
      operation: "grep",
      input: { resourceId: 1, pattern: "项目" },
    });
    const payload = parse(String((result as { content: string }).content));

    expect(payload.success).toBe(false);
    expect(String(payload.error)).toContain("query");
    expect(electronMocks.invoke).not.toHaveBeenCalled();
  });

  // 回归：生成任务指定部分资料时，检索与读取工具必须在协议层硬隔离，不能越权访问未勾选资料。
  it("vibe_learning_query 传入 allowedResourceIds 时对 list / search / grep / read 强制隔离", async () => {
    const tool = createUnifiedVibeLearningTool(1, "main.db", { allowedResourceIds: [10, 20] });

    electronMocks.invoke.mockResolvedValueOnce([
      { id: 10, name: "资料A.md", resourceType: "md", markdownPath: "a.md" },
      { id: 99, name: "未勾选.md", resourceType: "md", markdownPath: "x.md" },
    ]);
    const listRes = parse(
      String(
        ((await tool.executor({ operation: "list", input: {} })) as { content: string }).content
      )
    );
    expect((listRes.resources as Array<{ resourceId: number }>).map(r => r.resourceId)).toEqual([
      10,
    ]);

    electronMocks.invoke.mockResolvedValueOnce([]);
    await tool.executor({
      operation: "search",
      input: { query: "主题", resourceIds: [20, 99] },
    });
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("vl-search-content", {
      projectId: 1,
      mainDbName: "main.db",
      query: "主题",
      limit: 5,
      resourceIds: [20],
    });

    electronMocks.invoke.mockResolvedValueOnce({ success: true, query: "kw", results: [] });
    await tool.executor({ operation: "grep", input: { query: "kw" } });
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("vl-grep-content", {
      projectId: 1,
      mainDbName: "main.db",
      query: "kw",
      isRegex: false,
      ignoreCase: false,
      limit: 20,
      resourceIds: [10, 20],
    });

    electronMocks.invoke.mockResolvedValueOnce({
      success: true,
      resourceId: 10,
      resourceName: "资料A.md",
      totalLines: 10,
      content: "正文",
    });
    await tool.executor({ operation: "read", input: { resourceId: 10 } });
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("vl-read-markdown-content", {
      projectId: 1,
      resourceId: 10,
      allowedResourceIds: [10, 20],
      mainDbName: "main.db",
    });

    electronMocks.invoke.mockResolvedValueOnce({
      success: true,
      totalChars: 4200,
      resources: [
        {
          resourceId: 10,
          resourceName: "资料A.md",
          resourceType: "md",
          totalLines: 80,
          totalChars: 4200,
          mode: "headings",
          sections: [
            {
              level: 1,
              title: "总览",
              headingPath: "总览",
              startLine: 1,
              endLine: 80,
              charCount: 4200,
            },
          ],
        },
      ],
    });
    const outlineRes = parse(
      String(
        (
          (await tool.executor({
            operation: "outline",
            input: { resourceIds: [10, 99] },
          })) as { content: string }
        ).content
      )
    );
    expect(electronMocks.invoke).toHaveBeenLastCalledWith("vl-get-resource-outlines", {
      projectId: 1,
      mainDbName: "main.db",
      resourceIds: [10],
      allowedResourceIds: [10, 20],
      maxSections: 80,
    });
    expect("smallScopeDirectRead" in outlineRes).toBe(false);
  });

  it("search 返回瘦身且透传 headingPath；batch_read 受总字符预算截断", async () => {
    electronMocks.invoke.mockResolvedValueOnce([
      {
        resourceId: 1,
        resourceName: "论文.pdf",
        content: "短",
        displayContent: "正文内容".repeat(400),
        searchContent: "正文 内容 ".repeat(400),
        headingPath: "第 3 章 > 3.2 实验",
        score: 0.9,
        chunkIndex: 1,
        chunkStartLine: 10,
        chunkEndLine: 30,
        startOffset: 100,
        endOffset: 1700,
      },
    ]);
    const searchTool = createVibeLearningSearchTool(1, "main.db");
    const searchPayload = parse(
      String(((await searchTool.executor({ query: "实验" })) as { content: string }).content)
    );
    const hit = (searchPayload.results as Array<Record<string, unknown>>)[0];
    expect(hit.headingPath).toBe("第 3 章 > 3.2 实验");
    expect(String(hit.content).length).toBe(1200);
    expect(hit.truncated).toBe(true);
    expect("searchContent" in hit).toBe(false);
    expect("displayContent" in hit).toBe(false);

    const bigText = "甲".repeat(12_000);
    electronMocks.invoke
      .mockResolvedValueOnce({
        success: true,
        resourceId: 1,
        resourceName: "A.md",
        startLine: 1,
        endLine: 100,
        totalLines: 500,
        content: bigText,
      })
      .mockResolvedValueOnce({
        success: true,
        resourceId: 2,
        resourceName: "B.md",
        startLine: 1,
        endLine: 100,
        totalLines: 500,
        content: bigText,
      })
      .mockResolvedValueOnce({
        success: true,
        resourceId: 3,
        resourceName: "C.md",
        startLine: 1,
        endLine: 100,
        totalLines: 500,
        content: bigText,
      });
    const batchRead = createBatchReadSearchHitsTool(1, "main.db");
    const batchPayload = parse(
      String(
        (
          (await batchRead.executor({
            hits: [
              { resourceId: 1, lineNumber: 10 },
              { resourceId: 2, lineNumber: 10 },
              { resourceId: 3, lineNumber: 10 },
            ],
          })) as { content: string }
        ).content
      )
    );
    expect(batchPayload.budgetTruncated).toBe(true);
    expect(batchPayload.omittedCount).toBe(1);
    const contexts = batchPayload.contexts as Array<{ content?: string }>;
    expect(contexts).toHaveLength(2);
    expect(
      (contexts[0].content?.length ?? 0) + (contexts[1].content?.length ?? 0)
    ).toBeLessThanOrEqual(20_000);
  });

  it("批量截断后的引用范围对应实际正文，保留字符和行的续读位置", async () => {
    const source = "rowxxxxxxxx\n".repeat(1000);
    electronMocks.invoke.mockImplementation(async (_channel, params) => ({
      success: true,
      resourceId: params.resourceId,
      resourceName: "资料",
      content: source,
      startLine: 1,
      endLine: 1000,
      startOffset: 100,
      endOffset: 12100,
    }));
    const tool = createUnifiedVibeLearningTool(1, "main.db");
    const result = await tool.executor({
      operation: "batch_read",
      input: {
        hits: [
          { resourceId: 1, lineNumber: 1 },
          { resourceId: 2, lineNumber: 1 },
        ],
      },
    });
    if (!result || typeof result !== "object") throw new Error("工具未返回正文");
    const payload = parse(result.content);
    const contexts = payload.contexts as Array<{
      content: string;
      startOffset: number;
      endOffset: number;
      nextOffset?: number;
      endLine: number;
      partialLine?: boolean;
      citation: string;
    }>;
    expect(contexts.reduce((sum, item) => sum + item.content.length, 0)).toBeLessThanOrEqual(20000);
    for (const item of contexts) {
      expect(item.content).toBe(source.slice(item.startOffset - 100, item.endOffset - 100));
    }
    expect(contexts[1]).toMatchObject({
      endLine: 667,
      partialLine: true,
      endOffset: 8100,
      nextOffset: 8100,
    });
    expect(contexts[1]?.citation).toContain("endOffset=8100");
  });

  it("统计不完整时不把已读小资料误报为整个范围适合通读", async () => {
    electronMocks.invoke.mockImplementation(async channel =>
      channel === "vl-get-resources-by-project"
        ? [
            { id: 1, name: "短文" },
            { id: 2, name: "大资料" },
          ]
        : {
            success: true,
            totalChars: 1000,
            resources: [{ resourceId: 1, totalChars: 1000, totalLines: 1 }],
          }
    );
    const tool = createUnifiedVibeLearningTool(1, "main.db", { allowedResourceIds: [1, 2] });
    const result = await tool.executor({ operation: "list" });
    if (!result || typeof result !== "object") throw new Error("工具没有结果");
    const payload = parse(result.content);
    expect(payload.statsComplete).toBe(false);
    expect("smallScopeDirectRead" in payload).toBe(false);
    expect("totalChars" in payload).toBe(false);
  });

  it("每次返回的字符统计独立于聊天、并发调用和工具重注册", async () => {
    electronMocks.invoke.mockResolvedValue({
      success: true,
      resourceId: 1,
      content: "已确认的证据",
    });
    const tool = createUnifiedVibeLearningTool(1, "main.db");
    const calls = [tool, tool, createUnifiedVibeLearningTool(1, "main.db")].map((entry, index) =>
      entry.executor(
        { operation: "read", input: { resourceId: 1 } },
        {
          toolCallId: String(index),
          toolName: "vibe_learning_query",
          source: "test",
          conversationKey: index === 1 ? "chat-b" : "chat-a",
        }
      )
    );
    for (const result of await Promise.all(calls)) {
      if (!result || typeof result !== "object") throw new Error("工具没有结果");
      const payload = parse(result.content);
      expect(payload.returnedChars).toBe(result.content.length);
      expect("budgetHint" in payload).toBe(false);
    }
  });

  it("大批搜索提示收拢证据，后续小结果不会继承提醒或累计计数", async () => {
    electronMocks.invoke.mockImplementation(async channel =>
      channel === "vl-search-content"
        ? Array.from({ length: 8 }, (_, index) => ({
            resourceId: index + 1,
            resourceName: "资料",
            content: "甲".repeat(1200),
            score: 1,
          }))
        : { success: true, resourceId: 1, content: "短证据" }
    );
    const tool = createUnifiedVibeLearningTool(1, "main.db");
    const large = await tool.executor({
      operation: "batch_search",
      input: {
        queries: ["角度一", "角度二", "角度三"].map(query => ({ query })),
        limitPerQuery: 8,
      },
    });
    if (!large || typeof large !== "object") throw new Error("搜索没有结果");
    expect(typeof parse(large.content).budgetHint).toBe("string");
    expect(parse(large.content).returnedChars).toBe(large.content.length);
    const small = await tool.executor({ operation: "read", input: { resourceId: 1 } });
    if (!small || typeof small !== "object") throw new Error("读取没有结果");
    expect("budgetHint" in parse(small.content)).toBe(false);
    expect(parse(small.content).returnedChars).toBe(small.content.length);
  });
});

it("统一查询的读取、空搜索和批量补读均保留来源身份，失败子项不伪造引用", async () => {
  const tool = createUnifiedVibeLearningTool(7, "library-a.db", { allowedResourceIds: [1] });
  electronMocks.invoke.mockResolvedValueOnce({
    success: true,
    resourceId: 1,
    resourceName: "课程",
    content: "**[00:05]** 原文内容",
    totalLines: 8,
  });
  const read = await tool.executor({ operation: "read", input: { resourceId: 1 } });
  if (!read || typeof read !== "object") throw new Error("没有读取结果");
  const payload = parse(read.content);
  expect(payload).toMatchObject({ projectId: 7, databaseName: "library-a.db", timeMs: 5000 });
  expect(payload.citation).toEqual(expect.stringContaining("databaseName=library-a.db"));
  electronMocks.invoke.mockResolvedValueOnce([]);
  const search = await tool.executor({ operation: "search", input: { query: "无结果" } });
  if (!search || typeof search !== "object") throw new Error("没有搜索结果");
  expect(parse(search.content)).toMatchObject({
    projectId: 7,
    databaseName: "library-a.db",
    results: [],
  });
  electronMocks.invoke.mockResolvedValueOnce({
    success: false,
    resourceId: 1,
    error: "资料已删除",
  });
  const batch = await tool.executor({
    operation: "batch_read",
    input: { hits: [{ resourceId: 1, startOffset: 0, endOffset: 20 }] },
  });
  if (!batch || typeof batch !== "object") throw new Error("没有补读结果");
  expect(batch.metadata).toMatchObject({ isError: true });
  expect(parse(batch.content).contexts).toEqual([
    { success: false, resourceId: 1, error: "资料已删除" },
  ]);
});
