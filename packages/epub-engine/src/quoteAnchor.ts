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

/** Fallback text-quote locator when an EPUB CFI cannot be resolved in the chapter DOM. */
export function findQuoteRangeInDocument(
  doc: Document,
  exact: string,
  context?: EbookQuoteContext
): Range | null {
  const needle = exact.trim();
  if (!needle || !doc.body) return null;
  const { fullText, segments } = collectTextIndex(doc.body);
  if (!fullText) return null;

  const candidates: number[] = [];
  let cursor = fullText.indexOf(needle);
  while (cursor !== -1) {
    candidates.push(cursor);
    cursor = fullText.indexOf(needle, cursor + 1);
  }
  if (candidates.length === 0) return null;

  let bestIndex = candidates[0];
  if (candidates.length > 1 && (context?.prefix || context?.suffix)) {
    let bestScore = -1;
    for (const idx of candidates) {
      let score = 0;
      if (context.prefix) {
        const before = collapseSpaces(fullText.slice(Math.max(0, idx - CONTEXT_WINDOW), idx));
        if (before.endsWith(context.prefix)) score += 2;
        else if (before.includes(context.prefix.slice(-16))) score += 1;
      }
      if (context.suffix) {
        const after = collapseSpaces(
          fullText.slice(idx + needle.length, idx + needle.length + CONTEXT_WINDOW)
        );
        if (after.startsWith(context.suffix)) score += 2;
        else if (after.includes(context.suffix.slice(0, 16))) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIndex = idx;
      }
    }
  }

  const start = offsetToBoundary(segments, bestIndex, false);
  const end = offsetToBoundary(segments, bestIndex + needle.length, true);
  if (!start || !end) return null;
  const range = doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}
