import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkDirective from "remark-directive";
import { parseDirectiveInteger } from "@tau/shared/markdown-directives";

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
  /** PDF 原件页码（1-based） */
  page?: number;
  /** 关联的 pdf_annotations 记录 ID */
  annotationId?: number;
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
  page?: number;
}): string | undefined => {
  if (typeof target.timeMs === "number" && Number.isFinite(target.timeMs) && target.timeMs >= 0) {
    return formatVLCitationTime(target.timeMs);
  }
  if (typeof target.page === "number" && Number.isFinite(target.page) && target.page > 0) {
    return `P${Math.floor(target.page)}`;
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
  const separators: { wide?: number; narrow?: number } = {};
  for (let index = 0; index < trimmed.length; index++) {
    if (trimmed[index] === "\\") {
      index++;
      continue;
    }
    if (trimmed[index] === "｜") separators.wide ??= index;
    if (trimmed[index] === "|") separators.narrow ??= index;
  }
  const sepIndex = separators.wide ?? separators.narrow ?? -1;
  const unescape = (value: string) => value.replace(/\\([\\[\]{}|｜*_`<>&])/g, "$1");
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
  page?: number;
  annotationId?: number;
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
  if (typeof params.page === "number" && params.page > 0) {
    attrs.push(`page=${Math.floor(params.page)}`);
  }
  if (typeof params.annotationId === "number" && params.annotationId > 0) {
    attrs.push(`annotationId=${Math.floor(params.annotationId)}`);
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

export const VL_CITATION_DIRECTIVE_REGEX =
  /:vlref\[((?:\\[\s\S]|[^\\\]])+)\]\{((?:"[^"]*"|'[^']*'|[^}"'])*)\}/g;

const parseOptionalPositiveInt = (value: string | undefined) => parseDirectiveInteger(value, 1);
const parseOptionalNonNegativeInt = (value: string | undefined) => parseDirectiveInteger(value, 0);

const parseDirectiveAttrs = (raw: string): Record<string, string> => {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(raw)) !== null) {
    attrs[match[1]] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return attrs;
};

const safeDecodeURIComponent = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** 解析单条 :vlref[短标签｜摘要]{resourceId=... ...} 指令为结构化目标 */
export function parseVLCitationDirective(
  raw: string,
  fallbackOrigin?: { databaseName?: string; projectId?: number }
): VLCitationTarget | null {
  const trimmed = raw.trim();
  const match = new RegExp(`^${VL_CITATION_DIRECTIVE_REGEX.source}$`).exec(trimmed);
  if (!match) return null;

  const parsedLabel = parseVLCitationLabel(match[1]);
  const attrs = parseDirectiveAttrs(match[2]);
  const resourceId = parseOptionalPositiveInt(attrs.resourceId);
  if (!resourceId) return null;

  const databaseName = safeDecodeURIComponent(attrs.databaseName) || fallbackOrigin?.databaseName;
  const parsedProjectId = parseOptionalPositiveInt(attrs.projectId);
  if (attrs.projectId !== undefined && parsedProjectId === undefined) return null;
  const projectId = parsedProjectId ?? fallbackOrigin?.projectId;
  const startLine = parseOptionalPositiveInt(attrs.startLine);
  const endLine = parseOptionalPositiveInt(attrs.endLine);
  const startOffset = parseOptionalNonNegativeInt(attrs.startOffset);
  const endOffset = parseOptionalNonNegativeInt(attrs.endOffset);
  const timeMs = parseOptionalNonNegativeInt(attrs.timeMs);
  const page = parseOptionalPositiveInt(attrs.page);
  const annotationId = parseOptionalPositiveInt(attrs.annotationId);

  const label = parsedLabel?.label?.trim() || undefined;
  const previewText =
    parsedLabel?.previewText && parsedLabel.previewText !== label
      ? parsedLabel.previewText.trim()
      : label;

  return {
    ...(databaseName ? { databaseName } : {}),
    ...(projectId ? { projectId } : {}),
    resourceId,
    ...(attrs.resourceName ? { resourceName: safeDecodeURIComponent(attrs.resourceName) } : {}),
    ...(startLine !== undefined ? { startLine } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(startOffset !== undefined ? { startOffset } : {}),
    ...(endOffset !== undefined ? { endOffset } : {}),
    ...(timeMs !== undefined ? { timeMs } : {}),
    ...(page !== undefined ? { page } : {}),
    ...(annotationId !== undefined ? { annotationId } : {}),
    ...(label ? { label } : {}),
    ...(previewText ? { previewText } : {}),
  };
}

/** 将结构化引用重新序列化为规范的 :vlref[...]{...} 指令 */
export function formatVLCitationDirective(target: VLCitationTarget): string {
  const loc = formatVLCitationLocation(target);
  const fallbackHead =
    [target.resourceName?.replace(/\.[^.]+$/, ""), loc].filter(Boolean).join(" ") ||
    `资料 ${target.resourceId}`;
  const escapeLabel = (value: string) => value.replace(/[\\[\]{}|｜*_`<>&]/g, "\\$&");
  const head = escapeLabel(target.label || fallbackHead);
  const preview =
    target.previewText && target.previewText !== target.label
      ? escapeLabel(target.previewText)
      : "";
  const label = preview ? `${head}｜${preview}` : head;

  const attrs: string[] = [`resourceId=${Math.floor(target.resourceId)}`];
  if (target.resourceName) attrs.push(`resourceName=${encodeURIComponent(target.resourceName)}`);
  if (target.databaseName) attrs.push(`databaseName=${encodeURIComponent(target.databaseName)}`);
  if (typeof target.projectId === "number" && target.projectId > 0) {
    attrs.push(`projectId=${Math.floor(target.projectId)}`);
  }
  if (typeof target.startLine === "number" && target.startLine > 0) {
    attrs.push(`startLine=${Math.floor(target.startLine)}`);
  }
  if (typeof target.endLine === "number" && target.endLine > 0) {
    attrs.push(`endLine=${Math.floor(target.endLine)}`);
  }
  if (typeof target.startOffset === "number" && target.startOffset >= 0) {
    attrs.push(`startOffset=${Math.floor(target.startOffset)}`);
  }
  if (typeof target.endOffset === "number" && target.endOffset >= 0) {
    attrs.push(`endOffset=${Math.floor(target.endOffset)}`);
  }
  if (typeof target.timeMs === "number" && target.timeMs >= 0) {
    attrs.push(`timeMs=${Math.floor(target.timeMs)}`);
  }
  if (typeof target.page === "number" && target.page > 0) {
    attrs.push(`page=${Math.floor(target.page)}`);
  }
  if (typeof target.annotationId === "number" && target.annotationId > 0) {
    attrs.push(`annotationId=${Math.floor(target.annotationId)}`);
  }

  return `:vlref[${label}]{${attrs.join(" ")}}`;
}

/** 剥离文本中的 :vlref[...] 指令（用于导图或测验解析去重） */
export function stripVLCitationDirectives(text: string): string {
  // 行首缩进承载 Markdown 列表层级，只压缩正文中的连续空格。
  return text
    .replace(VL_CITATION_DIRECTIVE_REGEX, "")
    .replace(/(\S)[ \t]{2,}/g, "$1 ")
    .replace(/[ \t]+([，。；：！？,.;:!?])/g, "$1")
    .trim();
}

/** 从自由文本中提取所有合法的 :vlref[...] 引用 */
export function extractVLCitationsFromText(
  text: string,
  options?: {
    allowedResourceIds?: readonly number[];
    databaseName?: string;
    projectId?: number;
  }
): VLCitationTarget[] {
  const results: VLCitationTarget[] = [];
  const regex = new RegExp(VL_CITATION_DIRECTIVE_REGEX.source, "g");
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const parsed = parseVLCitationDirective(match[0], {
      databaseName: options?.databaseName,
      projectId: options?.projectId,
    });
    if (!parsed) continue;
    if (!isVLCitationInScope(parsed, options ?? {})) continue;
    results.push({
      ...parsed,
      ...(options?.databaseName ? { databaseName: options.databaseName } : {}),
      ...(options?.projectId ? { projectId: options.projectId } : {}),
    });
  }
  return results;
}

export interface VLCitationScope {
  allowedResourceIds?: readonly number[];
  databaseName?: string;
  projectId?: number;
}

/** 显式身份冲突必须拒绝，不能通过补齐来源把引用绑定到另一份资料。 */
export function isVLCitationInScope(target: VLCitationTarget, scope: VLCitationScope): boolean {
  return (
    (scope.allowedResourceIds === undefined ||
      scope.allowedResourceIds.includes(target.resourceId)) &&
    (!target.databaseName ||
      !scope.databaseName ||
      target.databaseName.replace(/\.db$/, "") === scope.databaseName.replace(/\.db$/, "")) &&
    (target.projectId === undefined ||
      scope.projectId === undefined ||
      target.projectId === scope.projectId)
  );
}

const citationMarkdownParser = unified().use(remarkParse).use(remarkGfm).use(remarkDirective);

/** 只清洗真实的正文 directive；代码、转义字面量和其他 Markdown 结构保持原样。 */
export function sanitizeVLCitationsInMarkdown(
  markdown: string,
  options: VLCitationScope & { databaseName: string; projectId: number }
): string {
  const edits: { start: number; end: number; text: string }[] = [];
  const visit = (node: {
    type: string;
    name?: string;
    position?: { start: { offset?: number }; end: { offset?: number } };
    children?: (typeof node)[];
  }) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (
      node.type === "textDirective" &&
      node.name === "vlref" &&
      start !== undefined &&
      end !== undefined
    ) {
      const parsed = parseVLCitationDirective(markdown.slice(start, end), options);
      edits.push({
        start,
        end,
        text:
          parsed && isVLCitationInScope(parsed, options) ? formatVLCitationDirective(parsed) : "",
      });
      return;
    }
    node.children?.forEach(visit);
  };
  visit(citationMarkdownParser.parse(markdown));
  for (const edit of edits.reverse()) {
    markdown = markdown.slice(0, edit.start) + edit.text + markdown.slice(edit.end);
  }
  return markdown;
}
