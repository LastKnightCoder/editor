export interface VLCitationTarget {
  databaseName?: string;
  projectId?: number;
  resourceId: number;
  resourceName?: string;
  startLine?: number;
  endLine?: number;
  startOffset?: number;
  endOffset?: number;
  timeMs?: number;
  previewText?: string;
  label?: string;
}

const sanitizeVLCitationText = (text: string, maxLen = 80): string =>
  text
    .replace(/\[/g, "（")
    .replace(/\]/g, "）")
    .replace(/\{/g, "（")
    .replace(/\}/g, "）")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen)
    .replace(/\|/g, "\\|");

export const formatVLCitationTime = (timeMs: number): string => {
  const totalSeconds = Math.max(0, Math.floor(timeMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
};

export const formatVLCitationLocation = (target: {
  startLine?: number;
  endLine?: number;
  timeMs?: number;
}): string | undefined => {
  if (typeof target.timeMs === "number" && Number.isFinite(target.timeMs) && target.timeMs >= 0) {
    return formatVLCitationTime(target.timeMs);
  }
  if (
    typeof target.startLine === "number" &&
    Number.isFinite(target.startLine) &&
    target.startLine > 0
  ) {
    if (
      typeof target.endLine === "number" &&
      Number.isFinite(target.endLine) &&
      target.endLine > target.startLine
    ) {
      return `L${target.startLine}–${target.endLine}`;
    }
    return `L${target.startLine}`;
  }
  return undefined;
};

export const parseVLCitationLabel = (
  rawLabel: string
): { label: string; previewText: string } | null => {
  const trimmed = rawLabel.trim();
  if (!trimmed) return null;
  const wideSeparator = trimmed.indexOf("｜");
  const sepIndex = wideSeparator >= 0 ? wideSeparator : trimmed.search(/(?<!\\)\|/);
  const unescape = (value: string) => value.replace(/\\\|/g, "|");
  if (sepIndex > 0) {
    const label = unescape(trimmed.slice(0, sepIndex).trim());
    const previewText = unescape(trimmed.slice(sepIndex + 1).trim());
    return {
      label: label || previewText,
      previewText: previewText || label,
    };
  }
  return {
    label: unescape(trimmed),
    previewText: unescape(trimmed),
  };
};

/** 构造可供模型直接复用的 :vlref[...] 指令片段 */
export const buildVLCitationDirective = (params: {
  databaseName?: string;
  projectId?: number;
  resourceId: number;
  resourceName?: string;
  startLine?: number;
  endLine?: number;
  startOffset?: number;
  endOffset?: number;
  timeMs?: number;
  snippet?: string;
}): string => {
  const loc = formatVLCitationLocation(params);
  const head = sanitizeVLCitationText(
    [params.resourceName?.replace(/\.[^.]+$/, ""), loc].filter(Boolean).join(" ") ||
      `资料 ${params.resourceId}`,
    36
  );
  const preview = params.snippet ? sanitizeVLCitationText(params.snippet, 64) : "";
  const label = preview ? `${head}｜${preview}` : head;

  const attrs: string[] = [`resourceId=${params.resourceId}`];
  if (params.databaseName) attrs.push(`databaseName=${encodeURIComponent(params.databaseName)}`);
  if (params.projectId) attrs.push(`projectId=${params.projectId}`);
  if (typeof params.startLine === "number" && params.startLine > 0) {
    attrs.push(`startLine=${Math.floor(params.startLine)}`);
  }
  if (typeof params.endLine === "number" && params.endLine > 0) {
    attrs.push(`endLine=${Math.floor(params.endLine)}`);
  }
  if (typeof params.startOffset === "number" && params.startOffset >= 0) {
    attrs.push(`startOffset=${Math.floor(params.startOffset)}`);
  }
  if (typeof params.endOffset === "number" && params.endOffset >= 0) {
    attrs.push(`endOffset=${Math.floor(params.endOffset)}`);
  }
  if (typeof params.timeMs === "number" && params.timeMs >= 0) {
    attrs.push(`timeMs=${Math.floor(params.timeMs)}`);
  }

  return `:vlref[${label}]{${attrs.join(" ")}}`;
};

/** 转录 Markdown 与纯文本预览共用的时间坐标。 */
export function parseVLCitationTime(text: string): number | undefined {
  const match = text.match(/(?:\[|（)(\d{1,3}):(\d{2})(?::(\d{2}))?(?:\]|）)/);
  if (!match) return undefined;
  const hours = match[3] ? Number(match[1]) : 0;
  const minutes = Number(match[3] ? match[2] : match[1]);
  const seconds = Number(match[3] ?? match[2]);
  return ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

export function citationTargetFromResult(
  item: Record<string, unknown>,
  origin: { databaseName: string; projectId: number }
): VLCitationTarget | null {
  if (
    item.success === false ||
    typeof item.resourceId !== "number" ||
    !Number.isSafeInteger(item.resourceId) ||
    item.resourceId <= 0
  )
    return null;
  const integer = (value: unknown, min: number) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= min ? value : undefined;
  const snippet = [item.preview, item.displayContent, item.content, item.matchedText].find(
    value => typeof value === "string" && value.trim()
  );
  const previewText =
    typeof snippet === "string" ? snippet.replace(/\s+/g, " ").trim().slice(0, 240) : undefined;
  const startLine =
    integer(item.chunkStartLine, 1) ?? integer(item.startLine, 1) ?? integer(item.lineNumber, 1);
  return {
    ...origin,
    resourceId: item.resourceId,
    resourceName: typeof item.resourceName === "string" ? item.resourceName : undefined,
    startLine,
    endLine: integer(item.chunkEndLine, 1) ?? integer(item.endLine, 1) ?? startLine,
    startOffset: integer(item.startOffset, 0),
    endOffset: integer(item.endOffset, 0),
    timeMs: integer(item.timeMs, 0) ?? (previewText ? parseVLCitationTime(previewText) : undefined),
    previewText,
  };
}
