import {
  getPdfAnnotations,
  getPdfBookmarks,
  getPdfDocumentInfo,
  getPdfOutline,
  getPdfPageRangeContent,
  searchPdfContent,
} from "@/commands";
import { bindDatabaseCommands } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import {
  PDF_ACTION_TYPE,
  type PdfAnnotation,
  type PdfAnnotationContext,
  type PdfBookmark,
  type ToolDefinition,
  type ToolExecutionContext,
} from "@/types";
import { buildPdfCitationMarkdown } from "@/utils/pdfCitation";
import type { MCPProviderDefinition } from "./types";

const resolveDatabaseName = (context?: ToolExecutionContext): string =>
  context?.databaseName || useSettingStore.getState().setting.database.active;

const parsePositiveInt = (value: unknown): number | null => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const parseLimit = (value: unknown, fallback: number, max: number): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.floor(parsed), max);
};

const annotationToContext = (annotation: PdfAnnotation): PdfAnnotationContext => ({
  id: annotation.id,
  pdfId: annotation.pdfId,
  pageNumber: (annotation.annotation.pageIndex ?? annotation.areaData?.pageIndex ?? 0) + 1,
  type: annotation.type || "text-markup",
  color: annotation.color,
  snippet: annotation.annotation.contents || "",
  notes: annotation.notes || [],
  areaData: annotation.areaData,
});

const bookmarkPageNumber = (bookmark: PdfBookmark): number | null => {
  const target = bookmark.bookmark.target;
  if (!target) return null;
  if (target.type === "destination") return (target.destination?.pageIndex ?? 0) + 1;
  if (target.type === "action") {
    const action = target.action;
    if (
      (action.type === PDF_ACTION_TYPE.Goto || action.type === PDF_ACTION_TYPE.RemoteGoto) &&
      "destination" in action &&
      action.destination
    ) {
      return (action.destination.pageIndex ?? 0) + 1;
    }
  }
  return null;
};

type StructureSection = "info" | "outline" | "bookmarks";
const STRUCTURE_SECTIONS = new Set<StructureSection>(["info", "outline", "bookmarks"]);

