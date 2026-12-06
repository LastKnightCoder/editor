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

import { pdfToolsProvider } from "../pdf-tools";
import { mediaNoteToolsProvider } from "../media-note-tools";
import { whiteboardToolsProvider } from "../whiteboard-tools";
import { registerActiveWhiteboardHost } from "@/services/whiteboard-documents/agent-scope";
import { rememberDatabaseConnection, updateDatabaseConnection } from "@/services/command-context";
import type { ToolExecutionContext, ToolExecutionResult } from "@/types/tool";
import type { MCPProviderDefinition } from "../types";

const toolByName = (provider: MCPProviderDefinition, name: string) => {
  const tool = provider.tools().find(item => item.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return tool;
};

const executeTool = async (
  provider: MCPProviderDefinition,
  name: string,
  args: Record<string, unknown>,
  context: Partial<ToolExecutionContext> = {}
): Promise<ToolExecutionResult> => {
  const result = await toolByName(provider, name).executor(args, {
    toolCallId: "call",
    toolName: name,
    source: provider.id,
    databaseName: "library-a.db",
    conversationKey: "main-chat:test",
    ...context,
  });
  if (!result || typeof result === "string") throw new Error("工具没有返回结构化结果");
  return result;
};

const responses = new Map<string, unknown>();

describe("static domain MCP providers (pdf / media-note / whiteboard)", () => {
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

  it("search_pdf 按 context.databaseName 隔离并输出带 pdfId 的 :pdfref 引用", async () => {
    responses.set("pdf-index:document-info", {
      pdfId: 12,
      fileName: "attention.pdf",
      pageCount: 15,
      indexStatus: { state: "ready", pdfId: 12, pageCount: 15, updatedAt: 1 },
    });
    responses.set("pdf-index:search", [
      {
        pageNumber: 4,
        chunkIndex: 1,
        snippet: "scale by 1/sqrt(d_k)",
        score: 0.9,
        source: "fts",
        charStart: 10,
        charEnd: 30,
      },
    ]);

    const res = await executeTool(
      pdfToolsProvider,
      "search_pdf",
      { pdfId: 12, query: "sqrt" },
      { databaseName: "library-b.db" }
    );
    const body = JSON.parse(res.content);
    expect(transport.invoke).toHaveBeenCalledWith("pdf-index:search", {
      pdfId: 12,
      mainDbName: "library-b.db",
      query: "sqrt",
      limit: 5,
    });
    expect(body.results[0].citation).toContain("pdfId=12");
    expect(body.results[0].citation).toContain("page=4");
  });

  it("get_pdf_annotations 支持颜色与含笔记筛选", async () => {
    responses.set("get-pdf-annotations", [
      {
        id: 1,
        pdfId: 12,
        color: "yellow",
        annotation: { pageIndex: 1, contents: "first" },
        notes: [{ id: "n1", note: [] }],
      },
      {
        id: 2,
        pdfId: 12,
        color: "blue",
        annotation: { pageIndex: 2, contents: "second" },
        notes: [],
      },
    ]);

    const res = await executeTool(
      pdfToolsProvider,
      "get_pdf_annotations",
      { pdfId: 12, color: "yellow", hasNote: true },
      { databaseName: "library-a.db" }
    );
    const body = JSON.parse(res.content);
    expect(body.total).toBe(1);
    expect(body.annotations[0].id).toBe(1);
    expect(body.annotations[0].pageNumber).toBe(2);
  });

  it("media-note-tools 统一路由 video 与 audio，并支持 paddingSeconds 扩展上下文", async () => {
    responses.set("get-audio-note-by-id", {
      speakers: { spk1: "主讲人" },
      transcriptSegments: [
        { start: 0, end: 5000, text: "开场", speakerId: "spk1" },
        { start: 5000, end: 12000, text: "核心结论", speakerId: "spk1" },
        { start: 12000, end: 20000, text: "收尾" },
      ],
    });

    const res = await executeTool(
      mediaNoteToolsProvider,
      "read_media_transcript_range",
      { media: "audio", noteId: 9, startTime: 6000, endTime: 10000, paddingSeconds: 3 },
      { databaseName: "library-a.db" }
    );
    const body = JSON.parse(res.content);
    expect(body.success).toBe(true);
    expect(body.range).toMatchObject({ start: 3000, end: 13000 });
    expect(body.returnedSegments).toBe(3);
    expect(body.transcript).toContain("主讲人: 核心结论");
  });

  it.each(["audio", "video"] as const)(
    "%s 转录扩读后无交集时拒绝请求，有交集时返回有效范围",
    async media => {
      responses.set(`get-${media}-note-by-id`, {
        transcriptSegments: [{ start: 0, end: 1000, text: "结尾" }],
      });
      const args = { media, noteId: 9, startTime: 2000, endTime: 3000 };
      const outside = await executeTool(
        mediaNoteToolsProvider,
        "read_media_transcript_range",
        args
      );
      expect(JSON.parse(outside.content)).toMatchObject({ success: false });

      const expanded = await executeTool(mediaNoteToolsProvider, "read_media_transcript_range", {
        ...args,
        paddingSeconds: 1.5,
      });
      expect(JSON.parse(expanded.content)).toMatchObject({
        success: true,
        range: { start: 500, end: 1000 },
        transcript: "结尾",
      });
    }
  );

  it("活动库改变后 PDF 与音视频读取仍使用原库内容和连接", async () => {
    mocks.activeDb = "library-b.db";
    rememberDatabaseConnection({ databaseName: mocks.activeDb, connectionId: "connection-b" });
    transport.invoke.mockImplementation(async (channel, ...args) => {
      const metadata = args.at(-1) as { toolDatabaseName?: string } | undefined;
      const params = args[0] as { mainDbName?: string } | undefined;
      const databaseName = metadata?.toolDatabaseName ?? params?.mainDbName ?? mocks.activeDb;
      const text = databaseName === "library-a.db" ? "原库内容" : "当前库内容";
      switch (channel) {
        case "pdf-index:document-info":
          return { fileName: text, pageCount: 1, indexStatus: { state: "ready" } };
        case "pdf-index:search":
          return [{ pageNumber: 1, snippet: text }];
        case "pdf-index:page-range-content":
          return [{ pageNumber: 1, content: text }];
        case "pdf-index:outline":
          return [{ title: text }];
        case "get-pdf-bookmarks":
          return [{ bookmark: { title: text } }];
        case "get-pdf-annotations":
          return [{ annotation: { pageIndex: 0, contents: text }, notes: [] }];
        case "audio-note-search-content":
        case "video-note-search-content":
          return [{ start: 0, end: 1000, text }];
        case "get-audio-note-by-id":
        case "get-video-note-by-id":
          return {
            transcriptSegments: [{ start: 0, end: 1000, text, speakerId: "s1" }],
            speakers: { s1: text },
          };
        default:
          throw new Error(`未准备 IPC 返回值：${channel}`);
      }
    });
    const cases: Array<[MCPProviderDefinition, string, Record<string, unknown>]> = [
      [pdfToolsProvider, "search_pdf", { pdfId: 12, query: "检索" }],
      [pdfToolsProvider, "read_pdf_pages", { pdfId: 12, startPage: 1, endPage: 1 }],
      [
        pdfToolsProvider,
        "get_pdf_structure",
        { pdfId: 12, include: ["info", "outline", "bookmarks"] },
      ],
      [pdfToolsProvider, "get_pdf_annotations", { pdfId: 12 }],
    ];
    for (const media of ["audio", "video"]) {
      cases.push(
        [mediaNoteToolsProvider, "search_media_transcript", { media, noteId: 9, query: "检索" }],
        [
          mediaNoteToolsProvider,
          "read_media_transcript_range",
          { media, noteId: 9, startTime: 0, endTime: 1000 },
        ]
      );
    }
    for (const [provider, name, args] of cases) {
      const result = await executeTool(provider, name, args);
      expect(JSON.parse(result.content).success, name).toBe(true);
      expect(result.content, name).toContain("原库内容");
      expect(result.content, name).not.toContain("当前库内容");
    }
    const boundChannels = new Set([
      "get-pdf-bookmarks",
      "get-pdf-annotations",
      "get-audio-note-by-id",
      "get-video-note-by-id",
    ]);
    for (const [channel, ...args] of transport.invoke.mock.calls) {
      if (!boundChannels.has(channel)) continue;
      expect(args.at(-1), channel).toMatchObject({
        toolDatabaseName: "library-a.db",
        toolDatabaseConnection: "connection-a",
      });
    }
  });

  it.each([
    [
      "video",
      "video-note-item:update",
      { id: 15, videoNoteId: 7, contentId: 42, title: "第一章总结" },
    ],
    [
      "audio",
      "audio-note-item:update",
      { id: 18, audioNoteId: 9, contentId: 51, title: "访谈纪要" },
    ],
  ] as const)(
    "update_media_note_item_title 按 %s 路由写入对应笔记项标题并保持数据库隔离",
    async (media, channel, updatedRow) => {
      mocks.activeDb = "library-b.db";
      rememberDatabaseConnection({ databaseName: mocks.activeDb, connectionId: "connection-b" });
      responses.set(channel, updatedRow);

      const res = await executeTool(
        mediaNoteToolsProvider,
        "update_media_note_item_title",
        { media, noteItemId: updatedRow.id, title: `  ${updatedRow.title}  ` },
        { databaseName: "library-a.db" }
      );
      expect(transport.invoke).toHaveBeenCalledWith(
        channel,
        { id: updatedRow.id, title: updatedRow.title },
        expect.objectContaining({
          toolDatabaseName: "library-a.db",
          toolDatabaseConnection: "connection-a",
        })
      );
      expect(JSON.parse(res.content)).toEqual({
        success: true,
        media,
        noteItemId: updatedRow.id,
        noteId: "videoNoteId" in updatedRow ? updatedRow.videoNoteId : updatedRow.audioNoteId,
        contentId: updatedRow.contentId,
        title: updatedRow.title,
      });
    }
  );

  it("update_media_note_item_title 拒绝空白标题、非法 ID 与缺少数据库上下文", async () => {
    await expect(
      executeTool(mediaNoteToolsProvider, "update_media_note_item_title", {
        media: "video",
        noteItemId: 1,
        title: "   ",
      })
    ).rejects.toThrow("title");
    await expect(
      executeTool(mediaNoteToolsProvider, "update_media_note_item_title", {
        media: "video",
        noteItemId: 0,
        title: "有效标题",
      })
    ).rejects.toThrow("noteItemId");
    await expect(
      executeTool(
        mediaNoteToolsProvider,
        "update_media_note_item_title",
        { media: "video", noteItemId: 1, title: "有效标题" },
        { databaseName: undefined }
      )
    ).rejects.toThrow("数据库身份");
  });

  it("whiteboard-tools 无活跃白板时返回结构化 NO_ACTIVE_WHITEBOARD，切页释放后旧句柄立即失效", async () => {
    const context = { databaseName: "libA" };
    const getCtx = (databaseName = "libA") =>
      executeTool(whiteboardToolsProvider, "get_whiteboard_context", {}, { databaseName });
    const readEls = () =>
      executeTool(
        whiteboardToolsProvider,
        "read_whiteboard_elements",
        { target: "handle-page-1" },
        context
      );

    const emptyRes = await getCtx();
    expect(JSON.parse(emptyRes.content)).toMatchObject({
      ok: false,
      code: "NO_ACTIVE_WHITEBOARD",
    });

    const controller = new AbortController();
    const readElsSpy = vi.fn(async () => ({ content: JSON.stringify({ elements: [] }) }));
    const release = registerActiveWhiteboardHost({
      hostId: "wb-host-1",
      documentId: "doc-1",
      pageId: "page-1",
      databaseName: "libA.db",
      lifetime: controller.signal,
      executors: {
        get_whiteboard_context: async () => ({
          content: JSON.stringify({ target: "handle-page-1", pageId: "page-1" }),
        }),
        read_whiteboard_elements: readElsSpy,
      },
    });

    // 跨库不串路由
    const otherDbRes = await getCtx("libB");
    expect(JSON.parse(otherDbRes.content)).toMatchObject({ code: "NO_ACTIVE_WHITEBOARD" });

    // 同库命中并签发 target
    const okRes = await getCtx();
    expect(JSON.parse(okRes.content)).toMatchObject({ target: "handle-page-1", pageId: "page-1" });

    await readEls();
    expect(readElsSpy).toHaveBeenCalledTimes(1);

    // 释放宿主后，普通白板工具抛错、思维导图工具返回结构化 TARGET_EXPIRED
    controller.abort();
    release();
    await expect(readEls()).rejects.toThrow("目标句柄已失效");
    const mindExpired = await executeTool(
      whiteboardToolsProvider,
      "read_whiteboard_mindmap",
      { target: "handle-page-1" },
      context
    );
    expect(mindExpired.isParameterError).toBe(true);
    expect(JSON.parse(mindExpired.content)).toMatchObject({
      ok: false,
      error: { code: "TARGET_EXPIRED" },
    });
  });

  it.each(["read_whiteboard_mindmap", "apply_whiteboard_mindmap_operations"])(
    "%s 在目标失效后保留取消标记",
    async name => {
      const controller = new AbortController();
      controller.abort();
      const result = await executeTool(
        whiteboardToolsProvider,
        name,
        { target: "expired" },
        { signal: controller.signal }
      );
      expect(result).toMatchObject({ isParameterError: true, isCancelled: true });
      expect(JSON.parse(result.content)).toMatchObject({
        ok: false,
        error: { code: "TARGET_EXPIRED", commitStatus: "not_applied" },
      });
    }
  );

  it.each(["abort", "release"])(
    "宿主 %s 后迟到的上下文不会把旧句柄登记到后续宿主",
    async action => {
      const pending = Promise.withResolvers<ToolExecutionResult>();
      const controller = new AbortController();
      const host = {
        hostId: "pending-host",
        documentId: "doc",
        pageId: "page",
        databaseName: "library-a.db",
        lifetime: controller.signal,
        executors: { get_whiteboard_context: () => pending.promise },
      };
      const release = registerActiveWhiteboardHost(host);
      const running = executeTool(whiteboardToolsProvider, "get_whiteboard_context", {});
      const replacement = new AbortController();
      let releaseReplacement: (() => void) | undefined;
      try {
        if (action === "abort") controller.abort();
        else release();
        pending.resolve({ content: JSON.stringify({ target: "late-target" }) });
        await running;
        releaseReplacement = registerActiveWhiteboardHost({
          ...host,
          lifetime: replacement.signal,
          executors: {
            read_whiteboard_elements: async () => ({ content: JSON.stringify({ elements: [] }) }),
          },
        });
        await expect(
          executeTool(whiteboardToolsProvider, "read_whiteboard_elements", {
            target: "late-target",
          })
        ).rejects.toThrow("目标句柄已失效");
      } finally {
        controller.abort();
        release();
        replacement.abort();
        releaseReplacement?.();
      }
    }
  );
});
