import type { EbookQuoteContext } from "./types";

const CONTEXT_WINDOW = 48;

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, " ");
}

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

function collectTextIndex(root: Node): { fullText: string; segments: TextSegment[] } {
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const segments: TextSegment[] = [];
  let fullText = "";
  let node = walker.nextNode();
  while (node) {
    const textNode = node as Text;
    const value = textNode.nodeValue ?? "";
    if (value.length > 0) {
      const start = fullText.length;
      fullText += value;
      segments.push({ node: textNode, start, end: fullText.length });
    }
    node = walker.nextNode();
  }
  return { fullText, segments };
}

function offsetToBoundary(
  segments: TextSegment[],
  offset: number,
  isEnd: boolean
): { node: Text; offset: number } | null {
  for (const seg of segments) {
    if (isEnd ? offset <= seg.end : offset < seg.end) {
      return { node: seg.node, offset: Math.max(0, offset - seg.start) };
    }
  }
  const last = segments[segments.length - 1];
  return last ? { node: last.node, offset: last.end - last.start } : null;
}

/** Extract surrounding prefix/suffix context for CFI-independent quote fallback anchoring. */
export function extractQuoteContext(doc: Document, range: Range): EbookQuoteContext {
  if (!doc.body) return {};
  const { fullText, segments } = collectTextIndex(doc.body);
  let startOffset = -1;
  let endOffset = -1;
  for (const seg of segments) {
    if (seg.node === range.startContainer) {
      startOffset = seg.start + range.startOffset;
    }
    if (seg.node === range.endContainer) {
      endOffset = seg.start + range.endOffset;
    }
  }
  if (startOffset < 0 || endOffset < 0 || endOffset < startOffset) {
    const exact = range.toString();
    const idx = exact ? fullText.indexOf(exact) : -1;
    if (idx < 0) return {};
    startOffset = idx;
    endOffset = idx + exact.length;
  }
  const prefix = collapseSpaces(
    fullText.slice(Math.max(0, startOffset - CONTEXT_WINDOW), startOffset)
  ).trim();
  const suffix = collapseSpaces(
    fullText.slice(endOffset, Math.min(fullText.length, endOffset + CONTEXT_WINDOW))
  ).trim();
  return {
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
  };
}

export interface TextQuoteMatch {
  range: Range;
  score: number;
  ambiguous: boolean;
  fraction: number;
}

/** 每个文档只建立一次文本索引，跨段落匹配时保持原始 DOM 偏移。 */
export function createTextQuoteMatcher(doc: Document) {
  const { fullText, segments } = doc.body
    ? collectTextIndex(doc.body)
    : { fullText: "", segments: [] };
  const offsets = new Uint32Array(fullText.length);
  const chars: string[] = [];
  let whitespace = false;
  for (let i = 0; i < fullText.length; i += 1) {
    const isSpace = /\s/.test(fullText[i]);
    if (!isSpace || !whitespace) {
      offsets[chars.length] = i;
      chars.push(isSpace ? " " : fullText[i]);
    }
    whitespace = isSpace;
  }
  const text = chars.join("");
  return (exact: string, context?: EbookQuoteContext): TextQuoteMatch | null => {
    const needle = collapseSpaces(exact).trim();
    if (!needle) return null;
    const prefix = collapseSpaces(context?.prefix ?? "").trim();
    const suffix = collapseSpaces(context?.suffix ?? "").trim();
    let bestIndex = -1;
    let bestScore = -1;
    let ambiguous = false;
    for (let index = text.indexOf(needle); index >= 0; index = text.indexOf(needle, index + 1)) {
      let score = 0;
      const before = text.slice(Math.max(0, index - CONTEXT_WINDOW), index).trimEnd();
      const after = text
        .slice(index + needle.length, index + needle.length + CONTEXT_WINDOW)
        .trimStart();
      if (prefix) score += before.endsWith(prefix) ? 2 : before.endsWith(prefix.slice(-16)) ? 1 : 0;
      if (suffix)
        score += after.startsWith(suffix) ? 2 : after.startsWith(suffix.slice(0, 16)) ? 1 : 0;
      if (score > bestScore) {
        bestIndex = index;
        bestScore = score;
        ambiguous = false;
      } else if (score === bestScore) ambiguous = true;
    }
    if (bestIndex < 0) return null;
    const start = offsetToBoundary(segments, offsets[bestIndex], false);
    const end = offsetToBoundary(segments, offsets[bestIndex + needle.length - 1] + 1, true);
    if (!start || !end) return null;
    const range = doc.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    return { range, score: bestScore, ambiguous, fraction: bestIndex / Math.max(1, text.length) };
  };
}

/** Fallback text-quote locator when an EPUB CFI cannot be resolved in the chapter DOM. */
export function findQuoteRangeInDocument(
  doc: Document,
  exact: string,
  context?: EbookQuoteContext
): Range | null {
  return createTextQuoteMatcher(doc)(exact, context)?.range ?? null;
}
