/**
 * 统一电子书主进程解析分发器（支持 epub / mobi / azw3 / txt）：
 * - EPUB：走轻量 yauzl + parse5；
 * - MOBI / AZW3：复用 @tau/epub-engine/mobi（与渲染端 foliate-js 同源的 MOBI6 / KF8 解码与分节，章节下标 100% 对齐），DRM 加密显式抛错；
 * - TXT：复用 @tau/epub-engine/txt（与渲染端 100% 相同的编码探测与分章规则，保证章节下标与 AI 索引对齐）。
 */

import { basename } from "node:path";
import { isMobiDrmError } from "@tau/epub-engine/mobi";
import ebookParserClient from "./ebook-parser-client";
import { DEFAULT_TXT_PARSE_OPTIONS, type EbookParseOptions } from "@tau/epub-engine/txt";
import type { EbookFormat } from "@/types";
import {
  extractEpubChapters,
  extractPlainTextFromHtml,
  parseEpubMetadataAndCover,
  type ExtractedEpubChapter,
  type ParsedEpubMetadata,
} from "./epub-parser";

function parsePubYear(raw: string | undefined): number | null {
  if (!raw) return null;
  const match = raw.match(/\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/);
  return match ? Number(match[1]) : null;
}

function inferTxtTitleAndAuthor(
  filePath: string,
  firstText: string
): { title: string | null; author: string | null } {
  const stem = basename(filePath)
    .replace(/\.[^.]+$/, "")
    .trim();
  let title: string | null = null;
  let author: string | null = null;

  const bookTitleMatch = stem.match(/^《([^》]{1,80})》(?:\s*[-—_·]\s*(.+))?$/);
  if (bookTitleMatch) {
    title = bookTitleMatch[1].trim() || null;
    if (bookTitleMatch[2]?.trim()) author = bookTitleMatch[2].trim();
  }

  const headerLines = firstText.split("\n").slice(0, 12);
  for (const rawLine of headerLines) {
    const line = rawLine.trim();
    if (!line || line.length > 80) continue;
    const tMatch = line.match(/^(?:书名|書名|title)\s*[：:]\s*(.+)$/i);
    if (tMatch && !title) title = tMatch[1].trim().slice(0, 100);
    const aMatch = line.match(/^(?:作者|著|author)\s*[：:]\s*(.+)$/i);
    if (aMatch && !author) author = aMatch[1].trim().slice(0, 80);
  }

  return { title, author };
}

async function parseMobiMetadataAndCover(filePath: string): Promise<ParsedEpubMetadata> {
  const parsed = await ebookParserClient.parseMobi(filePath);
  const meta = parsed.metadata;
  const authorList = Array.isArray(meta.author)
    ? meta.author.map(a => String(a || "").trim()).filter(Boolean)
    : [];
  const language = Array.isArray(meta.language)
    ? (meta.language[0] ?? null)
    : (meta.language ?? null);
  const rawSummary = meta.description ? extractPlainTextFromHtml(meta.description).text : "";
  return {
    title: meta.title?.trim() || null,
    author: authorList.length ? authorList.join("、") : null,
    publisher: meta.publisher?.trim() || null,
    pubYear: parsePubYear(meta.published),
    isbn: null,
    language: language?.trim() || null,
    summary: rawSummary.trim().slice(0, 600) || null,
    chapterCount: parsed.chapterCount,
    cover:
      parsed.coverBytes && parsed.coverExt
        ? { bytes: Buffer.from(parsed.coverBytes), ext: parsed.coverExt }
        : null,
  };
}

async function extractMobiChapters(
  filePath: string,
  signal?: AbortSignal
): Promise<ExtractedEpubChapter[]> {
  const parsed = await ebookParserClient.parseMobi(filePath, signal);
  const chapters: ExtractedEpubChapter[] = [];
  for (const section of parsed.sections) {
    const { title: headingTitle, text } = section.html.trim()
      ? extractPlainTextFromHtml(section.html)
      : { title: "", text: "" };
    const chapterTitle =
      parsed.tocBySection.get(section.index) || headingTitle || `第 ${section.index + 1} 章`;
    if (!text.trim()) continue;
    chapters.push({
      chapterIndex: section.index,
      chapterTitle,
      href: `mobi-section-${section.index}`,
      text,
      charCount: text.length,
    });
  }
  return chapters;
}

async function parseTxtMetadata(
  filePath: string,
  parseOptions?: EbookParseOptions | null
): Promise<ParsedEpubMetadata> {
  const split = await ebookParserClient.parseTxt(
    filePath,
    parseOptions?.txt ?? DEFAULT_TXT_PARSE_OPTIONS
  );
  const firstBody = split.chapters[0]?.text ?? "";
  const inferred = inferTxtTitleAndAuthor(filePath, firstBody);
  const summary = firstBody.replace(/\s+/g, " ").trim().slice(0, 200) || null;
  return {
    title: inferred.title,
    author: inferred.author,
    publisher: null,
    pubYear: null,
    isbn: null,
    language: "zh-CN",
    summary,
    chapterCount: split.chapters.length,
    cover: null,
  };
}

async function extractTxtChapters(
  filePath: string,
  parseOptions?: EbookParseOptions | null,
  signal?: AbortSignal
): Promise<ExtractedEpubChapter[]> {
  const split = await ebookParserClient.parseTxt(
    filePath,
    parseOptions?.txt ?? DEFAULT_TXT_PARSE_OPTIONS,
    signal
  );
  return split.chapters.map(ch => ({
    chapterIndex: ch.index,
    chapterTitle: ch.title,
    href: `txt-chapter-${ch.index}`,
    text: ch.text,
    charCount: ch.text.length,
  }));
}

export async function parseEbookMetadataAndCover(
  filePath: string,
  format: EbookFormat,
  parseOptions?: EbookParseOptions | null
): Promise<ParsedEpubMetadata> {
  if (format === "mobi" || format === "azw3") {
    return await parseMobiMetadataAndCover(filePath);
  }
  if (format === "txt") {
    return await parseTxtMetadata(filePath, parseOptions);
  }
  return await parseEpubMetadataAndCover(filePath);
}

export async function extractEbookChapters(
  filePath: string,
  format: EbookFormat,
  parseOptions?: EbookParseOptions | null,
  signal?: AbortSignal
): Promise<ExtractedEpubChapter[]> {
  if (format === "mobi" || format === "azw3") {
    return await extractMobiChapters(filePath, signal);
  }
  if (format === "txt") {
    return await extractTxtChapters(filePath, parseOptions, signal);
  }
  return await extractEpubChapters(filePath);
}

export { isMobiDrmError };
