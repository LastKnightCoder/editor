import { beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => {
  const invoke = vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>();
  window.electron = {
    platform: "darwin",
    invoke: <T>(channel: string, ...args: unknown[]) => invoke(channel, ...args) as Promise<T>,
    on: vi.fn(),
    off: vi.fn(),
    send: vi.fn(),
    sendLog: vi.fn(),
    getZoomFactor: () => 1,
  };
  return { invoke };
});

const mocks = vi.hoisted(() => ({ activeDb: "library-a.db" }));

vi.mock("@/stores/useSettingStore", () => ({
  default: {
    getState: () => ({ setting: { database: { active: mocks.activeDb } } }),
  },
}));

import { ebookToolsProvider } from "../ebook-tools";
import {
  bindDatabaseCommands,
  rememberDatabaseConnection,
  updateDatabaseConnection,
} from "@/services/command-context";
import { getEbookDocumentInfo } from "@/commands/ebook";
import type { ToolExecutionContext, ToolExecutionResult } from "@/types/tool";

const toolByName = (name: string) => {
  const tool = ebookToolsProvider.tools().find(item => item.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return tool;
};

const executeTool = async (
  name: string,
  args: Record<string, unknown>,
  context: Partial<ToolExecutionContext> = {}
): Promise<ToolExecutionResult> => {
  const result = await toolByName(name).executor(args, {
    toolCallId: "call",
    toolName: name,
    source: ebookToolsProvider.id,
    databaseName: "library-a.db",
    conversationKey: "main-chat:test",
    ...context,
  });
  if (!result || typeof result === "string") throw new Error("工具没有返回结构化结果");
  return result;
};

const responses = new Map<string, unknown>();

describe("ebook MCP tools provider", () => {
  beforeEach(() => {
    transport.invoke.mockReset();
    mocks.activeDb = "library-a.db";
    rememberDatabaseConnection({ databaseName: "library-a.db", connectionId: "connection-a" });
    updateDatabaseConnection({ databaseName: "library-b.db", connectionId: "connection-b" });
    responses.clear();
    transport.invoke.mockImplementation(async channel => {
      if (!responses.has(channel)) throw new Error(`未准备 IPC 返回值：${channel}`);
      return responses.get(channel);
    });
  });

  it("索引参数不得越过已绑定的资料库，调用前即拒绝错库请求", async () => {
    const bound = bindDatabaseCommands(
      { getEbookDocumentInfo },
      { databaseName: "library-a.db", connectionId: "connection-a" }
    );
    await expect(
      bound.getEbookDocumentInfo({ mainDbName: "library-b.db", bookId: 9 })
    ).rejects.toThrow("所属资料库不一致");
    expect(transport.invoke).not.toHaveBeenCalled();
  });

  it("search_ebook 按 context.databaseName 隔离并输出带 bookId 与 chapterIndex 的 :ebookref 引用", async () => {
    responses.set("ebook-index:document-info", {
      bookId: 9,
      format: "epub",
      fileName: "ddia.epub",
      title: "数据密集型应用系统设计",
      chapterCount: 12,
      readingStatus: "reading",
      progress: 0.4,
      indexStatus: { bookId: 9, state: "ready", chapterCount: 12, updatedAt: 1 },
    });
    responses.set("ebook-index:search", [
      {
        bookId: 9,
        chapterIndex: 4,
        chapterTitle: "第5章 复制",
        href: "ch05.xhtml",
        progress: 0.41,
        snippet: "主从复制与写前日志",
        score: 0.92,
      },
    ]);

    const res = await executeTool(
      "search_ebook",
      { bookId: 9, query: "复制" },
      { databaseName: "library-b.db" }
    );
    const body = JSON.parse(res.content);
    expect(transport.invoke).toHaveBeenCalledWith(
      "ebook-index:search",
      {
        bookId: 9,
        mainDbName: "library-b.db",
        connectionId: "connection-b",
        query: "复制",
        limit: 5,
      },
      { toolDatabaseName: "library-b.db", toolDatabaseConnection: "connection-b" }
    );
    expect(body.results[0].citation).toContain(":ebookref[第5章 复制｜主从复制与写前日志]");
    expect(body.results[0].citation).toContain("bookId=9");
    expect(body.results[0].citation).toContain("chapterIndex=4");
  });

  it("read_ebook_chapters 透传 charOffset 与 maxChars 并返回 :ebookref 引用", async () => {
    responses.set("ebook-index:document-info", {
      bookId: 9,
      indexStatus: { bookId: 9, state: "ready", chapterCount: 12, updatedAt: 1 },
    });
    responses.set("ebook-index:read-chapters", [
      {
        chapterIndex: 2,
        chapterTitle: "第3章 存储与检索",
        href: "ch03.xhtml",
        content: "LSM 树与 B 树的权衡",
        totalChars: 24000,
        charOffset: 1000,
        truncated: true,
      },
    ]);

    const res = await executeTool("read_ebook_chapters", {
      bookId: 9,
      startChapter: 2,
      endChapter: 2,
      charOffset: 1000,
      maxChars: 5000,
    });
    const body = JSON.parse(res.content);
    expect(transport.invoke).toHaveBeenCalledWith(
      "ebook-index:read-chapters",
      {
        bookId: 9,
        mainDbName: "library-a.db",
        connectionId: "connection-a",
        startChapter: 2,
        endChapter: 2,
        charOffset: 1000,
        maxChars: 5000,
      },
      { toolDatabaseName: "library-a.db", toolDatabaseConnection: "connection-a" }
    );
    expect(body.success).toBe(true);
    expect(body.chapters[0].truncated).toBe(true);
    expect(body.citations[0]).toContain("chapterIndex=2");
  });

  it("get_ebook_annotations 支持按颜色和是否含批注筛选并展开纯文本笔记", async () => {
    responses.set("ebook:get-annotations", [
      {
        id: 1,
        bookId: 9,
        cfi: "epubcfi(/6/4!/4/2)",
        spineIndex: 1,
        chapterTitle: "第一章",
        progress: 0.1,
        quoteText: "高亮一",
        quoteContext: {},
        color: "yellow",
        style: "highlight",
        notes: [{ id: "n1", note: [{ type: "paragraph", children: [{ text: "我的思考" }] }] }],
      },
      {
        id: 2,
        bookId: 9,
        cfi: "epubcfi(/6/6!/4/2)",
        spineIndex: 2,
        chapterTitle: "第二章",
        progress: 0.2,
        quoteText: "高亮二",
        quoteContext: {},
        color: "blue",
        style: "underline",
        notes: [],
      },
    ]);

    const res = await executeTool("get_ebook_annotations", {
      bookId: 9,
      color: "yellow",
      hasNote: true,
    });
    const body = JSON.parse(res.content);
    expect(body.total).toBe(1);
    expect(body.annotations[0].noteText).toBe("我的思考");
    expect(body.annotations[0].citation).toContain("bookId=9");
  });
});
