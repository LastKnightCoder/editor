import { promises as fs } from "fs";
import log from "electron-log";
import databaseModule from "../database";
import VibeLearningResourceTable from "../tables/vibe-learning-resource";
import vibeLearningDBManager, { computeResourceContentHash } from "../vibe-learning-db";
import { readMarkdownLines } from "../vibe-learning-resource-read-utils";
import {
  compactMarkdownOutline,
  extractMarkdownOutline,
  type MarkdownOutlineResult,
} from "../../utils/markdown-outline";
import { getAbsoluteMarkdownPath, checkMarkdownExists } from "./markdown-store";
import {
  clampRange,
  LONG_READ_PREVIEW_CHARS,
  LONG_READ_PREVIEW_LINES,
  MAX_RESOURCE_READ_CHARS,
  MAX_TOOL_READ_CHARS,
} from "./utils";
import type { VLResourceCardSummary, VLResourceOutlineItem } from "@/types/vibe-learning";
import {
  MAX_READER_CHARS,
  type VLResourceDocumentRequest,
  type VLResourceDocumentResult,
} from "../../../../shared/vibe-learning-reading";
import { parseMarkdownWithPositions } from "../../services/content-conversion";

const MAX_HIT_CONTEXT_RADIUS = 3;

export async function readResourceDocument(
  params: VLResourceDocumentRequest,
  signal?: AbortSignal
): Promise<VLResourceDocumentResult> {
  const result = await readResourceRange({
    ...params,
    startOffset: 0,
    endOffset: MAX_READER_CHARS,
    maxChars: MAX_READER_CHARS,
  });
  signal?.throwIfAborted();
  if (!result.success || result.content === undefined)
    return { success: false, error: result.error || "读取资料失败" };
  const source = result.content;
  const parsed = await parseMarkdownWithPositions(source, signal);
  signal?.throwIfAborted();
  return {
    success: true,
    source,
    ...parsed,
    truncated: (result.totalChars ?? source.length) > source.length,
  };
}

/**
 * 根据资源名称查找资源
 */
export async function findResourceByName(
  mainDbName: string,
  projectId: number,
  resourceName: string,
  allowedResourceIds?: number[]
): Promise<{
  id: number;
  markdownPath: string | null;
  name: string;
} | null> {
  const db = databaseModule.getDatabase(mainDbName);

  if (!db) {
    return null;
  }

  const allowedSet = allowedResourceIds !== undefined ? new Set(allowedResourceIds) : null;
  if (allowedSet && allowedSet.size === 0) {
    return null;
  }

  const resources = VibeLearningResourceTable.getResourcesByProjectId(db, projectId).filter(
    resource => !allowedSet || allowedSet.has(resource.id)
  );

  // 精确匹配或模糊匹配
  const exactMatch = resources.find(r => r.name === resourceName);
  if (exactMatch) {
    return {
      id: exactMatch.id,
      markdownPath: exactMatch.markdownPath,
      name: exactMatch.name,
    };
  }

  // 模糊匹配：忽略大小写和扩展名
  const normalizedName = resourceName.toLowerCase().replace(/\.[^.]+$/, "");
  const fuzzyMatch = resources.find(r => {
    const rName = r.name.toLowerCase().replace(/\.[^.]+$/, "");
    return rName === normalizedName || rName.includes(normalizedName);
  });

  if (fuzzyMatch) {
    return {
      id: fuzzyMatch.id,
      markdownPath: fuzzyMatch.markdownPath,
      name: fuzzyMatch.name,
    };
  }

  return null;
}

export async function resolveResource(params: {
  mainDbName: string;
  projectId: number;
  resourceId?: number;
  resourceName?: string;
  allowedResourceIds?: number[];
}): Promise<{
  id: number;
  markdownPath: string | null;
  name: string;
} | null> {
  const db = databaseModule.getDatabase(params.mainDbName);
  if (!db) {
    return null;
  }

  const allowedSet =
    params.allowedResourceIds !== undefined ? new Set(params.allowedResourceIds) : null;
  if (allowedSet && allowedSet.size === 0) {
    return null;
  }

  if (typeof params.resourceId === "number") {
    if (allowedSet && !allowedSet.has(params.resourceId)) {
      return null;
    }
    const resource = VibeLearningResourceTable.getResourceById(db, params.resourceId);
    if (resource && resource.projectId === params.projectId) {
      return {
        id: resource.id,
        markdownPath: resource.markdownPath,
        name: resource.name,
      };
    }
  }

  if (params.resourceName) {
    return findResourceByName(
      params.mainDbName,
      params.projectId,
      params.resourceName,
      params.allowedResourceIds
    );
  }

  return null;
}

