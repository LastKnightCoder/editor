import type { Descendant } from "slate";
import type { PositionMapper } from "@tau/markdown";
import type { VLCitationTarget } from "@/utils/vlCitation";
import { markdownNodeText } from "@/components/MarkdownViewport/markdownText";

/** 将源 Markdown 字符偏移转为 0-based { line, ch }（若落在段前空白上则前移至正文首字符） */
export function offsetToMarkdownPosition(
  source: string,
  rawOffset: number
): { line: number; ch: number } {
  let offset = Math.max(0, Math.min(Math.floor(rawOffset), source.length));
  while (offset < source.length && (source[offset] === "\r" || source[offset] === "\n")) {
    offset += 1;
  }
  let line = 0;
  let lineStart = 0;
  for (let i = 0; i < offset; i += 1) {
    if (source.charCodeAt(i) === 10) {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, ch: offset - lineStart };
}

const normalizeForMatch = (text: string) =>
  text
    .replace(/[`*_~>#[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/**
 * 结合 @tau/markdown 的 positionMap 将 :vlref 目标解析为顶层 Slate 块索引：
 * 优先按 startOffset / startLine 精确映射，缺失坐标时回落到唯一摘要文本匹配。
 */
export function resolveCitationBlockIndex(params: {
  source: string;
  content: readonly Descendant[];
  positionMap: PositionMapper;
  target: VLCitationTarget;
}): number | null {
  const { source, content, positionMap, target } = params;
  if (content.length === 0) return null;

  const clampBlock = (index: number) => Math.max(0, Math.min(index, content.length - 1));

  if (
    typeof target.startOffset === "number" &&
    Number.isFinite(target.startOffset) &&
    target.startOffset >= 0 &&
    target.startOffset <= source.length
  ) {
    const pos = offsetToMarkdownPosition(source, target.startOffset);
    const slatePos = positionMap.markdownToSlate(pos);
    if (slatePos && slatePos.path.length > 0) {
      return clampBlock(slatePos.path[0]);
    }
  }

  if (
    typeof target.startLine === "number" &&
    Number.isFinite(target.startLine) &&
    target.startLine >= 1 &&
    target.startLine <= offsetToMarkdownPosition(source, source.length).line + 1
  ) {
    const slatePos = positionMap.markdownToSlate({ line: Math.floor(target.startLine) - 1, ch: 0 });
    if (slatePos && slatePos.path.length > 0) {
      return clampBlock(slatePos.path[0]);
    }
  }

  const anchor = normalizeForMatch(target.previewText ?? "");
  if (anchor.length < 4) return null;

  const matchedIndexes: number[] = [];
  content.forEach((block, index) => {
    if (normalizeForMatch(markdownNodeText(block)).includes(anchor)) {
      matchedIndexes.push(index);
    }
  });
  return matchedIndexes.length === 1 ? matchedIndexes[0] : null;
}
