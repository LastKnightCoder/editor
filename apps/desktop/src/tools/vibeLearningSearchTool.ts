import type { ToolDefinition, ToolExecutionContext } from "@/types/tool";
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

const LONG_RUNNING_TOOL_EXECUTION = {
  timeoutMs: null,
} as const;

type SearchToolResult = VLSearchResult & { rrfScore?: number };

type BatchSearchQueryInput = { label?: string; query: string };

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

export interface VibeLearningToolOptions {
  /** 限定工具仅可访问指定资料集合（用于生成任务的资料硬隔离） */
  allowedResourceIds?: number[];
}

type OperationPayload = Record<string, unknown>;

interface OperationSpec {
  required?: readonly string[];
  execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<OperationPayload>;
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
    };
  });

function enrichWithCitations(
  value: unknown,
  origin: { projectId: number; databaseName: string }
): unknown {
  if (Array.isArray(value)) return value.map(item => enrichWithCitations(item, origin));
  if (!value || typeof value !== "object") return value;
  const item = value as Record<string, unknown>;
  const enriched: Record<string, unknown> = { ...item };
  for (const key of ["results", "searches", "contexts"]) {
    if (Array.isArray(item[key])) {
      enriched[key] = item[key].map(entry => enrichWithCitations(entry, origin));
    }
  }
  const target = citationTargetFromResult(item, origin);
  if (target) {
    enriched.timeMs = target.timeMs;
    enriched.citation = buildVLCitationDirective({ ...target, snippet: target.previewText });
  }
  return enriched;
}

function hasFailure(payload: OperationPayload): boolean {
  if (payload.success === false) return true;
  if (
    Array.isArray(payload.contexts) &&
    payload.contexts.some(
      item =>
        item !== null &&
        typeof item === "object" &&
        (item as Record<string, unknown>).success === false
    )
  ) {
    return true;
  }
  if (
    Array.isArray(payload.searches) &&
    payload.searches.some(
      item =>
        item !== null &&
        typeof item === "object" &&
        Boolean((item as Record<string, unknown>).error)
    )
  ) {
    return true;
  }
  return false;
}

