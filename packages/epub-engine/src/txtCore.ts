/**
 * 纯函数 TXT 解码、智能分章、正则安全校验与 AI 低 Token 采样器（DOM 无关，桌面渲染端与 Node 主进程共用）：
 * - 保证渲染端阅读器章节号（sections[i] / CFI）与主进程 AI 索引章节号 100% 确定性一致；
 * - 以有界状态机执行逐行正则匹配，防止恶意或复杂正则造成界面卡死。
 */

import { createChapterMatcher, type ChapterMatcher } from "./chapterPattern";

export type TxtEncodingOption = "auto" | "utf-8" | "gb18030" | "utf-16le" | "utf-16be";

export interface TxtParseOptions {
  version: 1;
  encoding: TxtEncodingOption;
  /** 逐行匹配的章标题正则；空字符串表示纯按段落字数切分 */
  chapterPattern: string;
  maxHeadingLength: number;
  maxChapterChars: number;
  /** 自动跳过文件开头连续短行组成的目录页 */
  skipLeadingToc?: boolean;
  /** 规则展示名（如 "默认智能" / "AI · 按【年份】分章"） */
  ruleLabel?: string;
  /** AI 生成或预设说明 */
  ruleExplanation?: string;
}

export interface EbookParseOptions {
  txt?: TxtParseOptions;
}

export interface TxtSplitPreset {
  id: string;
  label: string;
  options: Omit<TxtParseOptions, "version" | "encoding">;
}

export interface TxtChapter {
  index: number;
  title: string;
  /** 命中的原始标题行；按字数兜底切分时为 null */
  hitLine: string | null;
  text: string;
  charCount: number;
}

export interface TxtSplitResult {
  chapters: TxtChapter[];
  matchedByRule: boolean;
  detectedEncoding: string;
  regexError: string | null;
  totalChars: number;
  skippedTocLines: number;
}

export const DEFAULT_TXT_CHAPTER_PATTERN =
  "^\\s*(?:第[零一二三四五六七八九十百千万两0-9]{1,8}[章回节卷集部篇话幕]|(?:Chapter|Part|Section|Book)\\s+[0-9IVXLCDM]+|(?:序言|序章|前言|楔子|引子|尾声|后记|番外|跋)(?:[：:\\s·—-].*)?)(?:[\\s：:·—-].*)?$";

export const DEFAULT_TXT_PARSE_OPTIONS: TxtParseOptions = {
  version: 1,
  encoding: "auto",
  chapterPattern: DEFAULT_TXT_CHAPTER_PATTERN,
  maxHeadingLength: 48,
  maxChapterChars: 20_000,
  skipLeadingToc: false,
  ruleLabel: "默认智能",
};

export const TXT_SPLIT_PRESETS: TxtSplitPreset[] = [
  {
    id: "smart",
    label: "默认智能",
    options: {
      chapterPattern: DEFAULT_TXT_CHAPTER_PATTERN,
      maxHeadingLength: 48,
      maxChapterChars: 20_000,
      skipLeadingToc: false,
      ruleLabel: "默认智能",
      ruleExplanation: "匹配常见中英文章节、卷回、序言、尾声与番外",
    },
  },
  {
    id: "english",
    label: "英文章节",
    options: {
      chapterPattern: "^\\s*(?:Chapter|Part|Section|Prologue|Epilogue|Appendix)\\b.*$",
      maxHeadingLength: 64,
      maxChapterChars: 20_000,
      skipLeadingToc: false,
      ruleLabel: "英文章节",
      ruleExplanation: "匹配 Chapter / Part / Section / Prologue / Epilogue 标题行",
    },
  },
  {
    id: "numeric",
    label: "数字编号",
    options: {
      chapterPattern:
        "^\\s*(?:\\d{1,4}[\\.、\\s]|【\\d{1,4}】|[一二三四五六七八九十百]+[、\\.])\\s*.+$",
      maxHeadingLength: 48,
      maxChapterChars: 20_000,
      skipLeadingToc: false,
      ruleLabel: "数字编号",
      ruleExplanation: "匹配 001 / 1. / 一、/ 【1】 开头的标题行",
    },
  },
  {
    id: "length-only",
    label: "仅按字数",
    options: {
      chapterPattern: "",
      maxHeadingLength: 48,
      maxChapterChars: 12_000,
      skipLeadingToc: false,
      ruleLabel: "仅按字数",
      ruleExplanation: "不识别标题，按段落边界匀速切分虚拟章",
    },
  },
];