export async function resolveReadableMarkdown(params: {
  mainDbName: string;
  projectId: number;
  resourceId?: number;
  resourceName?: string;
  allowedResourceIds?: number[];
}): Promise<{
  resource: {
    id: number;
    markdownPath: string;
    name: string;
  };
  absolutePath: string;
}> {
  const resource = await resolveResource(params);
  const label = params.resourceId ?? params.resourceName ?? "unknown";

  if (!resource) {
    throw new Error(`未找到资源 "${label}"`);
  }

  if (!resource.markdownPath) {
    throw new Error(`资源 "${resource.name}" 尚未转换为 Markdown`);
  }

  const absolutePath = getAbsoluteMarkdownPath(resource.markdownPath, params.mainDbName);
  const exists = await checkMarkdownExists(resource.markdownPath, params.mainDbName);
  if (!exists) {
    throw new Error("Markdown 文件不存在，可能需要重新转换");
  }

  return {
    resource: {
      id: resource.id,
      markdownPath: resource.markdownPath,
      name: resource.name,
    },
    absolutePath,
  };
}

export async function readMarkdownContent(params: {
  projectId: number;
  resourceId?: number;
  resourceName?: string;
  mainDbName: string;
  allowedResourceIds?: number[];
}): Promise<{
  success: boolean;
  content?: string;
  totalLines?: number;
  totalChars?: number;
  truncated?: boolean;
  outline?: MarkdownOutlineResult;
  resourceId?: number;
  resourceName?: string;
  error?: string;
}> {
  const { projectId, resourceId, resourceName, mainDbName, allowedResourceIds } = params;

  try {
    const { resource, absolutePath } = await resolveReadableMarkdown({
      mainDbName,
      projectId,
      resourceId,
      resourceName,
      allowedResourceIds,
    });

    const content = await fs.readFile(absolutePath, "utf-8");
    const lines = content.split("\n");
    const totalChars = content.length;

    if (totalChars <= MAX_TOOL_READ_CHARS) {
      return {
        success: true,
        content,
        totalLines: lines.length,
        totalChars,
        truncated: false,
        resourceId: resource.id,
        resourceName: resource.name,
      };
    }

    const fullOutline = extractMarkdownOutline(content);
    const compactOutline = compactMarkdownOutline(fullOutline, { maxSections: 60 });
    const previewLines = lines.slice(0, LONG_READ_PREVIEW_LINES).join("\n");
    const preview =
      previewLines.length > LONG_READ_PREVIEW_CHARS
        ? previewLines.slice(0, LONG_READ_PREVIEW_CHARS)
        : previewLines;

    return {
      success: true,
      content:
        preview +
        `\n\n... [全文共 ${lines.length} 行 / ${totalChars} 字符，已返回目录大纲与开头预览。请结合 outline 中的 startLine/endLine 使用 read_lines 按章节分段读取]`,
      totalLines: lines.length,
      totalChars,
      truncated: true,
      outline: compactOutline,
      resourceId: resource.id,
      resourceName: resource.name,
    };
  } catch (error) {
    log.error(`[VibeLearningIndexQueue] Error reading markdown: ${error}`);
    return {
      success: false,
      error: `读取失败: ${(error as Error).message}`,
    };
  }
}

export async function readMarkdownRange(params: {
  projectId: number;
  resourceName: string;
  mainDbName: string;
  startLine: number;
  endLine: number;
}): Promise<{
  success: boolean;
  content?: string;
  startLine?: number;
  endLine?: number;
  totalLines?: number;
  resourceName?: string;
  error?: string;
}> {
  const { projectId, resourceName, mainDbName, startLine, endLine } = params;
  return readResourceLines({
    mainDbName,
    projectId,
    resourceName,
    startLine,
    endLine,
    maxChars: MAX_RESOURCE_READ_CHARS,
  });
}

