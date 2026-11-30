import type { TranscriptSegment } from "@/types";

export type SubtitleFormat = "srt" | "vtt" | "ass" | "lrc";

export type SubtitleParseErrorCode = "tooLarge" | "unsupported" | "empty" | "invalid";

export const SUBTITLE_EXTENSIONS = ["srt", "vtt", "ass", "ssa", "lrc"] as const;
export const SUBTITLE_FILE_ACCEPT = ".srt,.vtt,.ass,.ssa,.lrc";
export const MAX_SUBTITLE_FILE_BYTES = 10 * 1024 * 1024;

const DEFAULT_FALLBACK_DURATION_MS = 2500;
const MIN_DURATION_MS = 500;
const DEFAULT_LRC_LAST_DURATION_MS = 3500;

export class SubtitleParseError extends Error {
  readonly code: SubtitleParseErrorCode;

  constructor(code: SubtitleParseErrorCode, message?: string) {
    super(message ?? code);
    this.name = "SubtitleParseError";
    this.code = code;
  }
}

export interface ParsedSubtitle {
  format: SubtitleFormat;
  segments: TranscriptSegment[];
  text: string;
}

const getExtension = (fileName: string): string => {
  const dot = fileName.lastIndexOf(".");
  return dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : "";
};

export const isSubtitleFileName = (fileName: string): boolean => {
  const ext = getExtension(fileName);
  return (SUBTITLE_EXTENSIONS as readonly string[]).includes(ext);
};

/** 优先识别 BOM 与严格 UTF-8，失败时回退 GB18030（兼容常见 GBK/GB2312 中文字幕）。 */
export const decodeSubtitleBytes = (bytes: Uint8Array): string => {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder("gb18030").decode(bytes);
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
};

const decodeEntities = (text: string): string =>
  text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");

const normalizeLines = (text: string): string =>
  text
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean)
    .join("\n");

const stripAssBlocks = (raw: string, ass = false): string => {
  let drawing = false;
  // 不跨花括号匹配，未闭合或嵌套的标记也只扫描一次。
  return raw.replace(/\{[^{}]*\}|[^{}]+|[{}]/g, part => {
    if (part.startsWith("{") && part.endsWith("}")) {
      if (!ass && !part.startsWith("{\\")) return part;
      if (ass) {
        for (const tag of part.matchAll(/\\p(\d+)/g)) drawing = Number(tag[1]) > 0;
      }
      return "";
    }
    return drawing ? "" : part;
  });
};

const cleanCueText = (raw: string): string =>
  normalizeLines(
    decodeEntities(
      stripAssBlocks(raw)
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(
          /<(?:\/?(?:b|i|u|s|font|ruby|rt|v|c|lang)(?:[ .\t][^<>]*)?|(?:\d+:)?\d{1,2}:\d{2}\.\d{3})>/gi,
          ""
        )
    )
  );

const parseClockMs = (raw: string): number => {
  const match = raw.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!match) return Number.NaN;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const fracRaw = match[4] ?? "";
  const millis = fracRaw ? Number(fracRaw.padEnd(3, "0").slice(0, 3)) : 0;
  if (!Number.isFinite(hours) || minutes > 59 || seconds > 59) {
    return Number.NaN;
  }
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
};

const normalizeSegments = (segments: TranscriptSegment[]): TranscriptSegment[] =>
  segments
    .map((segment, index) => ({ segment, index }))
    .filter(({ segment }) => Number.isFinite(segment.start) && segment.text.trim().length > 0)
    .sort((a, b) => a.segment.start - b.segment.start || a.index - b.index)
    .map(({ segment }) => {
      const start = Math.max(0, Math.round(segment.start));
      const rawEnd = Number.isFinite(segment.end)
        ? Math.round(segment.end)
        : start + DEFAULT_FALLBACK_DURATION_MS;
      const end = rawEnd > start ? rawEnd : start + MIN_DURATION_MS;
      return { start, end, text: segment.text };
    });

