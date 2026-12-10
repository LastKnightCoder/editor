/**
 * 主进程 EPUB 轻量解析器（基于生产依赖 yauzl + parse5）：
 * - 导入时提取 OPF 书目元信息（标题、作者、出版社、年份、ISBN、语言、简介、章节数）与高清封面字节；
 * - 建索引时按 spine + 目录顺序抽取各章纯文本，不依赖渲染进程。
 */

import { extname, posix } from "node:path";
import yauzl from "yauzl";
import { parse as parseHtml } from "parse5";
import {
  EPUB_ARCHIVE_LIMITS,
  validateEpubArchiveEntries,
  validateEpubEntryBytes,
} from "@tau/epub-engine/archive-limits";

const MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_COVER_BYTES = 12 * 1024 * 1024;
const MAX_CHAPTER_CHARS = 500_000;

export interface ParsedEpubMetadata {
  title: string | null;
  author: string | null;
  publisher: string | null;
  pubYear: number | null;
  isbn: string | null;
  language: string | null;
  summary: string | null;
  chapterCount: number;
  cover: { bytes: Buffer; ext: string } | null;
}

export interface ExtractedEpubChapter {
  chapterIndex: number;
  chapterTitle: string;
  href: string;
  text: string;
  charCount: number;
}

interface ZipArchiveReader {
  readBuffer: (entryPath: string, maxBytes?: number) => Promise<Buffer | null>;
  readText: (entryPath: string) => Promise<string | null>;
  close: () => void;
}

function normalizeZipPath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\/+/, "");
}

function resolveRelativePath(baseDir: string, href: string): string {
  const cleanHref = href.split("#")[0].split("?")[0];
  let decoded = cleanHref;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    // 保留原路径
  }
  const joined = baseDir ? posix.join(baseDir, decoded) : decoded;
  return normalizeZipPath(posix.normalize(joined));
}

function openZipReader(filePath: string): Promise<ZipArchiveReader> {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (err, zipFile) => {
      if (err || !zipFile) return reject(err ?? new Error("无法打开 EPUB 文件"));
      const entries = new Map<string, yauzl.Entry>();
      let entryCount = 0;
      let archiveBytes = 0;
      const fail = (error: Error) => {
        zipFile.close();
        reject(error);
      };
      zipFile.on("entry", (entry: yauzl.Entry) => {
        try {
          validateEpubArchiveEntries([
            { filename: entry.fileName, uncompressedSize: entry.uncompressedSize },
          ]);
          archiveBytes += entry.uncompressedSize;
          if (
            ++entryCount > EPUB_ARCHIVE_LIMITS.maxEntries ||
            archiveBytes > EPUB_ARCHIVE_LIMITS.maxTotalBytes
          ) {
            throw new Error("EPUB 解压大小或资源数量超过限制");
          }
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        const key = normalizeZipPath(entry.fileName);
        entries.set(key, entry);
        entries.set(key.toLowerCase(), entry);
        zipFile.readEntry();
      });
      zipFile.on("error", fail);
      zipFile.on("end", () => {
        const readBuffer = (
          entryPath: string,
          maxBytes = MAX_ENTRY_BYTES
        ): Promise<Buffer | null> => {
          const norm = normalizeZipPath(entryPath);
          const entry = entries.get(norm) ?? entries.get(norm.toLowerCase());
          if (!entry) return Promise.resolve(null);
          if (entry.uncompressedSize > maxBytes) return Promise.resolve(null);
          return new Promise((res, rej) => {
            zipFile.openReadStream(entry, (streamErr, stream) => {
              if (streamErr || !stream) return rej(streamErr ?? new Error("读取 ZIP 条目失败"));
              const chunks: Buffer[] = [];
              let total = 0;
              stream.on("data", (chunk: Buffer) => {
                total += chunk.length;
                try {
                  validateEpubEntryBytes(total, entry.uncompressedSize);
                } catch (error) {
                  stream.destroy(error instanceof Error ? error : new Error(String(error)));
                  return;
                }
                if (total > maxBytes) {
                  stream.destroy();
                  res(null);
                  return;
                }
                chunks.push(chunk);
              });
              stream.on("error", rej);
              stream.on("end", () => res(Buffer.concat(chunks)));
            });
          });
        };
        resolve({
          readBuffer,
          readText: async p => {
            const buf = await readBuffer(p);
            return buf ? buf.toString("utf8") : null;
          },
          close: () => {
            try {
              zipFile.close();
            } catch {
              // ignore
            }
          },
        });
      });
      zipFile.readEntry();
    });
  });
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => xmlCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => xmlCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, "&");
}