const VALID_ENCODINGS = new Set<TxtEncodingOption>([
  "auto",
  "utf-8",
  "gb18030",
  "utf-16le",
  "utf-16be",
]);

export function normalizeTxtParseOptions(input?: Partial<TxtParseOptions> | null): TxtParseOptions {
  const raw = input ?? {};
  const encoding =
    typeof raw.encoding === "string" && VALID_ENCODINGS.has(raw.encoding as TxtEncodingOption)
      ? (raw.encoding as TxtEncodingOption)
      : DEFAULT_TXT_PARSE_OPTIONS.encoding;
  const chapterPattern =
    typeof raw.chapterPattern === "string"
      ? raw.chapterPattern.slice(0, 500)
      : DEFAULT_TXT_PARSE_OPTIONS.chapterPattern;
  const maxHeadingLength = Math.max(
    12,
    Math.min(
      120,
      Math.floor(Number(raw.maxHeadingLength) || DEFAULT_TXT_PARSE_OPTIONS.maxHeadingLength)
    )
  );
  const maxChapterChars = Math.max(
    1000,
    Math.min(
      100_000,
      Math.floor(Number(raw.maxChapterChars) || DEFAULT_TXT_PARSE_OPTIONS.maxChapterChars)
    )
  );
  return {
    version: 1,
    encoding,
    chapterPattern,
    maxHeadingLength,
    maxChapterChars,
    skipLeadingToc: Boolean(raw.skipLeadingToc),
    ...(typeof raw.ruleLabel === "string" && raw.ruleLabel.trim()
      ? { ruleLabel: raw.ruleLabel.trim().slice(0, 80) }
      : {}),
    ...(typeof raw.ruleExplanation === "string" && raw.ruleExplanation.trim()
      ? { ruleExplanation: raw.ruleExplanation.trim().slice(0, 240) }
      : {}),
  };
}

export function parseEbookParseOptionsJson(
  raw: string | null | undefined
): EbookParseOptions | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.txt && typeof obj.txt === "object") {
      return { txt: normalizeTxtParseOptions(obj.txt as Partial<TxtParseOptions>) };
    }
    // 兼容直接传入扁平 TxtParseOptions 的情况
    if ("chapterPattern" in obj || "encoding" in obj) {
      return { txt: normalizeTxtParseOptions(obj as Partial<TxtParseOptions>) };
    }
    return null;
  } catch {
    return null;
  }
}

export function serializeEbookParseOptions(
  options: EbookParseOptions | null | undefined
): string | null {
  if (!options?.txt) return null;
  return JSON.stringify({ txt: normalizeTxtParseOptions(options.txt) });
}

export function compileSafeChapterRegex(pattern: string): {
  regex: ChapterMatcher | null;
  error: string | null;
} {
  const trimmed = pattern.trim();
  if (!trimmed) return { regex: null, error: null };
  if (trimmed.length > 500) {
    return { regex: null, error: "正则表达式过长（上限 500 字符）" };
  }
  try {
    return { regex: createChapterMatcher(trimmed), error: null };
  } catch (err) {
    return {
      regex: null,
      error: err instanceof Error ? err.message : "正则表达式语法错误",
    };
  }
}

function looksLikeUtf16NoBom(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  const sampleLen = Math.min(bytes.length - (bytes.length % 2), 2048);
  if (sampleLen < 16) return null;
  let zeroOdd = 0;
  let zeroEven = 0;
  const pairs = Math.floor(sampleLen / 2);
  for (let i = 0; i < pairs; i += 1) {
    if (bytes[i * 2] === 0) zeroEven += 1;
    if (bytes[i * 2 + 1] === 0) zeroOdd += 1;
  }
  if (zeroOdd / pairs > 0.3 && zeroEven / pairs < 0.05) return "utf-16le";
  if (zeroEven / pairs > 0.3 && zeroOdd / pairs < 0.05) return "utf-16be";
  return null;
}

