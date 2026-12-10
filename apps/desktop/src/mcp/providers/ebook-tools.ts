import {
  ensureEbookIndex,
  getEbookAnnotations,
  getEbookBookmarks,
  getEbookById,
  getEbookDocumentInfo,
  getEbookOutline,
  patchEbookMeta,
  readEbookChapters,
  searchEbookContent,
} from "@/commands";
import { bindDatabaseCommands } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import { richTextPlainText } from "@tau/shared/rich-text-text";
import type {
  EbookAnnotation,
  EbookMetaPatch,
  EbookReadingStatus,
  ToolDefinition,
  ToolExecutionContext,
} from "@/types";
import { buildEbookCitationMarkdown } from "@/utils/ebookCitation";
import type { MCPProviderDefinition } from "./types";

const resolveDatabaseName = (context?: ToolExecutionContext): string =>
  context?.databaseName || useSettingStore.getState().setting.database.active;

const parsePositiveInt = (value: unknown): number | null => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const parseNonNegativeInt = (value: unknown): number | null => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
};

const parseLimit = (value: unknown, fallback: number, max: number): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.floor(parsed), max);
};

const VALID_STATUSES = new Set<EbookReadingStatus>(["unread", "reading", "done", "archived"]);

type StructureSection = "info" | "outline" | "bookmarks";
const STRUCTURE_SECTIONS = new Set<StructureSection>(["info", "outline", "bookmarks"]);

const annotationToPayload = (ann: EbookAnnotation) => ({
  id: ann.id,
  bookId: ann.bookId,
  chapterIndex: ann.spineIndex,
  chapterTitle: ann.chapterTitle,
  cfi: ann.cfi,
  progress: ann.progress,
  color: ann.color,
  style: ann.style,
  quoteText: ann.quoteText,
  noteText: ann.notes
    .map(n => richTextPlainText(n.note).trim())
    .filter(Boolean)
    .join("\n\n"),
  citation: buildEbookCitationMarkdown({
    bookId: ann.bookId,
    chapterIndex: ann.spineIndex,
    chapterTitle: ann.chapterTitle,
    cfi: ann.cfi,
    previewText: ann.quoteText,
  }),
});

