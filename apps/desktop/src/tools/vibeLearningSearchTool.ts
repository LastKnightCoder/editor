import type { ToolDefinition } from "@/types/tool";
import { bindDatabaseCommands } from "@/services/command-context";
import {
  getVLResourceOutlines,
  getVLResourcesByProjectId,
  grepVLResourceContent,
  readVLResourceContent,
  readVLResourceLines,
  readVLResourceRange,
  searchVLContent,
} from "@/commands";

import { MAX_TOOL_READ_CHARS, type VLResource, type VLSearchResult } from "@/types/vibe-learning";
import { buildVLCitationDirective, citationTargetFromResult } from "@/utils/vlCitation";

const MAX_SEARCH_SNIPPET_CHARS = 1200;
const MAX_BATCH_READ_TOTAL_CHARS = 20_000;
const LARGE_TOOL_RESULT_CHARS = 28_000;
const SMALL_SCOPE_DIRECT_READ_CHARS = 15_000;

const stringifyResult = (payload: unknown) => ({
  content: JSON.stringify(payload),
});

const LONG_RUNNING_TOOL_EXECUTION = {
  timeoutMs: null,
} as const;

type SearchToolResult = VLSearchResult & {
  rrfScore?: number;
};

type BatchSearchQueryInput = {
  label?: string;
  query: string;
};

type BatchReadSearchHitInput = {
  resourceId?: number;
  resourceName?: string;
  startOffset?: number;
  endOffset?: number;
  contextChars?: number;
  chunkStartLine?: number;
  chunkEndLine?: number;
  lineNumber?: number;
  contextLines?: number;
};

const normalizeSearchResults = (results: SearchToolResult[]) =>
  results.map(r => {
    const rawText = r.displayContent || r.content;
    const content = rawText.slice(0, MAX_SEARCH_SNIPPET_CHARS);
    return {
      resourceId: r.resourceId,
      resourceName: r.resourceName,
      ...(r.headingPath ? { headingPath: r.headingPath } : {}),
      chunkIndex: r.chunkIndex,
      chunkStartLine: r.chunkStartLine,
      chunkEndLine: r.chunkEndLine,
      startOffset: r.startOffset,
      endOffset: r.endOffset,
      charCount: r.charCount,
      content,
      ...(rawText.length > MAX_SEARCH_SNIPPET_CHARS ? { truncated: true } : {}),
      relevanceScore: r.score,
      citation: buildVLCitationDirective({
        resourceId: r.resourceId,
        resourceName: r.resourceName,
        startLine: r.chunkStartLine,
        endLine: r.chunkEndLine,
        startOffset: r.startOffset,
        endOffset: r.endOffset,
        snippet: content,
      }),
    };
  });

export interface VibeLearningToolOptions {
  /** 限定工具仅可访问指定资料集合（用于生成任务的资料硬隔离） */
  allowedResourceIds?: number[];
}

