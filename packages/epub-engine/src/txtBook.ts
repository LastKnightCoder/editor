/**
 * 将本地 TXT 字节按固化的 TxtParseOptions 适配为 foliate-js 标准 EbookBook 对象：
 * - 复用 txtCore.ts 与主进程 100% 一致的编码探测与分章结果，确保章节下标与 AI 索引严格对齐；
 * - 每章按需生成标准 XHTML Blob URL，并负责在 unload / destroy 时释放 URL 防止内存泄漏。
 */

import type { EbookBook, EbookBookSection, EbookTocItem } from "./types";
import {
  splitTxtBytes,
  type TxtChapter,
  type TxtParseOptions,
  type TxtSplitResult,
} from "./txtCore";

function escapeXml(raw: string): string {
  return raw
    .replace(
      // eslint-disable-next-line no-control-regex -- XML 1.0 禁止这些字符出现在序列化内容中。
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
      "\uFFFD"
    )
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildChapterXhtml(chapter: TxtChapter, bookTitle: string): string {
  const paragraphs = chapter.text
    .split(/\n+/)
    .map(line => line.trim())
    .filter(Boolean);

  const headingHtml = chapter.title
    ? `<h1 class="tau-txt-heading">${escapeXml(chapter.title)}</h1>`
    : "";
  const bodyHtml = paragraphs.map(para => `<p>${escapeXml(para)}</p>`).join("\n");

  return [
    `<?xml version="1.0" encoding="utf-8"?>`,
    `<!DOCTYPE html>`,
    `<html xmlns="http://www.w3.org/1999/xhtml" lang="zh-CN">`,
    `<head>`,
    `<meta charset="utf-8" />`,
    `<title>${escapeXml(chapter.title || bookTitle)}</title>`,
    `<style>`,
    `h1.tau-txt-heading { font-size: 1.32em; font-weight: 600; line-height: 1.45; margin: 0 0 1.1em; }`,
    `p { text-indent: 2em; margin: 0 0 0.75em; }`,
    `</style>`,
    `</head>`,
    `<body>`,
    `<section id="chapter-${chapter.index}">`,
    headingHtml,
    bodyHtml || `<p></p>`,
    `</section>`,
    `</body>`,
    `</html>`,
  ].join("\n");
}

export interface TxtBook extends EbookBook {
  sections: Array<
    EbookBookSection & {
      load: () => Promise<string>;
      createDocument: () => Promise<Document>;
      unload: () => void;
    }
  >;
  detectedEncoding: string;
  chapterCount: number;
}

export function createTxtBook(
  bytes: Uint8Array,
  fileName: string,
  options?: Partial<TxtParseOptions> | null
): TxtBook {
  return createTxtBookFromSplit(splitTxtBytes(bytes, options), fileName);
}

export function createTxtBookFromSplit(split: TxtSplitResult, fileName: string): TxtBook {
  if (split.regexError) throw new Error(split.regexError);
  const displayTitle = fileName.replace(/\.[^.]+$/, "") || fileName;
  const blobUrls = new Map<number, string>();
  const xhtmlCache = new Map<number, string>();
  const references = new Map<number, number>();
  let destroyed = false;

  const getXhtml = (ch: TxtChapter): string => {
    if (destroyed) throw new Error("TXT 阅读会话已关闭");
    const cached = xhtmlCache.get(ch.index);
    if (cached !== undefined) return cached;
    const html = buildChapterXhtml(ch, displayTitle);
    xhtmlCache.set(ch.index, html);
    return html;
  };

  const sections: TxtBook["sections"] = split.chapters.map(ch => {
    const id = `txt-chapter-${ch.index}`;
    return {
      id,
      linear: "yes",
      size: Math.max(256, ch.charCount * 3),
      resolveHref: (href: string) => href,
      load: async () => {
        if (destroyed) throw new Error("TXT 阅读会话已关闭");
        references.set(ch.index, (references.get(ch.index) ?? 0) + 1);
        const existing = blobUrls.get(ch.index);
        if (existing) return existing;
        const xhtml = getXhtml(ch);
        const url = URL.createObjectURL(
          new Blob([xhtml], { type: "application/xhtml+xml;charset=utf-8" })
        );
        blobUrls.set(ch.index, url);
        return url;
      },
      unload: () => {
        const remaining = (references.get(ch.index) ?? 0) - 1;
        if (remaining > 0) {
          references.set(ch.index, remaining);
          return;
        }
        references.delete(ch.index);
        const url = blobUrls.get(ch.index);
        if (url) {
          URL.revokeObjectURL(url);
          blobUrls.delete(ch.index);
        }
      },
      createDocument: async () => {
        const xhtml = getXhtml(ch);
        const doc = new DOMParser().parseFromString(xhtml, "application/xhtml+xml");
        if (doc.querySelector("parsererror")) throw new Error("TXT 章节生成失败");
        return doc;
      },
    };
  });

  const toc: EbookTocItem[] = split.chapters.map(ch => ({
    label: ch.title,
    href: `txt-chapter-${ch.index}`,
    subitems: null,
  }));

  const idToIndex = new Map(sections.map((s, idx) => [s.id, idx]));

  return {
    metadata: {
      title: displayTitle,
      language: "zh-CN",
    },
    dir: "ltr",
    sections,
    toc,
    detectedEncoding: split.detectedEncoding,
    chapterCount: split.chapters.length,
    splitTOCHref: (href: string) => {
      const [id, frag] = href.split("#");
      return frag ? [id, frag] : [id];
    },
    getTOCFragment: (doc: Document, id: string) => doc.getElementById(id),
    resolveHref: async (href: string) => {
      const [id, frag] = href.split("#");
      const index = idToIndex.get(id);
      if (index === undefined) return null;
      return {
        index,
        anchor: (doc: Document) => (frag ? doc.getElementById(frag) : doc.body),
      };
    },
    destroy: () => {
      destroyed = true;
      for (const url of blobUrls.values()) {
        URL.revokeObjectURL(url);
      }
      blobUrls.clear();
      references.clear();
      xhtmlCache.clear();
    },
  };
}