export function decodeTxtBytes(
  bytes: Uint8Array,
  encoding: TxtEncodingOption = "auto"
): { text: string; detectedEncoding: string } {
  if (bytes.length === 0) {
    return { text: "", detectedEncoding: "UTF-8" };
  }

  // BOM 优先判定
  if (encoding === "auto") {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(3));
      return { text, detectedEncoding: "UTF-8" };
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      const text = new TextDecoder("utf-16le", { fatal: false }).decode(bytes.subarray(2));
      return { text, detectedEncoding: "UTF-16LE" };
    }
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      const text = new TextDecoder("utf-16be", { fatal: false }).decode(bytes.subarray(2));
      return { text, detectedEncoding: "UTF-16BE" };
    }
    const utf16 = looksLikeUtf16NoBom(bytes);
    if (utf16) {
      const text = new TextDecoder(utf16, { fatal: false }).decode(bytes);
      return { text, detectedEncoding: utf16.toUpperCase() };
    }
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return { text, detectedEncoding: "UTF-8" };
    } catch {
      try {
        const text = new TextDecoder("gb18030", { fatal: false }).decode(bytes);
        return { text, detectedEncoding: "GB18030" };
      } catch {
        const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        return { text, detectedEncoding: "UTF-8" };
      }
    }
  }

  const normalized = encoding.toLowerCase();
  try {
    const text = new TextDecoder(normalized, { fatal: false }).decode(bytes);
    return { text: text.replace(/^\uFEFF/, ""), detectedEncoding: encoding.toUpperCase() };
  } catch {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    return { text: text.replace(/^\uFEFF/, ""), detectedEncoding: "UTF-8" };
  }
}

function isHeadingLine(line: string, regex: ChapterMatcher, maxHeadingLength: number): boolean {
  const trimmed = line.trim();
  return trimmed.length > 0 && trimmed.length <= maxHeadingLength && regex.test(trimmed);
}

/**
 * 当用户启用「跳过开头目录区」时，检测前 240 行内重复标题确认的目录块，
 * 返回跳过目录后的起始行号，避免目录里的每一行都被误切为空章。
 */
function detectLeadingTocEndLine(
  lines: string[],
  regex: ChapterMatcher | null,
  maxHeadingLength: number
): number {
  const scanLimit = Math.min(lines.length, 240);
  let tocMarkerLine = -1;
  for (let i = 0; i < Math.min(scanLimit, 40); i += 1) {
    const t = lines[i].trim();
    if (/^(?:目\s*录|contents|table\s+of\s+contents)$/i.test(t)) {
      tocMarkerLine = i;
      break;
    }
  }

  if (!regex) return 0;
  const startSearch = tocMarkerLine >= 0 ? tocMarkerLine + 1 : 0;
  const headings = new Set<string>();
  for (let i = startSearch; i < scanLimit; i += 1) {
    const title = lines[i].trim();
    if (!title) continue;
    if (!isHeadingLine(title, regex, maxHeadingLength)) return 0;
    // 正文从目录中已经出现过的标题重新开始；无法确认边界时不删除任何行。
    if (headings.size >= 3 && headings.has(title)) return i;
    if (headings.has(title)) return 0;
    headings.add(title);
  }
  return 0;
}

function splitLongTextByParagraphs(
  text: string,
  baseTitle: string | null,
  hitLine: string | null,
  maxChapterChars: number
): Array<{ title: string; hitLine: string | null; text: string; charCount: number }> {
  const paragraphs = text
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean);
  const items = paragraphs.length > 0 ? paragraphs : [text.trim()].filter(Boolean);
  const out: Array<{ title: string; hitLine: string | null; text: string; charCount: number }> = [];

  let buf: string[] = [];
  let bufChars = 0;
  const flush = () => {
    if (buf.length === 0) return;
    const body = buf.join("\n\n");
    const partIndex = out.length;
    const title = baseTitle
      ? partIndex === 0
        ? baseTitle
        : `${baseTitle} (${partIndex + 1})`
      : `第 ${partIndex + 1} 节`;
    out.push({
      title,
      hitLine: partIndex === 0 ? hitLine : null,
      text: body,
      charCount: body.replace(/\s+/g, "").length,
    });
    buf = [];
    bufChars = 0;
  };

  for (const para of items) {
    const paraChars = para.replace(/\s+/g, "").length;
    if (paraChars > maxChapterChars * 1.5) {
      flush();
      for (let offset = 0; offset < para.length;) {
        let end = Math.min(para.length, offset + maxChapterChars);
        if (end < para.length && /[\uD800-\uDBFF]/.test(para[end - 1])) end -= 1;
        const piece = para.slice(offset, end).trim();
        offset = end;
        if (!piece) continue;
        buf.push(piece);
        bufChars += piece.replace(/\s+/g, "").length;
        flush();
      }
      continue;
    }
    if (buf.length > 0 && bufChars + paraChars > maxChapterChars) {
      flush();
    }
    buf.push(para);
    bufChars += paraChars;
  }
  flush();
  return out;
}

