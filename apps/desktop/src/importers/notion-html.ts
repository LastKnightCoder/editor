import { assertMarkupBudget } from "./markup-budget";
import type { BlockElement, ParagraphElement } from "@tau/editor/api";
import type { CheckListElement, CheckListItemElement } from "@tau/editor/extensions/list";
import type { Descendant } from "slate";
import {
  importDocumentUrl,
  importResourceUrl,
  type ImportDiagnostic,
  type ImportDocument,
} from "@tau/content-import";
import { stripNotionId } from "@/utils/content-transfer/dialects";
import { createSourceHtmlConverter } from "./source-html";
import { resolveSourceFile } from "./source-path";

export const notionHtmlPath = (path: string) => / [0-9a-f]{32}\.html?$/i.test(path);
export const notionHtmlSample = (sample: string) =>
  [...sample.matchAll(/<article\b[^>]*>/gi)].some(
    ([tag]) => /id=["'][0-9a-f-]{32,36}["']/i.test(tag) && /class=["'][^"']*\bpage\b/i.test(tag)
  );
const cleanId = (value: string) => value.replaceAll("-", "").toLowerCase();
export function readNotionHtml(html: string, path: string) {
  assertMarkupBudget(html);
  const document = new DOMParser().parseFromString(html, "text/html");
  const article = document.querySelector("article.page"),
    body = article?.querySelector<HTMLElement>(".page-body");
  if (!article || !body) return null;
  const id = cleanId(article.id || path.match(/([0-9a-f]{32})\.html?$/i)?.[1] || "");
  if (!/^[0-9a-f]{32}$/.test(id)) return null;
  const title =
    article.querySelector("h1.page-title")?.textContent?.trim() ||
    document.title.trim() ||
    stripNotionId(
      path
        .split("/")
        .pop()!
        .replace(/\.html?$/i, "")
    );
  return { document, article, body, id, title };
}

export function convertNotionHtml(
  parsed: NonNullable<ReturnType<typeof readNotionHtml>>,
  path: string,
  files: ReadonlySet<string>,
  documents: ReadonlySet<string>,
  ids: ReadonlyMap<string, string | null>
): ImportDocument {
  const { document, article, body, id, title } = parsed;
  const converter = createSourceHtmlConverter(),
    diagnostics: ImportDiagnostic[] = [];
  const warnings = new Set<string>(),
    names = new Map<string, string[]>();
  const warn = (code: string, message: string) => {
    if (!warnings.has(code))
      diagnostics.push({ sourceId: path, code, severity: "warning", message });
    warnings.add(code);
  };
  const fragment = (html: string) => {
    const result = document.implementation.createHTMLDocument();
    result.body.innerHTML = html;
    return converter.markdown(result);
  };
  const directive = (type: string, content: string, attributes = "") => {
    const length =
        Math.max(2, ...[...content.matchAll(/^(:{3,})/gm)].map(match => match[1].length)) + 1,
      fence = ":".repeat(length);
    return `\n\n${fence}${type}${attributes}\n${content}\n${fence}\n\n`;
  };
  const properties: Record<string, string | string[] | boolean> = Object.create(null);
  let createdAt: number | undefined, updatedAt: number | undefined;
  const tags: string[] = [];
  for (const row of article.querySelectorAll("table.properties tr")) {
    const name = row.querySelector("th")?.textContent?.trim(),
      cell = row.querySelector("td");
    if (!name || !cell) continue;
    const values = [...cell.querySelectorAll(".selected-value")].map(
      value => value.textContent?.trim() ?? ""
    );
    properties[name] = cell.querySelector(".checkbox")
      ? !!cell.querySelector(".checkbox-on")
      : values.length
        ? values
        : (cell.textContent?.trim() ?? "");
    if (/^(tags?|标签)$/i.test(name))
      tags.push(...(values.length ? values : [cell.textContent?.trim() ?? ""]));
    const rawTime = cell.querySelector("time")?.getAttribute("datetime");
    const time = rawTime && /^\d{4}-\d{2}-\d{2}/.test(rawTime) ? Date.parse(rawTime) : NaN;
    if (Number.isFinite(time)) {
      if (row.classList.contains("property-type-created_time")) createdAt = time;
      if (row.classList.contains("property-type-last_edited_time")) updatedAt = time;
    }
  }
  const description = article.querySelector(".page-description");
  if (description?.textContent?.trim()) body.prepend(description.cloneNode(true));
  const cover = article.querySelector("img.page-cover-image");
  if (cover) body.prepend(cover.cloneNode(true));
  for (const unsafe of body.querySelectorAll("script,style,object,embed,base,meta,link"))
    unsafe.remove();
  for (const frame of body.querySelectorAll("iframe")) {
    const link = document.createElement("a"),
      url = frame.getAttribute("src") ?? "";
    link.href = url;
    link.textContent = frame.getAttribute("title") || url;
    frame.replaceWith(link);
    warn("notion-embed", "嵌入网页已保存为链接");
  }
  for (const math of [...body.querySelectorAll(".katex")].reverse()) {
    if (!body.contains(math)) continue;
    const tex = math.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    if (tex === undefined || tex === null) {
      warn("notion-math", "部分公式缺少原始 TeX，已保留可读内容");
      continue;
    }
    const block = math.closest("figure.equation,.katex-display");
    if (block)
      converter.replaceBlocks(block, [
        { type: "block-math", tex, children: [{ type: "formatted", text: "" }] },
      ]);
    else
      converter.replaceInlines(math, [
        { type: "inline-math", tex, children: [{ type: "formatted", text: "" }] },
      ]);
  }
  for (const summary of body.querySelectorAll<HTMLElement>("summary")) {
    const size = parseFloat(summary.style.fontSize),
      replacement = document.createElement(
        size >= 1.8 ? "h1" : size >= 1.4 ? "h2" : size >= 1.2 ? "h3" : "p"
      );
    replacement.append(...summary.childNodes);
    summary.replaceWith(replacement);
  }
  for (const details of [...body.querySelectorAll("details")].reverse()) {
    details.replaceWith(...details.childNodes);
    warn("notion-toggle", "折叠区内容已展开保存");
  }
  for (const checkbox of body.querySelectorAll("ul.to-do-list .checkbox")) {
    const item = checkbox.closest("li");
    if (!item) continue;
    item.classList.add("task-list-item");
    const input = document.createElement("input");
    input.type = "checkbox";
    if (checkbox.classList.contains("checkbox-on")) input.setAttribute("checked", "");
    checkbox.replaceWith(input);
  }
  for (const link of body.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const original = link.getAttribute("href") ?? "",
      local = resolveSourceFile(path, original, files);
    let target = original.startsWith("#")
      ? path
      : local && documents.has(local)
        ? local
        : undefined;
    if (!target) {
      try {
        const url = new URL(original);
        if (/(^|\.)(notion\.so|notion\.site)$/i.test(url.hostname)) {
          const match = url.pathname.match(
            /([0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?$/i
          );
          if (match) target = ids.get(cleanId(match[1])) ?? undefined;
        }
      } catch {
        /* Relative addresses were resolved against the selected export. */
      }
    }
    if (target) {
      link.setAttribute("href", importDocumentUrl(target));
      if (original.includes("#"))
        warn("notion-anchor", "块和标题锚点暂不能精确定位，已保留到来源文档的链接");
    } else if (local) {
      const url = importResourceUrl(local),
        labels = names.get(url) ?? [];
      labels.push(link.textContent?.trim() || local.split("/").pop() || "file");
      names.set(url, labels);
      converter.replace(
        link,
        directive("file-attachment", "", `{fileName="resource" filePath="${url}" isLocal=true}`)
      );
    } else if (/\.html?(?:[?#]|$)/i.test(original) || /notion\.(so|site)\//i.test(original))
      warn("notion-link", "部分 Notion 文档链接不在所选导出中，已保留原链接");
  }
  for (const image of body.querySelectorAll("img[src]")) {
    const original = image.getAttribute("src") ?? "",
      target = resolveSourceFile(path, original, files);
    if (target) image.setAttribute("src", importResourceUrl(target));
  }
  for (const media of body.querySelectorAll("audio,video")) {
    const original =
      media.getAttribute("src") || media.querySelector("source")?.getAttribute("src") || "";
    if (!original) continue;
    const local = resolveSourceFile(path, original, files),
      src = local
        ? importResourceUrl(local)
        : original.replace(/["\\\r\n]/g, char => encodeURIComponent(char));
    converter.replace(media, directive(media.tagName.toLowerCase(), "", `{src="${src}"}`));
  }
  // Notion colors apply to text; masking the text itself also works inside headings and tables.
  const walker = document.createTreeWalker(body, 4),
    textNodes: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) textNodes.push(node);
  for (const node of textNodes) {
    if (!node.textContent?.trim() || node.parentElement?.closest("pre,code,math,annotation,.katex"))
      continue;
    let background: string | undefined, foreground: string | undefined;
    for (
      let parent = node.parentElement;
      parent && body.contains(parent);
      parent = parent.parentElement
    ) {
      for (const className of parent.classList) {
        const color = className
          .match(
            /^(?:highlight|block-color)-(gray|brown|orange|yellow|green|blue|purple|pink|red)(_background)?$/
          )
          ?.slice(1);
        if (color?.[1]) background ??= color[0];
        else if (color) foreground ??= color[0];
      }
    }
    if (foreground) converter.wrap(node, ":color[", `]{color=${foreground}}`);
    if (background) converter.wrap(node, ":highlight[", `]{color=${background}}`);
  }
  for (const bookmark of body.querySelectorAll("a.bookmark")) {
    const link = document.createElement("a"),
      description = document.createElement("p"),
      section = document.createElement("div");
    link.href = bookmark.getAttribute("href") ?? "";
    link.textContent = bookmark.querySelector(".bookmark-title")?.textContent || link.href;
    const title = document.createElement("p");
    title.append(link);
    section.append(title);
    description.textContent = bookmark.querySelector(".bookmark-description")?.textContent ?? "";
    section.append(description);
    converter.replace(bookmark, directive("info", fragment(section.innerHTML)));
  }
  const paragraph = (): ParagraphElement => ({
    type: "paragraph",
    children: [{ type: "formatted", text: "" }],
  });
  for (const list of [...body.querySelectorAll("ul.to-do-list")].reverse()) {
    const output: BlockElement[] = [];
    let tasks: CheckListItemElement[] = [];
    const flush = () => {
      if (tasks.length) {
        output.push({ type: "check-list", children: tasks });
        tasks = [];
      }
    };
    for (const item of [...list.children].filter(child => child.tagName === "LI")) {
      const checked = !!item.querySelector('input[type="checkbox"][checked]');
      const content = converter.parse(fragment(item.innerHTML)) as BlockElement[];
      const first =
        content[0]?.type === "paragraph" ? (content.shift() as ParagraphElement) : paragraph();
      let children: CheckListItemElement["children"] = [first];
      if (content.length === 1 && content[0].type === "check-list")
        children = [first, content.shift() as CheckListElement];
      tasks.push({ type: "check-list-item", checked, children });
      if (content.length) {
        flush();
        output.push(...content);
        warn("notion-task-blocks", "待办项目内的复杂块已接续保存在待办之后");
      }
    }
    flush();
    converter.replaceBlocks(list, output);
  }
  for (const callout of [...body.querySelectorAll("figure.callout")].reverse()) {
    const container = callout.lastElementChild;
    const content = converter.parse(
      container ? fragment(container.innerHTML) : ""
    ) as BlockElement[];
    converter.replaceBlocks(callout, [
      {
        type: "callout",
        calloutType: "note",
        title: "",
        children: content.length ? content : [paragraph()],
      },
    ]);
  }
  const converted = document.implementation.createHTMLDocument();
  converted.body.innerHTML = body.innerHTML;
  const content = converter.parse(converter.markdown(converted));
  const setNames = (node: Descendant): void => {
    if (node.type === "file-attachment" && names.has(node.filePath))
      node.fileName = names.get(node.filePath)!.shift() ?? node.fileName;
    if ("children" in node) node.children.forEach(setNames);
  };
  content.forEach(setNames);
  const displayPath = path.replace(/^@archives\/[^/]+\//, "");
  return {
    kind: "document",
    sourceId: path,
    title,
    folderName: stripNotionId(
      displayPath
        .split("/")
        .pop()!
        .replace(/\.html?$/i, "")
    ),
    folder: displayPath.split("/").slice(0, -1).map(stripNotionId),
    tags: tags.filter(Boolean),
    body: { nodes: content },
    metadata: { createdAt, updatedAt, properties: { notionId: id, properties } },
    diagnostics,
  };
}