const createTools = (): ToolDefinition[] => [
  {
    name: "search_pdf",
    risk: "read",
    description:
      "检索指定 PDF 的全文与向量索引，返回最相关片段、页码、字符范围和可直接复用的 :pdfref 引用。回答涉及具体 PDF 内容的问题时优先调用。",
    parameters: {
      type: "object",
      properties: {
        pdfId: {
          type: "integer",
          description: "目标 PDF 的数字 ID（来自当前页上下文或知识库查询）。",
        },
        query: {
          type: "string",
          description: "检索问题或关键词。",
        },
        limit: {
          type: "integer",
          description: "返回条数，默认 5，最大 10。",
        },
      },
      required: ["pdfId", "query"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const pdfId = parsePositiveInt(args.pdfId);
      const query = String(args.query ?? "").trim();
      const limit = parseLimit(args.limit, 5, 10);
      if (!query) {
        return {
          content: JSON.stringify({ success: false, error: "query 不能为空", results: [] }),
        };
      }
      if (!pdfId) {
        return {
          content: JSON.stringify({
            success: false,
            error: "请提供有效的 pdfId（可先查看当前页上下文或用 sql_query 查 pdfs 表获取 id）",
            results: [],
          }),
        };
      }
      const mainDbName = resolveDatabaseName(context);
      const info = await getPdfDocumentInfo({ pdfId, mainDbName });
      if (info.indexStatus.state === "failed") {
        return {
          content: JSON.stringify({
            success: false,
            error: info.indexStatus.error || "PDF 索引构建失败",
            indexStatus: info.indexStatus,
            results: [],
          }),
        };
      }
      const results = await searchPdfContent({ pdfId, mainDbName, query, limit });
      return {
        content: JSON.stringify({
          success: results.length > 0 || info.indexStatus.state === "ready",
          pdfId,
          message: `找到 ${results.length} 条相关片段`,
          indexStatus: info.indexStatus,
          results: results.map(item => ({
            pageNumber: item.pageNumber,
            chunkIndex: item.chunkIndex,
            snippet: item.snippet,
            citation: buildPdfCitationMarkdown({
              pdfId,
              pageNumber: item.pageNumber,
              charStart: item.charStart,
              charEnd: item.charEnd,
              previewText: item.snippet,
            }),
            score: item.score,
            source: item.source,
            charStart: item.charStart,
            charEnd: item.charEnd,
            rrfScore: item.rrfScore,
          })),
        }),
      };
    },
  },
  {
    name: "read_pdf_pages",
    risk: "read",
    description: "按页码范围读取指定 PDF 的正文内容，用于查看搜索命中或目录定位后的完整上下文。",
    parameters: {
      type: "object",
      properties: {
        pdfId: {
          type: "integer",
          description: "目标 PDF 的数字 ID。",
        },
        startPage: {
          type: "integer",
          description: "起始页码（从 1 开始）。",
        },
        endPage: {
          type: "integer",
          description: "结束页码（从 1 开始，且不小于起始页）。",
        },
      },
      required: ["pdfId", "startPage", "endPage"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const pdfId = parsePositiveInt(args.pdfId);
      const startPage = parsePositiveInt(args.startPage);
      const endPage = parsePositiveInt(args.endPage);
      if (!pdfId) {
        return {
          content: JSON.stringify({ success: false, error: "pdfId 参数不合法", pages: [] }),
        };
      }
      if (!startPage || !endPage || endPage < startPage) {
        return {
          content: JSON.stringify({
            success: false,
            error: "startPage/endPage 参数不合法",
            pages: [],
          }),
        };
      }
      const mainDbName = resolveDatabaseName(context);
      const info = await getPdfDocumentInfo({ pdfId, mainDbName });
      if (info.indexStatus.state === "failed") {
        return {
          content: JSON.stringify({
            success: false,
            pdfId,
            startPage,
            endPage,
            count: 0,
            pages: [],
            citations: [],
            error: info.indexStatus.error || "PDF 索引构建失败，无法读取页范围内容",
            indexStatus: info.indexStatus,
          }),
        };
      }
      const pages = await getPdfPageRangeContent({ pdfId, mainDbName, startPage, endPage });
      return {
        content: JSON.stringify({
          success: pages.length > 0,
          pdfId,
          startPage,
          endPage,
          count: pages.length,
          pages,
          citations: pages.map(page =>
            buildPdfCitationMarkdown({
              pdfId,
              pageNumber: page.pageNumber,
              previewText: page.content,
            })
          ),
          indexStatus: info.indexStatus,
          error: pages.length > 0 ? undefined : `未找到第 ${startPage} 到 ${endPage} 页的索引内容`,
        }),
      };
    },
  },
  {
    name: "get_pdf_structure",
    risk: "read",
    description:
      "一次性读取指定 PDF 的文档元信息（文件名、总页数、索引状态）、目录树和用户书签。按 include 按需返回，缺省返回 info 与 outline。",
    parameters: {
      type: "object",
      properties: {
        pdfId: {
          type: "integer",
          description: "目标 PDF 的数字 ID。",
        },
        include: {
          type: "array",
          items: {
            type: "string",
            enum: ["info", "outline", "bookmarks"],
          },
          description: "需要返回的部分，默认 ['info', 'outline']。",
        },
      },
      required: ["pdfId"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const pdfId = parsePositiveInt(args.pdfId);
      if (!pdfId) {
        return {
          content: JSON.stringify({ success: false, error: "pdfId 参数不合法" }),
        };
      }
      const requested = Array.isArray(args.include)
        ? args.include.filter((item): item is StructureSection =>
            STRUCTURE_SECTIONS.has(item as StructureSection)
          )
        : [];
      const sections: StructureSection[] = requested.length > 0 ? requested : ["info", "outline"];
      const mainDbName = resolveDatabaseName(context);

      const payload: Record<string, unknown> = { success: true, pdfId };

      if (sections.includes("info")) {
        const info = await getPdfDocumentInfo({ pdfId, mainDbName });
        payload.info = {
          fileName: info.fileName,
          pageCount: info.pageCount,
          indexStatus: info.indexStatus,
        };
        if (info.indexStatus.state === "failed") {
          payload.success = false;
          payload.error = info.indexStatus.error || "PDF 索引构建失败";
        }
      }
      if (sections.includes("outline")) {
        payload.outline = await getPdfOutline({ pdfId, mainDbName });
      }
      if (sections.includes("bookmarks")) {
        const bookmarks = await bindDatabaseCommands({ getPdfBookmarks }, context).getPdfBookmarks(
          pdfId
        );
        payload.bookmarks = bookmarks.map(bookmark => ({
          id: bookmark.id,
          pdfId: bookmark.pdfId,
          title: bookmark.bookmark.title || "未命名书签",
          pageNumber: bookmarkPageNumber(bookmark),
        }));
      }

      return { content: JSON.stringify(payload) };
    },
  },
  {
    name: "get_pdf_annotations",
    risk: "read",
    description:
      "获取指定 PDF 的用户标注（高亮、下划线、区域截图与页边批注），支持按颜色和是否含批注筛选。",
    parameters: {
      type: "object",
      properties: {
        pdfId: {
          type: "integer",
          description: "目标 PDF 的数字 ID。",
        },
        color: {
          type: "string",
          description: "可选，按颜色筛选（如 yellow、blue、green、red、purple）。",
        },
        hasNote: {
          type: "boolean",
          description: "可选，true 仅返回含批注的条目，false 仅返回无批注条目。",
        },
        limit: {
          type: "integer",
          description: "返回条数，默认 30，最大 100。",
        },
      },
      required: ["pdfId"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const pdfId = parsePositiveInt(args.pdfId);
      if (!pdfId) {
        return {
          content: JSON.stringify({ success: false, error: "pdfId 参数不合法", annotations: [] }),
        };
      }
      const limit = parseLimit(args.limit, 30, 100);
      const colorFilter = typeof args.color === "string" ? args.color.trim().toLowerCase() : "";
      const hasNoteFilter = typeof args.hasNote === "boolean" ? args.hasNote : null;
      const all = await bindDatabaseCommands({ getPdfAnnotations }, context).getPdfAnnotations(
        pdfId
      );
      const filtered = all.filter(item => {
        if (colorFilter && (item.color ?? "").toLowerCase() !== colorFilter) return false;
        const noteCount = item.notes?.length ?? 0;
        if (hasNoteFilter === true && noteCount === 0) return false;
        if (hasNoteFilter === false && noteCount > 0) return false;
        return true;
      });
      return {
        content: JSON.stringify({
          success: true,
          pdfId,
          total: filtered.length,
          annotations: filtered.slice(0, limit).map(annotationToContext),
        }),
      };
    },
  },
];

export const pdfToolsProvider: MCPProviderDefinition = {
  id: "pdf-tools",
  name: "PDF 文档工具",
  description: "检索 PDF 原文、按页读取内容，以及查看文档结构、目录、书签与用户标注。",
  defaultEnabled: true,
  tools: createTools,
};
