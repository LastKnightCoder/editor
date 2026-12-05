import { normalizeLocalResourcePath } from "@tau/shared/resource-path";

/** 一条外部材料的 Markdown：引用块原文 / 区域截图，空一行写想法，末行出处。转卡片与 Notebook 材料资源共用 */
export function materialQuoteMarkdown(info: {
  quote: string;
  note: string;
  meta: string;
  imageUrl?: string;
  title?: string;
}): string {
  const quote = info.quote
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => `> ${line}`)
    .join("\n");
  const image = info.imageUrl?.trim()
    ? `![${(info.title || "区域截图").replace(/[\\[\]]/g, "\\$&").replace(/\r?\n/g, " ")}](<${normalizeLocalResourcePath(info.imageUrl.trim()).replace(/[\\<>]/g, "\\$&")}>)`
    : "";
  return [image, quote, info.note.trim(), info.meta ? `—— ${info.meta}` : ""]
    .filter(Boolean)
    .join("\n\n");
}