export async function readResourceLines(params: {
  projectId: number;
  resourceId?: number;
  resourceName?: string;
  mainDbName: string;
  startLine: number;
  endLine: number;
  allowedResourceIds?: number[];
  maxChars?: number;
}): Promise<{
  success: boolean;
  content?: string;
  resourceId?: number;
  resourceName?: string;
  startLine?: number;
  endLine?: number;
  totalLines?: number;
  truncated?: boolean;
  startOffset?: number;
  endOffset?: number;
  partialLine?: boolean;
  nextLine?: number;
  nextOffset?: number;
  error?: string;
}> {
  const { startLine, endLine } = params;

  try {
    const { resource, absolutePath } = await resolveReadableMarkdown({
      mainDbName: params.mainDbName,
      projectId: params.projectId,
      resourceId: params.resourceId,
      resourceName: params.resourceName,
      allowedResourceIds: params.allowedResourceIds,
    });
    const requestedStartLine = Math.max(1, Math.floor(startLine));
    const requestedEndLine = Math.max(requestedStartLine, Math.floor(endLine));
    const range = await readMarkdownLines(absolutePath, {
      startLine: requestedStartLine,
      endLine: requestedEndLine,
      maxChars: params.maxChars ?? MAX_RESOURCE_READ_CHARS,
    });

    return {
      success: true,
      resourceId: resource.id,
      resourceName: resource.name,
      ...range,
    };
  } catch (error) {
    log.error(`[VibeLearningIndexQueue] Error reading resource lines: ${error}`);
    return {
      success: false,
      error: `读取失败: ${(error as Error).message}`,
    };
  }
}

export async function readResourceRange(params: {
  projectId: number;
  resourceId?: number;
  resourceName?: string;
  mainDbName: string;
  startOffset: number;
  endOffset: number;
  allowedResourceIds?: number[];
  maxChars?: number;
}): Promise<{
  success: boolean;
  content?: string;
  resourceId?: number;
  resourceName?: string;
  startOffset?: number;
  endOffset?: number;
  totalChars?: number;
  truncated?: boolean;
  error?: string;
}> {
  try {
    const { resource, absolutePath } = await resolveReadableMarkdown({
      mainDbName: params.mainDbName,
      projectId: params.projectId,
      resourceId: params.resourceId,
      resourceName: params.resourceName,
      allowedResourceIds: params.allowedResourceIds,
    });
    const content = await fs.readFile(absolutePath, "utf-8");
    const range = clampRange(params.startOffset, params.endOffset, content.length, params.maxChars);

    return {
      success: true,
      resourceId: resource.id,
      resourceName: resource.name,
      startOffset: range.start,
      endOffset: range.end,
      totalChars: content.length,
      truncated: range.truncated,
      content: content.slice(range.start, range.end),
    };
  } catch (error) {
    log.error(`[VibeLearningIndexQueue] Error reading resource range: ${error}`);
    return {
      success: false,
      error: `读取失败: ${(error as Error).message}`,
    };
  }
}

