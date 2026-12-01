/** 按正文文字估算阅读分钟数：中日韩字符约每分钟 400 字，其他语言约每分钟 220 词；至少 1 分钟。 */
const CJK = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]/g;

function collectText(nodes: unknown, out: string[]) {
  if (!Array.isArray(nodes)) return;
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const { text, children } = node as { text?: unknown; children?: unknown };
    if (typeof text === "string") out.push(text);
    collectText(children, out);
  }
}

export function readingMinutes(nodes: unknown): number {
  const parts: string[] = [];
  collectText(nodes, parts);
  const text = parts.join(" ");
  const cjk = text.match(CJK)?.length ?? 0;
  const words = text
    .replace(CJK, " ")
    .split(/\s+/)
    .filter(word => /[\p{L}\p{N}]/u.test(word)).length;
  return Math.max(1, Math.round(cjk / 400 + words / 220));
}
