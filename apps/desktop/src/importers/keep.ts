import { assertMarkupBudget } from "./markup-budget";
import type { Descendant } from "slate";
import { validateContentImportMetadata } from "@tau/db-schema/content-import";
import {
  importResourceUrl,
  normalizeRelativePath,
  type ImportDocument,
  type ImportDiagnostic,
  type ImportSource,
} from "@tau/content-import";
import { createSourceHtmlConverter } from "./source-html";

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
function array(value: unknown, name: string): Record<string, unknown>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(item => !record(item)))
    throw new Error(`无效的 Keep ${name}`);
  return value as Record<string, unknown>[];
}
function text(value: unknown, fallback = ""): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string") throw new Error("无效的 Keep 文本字段");
  return value;
}
function literalParagraphs(value: string): Descendant[] {
  return value
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map(line => ({
      type: "paragraph",
      children: [{ type: "formatted", text: line }],
    }));
}

export function convertKeep(
  value: unknown,
  path: string,
  source: Pick<ImportSource, "kind">,
  paths: ReadonlySet<string>
): ImportDocument | ImportDiagnostic {
  if (
    !record(value) ||
    typeof value.createdTimestampUsec !== "number" ||
    !Number.isFinite(value.createdTimestampUsec) ||
    value.createdTimestampUsec <= 0 ||
    typeof value.userEditedTimestampUsec !== "number" ||
    !Number.isFinite(value.userEditedTimestampUsec) ||
    value.userEditedTimestampUsec < 0
  )
    throw new Error("不是有效的 Google Keep 导出 JSON");
  if (value.isTrashed === true)
    return {
      sourceId: path,
      code: "keep-trashed",
      skipped: true,
      severity: "warning",
      message: "已跳过 Keep 回收站中的笔记",
    };
  const title =
    text(value.title).trim() ||
    path
      .split("/")
      .pop()
      ?.replace(/\.json$/i, "") ||
    "未命名";
  const document = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  const converter = createSourceHtmlConverter(),
    parse = converter.parse;
  const rich = text(value.textContentHtml);
  const content: Descendant[] = [];
  if (rich) {
    assertMarkupBudget(rich);
    document.body.innerHTML = rich;
    content.push(...parse(converter.markdown(document)));
  } else if (value.textContent !== undefined)
    content.push(...literalParagraphs(text(value.textContent)));
  const items = array(value.listContent, "清单");
  if (items.length > 10000) throw new Error("单篇 Keep 清单项目超过处理预算");
  for (const item of items) {
    if (typeof item.isChecked !== "boolean") throw new Error("无效的 Keep 清单状态");
    const itemHtml = text(item.textHtml);
    if (itemHtml) {
      const taskDocument = document.implementation.createHTMLDocument();
      assertMarkupBudget(itemHtml);
      taskDocument.body.innerHTML = itemHtml;
      const itemText = converter
        .markdown(taskDocument)
        .trim()
        .replace(/\n[ \t]*\n/g, "  \n")
        .replace(/\n/g, "\n  ");
      content.push(...parse(`- [${item.isChecked ? "x" : " "}] ${itemText || "\u200b"}`));
    } else {
      const nodes = parse(`- [${item.isChecked ? "x" : " "}] task`);
      const list = nodes[0];
      if (!("children" in list) || !("children" in list.children[0]))
        throw new Error("清单转换失败");
      Object.assign(list.children[0], { children: literalParagraphs(text(item.text)) });
      content.push(...nodes);
    }
  }
  const annotations = array(value.annotations, "链接");
  for (const annotation of annotations) {
    const url = text(annotation.url),
      title = text(annotation.title, url);
    const description = text(annotation.description);
    const children: Descendant[] =
      url && !/^\s*(javascript|vbscript):/i.test(url)
        ? [{ type: "link", url, children: [{ type: "formatted", text: title || url }] }]
        : [{ type: "formatted", text: title }];
    if (description) children.push({ type: "formatted", text: ` — ${description}` });
    content.push({ type: "paragraph", children } as Descendant);
  }
  const diagnostics: ImportDiagnostic[] = [];
  if (
    value.isPinned === true ||
    value.isArchived === true ||
    (typeof value.color === "string" && value.color !== "DEFAULT")
  )
    diagnostics.push({
      sourceId: path,
      code: "keep-source-state",
      severity: "warning",
      message: "Keep 的置顶、归档或背景色已保存在来源信息中，不改变 Tau 的列表状态和主题",
    });
  const dir = path.split("/").slice(0, -1).join("/");
  for (const attachment of array(value.attachments, "附件")) {
    const original = text(attachment.filePath),
      mime = text(attachment.mimetype);
    const safe = normalizeRelativePath(original);
    if (!safe || /^[a-z][a-z0-9+.-]*:|^[\\/]/i.test(original)) {
      diagnostics.push({
        sourceId: path,
        code: "keep-resource-path",
        severity: "warning",
        message: `附件路径无效，未读取：${original}`,
      });
      continue;
    }
    const relative = normalizeRelativePath(`${dir}/${safe}`) ?? safe;
    const located = paths.has(relative) ? relative : paths.has(safe) ? safe : undefined;
    const url =
      located || source.kind !== "files"
        ? importResourceUrl(located ?? relative)
        : encodeURI(safe).replace(/[()#?]/g, char => `%${char.charCodeAt(0).toString(16)}`);
    const name = original.split(/[\\/]/).pop() || "file";
    let template: string;
    if (mime.startsWith("image/")) template = `![resource](${url})`;
    else if (mime.startsWith("audio/") || mime.startsWith("video/"))
      template = `:::${mime.startsWith("audio/") ? "audio" : "video"}{src="${url}"}\n:::`;
    else template = `:::file-attachment{fileName="resource" filePath="${url}" isLocal=true}\n:::`;
    const attachmentNodes = parse(template);
    const setName = (node: unknown): void => {
      if (!record(node)) return;
      if (node.type === "file-attachment") node.fileName = name;
      if (node.type === "image" || node.type === "inline-image") node.alt = name;
      if (Array.isArray(node.children)) node.children.forEach(setName);
    };
    attachmentNodes.forEach(setName);
    content.push(...attachmentNodes);
  }
  const labels = array(value.labels, "标签")
    .map(label => text(label.name))
    .filter(Boolean);
  const metadata = validateContentImportMetadata({
    createdAt: Math.floor(value.createdTimestampUsec / 1000),
    updatedAt: Math.floor((value.userEditedTimestampUsec || value.createdTimestampUsec) / 1000),
    properties: Object.fromEntries(
      Object.entries(value).filter(
        ([key]) => !["textContent", "textContentHtml", "listContent"].includes(key)
      )
    ),
  });
  return {
    kind: "document",
    sourceId: path,
    title,
    folder: path
      .split("/")
      .slice(0, -1)
      .filter((part, index) => index > 1 || !/^(takeout|keep)$/i.test(part)),
    tags: [...new Set(labels)],
    body: { nodes: content.length ? content : literalParagraphs("") },
    metadata,
    diagnostics,
  };
}