function sliceContextToBudget(
  ctx: Record<string, unknown>,
  text: string,
  remaining: number
): Record<string, unknown> {
  const content = text.slice(0, remaining);
  const startOffset = typeof ctx.startOffset === "number" ? ctx.startOffset : undefined;
  const startLine = typeof ctx.startLine === "number" ? ctx.startLine : undefined;
  const endLine =
    startLine !== undefined
      ? startLine + (content.match(/\n/g)?.length ?? 0) - (content.endsWith("\n") ? 1 : 0)
      : undefined;
  const partialLine =
    !content.endsWith("\n") &&
    text[remaining] !== "\n" &&
    !(text[remaining] === "\r" && text[remaining + 1] === "\n");
  return {
    ...ctx,
    content,
    truncated: true,
    ...(startOffset !== undefined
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
  };
}

/** 将项目资料的列出、搜索、定位和补读收敛为一个按 operation 分派的工具。 */
export const createUnifiedVibeLearningTool = (
  projectId: number,
  mainDbName: string,
  options?: VibeLearningToolOptions
): ToolDefinition => {
  const allowedResourceIds = options?.allowedResourceIds;
  const allowedOption = allowedResourceIds !== undefined ? { allowedResourceIds } : {};

  const operations: Record<string, OperationSpec> = {
    list: {
      execute: async (_args, context) => {
        try {
          const allResources: VLResource[] = await bindDatabaseCommands(
            { getVLResourcesByProjectId },
            context
          ).getVLResourcesByProjectId(projectId);
          const allowedSet = allowedResourceIds !== undefined ? new Set(allowedResourceIds) : null;
          const resources = allowedSet
            ? allResources.filter(resource => allowedSet.has(resource.id))
            : allResources;

          if (!resources || resources.length === 0) {
            return {
              success: true,
              projectId,
              message: "当前项目暂无上传资源",
              resources: [],
            };
          }

          const dbName = mainDbName || context.databaseName;
          const outlineStats = dbName
            ? await getVLResourceOutlines({
                projectId,
                mainDbName: dbName,
                ...allowedOption,
                maxSections: 5,
              }).catch(error => {
                console.warn("[Notebook] Failed to load resource size statistics", error);
                return null;
              })
            : null;
          const statsMap = new Map(
            (outlineStats?.success ? outlineStats.resources : []).map(item => [
              item.resourceId,
              item,
            ])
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

          const smallScopeDirectRead =
            totalChars > 0 && totalChars <= SMALL_SCOPE_DIRECT_READ_CHARS;
          const statsComplete = resources.every(resource => statsMap.has(resource.id));

          return {
            success: true,
            projectId,
            message: `共有 ${resources.length} 个资源`,
            statsComplete,
            ...(statsComplete ? { totalChars, smallScopeDirectRead } : {}),
            resources: formattedResources,
          };
        } catch (error) {
          return {
            success: false,
            error: `获取资源列表失败: ${error instanceof Error ? error.message : String(error)}`,
            resources: [],
          };
        }
      },
    },

    outline: {
      execute: async args => {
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
        const scopedResourceIds = resolveScopedResourceIds(allowedResourceIds, requestedIds);
        const singleTarget = scopedResourceIds?.length === 1;

        try {
          const result = await getVLResourceOutlines({
            projectId,
            mainDbName,
            ...(scopedResourceIds !== undefined ? { resourceIds: scopedResourceIds } : {}),
            ...allowedOption,
            ...(typeof maxDepth === "number" ? { maxDepth } : {}),
            ...(typeof startSection === "number" ? { startSection } : {}),
            maxSections: singleTarget ? 80 : 25,
          });

          if (!result.success) {
            return {
              success: false,
              error: result.error ?? "获取资料大纲失败",
              outlines: [],
            };
          }

          const maxResources = requestedIds?.length ? result.resources.length : 10;
          const outlines = result.resources.slice(0, maxResources);
          const omittedResources = Math.max(0, result.resources.length - outlines.length);

          return {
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
          };
        } catch (error) {
          return {
            success: false,
            error: `获取资料大纲失败: ${error instanceof Error ? error.message : String(error)}`,
            outlines: [],
          };
        }
      },
    },

    read: {
      execute: async args => {
        const { resourceId, resourceName } = args as { resourceId?: number; resourceName?: string };
        if (typeof resourceId !== "number" && (!resourceName || !resourceName.trim())) {
          return { success: false, error: "需要提供 resourceId 或 resourceName" };
        }
        try {
          const result = await readVLResourceContent(projectId, resourceName, mainDbName, {
            ...(typeof resourceId === "number" ? { resourceId } : {}),
            ...allowedOption,
          });
          if (!result.success) {
            return { success: false, error: result.error };
          }
          return {
            success: true,
            ...(result.resourceId !== undefined ? { resourceId: result.resourceId } : {}),
            resourceName: result.resourceName,
            totalLines: result.totalLines,
            ...(result.totalChars !== undefined ? { totalChars: result.totalChars } : {}),
            ...(result.truncated ? { truncated: true } : {}),
            ...(result.outline ? { outline: result.outline } : {}),
            contentType: "markdown",
            content: result.content,
          };
        } catch (error) {
          return {
            success: false,
            error: `读取失败: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      },
    },

    read_lines: {
      required: ["startLine", "endLine"],
      execute: async args => {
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
            ...allowedOption,
          });
          if (!result.success) {
            return { success: false, error: result.error };
          }
          return {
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
          };
        } catch (error) {
          return {
            success: false,
            error: `读取失败: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      },
    },

    read_range: {
      required: ["startOffset", "endOffset"],
      execute: async args => {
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
            ...allowedOption,
          });
          if (!result.success) {
            return { success: false, error: result.error };
          }
          return {
            success: true,
            projectId,
            resourceId: result.resourceId,
            resourceName: result.resourceName,
            startOffset: result.startOffset,
            endOffset: result.endOffset,
            totalChars: result.totalChars,
            truncated: result.truncated || false,
            content: result.content,
          };
        } catch (error) {
          return {
            success: false,
            error: `读取失败: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      },
    },

    search: {
      required: ["query"],
      execute: async args => {
        const {
          query,
          limit = 5,
          resourceIds,
        } = args as { query: string; limit?: number; resourceIds?: number[] };
        const scopedResourceIds = resolveScopedResourceIds(allowedResourceIds, resourceIds);
        try {
          const results = (await searchVLContent({
            projectId,
            mainDbName,
            query,
            limit: Math.min(limit, 10),
            ...(scopedResourceIds !== undefined ? { resourceIds: scopedResourceIds } : {}),
          })) as SearchToolResult[];
          if (!results || results.length === 0) {
            return { success: true, message: "未找到相关内容", query, results: [] };
          }
          return {
            success: true,
            projectId,
            query,
            message: `找到 ${results.length} 条相关内容`,
            results: normalizeSearchResults(results),
          };
        } catch (error) {
          return {
            success: false,
            error: `搜索失败: ${error instanceof Error ? error.message : String(error)}`,
            results: [],
          };
        }
      },
    },

    grep: {
      required: ["query"],
      execute: async args => {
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
        const scopedResourceIds = resolveScopedResourceIds(allowedResourceIds, resourceIds);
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
          return {
            ...result,
            projectId,
            results: result.results ?? [],
          };
        } catch (error) {
          return {
            success: false,
            error: `grep 查询失败: ${error instanceof Error ? error.message : String(error)}`,
            results: [],
          };
        }
      },
    },

    batch_search: {
      required: ["queries"],
      execute: async args => {
        const {
          queries,
          limitPerQuery = 5,
          resourceIds,
        } = args as {
          queries: BatchSearchQueryInput[];
          limitPerQuery?: number;
          resourceIds?: number[];
        };
        const scopedResourceIds = resolveScopedResourceIds(allowedResourceIds, resourceIds);
        const safeQueries = Array.isArray(queries)
          ? (queries
              .map(item =>
                item &&
                typeof item === "object" &&
                typeof item.query === "string" &&
                item.query.trim()
                  ? {
                      label:
                        typeof item.label === "string" && item.label.trim()
                          ? item.label.trim()
                          : undefined,
                      query: item.query.trim(),
                    }
                  : null
              )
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
              return { label, query, results: normalizeSearchResults(results || []) };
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
        return { success: true, projectId, searches };
      },
    },

    batch_read: {
      required: ["hits"],
      execute: async args => {
        const { hits } = args as { hits: BatchReadSearchHitInput[] };
        const safeHits = Array.isArray(hits) ? hits : [];
        let usedChars = 0;
        let omittedCount = 0;
        let budgetTruncated = false;
        const budgetedContexts: Record<string, unknown>[] = [];

        // 按剩余字符预算顺序读取，超预算后直接跳过后续 IPC 传输
        for (const hit of safeHits) {
          const remaining = MAX_BATCH_READ_TOTAL_CHARS - usedChars;
          if (remaining <= 0) {
            omittedCount += 1;
            budgetTruncated = true;
            continue;
          }

          let ctx: Record<string, unknown>;
          try {
            const requestMaxChars = Math.min(MAX_TOOL_READ_CHARS, remaining);
            const contextChars = Math.max(0, Math.floor(hit.contextChars ?? 500));
            if (typeof hit.startOffset === "number" && typeof hit.endOffset === "number") {
              ctx = (await readVLResourceRange({
                maxChars: requestMaxChars,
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
              })) as unknown as Record<string, unknown>;
            } else {
              const contextLines = Math.max(0, Math.floor(hit.contextLines ?? 3));
              const startLine =
                typeof hit.chunkStartLine === "number" ? hit.chunkStartLine : hit.lineNumber;
              const endLine = typeof hit.chunkEndLine === "number" ? hit.chunkEndLine : startLine;
              if (typeof startLine === "number" && typeof endLine === "number") {
                ctx = (await readVLResourceLines({
                  maxChars: requestMaxChars,
                  projectId,
                  resourceId: hit.resourceId,
                  resourceName: hit.resourceName,
                  mainDbName,
                  startLine: Math.max(1, Math.floor(startLine - contextLines)),
                  endLine: Math.max(Math.floor(startLine), Math.floor(endLine + contextLines)),
                  ...allowedOption,
                })) as unknown as Record<string, unknown>;
              } else {
                ctx = {
                  success: false,
                  resourceId: hit.resourceId,
                  resourceName: hit.resourceName,
                  error: "缺少可补读的字符范围或行范围",
                };
              }
            }
          } catch (error) {
            ctx = {
              success: false,
              resourceId: hit.resourceId,
              resourceName: hit.resourceName,
              error: `读取失败: ${error instanceof Error ? error.message : String(error)}`,
            };
          }

          const text = typeof ctx.content === "string" ? ctx.content : "";
          if (!text) {
            budgetedContexts.push(ctx);
            continue;
          }
          if (text.length <= remaining) {
            usedChars += text.length;
            if (ctx.truncated === true && text.length === remaining) {
              budgetTruncated = true;
            }
            budgetedContexts.push(ctx);
          } else {
            usedChars += remaining;
            budgetTruncated = true;
            budgetedContexts.push(sliceContextToBudget(ctx, text, remaining));
          }
        }

        return {
          success: true,
          projectId,
          contexts: budgetedContexts,
          ...(budgetTruncated ? { budgetTruncated: true, omittedCount } : {}),
        };
      },
    },
  };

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
      const operation = String(args.operation ?? "");
      const selected = operations[operation];
      if (!selected) {
        return {
          content: JSON.stringify({
            success: false,
            error: `不支持的 operation: ${operation}`,
          }),
        };
      }
      const input = (args.input as Record<string, unknown> | undefined) ?? {};
      const missing = (selected.required ?? []).filter(key => {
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

      const payload = await selected.execute(input, {
        toolCallId: "",
        toolName: "vibe_learning_query",
        source: "vibe-learning",
        ...context,
        databaseName: mainDbName,
      });
      const origin = { projectId, databaseName: mainDbName };
      const enrichedPayload: OperationPayload = {
        ...(enrichWithCitations(payload, origin) as OperationPayload),
        ...origin,
      };
      const baseSerialized = JSON.stringify(enrichedPayload);
      if (baseSerialized.length >= LARGE_TOOL_RESULT_CHARS) {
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
        ...(hasFailure(payload) ? { metadata: { isError: true } } : {}),
        content: serialized,
      };
    },
  };
};
