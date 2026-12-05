export interface MarkdownOutlineSection {
  level: number;
  title: string;
  headingPath: string;
  startLine: number;
  endLine: number;
  charCount: number;
  startOffset?: number;
  endOffset?: number;
  timeMs?: number;
}

export interface MarkdownOutlineResult {
  totalLines: number;
  totalChars: number;
  mode: "headings" | "transcript" | "segments";
  sections: MarkdownOutlineSection[];
  truncated?: boolean;
  nextSection?: number;
  sourceFingerprint?: string;
  contentHash?: string;
}

export interface MarkdownHeadingPosition {
  level: number;
  title: string;
  headingPath: string;
  line: number;
  offset: number;
}

const HEADING_PATTERN = /^ {0,3}(#{1,6})(?:[\t ]+|$)(.*)$/;
const FENCE_PATTERN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const TRANSCRIPT_TIME_PATTERN =
  /^[\t ]*(?:\*\*)?\[(?:(\d+):)?(\d+):([0-5]\d)\](?:\*\*)?(?:[\t ]|$)/;
const SEGMENT_TARGET_CHARS = 2500;
const DEFAULT_MAX_SECTIONS = 80;
const MAX_OUTLINE_CHARS = 2000;

const parseTimestampMs = (line: string): number | undefined => {
  const match = line.match(TRANSCRIPT_TIME_PATTERN);
  if (!match) return undefined;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (match[1] && minutes >= 60) return undefined;
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) {
    return undefined;
  }
  return ((hours * 60 + minutes) * 60 + seconds) * 1000;
};

const cleanPreview = (text: string, maxLen = 48): string => {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen)}…`;
};

interface LineSpan {
  text: string;
  startOffset: number;
  endOffset: number;
}

function splitLinesWithOffsets(content: string): LineSpan[] {
  const rawLines = content.split("\n");
  const spans: LineSpan[] = [];
  let offset = 0;
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i];
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const startOffset = offset;
    const endOffset = startOffset + raw.length;
    spans.push({ text, startOffset, endOffset });
    offset = endOffset + 1;
  }
  return spans;
}

function* markdownBodyLines(content: string) {
  const lines = splitLinesWithOffsets(content);
  let activeFenceChar: "`" | "~" | null = null;
  let activeFenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.text.match(FENCE_PATTERN);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const char = marker[0] as "`" | "~";
      if (!activeFenceChar) {
        if (char === "`" && fenceMatch[2].includes("`")) continue;
        activeFenceChar = char;
        activeFenceLen = marker.length;
      } else if (
        char === activeFenceChar &&
        marker.length >= activeFenceLen &&
        fenceMatch[2].trim() === ""
      ) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
      continue;
    }

    if (activeFenceChar) continue;
    yield { line, index: i };
  }
}