const CUE_TIMELINE_RE =
  /^((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)(?:\s+.*)?$/;

const parseSrtOrVtt = (content: string, isVtt: boolean): TranscriptSegment[] => {
  const blocks = content.split(/\n[ \t]*\n/);
  const segments: TranscriptSegment[] = [];

  for (const [blockIndex, block] of blocks.entries()) {
    const lines = block
      .split("\n")
      .map(line => line.trim())
      .filter(Boolean);
    if (!lines.length) continue;
    if (
      isVtt &&
      ((blockIndex === 0 && /^WEBVTT(?:[ \t]|$)/.test(lines[0])) ||
        /^NOTE(?:[ \t]|$)/.test(lines[0]) ||
        ((lines[0] === "STYLE" || lines[0] === "REGION") && !CUE_TIMELINE_RE.test(lines[1] ?? "")))
    ) {
      continue;
    }
    const timelineIndex = lines.findIndex(line => CUE_TIMELINE_RE.test(line));
    if (timelineIndex === -1) continue;

    const match = lines[timelineIndex].match(CUE_TIMELINE_RE);
    if (!match) continue;
    const start = parseClockMs(match[1]);
    const end = parseClockMs(match[2]);
    const text = cleanCueText(lines.slice(timelineIndex + 1).join("\n"));
    if (!Number.isFinite(start) || !text) continue;
    segments.push({
      start,
      end: Number.isFinite(end) ? end : start + DEFAULT_FALLBACK_DURATION_MS,
      text,
    });
  }

  return normalizeSegments(segments);
};

const parseAss = (content: string): TranscriptSegment[] => {
  const lines = content.split("\n");
  let inEvents = false;
  let hasEventsHeader = false;
  let startIdx = 1;
  let endIdx = 2;
  let textIdx = 9;
  let columnCount = 10;
  const segments: TranscriptSegment[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^\[.*\]$/.test(line)) {
      inEvents = /^\[events\]$/i.test(line);
      if (inEvents) hasEventsHeader = true;
      continue;
    }
    if (hasEventsHeader && !inEvents) continue;

    if (/^Format\s*:/i.test(line)) {
      const fields = line
        .slice(line.indexOf(":") + 1)
        .split(",")
        .map(field => field.trim().toLowerCase());
      const foundStart = fields.indexOf("start");
      const foundEnd = fields.indexOf("end");
      const foundText = fields.indexOf("text");
      if (foundStart >= 0 && foundEnd >= 0 && foundText >= 0) {
        startIdx = foundStart;
        endIdx = foundEnd;
        textIdx = foundText;
        columnCount = fields.length;
      }
      continue;
    }

    if (!/^Dialogue\s*:/i.test(line)) continue;
    const body = line.slice(line.indexOf(":") + 1).trim();
    const parts = body.split(",");
    if (parts.length < columnCount) continue;

    const rawText = parts.slice(textIdx).join(",");
    const start = parseClockMs(parts[startIdx]);
    const end = parseClockMs(parts[endIdx]);
    const text = normalizeLines(
      stripAssBlocks(rawText, true)
        .replace(/\\N|\\n/g, "\n")
        .replace(/\\h/g, " ")
    );
    if (!Number.isFinite(start) || !text) continue;
    segments.push({
      start,
      end: Number.isFinite(end) ? end : start + DEFAULT_FALLBACK_DURATION_MS,
      text,
    });
  }

  return normalizeSegments(segments);
};

const LRC_TAG_RE = /\[((?:\d+:)?\d+:[0-5]\d(?:[.,]\d{1,3})?)\]/g;
const LRC_OFFSET_RE = /^\[offset\s*:\s*([+-]?\d+)\s*\]$/i;

const parseLrcClockMs = (raw: string): number => {
  if (raw.split(":").length === 3) return parseClockMs(raw);
  const match = raw.match(/^(\d+):([0-5]\d)(?:[.,](\d{1,3}))?$/);
  if (!match) return Number.NaN;
  return (
    (Number(match[1]) * 60 + Number(match[2])) * 1000 + Number((match[3] ?? "").padEnd(3, "0"))
  );
};