function xmlCodePoint(code: number): string {
  return Number.isInteger(code) &&
    code > 0 &&
    code <= 0x10ffff &&
    !(code >= 0xd800 && code <= 0xdfff)
    ? String.fromCodePoint(code)
    : "\ufffd";
}

function stripTags(raw: string): string {
  return decodeXmlEntities(raw.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function parseAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(rawAttrs))) {
    attrs[match[1].toLowerCase()] = decodeXmlEntities(match[2] ?? match[3] ?? "");
  }
  return attrs;
}

function matchTagTexts(xml: string, localName: string): string[] {
  const regex = new RegExp(
    `<(?:[a-zA-Z0-9_-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${localName}>`,
    "gi"
  );
  const values: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml))) {
    const cleaned = stripTags(match[1]);
    if (cleaned) values.push(cleaned);
  }
  return values;
}

interface ParsedOpf {
  opfDir: string;
  metadata: Omit<ParsedEpubMetadata, "cover">;
  manifest: Map<string, { id: string; href: string; mediaType: string; properties: string }>;
  spineIds: string[];
  coverHref: string | null;
  navHref: string | null;
  ncxHref: string | null;
}

function parseOpfXml(opfPath: string, opfXml: string): ParsedOpf {
  const opfDir = posix.dirname(opfPath) === "." ? "" : posix.dirname(opfPath);
  const title = matchTagTexts(opfXml, "title")[0] ?? null;
  const creators = matchTagTexts(opfXml, "creator");
  const author = creators.length ? [...new Set(creators)].join(", ") : null;
  const publisher = matchTagTexts(opfXml, "publisher")[0] ?? null;
  const language = matchTagTexts(opfXml, "language")[0] ?? null;
  const summaryRaw = matchTagTexts(opfXml, "description")[0] ?? null;
  const summary = summaryRaw ? summaryRaw.slice(0, 600) : null;

  const dateText = matchTagTexts(opfXml, "date")[0] ?? "";
  const yearMatch = dateText.match(/\b(1[0-9]{3}|20[0-9]{2})\b/);
  const pubYear = yearMatch ? Number(yearMatch[1]) : null;

  const identifiers = matchTagTexts(opfXml, "identifier");
  const isbnCandidate =
    identifiers.find(
      v =>
        /isbn/i.test(v) ||
        /^(97[89][-\s]?)?\d[-\d\s]{8,14}[\dXx]$/.test(v.replace(/^urn:isbn:/i, ""))
    ) ??
    identifiers[0] ??
    null;
  const isbn = isbnCandidate ? isbnCandidate.replace(/^urn:isbn:/i, "").trim() : null;

  const manifest = new Map<
    string,
    { id: string; href: string; mediaType: string; properties: string }
  >();
  let coverHref: string | null = null;
  let navHref: string | null = null;
  let ncxHref: string | null = null;

  const itemRegex = /<(?:[\w-]+:)?item\b([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(opfXml))) {
    const attrs = parseAttributes(match[1]);
    if (!attrs.id || !attrs.href) continue;
    const entry = {
      id: attrs.id,
      href: attrs.href,
      mediaType: attrs["media-type"] ?? "",
      properties: attrs.properties ?? "",
    };
    manifest.set(entry.id, entry);
    const propTokens = entry.properties.split(/\s+/);
    if (propTokens.includes("cover-image") && !coverHref) coverHref = entry.href;
    if (propTokens.includes("nav") && !navHref) navHref = entry.href;
    if (entry.mediaType === "application/x-dtbncx+xml" && !ncxHref) ncxHref = entry.href;
  }

  // EPUB 2 <meta name="cover" content="cover-id" />
  if (!coverHref) {
    const metaRegex = /<meta\b([^>]*)\/?>/gi;
    while ((match = metaRegex.exec(opfXml))) {
      const attrs = parseAttributes(match[1]);
      if (attrs.name === "cover" && attrs.content) {
        const coverItem = manifest.get(attrs.content);
        if (coverItem && coverItem.mediaType.startsWith("image/")) {
          coverHref = coverItem.href;
          break;
        }
      }
    }
  }
  if (!coverHref) {
    for (const item of manifest.values()) {
      if (item.mediaType.startsWith("image/") && /cover/i.test(`${item.id} ${item.href}`)) {
        coverHref = item.href;
        break;
      }
    }
  }

  const spineIds: string[] = [];
  const itemrefRegex = /<(?:[\w-]+:)?itemref\b([^>]*)\/?>/gi;
  while ((match = itemrefRegex.exec(opfXml))) {
    const attrs = parseAttributes(match[1]);
    if (attrs.idref && manifest.has(attrs.idref)) spineIds.push(attrs.idref);
  }

  return {
    opfDir,
    metadata: {
      title,
      author,
      publisher,
      pubYear,
      isbn,
      language,
      summary,
      chapterCount: spineIds.length,
    },
    manifest,
    spineIds,
    coverHref,
    navHref,
    ncxHref,
  };
}

