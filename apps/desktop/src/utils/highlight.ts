/**
 * 关键词高亮切分：按完整查询优先、空格分词兜底做不区分大小写切分，
 * 供静态预览与列表行安全渲染 <mark>（纯函数，不构造 HTML）。
 */

export interface HighlightSegment {
  text: string;
  matched: boolean;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function splitHighlightSegments(text: string, query?: string): HighlightSegment[] {
  const trimmed = query?.trim() ?? "";
  if (!text || !trimmed) return [{ text, matched: false }];

  const parts = trimmed.split(/\s+/).filter(Boolean);
  const terms = [...new Set(parts.length > 1 ? [trimmed, ...parts] : [trimmed])].sort(
    (a, b) => b.length - a.length
  );
  if (terms.length === 0) return [{ text, matched: false }];

  const regex = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "gi");
  const raw = text.split(regex);
  if (raw.length <= 1) return [{ text, matched: false }];

  const segments: HighlightSegment[] = [];
  for (let index = 0; index < raw.length; index++) {
    const piece = raw[index];
    if (!piece) continue;
    segments.push({ text: piece, matched: index % 2 === 1 });
  }
  return segments;
}