const parseLrc = (content: string): TranscriptSegment[] => {
  const entries: Array<{ start: number; text: string; index: number }> = [];
  let offsetMs = 0;
  let seq = 0;

  const lines = content.split("\n").map(line => line.trim());
  for (const line of lines) {
    const offsetMatch = line.match(LRC_OFFSET_RE);
    if (offsetMatch && Number.isFinite(Number(offsetMatch[1]))) offsetMs = Number(offsetMatch[1]);
  }

  for (const line of lines) {
    const timestamps: number[] = [];
    LRC_TAG_RE.lastIndex = 0;
    let textStart = 0;
    let match: RegExpExecArray | null;
    while ((match = LRC_TAG_RE.exec(line)) !== null) {
      if (line.slice(textStart, match.index).trim()) break;
      const ms = parseLrcClockMs(match[1]);
      if (Number.isFinite(ms)) timestamps.push(ms);
      textStart = LRC_TAG_RE.lastIndex;
    }
    if (!timestamps.length) continue;

    const text = normalizeLines(line.slice(textStart));
    for (const ts of timestamps) {
      const start = Math.max(0, ts - offsetMs);
      if (Number.isFinite(start)) entries.push({ start, text, index: seq++ });
    }
  }

  if (!entries.length) return [];
  entries.sort((a, b) => a.start - b.start || a.index - b.index);

  const segments: TranscriptSegment[] = [];
  let nextStart: number | undefined;
  for (let idx = entries.length - 1; idx >= 0; idx--) {
    const entry = entries[idx];
    const next = entries[idx + 1];
    if (next && next.start > entry.start) nextStart = next.start;
    segments.push({
      start: entry.start,
      end: nextStart ?? entry.start + DEFAULT_LRC_LAST_DURATION_MS,
      text: entry.text,
    });
  }

  return normalizeSegments(segments.reverse());
};

const detectFormat = (content: string, fileName: string): SubtitleFormat | null => {
  const ext = getExtension(fileName);
  if (/^\s*WEBVTT(?:\s|$)/i.test(content)) return "vtt";
  if (/^\[Script Info\]/im.test(content) || /^Dialogue\s*:/im.test(content)) return "ass";
  if (ext === "vtt") return "vtt";
  if (ext === "srt") return "srt";
  if (ext === "ass" || ext === "ssa") return "ass";
  if (ext === "lrc") return "lrc";
  if (/-->/m.test(content)) return "srt";
  if (/^\[(?:\d+:)?\d+:[0-5]\d(?:[.,]\d{1,3})?\]/m.test(content)) return "lrc";
  return null;
};

export const parseSubtitleText = (rawText: string, fileName = ""): ParsedSubtitle => {
  const content = rawText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  if (!content.trim()) {
    throw new SubtitleParseError("empty");
  }

  const format = detectFormat(content, fileName);
  if (!format) {
    throw new SubtitleParseError(isSubtitleFileName(fileName) ? "invalid" : "unsupported");
  }

  let segments: TranscriptSegment[];
  if (format === "vtt") {
    segments = parseSrtOrVtt(content, true);
  } else if (format === "srt") {
    segments = parseSrtOrVtt(content, false);
  } else if (format === "ass") {
    segments = parseAss(content);
  } else {
    segments = parseLrc(content);
  }

  if (!segments.length) {
    throw new SubtitleParseError("invalid");
  }

  return {
    format,
    segments,
    text: segments.map(segment => segment.text).join(" "),
  };
};

export const parseSubtitleBytes = (bytes: Uint8Array, fileName = ""): ParsedSubtitle => {
  if (bytes.byteLength > MAX_SUBTITLE_FILE_BYTES) {
    throw new SubtitleParseError("tooLarge");
  }
  const text = decodeSubtitleBytes(bytes);
  return parseSubtitleText(text, fileName);
};