async function readOpfFromZip(zip: ZipArchiveReader): Promise<ParsedOpf> {
  const containerXml = await zip.readText("META-INF/container.xml");
  if (!containerXml) throw new Error("无效的 EPUB：缺少 META-INF/container.xml");
  const rootMatch = containerXml.match(/full-path\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
  const opfPath = normalizeZipPath(decodeXmlEntities(rootMatch?.[1] ?? rootMatch?.[2] ?? ""));
  if (!opfPath) throw new Error("无效的 EPUB：未找到 OPF 清单路径");
  const opfXml = await zip.readText(opfPath);
  if (!opfXml) throw new Error(`无效的 EPUB：无法读取 ${opfPath}`);
  return parseOpfXml(opfPath, opfXml);
}

function extFromMediaTypeOrHref(href: string, mediaType: string): string {
  const lowerType = mediaType.toLowerCase();
  if (lowerType.includes("png")) return ".png";
  if (lowerType.includes("webp")) return ".webp";
  if (lowerType.includes("gif")) return ".gif";
  if (lowerType.includes("svg")) return ".svg";
  if (lowerType.includes("jpeg") || lowerType.includes("jpg")) return ".jpg";
  const ext = extname(href).toLowerCase();
  return ext || ".jpg";
}

export function extractPlainTextFromHtml(html: string): { title: string; text: string } {
  const doc = parseHtml(html);
  const lines: string[] = [];
  let headingTitle = "";
  const SKIP = new Set(["script", "style", "noscript", "svg"]);
  const BLOCK = new Set([
    "p",
    "div",
    "li",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "blockquote",
    "pre",
    "tr",
    "dt",
    "dd",
    "section",
    "article",
  ]);

  let current = "";
  const flush = () => {
    const trimmed = current.replace(/\s+/g, " ").trim();
    if (trimmed) lines.push(trimmed);
    current = "";
  };

  interface HtmlNode {
    nodeName: string;
    value?: string;
    childNodes?: HtmlNode[];
  }

  const walk = (node: HtmlNode, inHeading: boolean) => {
    if (SKIP.has(node.nodeName)) return;
    if (node.nodeName === "#text") {
      const text = node.value ?? "";
      current += text;
      if (inHeading && !headingTitle) {
        const clean = text.replace(/\s+/g, " ").trim();
        if (clean) headingTitle = clean;
      }
      return;
    }
    if (node.nodeName === "br") {
      flush();
      return;
    }
    const isBlock = BLOCK.has(node.nodeName);
    const isHeading = /^h[1-3]$/.test(node.nodeName);
    if (isBlock) flush();
    if (node.childNodes) {
      for (const child of node.childNodes) walk(child, inHeading || isHeading);
    }
    if (isBlock) flush();
  };

  walk(doc as unknown as HtmlNode, false);
  flush();
  const text = lines.join("\n").slice(0, MAX_CHAPTER_CHARS);
  return { title: headingTitle.slice(0, 120), text };
}

async function buildTocTitleMap(
  zip: ZipArchiveReader,
  opf: ParsedOpf
): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  if (opf.navHref) {
    const navPath = resolveRelativePath(opf.opfDir, opf.navHref);
    const navDir = posix.dirname(navPath) === "." ? "" : posix.dirname(navPath);
    const navHtml = await zip.readText(navPath);
    if (navHtml) {
      const linkRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
      let match: RegExpExecArray | null;
      while ((match = linkRegex.exec(navHtml))) {
        const attrs = parseAttributes(match[1]);
        const label = stripTags(match[2]);
        if (attrs.href && label) {
          const resolved = resolveRelativePath(navDir, attrs.href);
          if (!titles.has(resolved)) titles.set(resolved, label);
        }
      }
    }
  }
  if (titles.size === 0 && opf.ncxHref) {
    const ncxPath = resolveRelativePath(opf.opfDir, opf.ncxHref);
    const ncxDir = posix.dirname(ncxPath) === "." ? "" : posix.dirname(ncxPath);
    const ncxXml = await zip.readText(ncxPath);
    if (ncxXml) {
      const pointRegex =
        /<navPoint\b[\s\S]*?<text>([\s\S]*?)<\/text>[\s\S]*?<content\b([^>]*)\/?>/gi;
      let match: RegExpExecArray | null;
      while ((match = pointRegex.exec(ncxXml))) {
        const label = stripTags(match[1]);
        const attrs = parseAttributes(match[2]);
        if (attrs.src && label) {
          const resolved = resolveRelativePath(ncxDir, attrs.src);
          if (!titles.has(resolved)) titles.set(resolved, label);
        }
      }
    }
  }
  return titles;
}