const createTools = (): ToolDefinition[] => [
  {
    name: "search_ebook",
    risk: "read",
    description:
      "全文检索指定电子书（EPUB 等）章节索引，返回相关片段、章节索引与可直接复用的 :ebookref 引用。回答涉及具体电子书正文的问题时优先调用。",
    parameters: {
      type: "object",
      properties: {
        bookId: {
          type: "integer",
          description: "目标电子书的数字 ID（来自当前页上下文或 sql_query 查 ebooks 表）。",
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
      required: ["bookId", "query"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const bookId = parsePositiveInt(args.bookId);
      const query = String(args.query ?? "").trim();
      const limit = parseLimit(args.limit, 5, 10);
      if (!query) {
        return {
          content: JSON.stringify({ success: false, error: "query 不能为空", results: [] }),
        };
      }
      if (!bookId) {
        return {
          content: JSON.stringify({
            success: false,
            error: "请提供有效的 bookId（可先查看当前页上下文或用 sql_query 查 ebooks 表获取 id）",
            results: [],
          }),
        };
      }
      const mainDbName = resolveDatabaseName(context);
      const index = bindDatabaseCommands(
        {
          getEbookDocumentInfo,
          ensureEbookIndex,
          searchEbookContent,
          readEbookChapters,
          getEbookOutline,
        },
        context
      );
      let info = await index.getEbookDocumentInfo({ bookId, mainDbName });
      if (info.indexStatus.state === "pending" || info.indexStatus.state === "failed") {
        await index.ensureEbookIndex({ bookId, mainDbName });
        info = await index.getEbookDocumentInfo({ bookId, mainDbName });
      }
      if (info.indexStatus.state === "failed") {
        return {
          content: JSON.stringify({
            success: false,
            bookId,
            error: info.indexStatus.error || "电子书索引构建失败",
            indexStatus: info.indexStatus,
            results: [],
          }),
        };
      }
      const results = await index.searchEbookContent({ bookId, mainDbName, query, limit });
      return {
        content: JSON.stringify({
          success: results.length > 0 || info.indexStatus.state === "ready",
          bookId,
          message: `找到 ${results.length} 条相关片段`,
          indexStatus: info.indexStatus,
          results: results.map(item => ({
            chapterIndex: item.chapterIndex,
            chapterTitle: item.chapterTitle,
            href: item.href,
            progress: item.progress,
            snippet: item.snippet,
            score: item.score,
            citation: buildEbookCitationMarkdown({
              bookId,
              chapterIndex: item.chapterIndex,
              chapterTitle: item.chapterTitle,
              previewText: item.snippet,
            }),
          })),
        }),
      };
    },
  },
  {
    name: "read_ebook_chapters",
    risk: "read",
    description:
      "按章节索引范围（从 0 开始）读取指定电子书的正文文本，支持 charOffset / maxChars 分段翻阅长章节。",
    parameters: {
      type: "object",
      properties: {
        bookId: {
          type: "integer",
          description: "目标电子书的数字 ID。",
        },
        startChapter: {
          type: "integer",
          description: "起始章节索引（从 0 开始）。",
        },
        endChapter: {
          type: "integer",
          description: "结束章节索引（从 0 开始，且不小于 startChapter）。",
        },
        charOffset: {
          type: "integer",
          description: "可选，单章读取时的字符偏移量（默认 0），用于续读被截断的长章节。",
        },
        maxChars: {
          type: "integer",
          description: "可选，每章最大返回字符数（默认 12000，上限 32000）。",
        },
      },
      required: ["bookId", "startChapter", "endChapter"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const bookId = parsePositiveInt(args.bookId);
      const startChapter = parseNonNegativeInt(args.startChapter);
      const endChapter = parseNonNegativeInt(args.endChapter);
      if (!bookId) {
        return {
          content: JSON.stringify({ success: false, error: "bookId 参数不合法", chapters: [] }),
        };
      }
      if (startChapter === null || endChapter === null || endChapter < startChapter) {
        return {
          content: JSON.stringify({
            success: false,
            error: "startChapter/endChapter 参数不合法",
            chapters: [],
          }),
        };
      }
      const charOffset = parseNonNegativeInt(args.charOffset) ?? 0;
      const maxChars = parseLimit(args.maxChars, 12_000, 32_000);
      const mainDbName = resolveDatabaseName(context);
      const index = bindDatabaseCommands(
        {
          getEbookDocumentInfo,
          ensureEbookIndex,
          searchEbookContent,
          readEbookChapters,
          getEbookOutline,
        },
        context
      );
      let info = await index.getEbookDocumentInfo({ bookId, mainDbName });
      if (info.indexStatus.state === "pending" || info.indexStatus.state === "failed") {
        await index.ensureEbookIndex({ bookId, mainDbName });
        info = await index.getEbookDocumentInfo({ bookId, mainDbName });
      }
      if (info.indexStatus.state === "failed") {
        return {
          content: JSON.stringify({
            success: false,
            bookId,
            startChapter,
            endChapter,
            chapters: [],
            citations: [],
            error: info.indexStatus.error || "电子书索引构建失败，无法读取章节内容",
            indexStatus: info.indexStatus,
          }),
        };
      }
      const chapters = await index.readEbookChapters({
        bookId,
        mainDbName,
        startChapter,
        endChapter,
        charOffset,
        maxChars,
      });
      return {
        content: JSON.stringify({
          success: chapters.length > 0,
          bookId,
          startChapter,
          endChapter,
          count: chapters.length,
          chapters,
          citations: chapters.map(ch =>
            buildEbookCitationMarkdown({
              bookId,
              chapterIndex: ch.chapterIndex,
              chapterTitle: ch.chapterTitle,
              previewText: ch.content,
            })
          ),
          indexStatus: info.indexStatus,
          error:
            chapters.length > 0
              ? undefined
              : `未找到第 ${startChapter} 到 ${endChapter} 章的索引内容`,
        }),
      };
    },
  },
  {
    name: "get_ebook_structure",
    risk: "read",
    description:
      "一次性读取指定电子书的书目元信息（书名、作者、出版社、章节数、阅读进度与索引状态）、章节目录与用户书签。默认返回 info 与 outline。",
    parameters: {
      type: "object",
      properties: {
        bookId: {
          type: "integer",
          description: "目标电子书的数字 ID。",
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
      required: ["bookId"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const bookId = parsePositiveInt(args.bookId);
      if (!bookId) {
        return {
          content: JSON.stringify({ success: false, error: "bookId 参数不合法" }),
        };
      }
      const requested = Array.isArray(args.include)
        ? args.include.filter((item): item is StructureSection =>
            STRUCTURE_SECTIONS.has(item as StructureSection)
          )
        : [];
      const sections: StructureSection[] = requested.length > 0 ? requested : ["info", "outline"];
      const mainDbName = resolveDatabaseName(context);
      const index = bindDatabaseCommands(
        {
          getEbookDocumentInfo,
          ensureEbookIndex,
          searchEbookContent,
          readEbookChapters,
          getEbookOutline,
        },
        context
      );

      const payload: Record<string, unknown> = { success: true, bookId };

      if (sections.includes("info") || sections.includes("outline")) {
        let info = await index.getEbookDocumentInfo({ bookId, mainDbName });
        if (info.indexStatus.state === "pending") {
          await index.ensureEbookIndex({ bookId, mainDbName });
          info = await index.getEbookDocumentInfo({ bookId, mainDbName });
        }
        if (sections.includes("info")) {
          payload.info = info;
        }
        if (sections.includes("outline")) {
          payload.outline = await index.getEbookOutline({ bookId, mainDbName });
        }
        if (info.indexStatus.state === "failed") {
          payload.success = false;
          payload.error = info.indexStatus.error || "电子书索引构建失败";
        }
      }

      if (sections.includes("bookmarks")) {
        const bookmarks = await bindDatabaseCommands(
          { getEbookBookmarks },
          context
        ).getEbookBookmarks(bookId);
        payload.bookmarks = bookmarks.map(bm => ({
          id: bm.id,
          bookId: bm.bookId,
          chapterIndex: bm.spineIndex,
          chapterTitle: bm.chapterTitle,
          cfi: bm.cfi,
          excerpt: bm.excerpt,
          progress: bm.progress,
        }));
      }

      return { content: JSON.stringify(payload) };
    },
  },
  {
    name: "get_ebook_annotations",
    risk: "read",
    description:
      "获取指定电子书的用户标注（高亮、下划线、波浪线、删除线与批注），支持按颜色和是否含批注筛选。",
    parameters: {
      type: "object",
      properties: {
        bookId: {
          type: "integer",
          description: "目标电子书的数字 ID。",
        },
        color: {
          type: "string",
          description: "可选，按颜色筛选（yellow、blue、green、red、purple）。",
        },
        hasNote: {
          type: "boolean",
          description: "可选，true 仅返回含批注条目，false 仅返回无批注条目。",
        },
        limit: {
          type: "integer",
          description: "返回条数，默认 30，最大 100。",
        },
      },
      required: ["bookId"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const bookId = parsePositiveInt(args.bookId);
      if (!bookId) {
        return {
          content: JSON.stringify({ success: false, error: "bookId 参数不合法", annotations: [] }),
        };
      }
      const limit = parseLimit(args.limit, 30, 100);
      const colorFilter = typeof args.color === "string" ? args.color.trim().toLowerCase() : "";
      const hasNoteFilter = typeof args.hasNote === "boolean" ? args.hasNote : null;
      const all = await bindDatabaseCommands({ getEbookAnnotations }, context).getEbookAnnotations(
        bookId
      );
      const filtered = all.filter(item => {
        if (colorFilter && (item.color ?? "").toLowerCase() !== colorFilter) return false;
        const hasNote = item.notes.some(n => richTextPlainText(n.note).trim().length > 0);
        if (hasNoteFilter === true && !hasNote) return false;
        if (hasNoteFilter === false && hasNote) return false;
        return true;
      });
      return {
        content: JSON.stringify({
          success: true,
          bookId,
          total: filtered.length,
          annotations: filtered.slice(0, limit).map(annotationToPayload),
        }),
      };
    },
  },
  {
    name: "update_ebook_meta",
    risk: "write",
    description: "更新指定电子书的书目元信息、阅读状态或标签（不动原文件与阅读器重载键）。",
    parameters: {
      type: "object",
      properties: {
        bookId: {
          type: "integer",
          description: "目标电子书的数字 ID。",
        },
        title: { type: "string", description: "书名。" },
        author: { type: "string", description: "作者。" },
        publisher: { type: "string", description: "出版社。" },
        pubYear: { type: "integer", description: "出版年份。" },
        isbn: { type: "string", description: "ISBN 编号。" },
        language: { type: "string", description: "语言代码（如 zh-CN、en）。" },
        summary: { type: "string", description: "简介或备注。" },
        readingStatus: {
          type: "string",
          enum: ["unread", "reading", "done", "archived"],
          description: "阅读状态。",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "完整替换标签列表（支持层级标签，如 计算机/分布式）。",
        },
      },
      required: ["bookId"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const bookId = parsePositiveInt(args.bookId);
      if (!bookId) {
        return {
          content: JSON.stringify({ success: false, error: "bookId 参数不合法" }),
          isParameterError: true,
        };
      }
      const commands = bindDatabaseCommands({ getEbookById, patchEbookMeta }, context);
      const existing = await commands.getEbookById(bookId);
      if (!existing) {
        return {
          content: JSON.stringify({ success: false, error: `电子书 ${bookId} 不存在` }),
        };
      }
      const patch: EbookMetaPatch = {};
      if (typeof args.title === "string") patch.title = args.title;
      if (typeof args.author === "string") patch.author = args.author;
      if (typeof args.publisher === "string") patch.publisher = args.publisher;
      if (typeof args.pubYear === "number" && Number.isSafeInteger(args.pubYear)) {
        patch.pubYear = args.pubYear;
      }
      if (typeof args.isbn === "string") patch.isbn = args.isbn;
      if (typeof args.language === "string") patch.language = args.language;
      if (typeof args.summary === "string") patch.summary = args.summary;
      if (
        typeof args.readingStatus === "string" &&
        VALID_STATUSES.has(args.readingStatus as EbookReadingStatus)
      ) {
        patch.readingStatus = args.readingStatus as EbookReadingStatus;
      }
      if (Array.isArray(args.tags)) {
        patch.tags = args.tags.filter((t): t is string => typeof t === "string");
      }
      if (Object.keys(patch).length === 0) {
        return {
          content: JSON.stringify({ success: false, error: "未提供需要更新的字段" }),
          isParameterError: true,
        };
      }
      const updated = await commands.patchEbookMeta(bookId, patch);
      return {
        content: JSON.stringify({
          success: true,
          bookId: updated.id,
          title: updated.title,
          author: updated.author,
          readingStatus: updated.readingStatus,
          tags: updated.tags,
        }),
      };
    },
  },
];

export const ebookToolsProvider: MCPProviderDefinition = {
  id: "ebook-tools",
  name: "电子书工具",
  description: "检索电子书全文、按章读取正文、查看目录书签与标注，并支持更新书目元数据与标签。",
  defaultEnabled: true,
  tools: createTools,
};