export function splitTxtText(
  rawText: string,
  options?: Partial<TxtParseOptions> | null,
  detectedEncoding = "UTF-8"
): TxtSplitResult {
  const normalized = normalizeTxtParseOptions(options);
  const cleanedText = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const allLines = cleanedText.split("\n");
  const { regex, error: regexError } = compileSafeChapterRegex(normalized.chapterPattern);

  const skippedTocLines = normalized.skipLeadingToc
    ? detectLeadingTocEndLine(allLines, regex, normalized.maxHeadingLength)
    : 0;
  const activeLines = skippedTocLines > 0 ? allLines.slice(skippedTocLines) : allLines;

  const rawChapters: Array<{ title: string; hitLine: string | null; text: string }> = [];

  if (regex) {
    let currentTitle = "序 / 开篇";
    let currentHit: string | null = null;
    let bodyLines: string[] = [];
    let matchedCount = 0;

    const flush = (keepIfEmpty = false) => {
      const joined = bodyLines.join("\n").trim();
      if (joined || (keepIfEmpty && currentHit)) {
        rawChapters.push({
          title: currentTitle,
          hitLine: currentHit,
          text: joined,
        });
      }
      bodyLines = [];
    };

    for (const line of activeLines) {
      if (isHeadingLine(line, regex, normalized.maxHeadingLength)) {
        flush(true);
        currentTitle = line.trim();
        currentHit = currentTitle;
        matchedCount += 1;
      } else {
        bodyLines.push(line);
      }
    }
    flush(true);

    if (matchedCount > 0 && rawChapters.length > 0) {
      const chapters: TxtChapter[] = [];
      for (const ch of rawChapters) {
        const chChars = ch.text.replace(/\s+/g, "").length;
        if (chChars > normalized.maxChapterChars * 2) {
          const splitParts = splitLongTextByParagraphs(
            ch.text,
            ch.title,
            ch.hitLine,
            normalized.maxChapterChars
          );
          for (const part of splitParts) {
            chapters.push({ index: chapters.length, ...part });
          }
        } else {
          chapters.push({
            index: chapters.length,
            title: ch.title,
            hitLine: ch.hitLine,
            text: ch.text,
            charCount: chChars,
          });
        }
      }
      const totalChars = chapters.reduce((acc, c) => acc + c.charCount, 0);
      return {
        chapters,
        matchedByRule: true,
        detectedEncoding,
        regexError,
        totalChars,
        skippedTocLines,
      };
    }
  }

  // 无正则或规则未命中：按段落边界匀速切分虚拟章
  const joinedBody = activeLines.join("\n").trim();
  const fallbackParts = splitLongTextByParagraphs(
    joinedBody,
    null,
    null,
    normalized.maxChapterChars
  );
  const chapters: TxtChapter[] =
    fallbackParts.length > 0
      ? fallbackParts.map((part, index) => ({ index, ...part }))
      : [{ index: 0, title: "第 1 节", hitLine: null, text: "", charCount: 0 }];
  const totalChars = chapters.reduce((acc, c) => acc + c.charCount, 0);

  return {
    chapters,
    matchedByRule: false,
    detectedEncoding,
    regexError,
    totalChars,
    skippedTocLines,
  };
}

export function splitTxtBytes(
  bytes: Uint8Array,
  options?: Partial<TxtParseOptions> | null
): TxtSplitResult {
  const normalized = normalizeTxtParseOptions(options);
  const { text, detectedEncoding } = decodeTxtBytes(bytes, normalized.encoding);
  return splitTxtText(text, normalized, detectedEncoding);
}

export interface TxtAiSample {
  headExcerpt: string;
  candidateLines: string[];
  tailExcerpt: string;
  totalLines: number;
  totalChars: number;
  formattedPromptSample: string;
}