const normalizeIds = (ids: unknown): number[] | undefined => {
  if (!Array.isArray(ids)) return undefined;
  return Array.from(
    new Set(
      ids.filter((id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0)
    )
  );
};

const resolveScopedResourceIds = (
  allowedResourceIds?: number[],
  requestedResourceIds?: unknown
): number[] | undefined => {
  const allowed = allowedResourceIds ? normalizeIds(allowedResourceIds) : undefined;
  const requested = normalizeIds(requestedResourceIds);
  if (allowed && requested) {
    const allowedSet = new Set(allowed);
    return requested.filter(id => allowedSet.has(id));
  }
  return requested ?? allowed;
};

/**
 * 创建列出项目资源工具
 */
export const createListResourcesTool = (
  projectId: number,
  options?: VibeLearningToolOptions & { mainDbName?: string }
): ToolDefinition => ({
  name: "list_project_resources",
  description:
    "列出当前 Vibe Learning 项目的所有上传资源。返回资源 ID、名称、类型、是否已有 Markdown、行数与字符规模等信息。后续读取应优先使用 resourceId。",
  parameters: {
    type: "object",
    properties: {},
  },
  executor: async (_args, context) => {
    try {
      const allResources: VLResource[] = await bindDatabaseCommands(
        { getVLResourcesByProjectId },
        context
      ).getVLResourcesByProjectId(projectId);
      const allowedSet =
        options?.allowedResourceIds !== undefined ? new Set(options.allowedResourceIds) : null;
      const resources = allowedSet
        ? allResources.filter(resource => allowedSet.has(resource.id))
        : allResources;

      if (!resources || resources.length === 0) {
        return stringifyResult({
          success: true,
          projectId,
          message: "当前项目暂无上传资源",
          resources: [],
        });
      }

      const mainDbName = options?.mainDbName || context?.databaseName;
      const outlineStats = mainDbName
        ? await getVLResourceOutlines({
            projectId,
            mainDbName,
            ...(options?.allowedResourceIds !== undefined
              ? { allowedResourceIds: options.allowedResourceIds }
              : {}),
            maxSections: 5,
          }).catch(error => {
            console.warn("[Notebook] Failed to load resource size statistics", error);
            return null;
          })
        : null;
      const statsMap = new Map(
        (outlineStats?.success ? outlineStats.resources : []).map(item => [item.resourceId, item])
      );

      let totalChars = 0;
      const formattedResources = resources.map(r => {
        const stats = statsMap.get(r.id);
        if (stats) totalChars += stats.totalChars;
        return {
          resourceId: r.id,
          name: r.name,
          type: r.resourceType,
          hasMarkdown: !!r.markdownPath,
          fileSize: r.fileSize,
          duration: r.duration,
          ...(stats ? { totalLines: stats.totalLines, totalChars: stats.totalChars } : {}),
          ...(stats?.summary ? { summary: stats.summary } : {}),
          ...(stats?.keywords?.length ? { keywords: stats.keywords } : {}),
        };
      });

      const smallScopeDirectRead = totalChars > 0 && totalChars <= SMALL_SCOPE_DIRECT_READ_CHARS;
      const statsComplete = resources.every(resource => statsMap.has(resource.id));

      return stringifyResult({
        success: true,
        projectId,
        message: `共有 ${resources.length} 个资源`,
        statsComplete,
        ...(statsComplete ? { totalChars, smallScopeDirectRead } : {}),
        resources: formattedResources,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return stringifyResult({
        success: false,
        error: `获取资源列表失败: ${errorMessage}`,
        resources: [],
      });
    }
  },
});

/** 获取项目资料的 Markdown 标题大纲 / 时间轴目录，供模型先看结构再按行精读 */
export const createOutlineResourcesTool = (
  projectId: number,
  mainDbName: string,
  options?: VibeLearningToolOptions
): ToolDefinition => ({
  name: "outline_project_resources",
  description:
    "获取指定或当前范围内资料的结构大纲（标题树、起止行号与字符规模；无标题长文或音视频返回时间轴/分段目录）。适合在总结章节、查找表格或对比多份资料前先看全局地图，再配合 read_lines 精确读取。",
  parameters: {
    type: "object",
    properties: {
      resourceId: {
        type: "number",
        description: "单个资源 ID（可选）",
      },
      resourceIds: {
        type: "array",
        items: { type: "number" },
        description: "多个资源 ID 列表（可选；不传则默认返回范围内最多 10 份资料的精简目录）",
      },
      maxDepth: {
        type: "number",
        description: "可选，限制标题层级深度（例如 2 表示只看 H1/H2）",
      },
      startSection: {
        type: "number",
        description:
          "单份资料目录被截断时，传入上次返回的 nextSection 继续读取；保持 maxDepth 不变",
      },
    },
  },
  execution: LONG_RUNNING_TOOL_EXECUTION,
  executor: async args => {
    const { resourceId, resourceIds, maxDepth, startSection } = args as {
      resourceId?: number;
      resourceIds?: number[];
      maxDepth?: number;
      startSection?: number;
    };
    const requestedIds =
      typeof resourceId === "number"
        ? [resourceId, ...(Array.isArray(resourceIds) ? resourceIds : [])]
        : resourceIds;
    const scopedResourceIds = resolveScopedResourceIds(options?.allowedResourceIds, requestedIds);
    const singleTarget = scopedResourceIds?.length === 1;

    try {
      const result = await getVLResourceOutlines({
        projectId,
        mainDbName,
        ...(scopedResourceIds !== undefined ? { resourceIds: scopedResourceIds } : {}),
        ...(options?.allowedResourceIds !== undefined
          ? { allowedResourceIds: options.allowedResourceIds }
          : {}),
        ...(typeof maxDepth === "number" ? { maxDepth } : {}),
        ...(typeof startSection === "number" ? { startSection } : {}),
        maxSections: singleTarget ? 80 : 25,
      });

      if (!result.success) {
        return stringifyResult({
          success: false,
          error: result.error ?? "获取资料大纲失败",
          outlines: [],
        });
      }

      const maxResources = requestedIds?.length ? result.resources.length : 10;
      const outlines = result.resources.slice(0, maxResources);
      const omittedResources = Math.max(0, result.resources.length - outlines.length);

      return stringifyResult({
        success: true,
        projectId,
        totalChars: result.totalChars,
        statsComplete: result.statsComplete === true,
        ...(requestedIds === undefined && result.statsComplete === true
          ? {
              smallScopeDirectRead:
                result.totalChars > 0 && result.totalChars <= SMALL_SCOPE_DIRECT_READ_CHARS,
            }
          : {}),
        ...(omittedResources > 0 ? { omittedResources } : {}),
        outlines,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return stringifyResult({
        success: false,
        error: `获取资料大纲失败: ${errorMessage}`,
        outlines: [],
      });
    }
  },
});

/**
 * 创建读取资源完整内容工具
 */
export const createReadResourceContentTool = (
  projectId: number,
  mainDbName: string,
  options?: VibeLearningToolOptions
): ToolDefinition => ({
  name: "read_resource_content",
  description:
    "读取指定资源的 Markdown 内容。优先传入 resourceId，也兼容 resourceName。长文档会被默认截断；需要精确上下文时，先用 search_resource_content 或 grep_resource_content 定位，再用 read_resource_lines/read_resource_range 补读。",
  parameters: {
    type: "object",
    properties: {
      resourceId: {
        type: "number",
        description: "资源 ID，优先使用 search/grep/list 返回的 resourceId",
      },
      resourceName: {
        type: "string",
        description: "资源名称，可通过 list_project_resources 获取",
      },
    },
  },
  execution: LONG_RUNNING_TOOL_EXECUTION,
  executor: async args => {
    const { resourceId, resourceName } = args as { resourceId?: number; resourceName?: string };
    if (typeof resourceId !== "number" && (!resourceName || !resourceName.trim())) {
      return stringifyResult({
        success: false,
        error: "需要提供 resourceId 或 resourceName",
      });
    }

    try {
      const result = await readVLResourceContent(projectId, resourceName, mainDbName, {
        ...(typeof resourceId === "number" ? { resourceId } : {}),
        ...(options?.allowedResourceIds !== undefined
          ? { allowedResourceIds: options.allowedResourceIds }
          : {}),
      });

      if (!result.success) {
        return stringifyResult({
          success: false,
          error: result.error,
        });
      }

      return stringifyResult({
        success: true,
        ...(result.resourceId !== undefined ? { resourceId: result.resourceId } : {}),
        resourceName: result.resourceName,
        totalLines: result.totalLines,
        ...(result.totalChars !== undefined ? { totalChars: result.totalChars } : {}),
        ...(result.truncated ? { truncated: true } : {}),
        ...(result.outline ? { outline: result.outline } : {}),
        contentType: "markdown",
        content: result.content,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return stringifyResult({
        success: false,
        error: `读取失败: ${errorMessage}`,
      });
    }
  },
});

export const createReadResourceLinesTool = (
  projectId: number,
  mainDbName: string,
  options?: VibeLearningToolOptions
): ToolDefinition => ({
  name: "read_resource_lines",
  description:
    "按行号范围读取指定资源的 Markdown 内容。适合根据 search_resource_content 返回的 chunkStartLine/chunkEndLine 或 grep_resource_content 返回的 lineNumber 补读上下文。行号从 1 开始。",
  parameters: {
    type: "object",
    properties: {
      resourceId: {
        type: "number",
        description: "资源 ID，优先使用 search/grep/list 返回的 resourceId",
      },
      resourceName: {
        type: "string",
        description: "资源名称，兼容旧调用；优先使用 resourceId",
      },
      startLine: {
        type: "number",
        description: "起始行号（从 1 开始）",
      },
      endLine: {
        type: "number",
        description: "结束行号（包含该行）",
      },
    },
    required: ["startLine", "endLine"],
  },
  execution: LONG_RUNNING_TOOL_EXECUTION,
  executor: async args => {
    const { resourceId, resourceName, startLine, endLine } = args as {
      resourceId?: number;
      resourceName?: string;
      startLine: number;
      endLine: number;
    };

    try {
      const result = await readVLResourceLines({
        maxChars: MAX_TOOL_READ_CHARS,
        projectId,
        resourceId,
        resourceName,
        mainDbName,
        startLine,
        endLine,
        ...(options?.allowedResourceIds !== undefined
          ? { allowedResourceIds: options.allowedResourceIds }
          : {}),
      });

      if (!result.success) {
        return stringifyResult({
          success: false,
          error: result.error,
        });
      }

      return stringifyResult({
        success: true,
        projectId,
        resourceId: result.resourceId,
        resourceName: result.resourceName,
        startLine: result.startLine,
        endLine: result.endLine,
        totalLines: result.totalLines,
        truncated: result.truncated || false,
        startOffset: result.startOffset,
        endOffset: result.endOffset,
        partialLine: result.partialLine,
        nextLine: result.nextLine,
        nextOffset: result.nextOffset,
        content: result.content,
        ...(typeof result.resourceId === "number"
          ? {
              citation: buildVLCitationDirective({
                resourceId: result.resourceId,
                resourceName: result.resourceName,
                startLine: result.startLine,
                endLine: result.endLine,
                startOffset: result.startOffset,
                endOffset: result.endOffset,
                snippet: result.content,
              }),
            }
          : {}),
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return stringifyResult({
        success: false,
        error: `读取失败: ${errorMessage}`,
      });
    }
  },
});

export const createReadResourceRangeTool = (
  projectId: number,
  mainDbName: string,
  options?: VibeLearningToolOptions
): ToolDefinition => ({
  name: "read_resource_range",
  description:
    "按字符范围读取指定资源的 Markdown 内容。适合根据 search_resource_content 或 grep_resource_content 返回的 startOffset/endOffset 精确补读上下文。",
  parameters: {
    type: "object",
    properties: {
      resourceId: {
        type: "number",
        description: "资源 ID，优先使用 search/grep/list 返回的 resourceId",
      },
      resourceName: {
        type: "string",
        description: "资源名称，兼容旧调用；优先使用 resourceId",
      },
      startOffset: {
        type: "number",
        description: "起始字符位置（包含）",
      },
      endOffset: {
        type: "number",
        description: "结束字符位置（不包含）",
      },
    },
    required: ["startOffset", "endOffset"],
  },
  execution: LONG_RUNNING_TOOL_EXECUTION,
  executor: async args => {
    const { resourceId, resourceName, startOffset, endOffset } = args as {
      resourceId?: number;
      resourceName?: string;
      startOffset: number;
      endOffset: number;
    };

    try {
      const result = await readVLResourceRange({
        maxChars: MAX_TOOL_READ_CHARS,
        projectId,
        resourceId,
        resourceName,
        mainDbName,
        startOffset,
        endOffset,
        ...(options?.allowedResourceIds !== undefined
          ? { allowedResourceIds: options.allowedResourceIds }
          : {}),
      });

      if (!result.success) {
        return stringifyResult({
          success: false,
          error: result.error,
        });
      }

      return stringifyResult({
        success: true,
        projectId,
        resourceId: result.resourceId,
        resourceName: result.resourceName,
        startOffset: result.startOffset,
        endOffset: result.endOffset,
        totalChars: result.totalChars,
        truncated: result.truncated || false,
        content: result.content,
        ...(typeof result.resourceId === "number"
          ? {
              citation: buildVLCitationDirective({
                resourceId: result.resourceId,
                resourceName: result.resourceName,
                startOffset: result.startOffset,
                endOffset: result.endOffset,
                snippet: result.content,
              }),
            }
          : {}),
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return stringifyResult({
        success: false,
        error: `读取失败: ${errorMessage}`,
      });
    }
  },
});

/**
 * 创建 Vibe Learning 项目专属搜索工具
 */
export const createVibeLearningSearchTool = (
  projectId: number,
  mainDbName: string,
  options?: VibeLearningToolOptions
): ToolDefinition => ({
  name: "search_resource_content",
  description:
    "语义搜索当前 Vibe Learning 项目的资源内容。返回相关 chunk 及其 resourceId、chunkIndex、行号范围和字符范围。搜索结果用于定位线索，回答前通常应再用 read_resource_lines 或 read_resource_range 补读上下文。",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "搜索关键词或问题",
      },
      limit: {
        type: "number",
        description: "返回结果数量，默认 5，最大 10",
      },
      resourceIds: {
        type: "array",
        items: { type: "number" },
        description: "可选，限定只搜索指定的 resourceId 列表",
      },
    },
    required: ["query"],
  },
  execution: LONG_RUNNING_TOOL_EXECUTION,
  executor: async args => {
    const {
      query,
      limit = 5,
      resourceIds,
    } = args as { query: string; limit?: number; resourceIds?: number[] };
    const scopedResourceIds = resolveScopedResourceIds(options?.allowedResourceIds, resourceIds);

    try {
      const results = (await searchVLContent({
        projectId,
        mainDbName,
        query,
        limit: Math.min(limit, 10),
        ...(scopedResourceIds !== undefined ? { resourceIds: scopedResourceIds } : {}),
      })) as SearchToolResult[];

      if (!results || results.length === 0) {
        return stringifyResult({
          success: true,
          message: "未找到相关内容",
          query,
          results: [],
        });
      }

      const formattedResults = normalizeSearchResults(results);

      return stringifyResult({
        success: true,
        projectId,
        query,
        message: `找到 ${results.length} 条相关内容`,
        results: formattedResults,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return stringifyResult({
        success: false,
        error: `搜索失败: ${errorMessage}`,
        results: [],
      });
    }
  },
});

export const createGrepResourceContentTool = (
  projectId: number,
  mainDbName: string,
  options?: VibeLearningToolOptions
): ToolDefinition => ({
  name: "grep_resource_content",
  description:
    "使用 ripgrep 在当前 Vibe Learning 项目的本地 Markdown 资源中做精确文本或正则搜索。返回精确匹配的 resourceId、lineNumber、startOffset/endOffset、matchedText 和 preview。",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "要搜索的关键词或正则表达式",
      },
      isRegex: {
        type: "boolean",
        description: "是否按正则表达式搜索；false 时按固定字符串搜索",
      },
      ignoreCase: {
        type: "boolean",
        description: "是否忽略大小写",
      },
      limit: {
        type: "number",
        description: "返回结果数量，默认 20，最大 100",
      },
      resourceIds: {
        type: "array",
        items: { type: "number" },
        description: "可选，限定只搜索指定的 resourceId 列表",
      },
    },
    required: ["query"],
  },
  execution: LONG_RUNNING_TOOL_EXECUTION,
  executor: async args => {
    const {
      query,
      isRegex = false,
      ignoreCase = false,
      limit = 20,
      resourceIds,
    } = args as {
      query: string;
      isRegex?: boolean;
      ignoreCase?: boolean;
      limit?: number;
      resourceIds?: number[];
    };
    const scopedResourceIds = resolveScopedResourceIds(options?.allowedResourceIds, resourceIds);

    try {
      const result = await grepVLResourceContent({
        projectId,
        mainDbName,
        query,
        isRegex,
        ignoreCase,
        limit,
        ...(scopedResourceIds !== undefined ? { resourceIds: scopedResourceIds } : {}),
      });
      return stringifyResult({
        ...result,
        projectId,
        results: (result.results ?? []).map(item => ({
          ...item,
          citation: buildVLCitationDirective({
            resourceId: item.resourceId,
            resourceName: item.resourceName,
            startLine: item.lineNumber,
            endLine: item.lineNumber,
            startOffset: item.startOffset,
            endOffset: item.endOffset,
            snippet: item.preview || item.matchedText,
          }),
        })),
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return stringifyResult({
        success: false,
        error: `grep 查询失败: ${errorMessage}`,
        results: [],
      });
    }
  },
});

export const createBatchSearchProjectKnowledgeTool = (
  projectId: number,
  mainDbName: string,
  options?: VibeLearningToolOptions
): ToolDefinition => ({
  name: "batch_search_project_knowledge",
  description: "对多个查询角度批量搜索当前项目知识库。适合在复杂问题中并行比较不同搜索表达。",
  parameters: {
    type: "object",
    properties: {
      queries: {
        type: "array",
        items: {
          type: "object",
          properties: {
            label: {
              type: "string",
              description: "查询标签，便于调用方标识该查询的策略用途",
            },
            query: {
              type: "string",
              description: "要执行的搜索问题或关键词",
            },
          },
          required: ["query"],
        },
        description:
          "需要批量执行的查询列表，每项为 { label, query }，便于调用方显式标记每个查询的用途。",
      },
      limitPerQuery: {
        type: "number",
        description: "每个查询返回数量，默认 5，最大 10",
      },
      resourceIds: {
        type: "array",
        items: { type: "number" },
        description: "可选，限定只搜索指定的 resourceId 列表",
      },
    },
    required: ["queries"],
  },
  execution: LONG_RUNNING_TOOL_EXECUTION,
  executor: async args => {
    const {
      queries,
      limitPerQuery = 5,
      resourceIds,
    } = args as {
      queries: BatchSearchQueryInput[];
      limitPerQuery?: number;
      resourceIds?: number[];
    };
    const scopedResourceIds = resolveScopedResourceIds(options?.allowedResourceIds, resourceIds);
    const safeQueries = Array.isArray(queries)
      ? (queries
          .map(item => {
            if (
              item &&
              typeof item === "object" &&
              typeof item.query === "string" &&
              item.query.trim()
            ) {
              return {
                label:
                  typeof item.label === "string" && item.label.trim()
                    ? item.label.trim()
                    : undefined,
                query: item.query.trim(),
              };
            }

            return null;
          })
          .filter(Boolean) as Array<{ label?: string; query: string }>)
      : [];

    const searches = await Promise.all(
      safeQueries.map(async ({ label, query }) => {
        try {
          const results = (await searchVLContent({
            projectId,
            mainDbName,
            query,
            limit: Math.min(limitPerQuery, 10),
            ...(scopedResourceIds !== undefined ? { resourceIds: scopedResourceIds } : {}),
          })) as SearchToolResult[];
          return {
            label,
            query,
            results: normalizeSearchResults(results || []),
          };
        } catch (error) {
          return {
            label,
            query,
            results: [],
            error: `搜索失败: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      })
    );

    return stringifyResult({
      success: true,
      projectId,
      searches,
    });
  },
});

export const createBatchReadSearchHitsTool = (
  projectId: number,
  mainDbName: string,
  options?: VibeLearningToolOptions
): ToolDefinition => ({
  name: "batch_read_search_hits",
  description:
    "批量读取多个搜索命中的上下文。优先根据 startOffset/endOffset 按字符范围补读；缺少字符范围时根据 chunkStartLine/chunkEndLine 或 lineNumber 按行范围补读。",
  parameters: {
    type: "object",
    properties: {
      hits: {
        type: "array",
        description:
          "搜索命中数组。每项应包含 resourceId 或 resourceName，并提供 startOffset/endOffset 或 chunkStartLine/chunkEndLine/lineNumber。",
        items: {
          type: "object",
        },
      },
    },
    required: ["hits"],
  },
  execution: LONG_RUNNING_TOOL_EXECUTION,
  executor: async args => {
    const { hits } = args as {
      hits: BatchReadSearchHitInput[];
    };
    const safeHits = Array.isArray(hits) ? hits : [];
    const allowedOption =
      options?.allowedResourceIds !== undefined
        ? { allowedResourceIds: options.allowedResourceIds }
        : {};
    const contexts = await Promise.all(
      safeHits.map(async hit => {
        try {
          const contextChars = Math.max(0, Math.floor(hit.contextChars ?? 500));
          if (typeof hit.startOffset === "number" && typeof hit.endOffset === "number") {
            return await readVLResourceRange({
              maxChars: MAX_TOOL_READ_CHARS,
              projectId,
              resourceId: hit.resourceId,
              resourceName: hit.resourceName,
              mainDbName,
              startOffset: Math.max(0, Math.floor(hit.startOffset - contextChars)),
              endOffset: Math.max(
                Math.floor(hit.startOffset),
                Math.floor(hit.endOffset + contextChars)
              ),
              ...allowedOption,
            });
          }

          const contextLines = Math.max(0, Math.floor(hit.contextLines ?? 3));
          const startLine =
            typeof hit.chunkStartLine === "number" ? hit.chunkStartLine : hit.lineNumber;
          const endLine = typeof hit.chunkEndLine === "number" ? hit.chunkEndLine : startLine;

          if (typeof startLine === "number" && typeof endLine === "number") {
            return await readVLResourceLines({
              maxChars: MAX_TOOL_READ_CHARS,
              projectId,
              resourceId: hit.resourceId,
              resourceName: hit.resourceName,
              mainDbName,
              startLine: Math.max(1, Math.floor(startLine - contextLines)),
              endLine: Math.max(Math.floor(startLine), Math.floor(endLine + contextLines)),
              ...allowedOption,
            });
          }

          return {
            success: false,
            resourceId: hit.resourceId,
            resourceName: hit.resourceName,
            error: "缺少可补读的字符范围或行范围",
          };
        } catch (error) {
          return {
            success: false,
            resourceId: hit.resourceId,
            resourceName: hit.resourceName,
            error: `读取失败: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      })
    );

    let usedChars = 0;
    let omittedCount = 0;
    let budgetTruncated = false;
    const budgetedContexts: typeof contexts = [];

    for (const ctx of contexts) {
      const text =
        ctx && typeof ctx === "object" && "content" in ctx && typeof ctx.content === "string"
          ? ctx.content
          : "";
      if (!text) {
        budgetedContexts.push(ctx);
        continue;
      }
      const remaining = MAX_BATCH_READ_TOTAL_CHARS - usedChars;
      if (remaining <= 0) {
        omittedCount += 1;
        budgetTruncated = true;
        continue;
      }
      if (text.length <= remaining) {
        usedChars += text.length;
        budgetedContexts.push(ctx);
      } else {
        usedChars += remaining;
        budgetTruncated = true;
        const content = text.slice(0, remaining);
        const startOffset = "startOffset" in ctx ? ctx.startOffset : undefined;
        const startLine = "startLine" in ctx ? ctx.startLine : undefined;
        const endLine =
          typeof startLine === "number"
            ? startLine + (content.match(/\n/g)?.length ?? 0) - (content.endsWith("\n") ? 1 : 0)
            : undefined;
        const partialLine =
          !content.endsWith("\n") &&
          text[remaining] !== "\n" &&
          !(text[remaining] === "\r" && text[remaining + 1] === "\n");
        budgetedContexts.push({
          ...ctx,
          content,
          truncated: true,
          ...(typeof startOffset === "number"
            ? {
                endOffset: startOffset + content.length,
                nextOffset: startOffset + content.length,
              }
            : {}),
          ...(endLine !== undefined
            ? {
                endLine,
                partialLine,
                nextLine: partialLine ? endLine : endLine + 1,
              }
            : {}),
        });
      }
    }

    return stringifyResult({
      success: true,
      projectId,
      contexts: budgetedContexts,
      ...(budgetTruncated ? { budgetTruncated: true, omittedCount } : {}),
    });
  },
});

export default createVibeLearningSearchTool;

/** 将项目资料的列出、搜索、定位和补读收敛为一个按 operation 分派的工具。 */
export const createUnifiedVibeLearningTool = (
  projectId: number,
  mainDbName: string,
  options?: VibeLearningToolOptions
): ToolDefinition => {
  const operations = {
    list: createListResourcesTool(projectId, { ...options, mainDbName }),
    outline: createOutlineResourcesTool(projectId, mainDbName, options),
    read: createReadResourceContentTool(projectId, mainDbName, options),
    read_lines: createReadResourceLinesTool(projectId, mainDbName, options),
    read_range: createReadResourceRangeTool(projectId, mainDbName, options),
    search: createVibeLearningSearchTool(projectId, mainDbName, options),
    grep: createGrepResourceContentTool(projectId, mainDbName, options),
    batch_search: createBatchSearchProjectKnowledgeTool(projectId, mainDbName, options),
    batch_read: createBatchReadSearchHitsTool(projectId, mainDbName, options),
  } as const;

  return {
    name: "vibe_learning_query",
    risk: "read",
    description:
      "统一查询当前 Vibe Learning 项目资料；优先先看结构（list / outline）或搜索定位，再按行/章节补读原文。operation 及对应 input 参数：" +
      "list=列出全部资源及其行数与字符规模（无需参数）；" +
      "outline=获取资料目录大纲与章节起止行号；截断后用 nextSection 续读 { resourceId?, resourceIds?, maxDepth?, startSection? }；" +
      "search=语义搜索 { query, limit?, resourceIds? }；" +
      "grep=ripgrep 精确文本/正则搜索 { query, isRegex?, ignoreCase?, limit?, resourceIds? }；" +
      "read=读取资源内容（≤12k字直接返回全文，超长返回目录大纲与开头预览）{ resourceId 或 resourceName }；" +
      "read_lines=按行号补读（截断后用 nextOffset 调用 read_range 继续）{ resourceId 或 resourceName, startLine, endLine }；" +
      "read_range=按字符范围补读 { resourceId 或 resourceName, startOffset, endOffset }；" +
      "batch_search=批量语义搜索 { queries: [{ label?, query }], limitPerQuery?, resourceIds? }；" +
      "batch_read=批量补读命中上下文（单次总预算 20k 字）{ hits: [{ resourceId 或 resourceName, startOffset/endOffset 或 chunkStartLine/chunkEndLine/lineNumber, contextChars?/contextLines? }] }。",
    parameters: {
      type: "object",
      properties: {
        operation: {
          type: "string",
          enum: Object.keys(operations),
          description: "要执行的资料操作。",
        },
        input: {
          type: "object",
          additionalProperties: true,
          description: "对应 operation 的参数对象。",
        },
      },
      required: ["operation"],
      additionalProperties: false,
    },
    execution: LONG_RUNNING_TOOL_EXECUTION,
    executor: async (args, context) => {
      const operation = args.operation as keyof typeof operations;
      const selected = operations[operation];
      if (!selected) {
        return {
          content: JSON.stringify({
            success: false,
            error: `不支持的 operation: ${String(args.operation)}`,
          }),
        };
      }
      const input = (args.input as Record<string, unknown> | undefined) ?? {};
      const missing = (selected.parameters.required ?? []).filter(key => {
        const value = input[key];
        return (
          value === undefined ||
          value === null ||
          (typeof value === "string" && !value.trim()) ||
          (Array.isArray(value) && value.length === 0)
        );
      });
      if (missing.length > 0) {
        return {
          content: JSON.stringify({
            success: false,
            error: `operation "${operation}" 缺少必需参数: ${missing.join(", ")}`,
          }),
        };
      }
      const result = await selected.executor(input, {
        toolCallId: "",
        toolName: "vibe_learning_query",
        source: "vibe-learning",
        ...context,
        databaseName: mainDbName,
      });
      if (!result || typeof result !== "object") return result;
      const origin = { projectId, databaseName: mainDbName };
      const enrich = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(enrich);
        if (!value || typeof value !== "object") return value;
        const item = value as Record<string, unknown>;
        const enriched = { ...item };
        for (const key of ["results", "searches", "contexts"]) {
          if (Array.isArray(item[key])) enriched[key] = item[key].map(enrich);
        }
        const target = citationTargetFromResult(item, origin);
        if (target) {
          enriched.timeMs = target.timeMs;
          enriched.citation = buildVLCitationDirective({ ...target, snippet: target.previewText });
        }
        return enriched;
      };
      const payload = JSON.parse(result.content) as Record<string, unknown>;
      const failed =
        payload.success === false ||
        (Array.isArray(payload.contexts) &&
          payload.contexts.some(
            (item: unknown) =>
              item !== null &&
              typeof item === "object" &&
              (item as Record<string, unknown>).success === false
          )) ||
        (Array.isArray(payload.searches) &&
          payload.searches.some(
            (item: unknown) =>
              item !== null &&
              typeof item === "object" &&
              Boolean((item as Record<string, unknown>).error)
          ));
      const enrichedPayload: Record<string, unknown> = {
        ...(enrich(payload) as Record<string, unknown>),
        ...origin,
      };
      const serializedBase = JSON.stringify(enrichedPayload);
      if (serializedBase.length >= LARGE_TOOL_RESULT_CHARS) {
        enrichedPayload.budgetHint =
          "本次工具返回内容较多，请优先基于现有证据作答，仅补读明确缺口。";
      }
      enrichedPayload.returnedChars = 0;
      let serialized = JSON.stringify(enrichedPayload);
      while (enrichedPayload.returnedChars !== serialized.length) {
        enrichedPayload.returnedChars = serialized.length;
        serialized = JSON.stringify(enrichedPayload);
      }
      return {
        ...result,
        ...(failed ? { metadata: { ...result.metadata, isError: true } } : {}),
        content: serialized,
      };
    },
  };
};