export async function readSearchHitContext(params: {
  projectId: number;
  resourceName: string;
  mainDbName: string;
  chunkIndex: number;
  radius?: number;
}): Promise<{
  success: boolean;
  resourceName?: string;
  chunkIndex?: number;
  startChunkIndex?: number;
  endChunkIndex?: number;
  chunkStartLine?: number;
  chunkEndLine?: number;
  startOffset?: number;
  endOffset?: number;
  content?: string;
  error?: string;
}> {
  const { projectId, resourceName, mainDbName, chunkIndex } = params;
  const radius = Math.min(MAX_HIT_CONTEXT_RADIUS, Math.max(1, Math.floor(params.radius || 1)));

  try {
    const { resource, absolutePath } = await resolveReadableMarkdown({
      mainDbName,
      projectId,
      resourceName,
    });
    const content = await fs.readFile(absolutePath, "utf-8");
    const chunks = vibeLearningDBManager.getIndexedChunks(mainDbName, projectId, resource.id);
    const targetIndex = chunks.findIndex(chunk => chunk.chunkIndex === chunkIndex);
    if (targetIndex < 0) throw new Error("原索引块不存在，请重新搜索资料");
    const startChunkIndex = Math.max(0, targetIndex - radius);
    const endChunkIndex = Math.min(chunks.length - 1, targetIndex + radius);
    const selected = chunks.slice(startChunkIndex, endChunkIndex + 1);

    return {
      success: true,
      resourceName: resource.name,
      chunkIndex,
      startChunkIndex: selected[0]?.chunkIndex,
      endChunkIndex: selected[selected.length - 1]?.chunkIndex,
      chunkStartLine: selected[0]?.startLine,
      chunkEndLine: selected[selected.length - 1]?.endLine,
      startOffset: selected[0]?.startOffset,
      endOffset: selected[selected.length - 1]?.endOffset,
      content:
        selected[0]?.startOffset !== undefined &&
        selected[selected.length - 1]?.endOffset !== undefined
          ? content.slice(selected[0].startOffset, selected[selected.length - 1].endOffset)
          : selected.map(chunk => chunk.text).join("\n\n---\n\n"),
    };
  } catch (error) {
    log.error(`[VibeLearningIndexQueue] Error reading search hit context: ${error}`);
    return {
      success: false,
      error: `读取命中上下文失败: ${(error as Error).message}`,
    };
  }
}

/** 获取项目内资料的结构大纲（优先读索引库缓存，存量旧资料按需解析并回填） */
export async function getResourceOutlines(params: {
  projectId: number;
  mainDbName: string;
  resourceIds?: number[];
  allowedResourceIds?: number[];
  maxDepth?: number;
  maxSections?: number;
  startSection?: number;
}): Promise<{
  success: boolean;
  totalChars: number;
  statsComplete?: boolean;
  resources: VLResourceOutlineItem[];
  error?: string;
}> {
  try {
    const db = databaseModule.getDatabase(params.mainDbName);
    if (!db) {
      return { success: false, totalChars: 0, resources: [], error: "Database not found" };
    }

    const allowedSet =
      params.allowedResourceIds !== undefined ? new Set(params.allowedResourceIds) : null;
    if (allowedSet && allowedSet.size === 0) {
      return { success: true, totalChars: 0, resources: [] };
    }
    const requestedSet = params.resourceIds !== undefined ? new Set(params.resourceIds) : null;
    if (requestedSet && requestedSet.size === 0) {
      return { success: true, totalChars: 0, resources: [] };
    }

    const scopedResources = VibeLearningResourceTable.getResourcesByProjectId(
      db,
      params.projectId
    ).filter(
      resource =>
        (!allowedSet || allowedSet.has(resource.id)) &&
        (!requestedSet || requestedSet.has(resource.id))
    );

    const candidates = scopedResources.filter(resource => Boolean(resource.markdownPath));

    if (candidates.length === 0) {
      return { success: true, totalChars: 0, resources: [] };
    }

    const cached = vibeLearningDBManager.getResourceOutlines(
      params.mainDbName,
      params.projectId,
      candidates.map(r => r.id)
    );
    const cachedCards = vibeLearningDBManager.getResourceCards(
      params.mainDbName,
      params.projectId,
      candidates.map(r => r.id)
    );

    const items: VLResourceOutlineItem[] = [];
    let totalChars = 0;

    for (const resource of candidates) {
      const snapshot = cached.get(resource.id);
      let outline = snapshot?.outline;
      if (!resource.markdownPath) continue;
      const absolutePath = getAbsoluteMarkdownPath(resource.markdownPath, params.mainDbName);
      const stat = await fs.stat(absolutePath);
      const fingerprint = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
      if (!outline || !outline.contentHash || outline.sourceFingerprint !== fingerprint) {
        const content = await fs.readFile(absolutePath, "utf-8");
        const afterRead = await fs.stat(absolutePath);
        if (`${afterRead.size}:${afterRead.mtimeMs}:${afterRead.ctimeMs}` !== fingerprint) {
          throw new Error("资料已更新，请重新获取大纲");
        }
        outline = {
          ...extractMarkdownOutline(content),
          sourceFingerprint: fingerprint,
          contentHash: computeResourceContentHash(content),
        };
        const saved = vibeLearningDBManager.upsertResourceOutline(
          params.mainDbName,
          params.projectId,
          resource.id,
          outline,
          snapshot?.serialized ?? null
        );
        if (!saved) {
          const current = vibeLearningDBManager
            .getResourceOutlines(params.mainDbName, params.projectId, [resource.id])
            .get(resource.id)?.outline;
          if (!current || current.sourceFingerprint !== fingerprint) {
            throw new Error("索引已更新，请重新获取大纲");
          }
          outline = current;
        }
      }
      if (!outline) continue;
      const compacted = compactMarkdownOutline(outline, {
        maxDepth: params.maxDepth,
        maxSections: params.maxSections,
        startSection: params.startSection,
      });
      totalChars += compacted.totalChars;
      const cachedCard = cachedCards.get(resource.id);
      const card = cachedCard?.contentHash === outline.contentHash ? cachedCard : undefined;
      items.push({
        resourceId: resource.id,
        resourceName: resource.name,
        resourceType: resource.resourceType,
        totalLines: compacted.totalLines,
        totalChars: compacted.totalChars,
        mode: compacted.mode,
        sections: compacted.sections,
        ...(compacted.truncated ? { truncated: true } : {}),
        ...(compacted.nextSection !== undefined ? { nextSection: compacted.nextSection } : {}),
        ...(card?.summary ? { summary: card.summary } : {}),
        ...(card?.keywords.length ? { keywords: card.keywords } : {}),
      });
    }

    return {
      success: true,
      totalChars,
      statsComplete: items.length === scopedResources.length,
      resources: items,
    };
  } catch (error) {
    log.error(`[VibeLearningIndexQueue] Error getting resource outlines: ${error}`);
    return {
      success: false,
      totalChars: 0,
      resources: [],
      error: `获取资料大纲失败: ${(error as Error).message}`,
    };
  }
}

