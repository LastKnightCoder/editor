// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import Database from "better-sqlite3";

const boundary = vi.hoisted(() => ({
  dir: "",
  mainDb: null as Database.Database | null,
  resources: [] as Array<{
    id: number;
    projectId: number;
    name: string;
    resourceType: string;
    markdownPath: string | null;
  }>,
  embed: vi.fn<(_target: unknown, texts: string[]) => Promise<number[][]>>(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock("../../../utils/PathUtil", () => ({ default: { getAppDir: () => boundary.dir } }));
vi.mock("../../utils/index-db-storage", () => ({
  ensureIndexDbDir: () => undefined,
  getIndexDbDir: () => boundary.dir,
  normalizeMainDbBase: (name: string) => name.replace(/\.db$/, ""),
}));
vi.mock("../../../utils/sqlite-vec-loader", async () => {
  const vec = await import("sqlite-vec");
  return { loadSqliteVecExtension: vec.load };
});
vi.mock("../../database", () => ({
  default: {
    getDatabase: () => boundary.mainDb ?? {},
    getCurrentDatabaseName: () => "main.db",
  },
}));
vi.mock("../../tables/vibe-learning-resource", () => ({
  default: {
    getResourcesByProjectId: (_db: unknown, projectId: number) =>
      boundary.resources.filter(r => r.projectId === projectId),
    getResourceById: (_db: unknown, id: number) =>
      boundary.resources.find(resource => resource.id === id),
  },
}));
vi.mock("../markdown-store", () => ({
  getAbsoluteMarkdownPath: (path: string) => path,
  checkMarkdownExists: async () => true,
}));
vi.mock("../../embedding-service", () => ({ default: { embedTexts: boundary.embed } }));

import manager, { computeResourceContentHash } from "../../vibe-learning-db";
import { createEmbeddingOnly, createIndex } from "../indexing";
import { computeResourceStatus, reinitAllVecTables } from "../recovery";
import { buildFTSQuery } from "../../search-core/vibe-learning-adapter";
import {
  getResourceCards,
  getResourceOutlines,
  readMarkdownContent,
  readResourceLines,
  readResourceRange,
  readSearchHitContext,
} from "../reading";
import { extractMarkdownOutline } from "../../../utils/markdown-outline";

const indexingHost: Parameters<typeof createEmbeddingOnly>[0] = {
  getEmbeddingConfig: async () => ({
    provider: "local",
    model: "test",
    dimensions: 2,
    distance: 1,
    batchSize: 8,
    devicePolicy: "auto",
    fingerprint: "test",
  }),
  throwIfTaskStale: () => undefined,
  sendStatusWithProgress: () => undefined,
};
const params = { mainDbName: "main.db", projectId: 1, resourceId: 1 };
async function resource(id: number, content: string) {
  const path = join(boundary.dir, `${id}.md`);
  await writeFile(path, content);
  boundary.resources.push({
    id,
    projectId: 1,
    name: `${id}.md`,
    resourceType: "md",
    markdownPath: path,
  });
  return path;
}
beforeEach(async () => {
  boundary.dir = await mkdtemp(join(tmpdir(), "notebook-index-"));
  boundary.resources = [];
  boundary.embed.mockReset();
  boundary.embed.mockImplementation(async (_target, texts) =>
    texts.map((_, index) => [index + 1, 0])
  );
});
afterEach(async () => {
  manager.closeDatabase("main.db", 1);
  await rm(boundary.dir, { recursive: true, force: true });
});

describe("Notebook 索引与读取契约", () => {
  it("名片仅返回请求与允许范围的交集，排除其他项目和未转换资源且不读正文", async () => {
    const content = "# 主题\n正文";
    await resource(1, content);
    await resource(2, content);
    await resource(3, content);
    boundary.resources[2].markdownPath = null;
    boundary.resources.push({ ...boundary.resources[0], id: 4, projectId: 2 });
    for (const id of [1, 2, 3, 4]) {
      expect(
        manager.createIndex(
          "main",
          1,
          id,
          content,
          [{ text: content }],
          0,
          extractMarkdownOutline(content)
        )
      ).toBe(true);
      expect(
        manager.upsertResourceCard("main", 1, id, {
          summary: `summary${id}`,
          keywords: ["topic"],
          model: "test",
          contentHash: computeResourceContentHash(content),
        })
      ).toBe(true);
    }
    const read = vi.spyOn(fs, "readFile");
    try {
      expect(
        (
          await getResourceCards({
            ...params,
            allowedResourceIds: [1, 3, 4],
            resourceIds: [1, 2, 3, 4],
          })
        ).cards
      ).toEqual([
        expect.objectContaining({ resourceId: 1, summary: "summary1", totalChars: content.length }),
      ]);
      expect((await getResourceCards({ ...params, allowedResourceIds: [] })).cards).toEqual([]);
      expect((await getResourceCards({ ...params, resourceIds: [] })).cards).toEqual([]);
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  it("没有缓存的名片查询不创建索引库，正文变更后的目录不携带旧摘要", async () => {
    const path = await resource(1, "# 旧主题\n旧正文");
    expect((await getResourceCards(params)).cards).toEqual([]);
    expect(existsSync(join(boundary.dir, "main-project-1.db"))).toBe(false);
    await getResourceOutlines(params);
    expect(
      manager.upsertResourceCard("main", 1, 1, {
        summary: "old summary",
        keywords: [],
        model: "test",
        contentHash: computeResourceContentHash("# 旧主题\n旧正文"),
      })
    ).toBe(true);
    await writeFile(path, "# 新主题\n完全不同的正文内容");
    const result = await getResourceOutlines(params);
    expect(result.success).toBe(true);
    expect(result.resources[0]?.summary).toBeUndefined();
    expect(manager.getResourceCards("main", 1).size).toBe(0);
    manager.getDatabase("main", 1).exec("DROP TABLE vl_resource_card");
    expect(await getResourceCards(params)).toMatchObject({ success: false, cards: [] });
  });
  it("并发首次查询复用同一份胜出缓存，各自保留资料范围和完整规模", async () => {
    const firstSource = "# 资料一\n完整正文";
    const secondSource = "# 资料二\n另一份资料的完整正文";
    await resource(1, firstSource);
    await resource(2, secondSource);
    const scopes = [[1], [1, 2], [2]];
    const results = await Promise.all(
      scopes.map(allowedResourceIds => getResourceOutlines({ ...params, allowedResourceIds }))
    );
    results.forEach((result, index) => {
      expect(result.success).toBe(true);
      expect(result.statsComplete).toBe(true);
      expect(result.resources.map(item => item.resourceId)).toEqual(scopes[index]);
    });
    expect(results.map(result => result.totalChars)).toEqual([
      firstSource.length,
      firstSource.length + secondSource.length,
      secondSource.length,
    ]);
  });

  it("并发完整重索引改变缓存时明确要求重试，不返回成功空目录或覆盖新缓存", async () => {
    const path = await resource(1, "# 旧目录\n旧正文");
    const beforeRead = await fs.stat(path);
    let release: () => void = () => undefined;
    const heldStat = new Promise<typeof beforeRead>(resolve => {
      release = () => resolve(beforeRead);
    });
    const statSpy = vi
      .spyOn(fs, "stat")
      .mockResolvedValueOnce(beforeRead)
      .mockReturnValueOnce(heldStat);
    try {
      const pending = getResourceOutlines({ ...params, allowedResourceIds: [1] });
      await vi.waitFor(() => expect(statSpy).toHaveBeenCalledTimes(2));
      const newSource = "# 新目录\n更新后的正文";
      await writeFile(path, newSource);
      const fresh = extractMarkdownOutline(newSource);
      expect(manager.createIndex("main.db", 1, 1, newSource, [{ text: newSource }], 0, fresh)).toBe(
        true
      );
      release();
      const result = await pending;
      expect(result.success).toBe(false);
      expect(result.error).toContain("重新获取大纲");
      expect(manager.getResourceOutlines("main.db", 1, [1]).get(1)?.outline).toEqual({
        ...fresh,
        contentHash: computeResourceContentHash(newSource),
      });
    } finally {
      release();
      statSpy.mockRestore();
    }
  });

  it("读取大纲失败时返回明确错误，不把不可读资料报告成成功空目录", async () => {
    const path = await resource(1, "# 正文");
    await rm(path);
    const result = await getResourceOutlines({ ...params, allowedResourceIds: [1] });
    expect(result.success).toBe(false);
    expect(typeof result.error).toBe("string");
  });

  it.each([
    { entry: "read", chapters: 40 },
    { entry: "outline", chapters: 20 },
  ])(
    "从 $entry 续到单份 outline 时目录按首轮层级完整、有序且不重复",
    async ({ entry, chapters }) => {
      const lines: string[] = [];
      const headings: Array<{ level: number; headingPath: string }> = [];
      for (let index = 0; index < chapters; index += 1) {
        const chapter = `Chapter ${index}`;
        const child = `Child ${index}`;
        const detail = `Detail ${index}`;
        lines.push(`# ${chapter}`, `## ${child}`, `### ${detail}`, "body ".repeat(75));
        headings.push(
          { level: 1, headingPath: chapter },
          { level: 2, headingPath: `${chapter} > ${child}` },
          { level: 3, headingPath: `${chapter} > ${child} > ${detail}` }
        );
      }
      await resource(1, lines.join("\n"));
      await resource(2, "# 其他资料");
      const first =
        entry === "read"
          ? (await readMarkdownContent(params)).outline
          : (await getResourceOutlines({ ...params, allowedResourceIds: [1, 2], maxSections: 25 }))
              .resources[0];
      if (!first || first.nextSection === undefined) throw new Error("测试资料应产生目录续页");
      const initialDepth = Math.max(...first.sections.map(section => section.level));
      const recovered = first.sections.map(section => section.headingPath);
      let nextSection: number | undefined = first.nextSection;
      while (nextSection !== undefined) {
        const page = await getResourceOutlines({
          ...params,
          allowedResourceIds: [1, 2],
          resourceIds: [1],
          maxSections: 80,
          startSection: nextSection,
        });
        expect(page.success).toBe(true);
        expect(page.resources.map(item => item.resourceId)).toEqual([1]);
        const outline = page.resources[0];
        if (!outline) throw new Error("资料目录续页缺失");
        recovered.push(...outline.sections.map(section => section.headingPath));
        if (outline.nextSection !== undefined)
          expect(outline.nextSection).toBeGreaterThan(nextSection);
        nextSection = outline.nextSection;
      }
      expect(recovered).toEqual(
        headings
          .filter(heading => heading.level <= initialDepth)
          .map(heading => heading.headingPath)
      );
    }
  );

  it("打开旧库保留原有坐标，重复开库不丢失旧索引", () => {
    const db = new Database(join(boundary.dir, "main-project-1.db"));
    db.exec(`CREATE TABLE vl_chunk_metadata (
      resource_id INTEGER, chunk_index INTEGER, search_content TEXT, display_content TEXT,
      chunk_start_line INTEGER, chunk_end_line INTEGER, start_offset INTEGER,
      end_offset INTEGER, char_count INTEGER, PRIMARY KEY(resource_id, chunk_index));
      INSERT INTO vl_chunk_metadata VALUES(1, 7, 'legacy', '原文', 2, 2, 10, 12, 2)`);
    db.close();
    const expected = { displayContent: "原文", startOffset: 10, endOffset: 12, chunkStartLine: 2 };
    expect(manager.getChunkMetadata("main.db", 1, 1, 7)).toMatchObject(expected);
    manager.closeDatabase("main.db", 1);
    expect(manager.getChunkMetadata("main.db", 1, 1, 7)).toMatchObject(expected);
  });

  it("旧资料补向量沿用原始分块与编号，检索坐标不随新切块策略漂移", async () => {
    const source = "A".repeat(2000) + "B".repeat(2000) + "C".repeat(1000);
    await resource(1, source);
    manager.reinitVecTable("main.db", 1, 2);
    expect(
      manager.createIndex("main.db", 1, 1, source, [
        { text: "A", displayText: source.slice(0, 2000), startOffset: 0, endOffset: 2000 },
        { text: "B", displayText: source.slice(2000, 4000), startOffset: 2000, endOffset: 4000 },
        { text: "C", displayText: source.slice(4000), startOffset: 4000, endOffset: 5000 },
      ])
    ).toBe(true);
    const db = manager.getDatabase("main.db", 1);
    const before = db.prepare("SELECT * FROM vl_chunk_metadata ORDER BY chunk_index").all();
    await createEmbeddingOnly(indexingHost, "main.db", 1, 1);
    expect(db.prepare("SELECT * FROM vl_chunk_metadata ORDER BY chunk_index").all()).toEqual(
      before
    );
    const vectors = db
      .prepare("SELECT chunk_index, content FROM vl_vec_documents ORDER BY chunk_index")
      .all() as Array<{ chunk_index: number; content: string }>;
    expect(vectors.map(row => row.chunk_index)).toEqual([0, 1, 2]);
    expect(vectors[1]?.content).toContain("B".repeat(2000));
    const hit = await readSearchHitContext({
      ...params,
      resourceName: "1.md",
      chunkIndex: 2,
      radius: 1,
    });
    expect(hit).toMatchObject({ startOffset: 2000, endOffset: 5000, content: source.slice(2000) });
    boundary.embed.mockResolvedValueOnce([[1, 0], [], [3, 0]]);
    await expect(createEmbeddingOnly(indexingHost, "main.db", 1, 1)).rejects.toThrow(
      "原索引已保留"
    );
    expect(
      db.prepare("SELECT chunk_index, content FROM vl_vec_documents ORDER BY chunk_index").all()
    ).toEqual(vectors);
  });

  it("向量替换失败完整回滚，稀疏块编号不被重新排列", () => {
    manager.reinitVecTable("main.db", 1, 2);
    const old = [{ chunkIndex: 7, text: "原向量正文", embedding: [1, 0] }];
    expect(manager.addEmbeddingsOnly("main.db", 1, 1, old)).toBe(true);
    expect(
      manager.addEmbeddingsOnly("main.db", 1, 1, [
        { chunkIndex: 3, text: "新正文", embedding: [1, 0] },
        { chunkIndex: 9, text: "无效维度", embedding: [1] },
      ])
    ).toBe(false);
    expect(
      manager
        .getDatabase("main.db", 1)
        .prepare("SELECT chunk_index, content FROM vl_vec_documents")
        .all()
    ).toEqual([{ chunk_index: 7, content: "原向量正文" }]);
  });

  it("完整索引只将前缀用于召回，展示内容及坐标仍对应原文，大纲失败时全部回滚", async () => {
    const source = "# 章节\n正文证据";
    await resource(1, source);
    manager.reinitVecTable("main.db", 1, 2);
    await createIndex(indexingHost, "main.db", 1, 1, source);
    expect(manager.getChunkMetadata("main.db", 1, 1, 0)).toMatchObject({
      displayContent: source,
      startOffset: 0,
      endOffset: source.length,
      headingPath: "章节",
    });
    const embedded = boundary.embed.mock.calls[0]?.[1][0];
    expect(embedded).toContain("[1 > 章节]");
    expect(embedded?.endsWith(source)).toBe(true);
    const db = manager.getDatabase("main.db", 1);
    const oldOutline = manager.getResourceOutlines("main.db", 1, [1]).get(1)?.serialized;
    db.exec(
      "CREATE TRIGGER reject_outline BEFORE INSERT ON vl_resource_outline BEGIN SELECT RAISE(ABORT, 'write failed'); END"
    );
    expect(
      manager.createIndex(
        "main.db",
        1,
        1,
        "新正文",
        [{ text: "新正文", embedding: [1, 0] }],
        0,
        extractMarkdownOutline("新正文")
      )
    ).toBe(false);
    expect(manager.getChunkMetadata("main.db", 1, 1, 0)?.displayContent).toBe(source);
    expect(manager.getResourceOutlines("main.db", 1, [1]).get(1)?.serialized).toBe(oldOutline);
    expect(manager.searchFTS("main.db", 1, "新正文")).toEqual([]);
  });

  it("迟到的大纲回填不能覆盖已提交的新索引，损坏缓存仍可条件替换", () => {
    const old = extractMarkdownOutline("# 旧目录");
    const fresh = extractMarkdownOutline("# 新目录");
    expect(manager.upsertResourceOutline("main.db", 1, 1, old, null)).toBe(true);
    const snapshot = manager.getResourceOutlines("main.db", 1, [1]).get(1);
    expect(manager.createIndex("main.db", 1, 1, "# 新目录", [{ text: "# 新目录" }], 0, fresh)).toBe(
      true
    );
    expect(manager.upsertResourceOutline("main.db", 1, 1, old, snapshot?.serialized ?? null)).toBe(
      false
    );
    expect(manager.getResourceOutlines("main.db", 1, [1]).get(1)?.outline?.sections[0]?.title).toBe(
      "新目录"
    );
    const db = manager.getDatabase("main.db", 1);
    db.prepare("UPDATE vl_resource_outline SET outline_json = ? WHERE resource_id = 1").run(
      "broken"
    );
    const broken = manager.getResourceOutlines("main.db", 1, [1]).get(1);
    expect(broken?.outline).toBeNull();
    expect(manager.upsertResourceOutline("main.db", 1, 1, fresh, broken?.serialized ?? null)).toBe(
      true
    );
    const removed = manager.getResourceOutlines("main.db", 1, [1]).get(1);
    expect(manager.removeIndex("main.db", 1, 1)).toBe(true);
    expect(manager.upsertResourceOutline("main.db", 1, 1, old, removed?.serialized ?? null)).toBe(
      false
    );
    expect(manager.getResourceOutlines("main.db", 1, [1]).size).toBe(0);
  });

  it("资料更新使缓存失效，空范围与子集不会读取或累计未勾选资料", async () => {
    const path = await resource(1, "# 旧目录\n旧正文");
    await resource(2, "B".repeat(30000));
    expect(await getResourceOutlines({ ...params, allowedResourceIds: [] })).toMatchObject({
      resources: [],
      totalChars: 0,
    });
    const first = await getResourceOutlines({ ...params, allowedResourceIds: [1] });
    expect(first.resources.map(item => item.resourceId)).toEqual([1]);
    expect(first.totalChars).toBe((await readFile(path, "utf8")).length);
    expect(manager.getResourceOutlines("main.db", 1, [2]).size).toBe(0);
    await writeFile(path, "# 新目录\n更新后的正文更长");
    const second = await getResourceOutlines({ ...params, allowedResourceIds: [1] });
    expect(second.resources[0]?.sections[0]?.title).toBe("新目录");
    expect(second.totalChars).toBe((await readFile(path, "utf8")).length);
  });

  it("阅读区完整返回请求窗口，工具预算可精确续读，超长全文返回有界目录与预览", async () => {
    const source = "# 课程\n" + "甲".repeat(40000);
    await resource(1, source);
    const reader = await readResourceRange({ ...params, startOffset: 1600, endOffset: 18000 });
    expect(reader.content).toBe(source.slice(1600, 18000));
    const tool = await readResourceLines({ ...params, startLine: 1, endLine: 2, maxChars: 12000 });
    expect(tool).toMatchObject({ truncated: true, partialLine: true, endLine: 2 });
    const remaining = await readResourceRange({
      ...params,
      startOffset: tool.nextOffset ?? 0,
      endOffset: source.length,
    });
    expect((tool.content ?? "") + remaining.content).toBe(source);
    expect(
      (
        await readResourceRange({
          ...params,
          startOffset: 0,
          endOffset: source.length,
          maxChars: 12000,
        })
      ).content?.length
    ).toBeLessThanOrEqual(12000);
    const preview = await readMarkdownContent(params);
    expect(preview.truncated).toBe(true);
    expect((preview.content?.length ?? 0) + JSON.stringify(preview.outline).length).toBeLessThan(
      12000
    );
  });

  // 回归：建索引时按 jieba 分词，查询侧未分词曾导致无空格中文检索返回 0 命中。
  it("中文无空格查询与含 FTS5 关键字的查询应命中已分词索引", async () => {
    manager.reinitVecTable("main.db", 1, 2);
    boundary.embed.mockImplementation(async (_t, texts) => texts.map(() => [1, 0]));
    await resource(1, "# 深度学习\n注意力机制的工作原理与机器学习算法在长文本中非常关键。");
    await createIndex(
      indexingHost,
      "main.db",
      1,
      1,
      "# 深度学习\n注意力机制的工作原理与机器学习算法在长文本中非常关键。"
    );

    const hits = manager.searchFTS("main.db", 1, buildFTSQuery("机器学习算法"), 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.resourceId).toBe(1);

    const operatorQuery = buildFTSQuery('NOT OR "NEAR" 注意力机制');
    const operatorHits = manager.searchFTS("main.db", 1, operatorQuery, 5);
    expect(operatorHits.length).toBeGreaterThan(0);
  });

  // 回归：scoped 向量检索原固定 k=400，目标资料排在全局 400 块之后会漏召回至 0。
  it("大 Notebook 缩小资料范围时向量检索应逐级扩窗召回目标资料", () => {
    const prevDim = manager.getVecDimensions();
    try {
      manager.setVecDimensions(2);
      const bulkChunks = Array.from({ length: 420 }, (_, idx) => ({
        text: `bulk ${idx}`,
        embedding: [1, 0],
      }));
      expect(manager.createIndex("main.db", 1, 1, "bulk", bulkChunks)).toBe(true);
      expect(
        manager.createIndex("main.db", 1, 2, "target", [
          { text: "target a", embedding: [0.8, 0.6] },
          { text: "target b", embedding: [0.85, 0.52] },
        ])
      ).toBe(true);

      const hits = manager.searchVec("main.db", 1, [1, 0], 2, 0.9, [2]);
      expect(hits.map(hit => hit.resourceId)).toEqual([2, 2]);
    } finally {
      manager.setVecDimensions(prevDim);
    }
  });

  // 回归：配置指纹已记录新维度，但旧向量表未重建，启动后补向量会持续失败。
  it.each([false, true])(
    "维度冲突自动重建向量并保留原资料、全文索引与阅读数据（重开连接：%s）",
    async reopen => {
      const prevDim = manager.getVecDimensions();
      const source = "# Topic\nhello original";
      const path = await resource(1, source);
      try {
        manager.setVecDimensions(4);
        expect(
          manager.createIndex(
            "main.db",
            1,
            1,
            source,
            [{ text: "hello original", displayText: source, embedding: [1, 0, 0, 0] }],
            0,
            extractMarkdownOutline(source)
          )
        ).toBe(true);
        expect(
          manager.upsertResourceCard("main.db", 1, 1, {
            summary: "资料摘要",
            keywords: ["Topic"],
            model: "test",
            contentHash: computeResourceContentHash(source),
          })
        ).toBe(true);
        expect(
          manager.addEmbeddingsOnly("other.db", 1, 2, [
            { chunkIndex: 0, text: "另一资料库", embedding: [1, 0, 0, 0] },
          ])
        ).toBe(true);
        const readPreserved = () => ({
          hits: manager.searchFTS("main.db", 1, "hello"),
          chunks: manager.getIndexedChunks("main.db", 1, 1),
          outlines: manager.getResourceOutlines("main.db", 1, [1]),
          cards: manager.getResourceCards("main.db", 1, [1]),
          versions: manager.getResourceIndexVersions("main.db", 1, [1]),
        });
        const preserved = readPreserved();
        expect(preserved.hits).toMatchObject([{ resourceId: 1 }]);
        expect(manager.checkVecIndexExists("main.db", 1, 1)).toBe(true);
        if (reopen) manager.closeDatabase("main.db", 1);

        manager.setVecDimensions(2);

        const recoveryHost = {
          getResourceStatus: () => null,
          getEmbeddingConfig: indexingHost.getEmbeddingConfig,
        };
        expect(await computeResourceStatus(recoveryHost, boundary.resources[0], "main.db")).toBe(
          "need_embedding"
        );
        expect(manager.checkVecIndexExists("main.db", 1, 1)).toBe(false);
        expect(readPreserved()).toEqual(preserved);
        expect(await readFile(path, "utf8")).toBe(source);
        await createEmbeddingOnly(indexingHost, "main.db", 1, 1);
        expect(manager.searchVec("main.db", 1, [1, 0], 5, 0.9)).toMatchObject([{ resourceId: 1 }]);
        expect(readPreserved()).toEqual(preserved);
        expect(await computeResourceStatus(recoveryHost, boundary.resources[0], "main.db")).toBe(
          "completed"
        );
        expect(manager.searchVec("other.db", 1, [1, 0, 0, 0], 5, 0.9)).toMatchObject([
          { resourceId: 2 },
        ]);
        manager.closeDatabase("main.db", 1);
        expect(manager.checkVecIndexExists("main.db", 1, 1)).toBe(true);
      } finally {
        manager.closeDatabase("main.db", 1);
        manager.closeDatabase("other.db", 1);
        manager.setVecDimensions(prevDim);
      }
    }
  );

  it("未启用向量模型时打开旧库保留原向量维度与检索数据", async () => {
    const prevDim = manager.getVecDimensions();
    try {
      manager.reinitVecTable("main.db", 1, 2);
      expect(
        manager.addEmbeddingsOnly("main.db", 1, 1, [
          { chunkIndex: 7, text: "原向量正文", embedding: [1, 0] },
        ])
      ).toBe(true);
      manager.closeDatabase("main.db", 1);
      await writeFile(
        join(boundary.dir, "setting.json"),
        JSON.stringify({ embedding: { active: null } })
      );
      await manager.init();

      expect(manager.searchVec("main.db", 1, [1, 0], 5, 0.9)).toMatchObject([
        { resourceId: 1, chunkIndex: 7 },
      ]);
    } finally {
      manager.closeDatabase("main.db", 1);
      manager.setVecDimensions(prevDim);
    }
  });

  it("向量表重建失败时回滚旧向量，保留已有检索能力", () => {
    manager.reinitVecTable("main.db", 1, 2);
    expect(
      manager.addEmbeddingsOnly("main.db", 1, 1, [
        { chunkIndex: 7, text: "原向量正文", embedding: [1, 0] },
      ])
    ).toBe(true);

    expect(manager.reinitVecTable("main.db", 1, 0)).toBe(false);
    expect(manager.searchVec("main.db", 1, [1, 0], 5, 0.9)).toMatchObject([
      { resourceId: 1, chunkIndex: 7 },
    ]);
  });

  it("项目向量表重建失败时返回失败，不把跳过写入当作重建成功", async () => {
    const prevDim = manager.getVecDimensions();
    const mainDb = new Database(":memory:");
    const db = manager.getDatabase("main.db", 1);
    try {
      mainDb.exec("CREATE TABLE vibe_learning_project (id INTEGER PRIMARY KEY)");
      mainDb.prepare("INSERT INTO vibe_learning_project (id) VALUES (1)").run();
      boundary.mainDb = mainDb;
      db.pragma("query_only = ON");

      const ok = await reinitAllVecTables(
        { clearEmbeddingConfigCache: vi.fn() },
        prevDim,
        "main.db"
      );
      expect(ok).toBe(false);
    } finally {
      db.pragma("query_only = OFF");
      boundary.mainDb = null;
      mainDb.close();
      manager.setVecDimensions(prevDim);
    }
  });

  // 回归：reinitAllVecTables 曾误查复数表 vibe_learning_projects，导致切换维度永远跳过重建。
  it("切换 Embedding 维度时应识别单数表 vibe_learning_project 并重建向量表", async () => {
    const prevDim = manager.getVecDimensions();
    const mainDb = new Database(":memory:");
    try {
      manager.setVecDimensions(2);
      expect(
        manager.createIndex("main.db", 1, 1, "hello", [{ text: "hello", embedding: [1, 0] }])
      ).toBe(true);

      mainDb.exec("CREATE TABLE vibe_learning_project (id INTEGER PRIMARY KEY)");
      mainDb.prepare("INSERT INTO vibe_learning_project (id) VALUES (1)").run();
      boundary.mainDb = mainDb;

      const ok = await reinitAllVecTables({ clearEmbeddingConfigCache: vi.fn() }, 4, "main.db");
      expect(ok).toBe(true);
      expect(manager.getVecDimensions()).toBe(4);
      expect(
        manager.createIndex("main.db", 1, 1, "hello", [{ text: "hello", embedding: [1, 0, 0, 0] }])
      ).toBe(true);
      expect(manager.searchVec("main.db", 1, [1, 0, 0, 0], 5, 0.9)).toHaveLength(1);
    } finally {
      boundary.mainDb = null;
      mainDb.close();
      manager.setVecDimensions(prevDim);
    }
  });
});