/** 扫描 Markdown 非代码块内的 ATX 标题及其精确行号与字符偏移，供大纲和分块共用 */
export function scanMarkdownHeadings(content: string): MarkdownHeadingPosition[] {
  const headings: MarkdownHeadingPosition[] = [];
  const stack: Array<{ level: number; title: string }> = [];
  for (const { line, index: i } of markdownBodyLines(content)) {
    const match = line.text.match(HEADING_PATTERN);
    if (!match) continue;
    const level = match[1].length;
    const title = match[2].replace(/(?:^|[\t ]+)#+[\t ]*$/, "").trim();
    if (!title) continue;

    while (stack.length > 0 && stack[stack.length - 1].level >= level) {
      stack.pop();
    }
    stack.push({ level, title });

    headings.push({
      level,
      title,
      headingPath: stack.map(item => item.title).join(" > "),
      line: i + 1,
      offset: line.startOffset,
    });
  }

  return headings;
}

function sliceLineRangeChars(lines: LineSpan[], startLine: number, endLine: number): number {
  const start = lines[Math.max(0, startLine - 1)];
  const end = lines[Math.min(lines.length - 1, endLine - 1)];
  if (!start || !end) return 0;
  return Math.max(0, end.endOffset - start.startOffset);
}

function buildFallbackSegments(
  lines: LineSpan[],
  totalChars: number,
  timestamps: Map<number, number>
): MarkdownOutlineResult {
  const totalLines = lines.length;
  const isTranscript = timestamps.size > 0;
  const sections: MarkdownOutlineSection[] = [];

  if (totalChars <= SEGMENT_TARGET_CHARS) {
    const firstNonEmpty =
      (isTranscript ? lines.find(line => timestamps.has(line.startOffset)) : undefined) ??
      lines.find(line => line.text.trim().length > 0);
    const title = firstNonEmpty ? cleanPreview(firstNonEmpty.text) : `L1–L${totalLines}`;
    const timeMs = firstNonEmpty ? timestamps.get(firstNonEmpty.startOffset) : undefined;
    sections.push({
      level: 1,
      title,
      headingPath: title,
      startLine: 1,
      endLine: totalLines,
      charCount: totalChars,
      startOffset: 0,
      endOffset: totalChars,
      ...(timeMs !== undefined ? { timeMs } : {}),
    });
    return {
      totalLines,
      totalChars,
      mode: isTranscript ? "transcript" : "segments",
      sections,
    };
  }

  let segStart = 0;
  let segChars = 0;
  for (let i = 0; i < lines.length; i += 1) {
    segChars += lines[i].text.length + 1;
    const isLast = i === lines.length - 1;
    const nextIsBoundary = !isLast && (lines[i + 1].text.trim() === "" || isTranscript);
    if (
      isLast ||
      (segChars >= SEGMENT_TARGET_CHARS && nextIsBoundary) ||
      segChars >= SEGMENT_TARGET_CHARS * 1.35
    ) {
      const slice = lines.slice(segStart, i + 1);
      const firstNonEmpty =
        (isTranscript ? slice.find(line => timestamps.has(line.startOffset)) : undefined) ??
        slice.find(line => line.text.trim().length > 0) ??
        slice[0];
      const timeMs = isTranscript
        ? slice.map(line => timestamps.get(line.startOffset)).find(val => val !== undefined)
        : undefined;
      const startLine = segStart + 1;
      const endLine = i + 1;
      const title = firstNonEmpty ? cleanPreview(firstNonEmpty.text) : `L${startLine}–L${endLine}`;
      sections.push({
        level: 1,
        title,
        headingPath: title,
        startLine,
        endLine,
        charCount: sliceLineRangeChars(lines, startLine, endLine),
        startOffset: lines[segStart].startOffset,
        endOffset: lines[i].endOffset,
        ...(timeMs !== undefined ? { timeMs } : {}),
      });
      segStart = i + 1;
      segChars = 0;
    }
  }

  return {
    totalLines,
    totalChars,
    mode: isTranscript ? "transcript" : "segments",
    sections,
  };
}

/** 从 Markdown 提取正文标题、带包装标题的逐字稿时间轴或无标题行段。 */
export function extractMarkdownOutline(content: string): MarkdownOutlineResult {
  const normalized = content ?? "";
  if (!normalized) {
    return { totalLines: 0, totalChars: 0, mode: "segments", sections: [] };
  }

  const lines = splitLinesWithOffsets(normalized);
  const totalLines = lines.length;
  const totalChars = normalized.length;
  const headings = scanMarkdownHeadings(normalized);
  const timestamps = new Map<number, number>();
  for (const { line } of markdownBodyLines(normalized)) {
    const timeMs = parseTimestampMs(line.text);
    if (timeMs !== undefined) timestamps.set(line.startOffset, timeMs);
  }
  const firstTimestampOffset = timestamps.keys().next().value;
  const isTranscript =
    firstTimestampOffset !== undefined &&
    headings.every(heading => heading.offset < firstTimestampOffset);

  if (headings.length === 0 || isTranscript) {
    return buildFallbackSegments(lines, totalChars, timestamps);
  }

  const sections: MarkdownOutlineSection[] = headings.map((heading, idx) => {
    let endLine = totalLines;
    for (let next = idx + 1; next < headings.length; next += 1) {
      if (headings[next].level <= heading.level) {
        endLine = Math.max(heading.line, headings[next].line - 1);
        break;
      }
    }
    return {
      level: heading.level,
      title: heading.title,
      headingPath: heading.headingPath,
      startLine: heading.line,
      endLine,
      charCount: sliceLineRangeChars(lines, heading.line, endLine),
      startOffset: heading.offset,
      endOffset: lines[endLine - 1].endOffset,
    };
  });

  return {
    totalLines,
    totalChars,
    mode: "headings",
    sections,
  };
}

/** 按深度与条目上限收敛大纲，防止超大目录撑爆上下文 */
export function compactMarkdownOutline(
  outline: MarkdownOutlineResult,
  options?: { maxDepth?: number; maxSections?: number; startSection?: number }
): MarkdownOutlineResult {
  const maxSections = Math.max(5, Math.floor(options?.maxSections ?? DEFAULT_MAX_SECTIONS));
  let sections = outline.sections;
  let truncated = false;

  const maxDepth = options?.maxDepth;
  if (
    outline.mode === "headings" &&
    typeof maxDepth === "number" &&
    Number.isInteger(maxDepth) &&
    maxDepth >= 1
  ) {
    const filtered = sections.filter(section => section.level <= maxDepth);
    if (filtered.length < sections.length) truncated = true;
    sections = filtered;
  } else if (outline.mode === "headings" && sections.length > DEFAULT_MAX_SECTIONS) {
    for (const depth of [3, 2, 1]) {
      const filtered = sections.filter(section => section.level <= depth);
      if (filtered.length > 0 && filtered.length <= DEFAULT_MAX_SECTIONS) {
        sections = filtered;
        truncated = true;
        break;
      }
    }
  }

  const startSection = Math.max(0, Math.floor(options?.startSection ?? 0));
  const result: MarkdownOutlineResult = {
    totalLines: outline.totalLines,
    totalChars: outline.totalChars,
    mode: outline.mode,
    sections: [],
    ...(truncated || startSection > 0 ? { truncated: true } : {}),
  };
  for (let index = startSection; index < sections.length; index += 1) {
    const section = sections[index];
    const compacted = {
      ...section,
      title: cleanPreview(section.title, 96),
      headingPath: cleanPreview(section.headingPath, 160),
    };
    const candidate = {
      ...result,
      sections: [...result.sections, compacted],
      truncated: true,
      nextSection: index + 1,
    };
    if (
      result.sections.length >= maxSections ||
      JSON.stringify(candidate).length > MAX_OUTLINE_CHARS
    ) {
      result.truncated = true;
      result.nextSection = index;
      break;
    }
    result.sections.push(compacted);
    if (compacted.title !== section.title || compacted.headingPath !== section.headingPath) {
      result.truncated = true;
    }
  }
  return result;
}