export async function parseEpubMetadataAndCover(filePath: string): Promise<ParsedEpubMetadata> {
  const zip = await openZipReader(filePath);
  try {
    const opf = await readOpfFromZip(zip);
    let cover: ParsedEpubMetadata["cover"] = null;
    if (opf.coverHref) {
      const coverItem = [...opf.manifest.values()].find(i => i.href === opf.coverHref);
      const coverZipPath = resolveRelativePath(opf.opfDir, opf.coverHref);
      const bytes = await zip.readBuffer(coverZipPath, MAX_COVER_BYTES);
      if (bytes && bytes.length > 0) {
        cover = {
          bytes,
          ext: extFromMediaTypeOrHref(opf.coverHref, coverItem?.mediaType ?? ""),
        };
      }
    }
    return { ...opf.metadata, cover };
  } finally {
    zip.close();
  }
}

export async function extractEpubChapters(filePath: string): Promise<ExtractedEpubChapter[]> {
  const zip = await openZipReader(filePath);
  try {
    const opf = await readOpfFromZip(zip);
    const tocTitles = await buildTocTitleMap(zip, opf);
    const chapters: ExtractedEpubChapter[] = [];
    for (let i = 0; i < opf.spineIds.length; i += 1) {
      const item = opf.manifest.get(opf.spineIds[i]);
      if (!item) continue;
      const zipPath = resolveRelativePath(opf.opfDir, item.href);
      const html = await zip.readText(zipPath);
      if (!html) continue;
      const { title: headingTitle, text } = extractPlainTextFromHtml(html);
      const chapterTitle = tocTitles.get(zipPath) || headingTitle || `第 ${i + 1} 章`;
      chapters.push({
        chapterIndex: i,
        chapterTitle,
        href: item.href,
        text,
        charCount: text.length,
      });
    }
    return chapters;
  } finally {
    zip.close();
  }
}