const SHORT_HEADING_SIGNAL =
  /(?:第[零一二三四五六七八九十百千万0-9]|chapter|part|section|卷|章|回|节|番外|序|尾声|后记|^\d{1,4}[\s.、]|^[一二三四五六七八九十]+[、.]|^[【\[=#*★☆])/i;

/**
 * 严格有界的 TXT 采样器（总样本 ≤ 3,600 字），无论 TXT 多大绝不撑爆模型上下文：
 * 1) 书首 ≤ 1,200 字（前 40 非空行）；
 * 2) 全书前/中/后三段均匀抽样最多 45 条疑似标题短行（带行号，每行 ≤ 60 字，总计 ≤ 1,800 字）；
 * 3) 书末 ≤ 400 字（最后 15 非空行）。
 */
export function sampleTxtForAi(rawText: string): TxtAiSample {
  const lines = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const totalLines = lines.length;
  const totalChars = rawText.replace(/\s+/g, "").length;

  // 1. 书首片段（≤ 1,200 字，≤ 40 非空行）
  const headLines: string[] = [];
  let headChars = 0;
  for (let i = 0; i < lines.length && headLines.length < 40; i += 1) {
    const t = lines[i].trim();
    if (!t) continue;
    const clipped = t.length > 140 ? `${t.slice(0, 140)}…` : t;
    const entry = `L${i + 1}: ${clipped}`;
    if (headChars + entry.length + 1 > 1200) break;
    headLines.push(entry);
    headChars += entry.length + 1;
  }
  const headExcerpt = headLines.join("\n");

  // 2. 全书疑似标题短行分三段均匀抽样（每段最多 15 条，总计 ≤ 45 条，≤ 1,800 字）
  type Candidate = { lineNo: number; text: string; priority: number };
  const third = Math.max(1, Math.floor(lines.length / 3));
  const buckets: [Candidate[], Candidate[], Candidate[]] = [[], [], []];

  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (t.length < 2 || t.length > 60) continue;
    const prevBlank = i === 0 || !lines[i - 1].trim();
    const nextBlank = i === lines.length - 1 || !lines[i + 1].trim();
    const hasSignal = SHORT_HEADING_SIGNAL.test(t);
    if (!hasSignal && !(prevBlank && nextBlank && t.length <= 36)) continue;
    const priority = (hasSignal ? 2 : 0) + (prevBlank ? 1 : 0) + (nextBlank ? 1 : 0);
    const bucketIdx = i < third ? 0 : i < third * 2 ? 1 : 2;
    buckets[bucketIdx].push({
      lineNo: i + 1,
      text: t.length > 60 ? `${t.slice(0, 60)}…` : t,
      priority,
    });
  }

  const candidateLines: string[] = [];
  let candChars = 0;
  for (const bucket of buckets) {
    // 优先高信号行，按步长均匀抽最多 15 条保持位置分布
    const strong = bucket.filter(c => c.priority >= 2);
    const pool = strong.length >= 6 ? strong : bucket;
    const step = Math.max(1, Math.floor(pool.length / 15));
    let picked = 0;
    for (let j = 0; j < pool.length && picked < 15; j += step) {
      const entry = `L${pool[j].lineNo}: ${pool[j].text}`;
      if (candChars + entry.length + 1 > 1800) break;
      candidateLines.push(entry);
      candChars += entry.length + 1;
      picked += 1;
    }
  }

  // 3. 书末片段（≤ 400 字，最多 15 非空行）
  const tailLines: string[] = [];
  let tailChars = 0;
  for (let i = lines.length - 1; i >= 0 && tailLines.length < 15; i -= 1) {
    const t = lines[i].trim();
    if (!t) continue;
    const clipped = t.length > 100 ? `${t.slice(0, 100)}…` : t;
    const entry = `L${i + 1}: ${clipped}`;
    if (tailChars + entry.length + 1 > 400) break;
    tailLines.unshift(entry);
    tailChars += entry.length + 1;
  }
  const tailExcerpt = tailLines.join("\n");

  const formattedPromptSample = [
    `[全书统计] 共 ${totalLines} 行，约 ${totalChars} 字`,
    `\n[书首片段]\n${headExcerpt || "(空)"}`,
    candidateLines.length > 0
      ? `\n[全书前/中/后疑似标题短行抽样]\n${candidateLines.join("\n")}`
      : `\n[全书前/中/后疑似标题短行抽样]\n(未发现明显短行标题)`,
    `\n[书末片段]\n${tailExcerpt || "(空)"}`,
  ]
    .join("\n")
    .slice(0, 3600);

  return {
    headExcerpt,
    candidateLines,
    tailExcerpt,
    totalLines,
    totalChars,
    formattedPromptSample,
  };
}