/** 快速读取项目内资料的轻量名片与已缓存规模统计（纯本地索引库查询，不读磁盘原文） */
export async function getResourceCards(params: {
  projectId: number;
  mainDbName: string;
  resourceIds?: number[];
  allowedResourceIds?: number[];
}): Promise<{
  success: boolean;
  cards: VLResourceCardSummary[];
  error?: string;
}> {
  try {
    const db = databaseModule.getDatabase(params.mainDbName);
    if (!db) {
      return { success: false, cards: [], error: "Database not found" };
    }

    const allowedSet =
      params.allowedResourceIds !== undefined ? new Set(params.allowedResourceIds) : null;
    if (allowedSet && allowedSet.size === 0) {
      return { success: true, cards: [] };
    }
    const requestedSet = params.resourceIds !== undefined ? new Set(params.resourceIds) : null;
    if (requestedSet && requestedSet.size === 0) {
      return { success: true, cards: [] };
    }

    const ids = VibeLearningResourceTable.getResourcesByProjectId(db, params.projectId)
      .filter(
        resource =>
          Boolean(resource.markdownPath) &&
          (!allowedSet || allowedSet.has(resource.id)) &&
          (!requestedSet || requestedSet.has(resource.id))
      )
      .map(resource => resource.id);

    if (ids.length === 0) {
      return { success: true, cards: [] };
    }

    const cardMap = vibeLearningDBManager.getResourceCards(
      params.mainDbName,
      params.projectId,
      ids
    );
    const outlineMap = vibeLearningDBManager.getResourceOutlines(
      params.mainDbName,
      params.projectId,
      ids
    );

    const cards: VLResourceCardSummary[] = [];
    for (const resourceId of ids) {
      const card = cardMap.get(resourceId);
      const outline = outlineMap.get(resourceId)?.outline;
      if (!card && !outline) continue;
      cards.push({
        resourceId,
        ...(card?.summary ? { summary: card.summary } : {}),
        ...(card?.keywords.length ? { keywords: card.keywords } : {}),
        ...(outline ? { totalLines: outline.totalLines, totalChars: outline.totalChars } : {}),
      });
    }

    return { success: true, cards };
  } catch (error) {
    log.error(`[VibeLearningIndexQueue] Error getting resource cards: ${error}`);
    return {
      success: false,
      cards: [],
      error: `获取资料名片失败: ${(error as Error).message}`,
    };
  }
}
