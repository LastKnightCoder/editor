import type { BlockElement } from "@tau/editor/api";
import {
  importDocumentUrl,
  importResourceUrl,
  type ImportDiagnostic,
  type ImportDocument,
} from "@tau/content-import";
import { assertMarkupBudget } from "./markup-budget";
import { createSourceHtmlConverter } from "./source-html";
import { resolveSourceFile } from "./source-path";

export const journalHtmlSample = (sample: string) =>
  /class\s*=\s*["'][^"']*\bpageContainer\b/i.test(sample) &&
  /\bpageHeader\b/.test(sample) &&
  /\b(bodyText|assetGrid|reflectionPrompt)\b/.test(sample);
export function readJournalHtml(html: string) {
  assertMarkupBudget(html);
  const document = new DOMParser().parseFromString(html, "text/html");
  return document.querySelector(".pageContainer .pageHeader") &&
    document.querySelector(".bodyText,.assetGrid,.reflectionPrompt")
    ? document
    : null;
}

export function journalDate(value: string): string | undefined {
  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  let year: number, month: number, day: number;
  const numeric = value.match(/^(\d{4})(?:-|年)(\d{1,2})(?:-|月)(\d{1,2})(?:日.*)?$/);
  const english = value.match(/^(?:[A-Za-z]+,\s*)?(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
  const american = value.match(/^(?:[A-Za-z]+,\s*)?([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
  if (numeric) [year, month, day] = numeric.slice(1).map(Number);
  else if (english) {
    day = Number(english[1]);
    month = months.indexOf(english[2]) + 1;
    year = Number(english[3]);
  } else if (american) {
    day = Number(american[2]);
    month = months.indexOf(american[1]) + 1;
    year = Number(american[3]);
  } else return undefined;
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month - 1, day);
  parsed.setUTCHours(0, 0, 0, 0);
  if (
    !month ||
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  )
    return undefined;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function convertJournalHtml(
  document: Document,
  path: string,
  files: ReadonlySet<string>,
  documents: ReadonlySet<string>
): ImportDocument {
  const converter = createSourceHtmlConverter(),
    diagnostics: ImportDiagnostic[] = [],
    warnings = new Set<string>();
  const warn = (code: string, message: string) => {
    if (!warnings.has(code))
      diagnostics.push({ sourceId: path, code, message, severity: "warning" });
    warnings.add(code);
  };
  const displayDate = document.querySelector(".pageHeader")?.textContent?.trim() ?? "",
    date = journalDate(displayDate);
  const title =
    document.querySelector(".title")?.textContent?.trim() ||
    date ||
    path
      .split("/")
      .pop()
      ?.replace(/\.html?$/i, "") ||
    "Journal";
  if (displayDate && !date) warn("journal-date", "无法确定日记日期的本地化格式，已保留原日期文字");
  const body = document.implementation.createHTMLDocument(),
    article = body.createElement("article");
  body.body.append(article);
  const appendText = (text: string) => {
    if (text) {
      const paragraph = body.createElement("p");
      paragraph.textContent = text;
      article.append(paragraph);
    }
  };
  appendText(displayDate);
  const prompt = document.querySelector(".reflectionPrompt");
  if (prompt) appendText(prompt.textContent?.trim() ?? "");
  const containers = [...document.querySelectorAll(".bodyText")].filter(
    node => node.textContent?.trim() || node.querySelector("img,audio,video,table")
  );
  const paragraphs = containers.length
    ? containers
    : [...document.querySelectorAll(".p2,.p3")].filter(node => !node.closest(".assetGrid"));
  const selected = new Set(paragraphs);
  for (const paragraph of paragraphs) {
    let parent = paragraph.parentElement,
      nested = false;
    while (parent) {
      if (selected.has(parent)) {
        nested = true;
        break;
      }
      parent = parent.parentElement;
    }
    if (!nested) {
      const clone = body.importNode(paragraph, true);
      clone.querySelectorAll(".assetGrid").forEach(grid => grid.remove());
      article.append(clone);
    }
  }
  const groups: { type: string; values: string[] }[] = [];
  const labels: Record<string, string> = {
    stateOfMind: "心情",
    contact: "联系人",
    genericMap: "位置",
    multiPinMap: "位置",
    motionActivity: "活动",
    thirdPartyMedia: "媒体",
  };
  let metadataBytes = 0;
  for (const item of document.querySelectorAll(".assetGrid .gridItem")) {
    const type =
      [...item.classList].find(name => name.startsWith("assetType_"))?.slice("assetType_".length) ??
      "attachment";
    const values = new Set<string>();
    for (const value of item.querySelectorAll(
      ".gridItemOverlayText,.gridItemOverlayHeader,.gridItemOverlayFooter,.activityType,.activityMetrics,.activityMetricsDistance,.activityMetricsCalories,.activityMetricsDuration,.mediaTitle,.mediaArtist,.mediaCategory,[aria-label],[title],[alt]"
    )) {
      for (const text of [
        value.textContent,
        value.getAttribute("aria-label"),
        value.getAttribute("title"),
        value.getAttribute("alt"),
      ])
        if (text?.trim()) values.add(text.trim());
    }
    if (values.size) {
      appendText(`${labels[type] ?? "相关记录"}：${[...values].join(" · ")}`);
      metadataBytes += new TextEncoder().encode([...values].join("\n")).length;
      if (metadataBytes < 64 * 1024) groups.push({ type, values: [...values] });
      else warn("journal-metadata", "超出元信息预算的相关记录仅保留在正文中");
    }
    for (const resource of item.querySelectorAll("img,audio,video,a[href]"))
      if (!resource.parentElement?.closest("audio,video,a[href]"))
        article.append(body.importNode(resource, true));
  }
  for (const node of article.querySelectorAll("script,style,object,embed,base,meta,link"))
    node.remove();
  const attachment = (node: Element, original: string) => {
    const local = resolveSourceFile(path, original, files),
      fileName = (local ?? original).split("/").pop() || "attachment";
    if (!local && !/^https?:\/\//i.test(original)) {
      warn(
        "journal-resource",
        "部分附件未包含在所选来源中，已保留名称；请选择包含 Resources 的完整导出目录"
      );
      converter.replaceBlocks(node, [
        { type: "paragraph", children: [{ type: "formatted", text: `缺失附件：${fileName}` }] },
      ]);
      return;
    }
    converter.replaceBlocks(node, [
      {
        type: "file-attachment",
        filePath: local ? importResourceUrl(local) : original,
        fileName,
        isLocal: true,
        uuid: crypto.randomUUID(),
        children: [{ type: "formatted", text: "" }],
      },
    ]);
  };
  for (const link of article.querySelectorAll("a[href]")) {
    const original = link.getAttribute("href") ?? "",
      local = resolveSourceFile(path, original, files);
    if (local && documents.has(local)) {
      link.setAttribute("href", importDocumentUrl(local));
      if (original.includes("#")) warn("journal-anchor", "日记中的锚点已保留为来源文档链接");
    } else if (local) attachment(link, original);
  }
  for (const image of article.querySelectorAll("img[src]")) {
    const original = image.getAttribute("src") ?? "",
      local = resolveSourceFile(path, original, files);
    if (/\.hei[cf](?:[?#]|$)/i.test(original)) {
      attachment(image, original);
      warn("journal-heic", "HEIC 图片已作为原始附件保留");
    } else if (local) image.setAttribute("src", importResourceUrl(local));
    else if (!/^https?:\/\//i.test(original)) attachment(image, original);
  }
  for (const element of article.querySelectorAll("audio,video")) {
    const original =
      element.getAttribute("src") || element.querySelector("source")?.getAttribute("src");
    if (!original) continue;
    const local = resolveSourceFile(path, original, files),
      src = local ? importResourceUrl(local) : original;
    if (!local && !/^https?:\/\//i.test(original)) {
      attachment(element, original);
      continue;
    }
    const node: BlockElement = {
      type: element.tagName.toLowerCase() === "audio" ? "audio" : "video",
      src,
      children: [{ type: "formatted", text: "" }],
    };
    converter.replaceBlocks(element, [node]);
  }
  for (const frame of article.querySelectorAll("iframe")) {
    appendText(frame.getAttribute("src") ?? "");
    frame.remove();
    warn("journal-frame", "嵌入网页已保留原地址");
  }
  return {
    kind: "document",
    sourceId: path,
    title,
    folder: path.split("/").slice(0, -1),
    body: { nodes: converter.parse(converter.markdown(body)) },
    diagnostics,
    metadata: {
      properties: { date: date ?? null, displayDate: displayDate.slice(0, 4096), related: groups },
    },
  };
}
