/**
 * 网页标注导出与汇总到笔记的公共工具（内容脚本与伴读库共用，离线可用）。
 */
import type { WebAnnotation } from "@tau/shared/browser-companion";

/** 按原文位置排序；无锚点的按创建时间排在后面 */
export const sortAnnotationsByPosition = (items: readonly WebAnnotation[]): WebAnnotation[] =>
  [...items].sort(
    (a, b) =>
      (a.anchor?.position.start ?? Infinity) - (b.anchor?.position.start ?? Infinity) ||
      a.createdAt - b.createdAt
  );

/** 将纯文本嵌入 Markdown 时保留字面值（含实体、列表、代码和标题标记）。 */
const literal = (text: string) => text.replace(/([\\`*_{}\[\]<>#+.!|~&=-])/g, "\\$1");

export function formatAnnotationExcerpt(
  item: Pick<WebAnnotation, "text" | "note" | "anchor">
): string {
  const quote = item.anchor?.quote.exact || item.text;
  const quoted = quote.trim()
    ? quote
        .split(/\r?\n/)
        .map(line => `> ${literal(line)}`)
        .join("\n")
    : "";
  return [quoted, literal(item.note.trim())].filter(Boolean).join("\n\n");
}

export function annotationsToMarkdown(
  page: { title: string; url: string },
  items: readonly WebAnnotation[],
  sourceLabel: string
): string {
  const heading = literal((page.title.trim() || page.url).replace(/[\r\n]+/g, " "));
  const lines = [`# ${heading}`, ""];
  if (page.url) {
    const destination = new URL(page.url).href
      .replace(/&/g, "&amp;")
      .replace(/</g, "%3C")
      .replace(/>/g, "%3E");
    lines.push(`- ${sourceLabel} [${heading}](<${destination}>)`, "");
  }
  const { markdown } = formatAnnotations(items);
  return `${[...lines, markdown].join("\n").trimEnd()}\n`;
}

export function formatAnnotations(items: readonly WebAnnotation[]) {
  const chunks = sortAnnotationsByPosition(items).map(formatAnnotationExcerpt).filter(Boolean);
  return { count: chunks.length, markdown: chunks.join("\n\n") };
}

/** HTTP 页面也能在用户点击时复制，无需 clipboardWrite 权限。 */
export async function copyMarkdown(markdown: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(markdown);
    return;
  }
  const focus = document.activeElement;
  const textarea = document.createElement("textarea");
  textarea.value = markdown;
  textarea.style.cssText = "position:fixed;left:-9999px;top:0";
  document.body.append(textarea);
  try {
    textarea.select();
    if (!document.execCommand("copy")) throw new Error("clipboard unavailable");
  } finally {
    textarea.remove();
    if (focus instanceof HTMLElement) focus.focus({ preventScroll: true });
  }
}
