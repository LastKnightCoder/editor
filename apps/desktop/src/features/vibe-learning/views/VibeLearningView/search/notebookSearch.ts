import type { VLResource } from "@/types/vibe-learning";
import type { VLCitationTarget } from "@/utils/vlCitation";
import type { NotebookChatScope } from "../useNotebookChatScope";

export type NotebookSearchMode = "grep" | "semantic";
export type NotebookSearchScopeMode = "scoped" | "all";

export interface NotebookSearchHit {
  id: string;
  mode: NotebookSearchMode;
  resourceId: number;
  resourceName: string;
  headingPath?: string;
  lineNumber?: number;
  endLine?: number;
  startOffset?: number;
  endOffset?: number;
  timeMs?: number;
  preview: string;
  matchedText?: string;
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

const TRANSCRIPT_TIMESTAMP_RE = /\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2}(?:\.\d+)?)\]/;

/**
 * 从音视频转录文本片段中提取首个 `[MM:SS]` 或 `[HH:MM:SS]` 时间戳（毫秒）。
 * 供精确 grep 与语义混合命中在音视频资料上自动携带 seek 坐标。
 */
export function extractTranscriptTimeMs(text: string): number | undefined {
  const match = TRANSCRIPT_TIMESTAMP_RE.exec(text);
  if (!match) return undefined;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) {
    return undefined;
  }
  return Math.round(((hours * 60 + minutes) * 60 + seconds) * 1000);
}

export function isMediaResourceType(resource?: Pick<VLResource, "resourceType">): boolean {
  return resource?.resourceType === "video" || resource?.resourceType === "audio";
}

export function resolveEffectiveSearchScope(
  scope: Pick<
    NotebookChatScope,
    "readyResources" | "selectedResourceIds" | "isScoped" | "isEmptySelection"
  >,
  scopeMode: NotebookSearchScopeMode
): {
  resourceIds: number[] | undefined;
  count: number;
  total: number;
  effectiveMode: NotebookSearchScopeMode;
  fellBackToAll: boolean;
} {
  const total = scope.readyResources.length;
  if (scopeMode === "all" || !scope.isScoped) {
    return {
      resourceIds: undefined,
      count: total,
      total,
      effectiveMode: "all",
      fellBackToAll: false,
    };
  }
  if (scope.isEmptySelection) {
    return {
      resourceIds: undefined,
      count: total,
      total,
      effectiveMode: "all",
      fellBackToAll: true,
    };
  }
  return {
    resourceIds: scope.selectedResourceIds,
    count: scope.selectedResourceIds.length,
    total,
    effectiveMode: "scoped",
    fellBackToAll: false,
  };
}

export function buildSearchCitationTarget(params: {
  hit: NotebookSearchHit;
  mainDbName: string;
  projectId: number;
}): VLCitationTarget {
  const { hit, mainDbName, projectId } = params;
  return {
    databaseName: mainDbName.replace(/\.db$/, ""),
    projectId,
    resourceId: hit.resourceId,
    resourceName: hit.resourceName,
    ...(typeof hit.lineNumber === "number" ? { startLine: hit.lineNumber } : {}),
    ...(typeof hit.endLine === "number" ? { endLine: hit.endLine } : {}),
    ...(typeof hit.startOffset === "number" ? { startOffset: hit.startOffset } : {}),
    ...(typeof hit.endOffset === "number" ? { endOffset: hit.endOffset } : {}),
    ...(typeof hit.timeMs === "number" ? { timeMs: hit.timeMs } : {}),
    previewText: hit.matchedText || hit.preview,
  };
}

/** 高亮后端已确认的字面命中，不在渲染线程重新执行用户正则。 */
export function splitHighlightSegments(
  text: string,
  matchedText: string | undefined
): HighlightSegment[] {
  if (!matchedText || !text) return [{ text, match: false }];

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const index = text.indexOf(matchedText, cursor);
    if (index < 0) break;
    if (index > cursor) {
      segments.push({ text: text.slice(cursor, index), match: false });
    }
    segments.push({ text: matchedText, match: true });
    cursor = index + matchedText.length;
  }

  if (segments.length === 0) return [{ text, match: false }];
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: false });
  }
  return segments;
}
