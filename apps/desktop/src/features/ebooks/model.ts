/** 电子书域纯函数模型：文件识别、统一书库投影、标注排序/筛选、Markdown 导出与 AI 标注上下文拼接 */

import { compareCfi } from "@tau/epub-engine";
import { richTextPlainText } from "@tau/shared/rich-text-text";
import {
  EHighlightColor,
  type Ebook,
  type EbookAnnotation,
  type EbookFormat,
  type EbookIndexStatus,
  type EbookLibraryItem,
  type Note,
  type PdfLibraryItem,
} from "@/types";
import type { PdfEntry, PdfIndexState } from "@/features/pdfs/model";
import type { AnnotationFilter } from "@/features/pdfs/reader/annotationModel";
import { ebookDisplayTitle, ebookText } from "./i18n";

const EBOOK_EXTENSIONS = [".epub", ".mobi", ".azw3", ".txt"] as const;

export function isTxtFile(file: Pick<File, "name" | "type">): boolean {
  const lower = file.name.toLowerCase();
  return lower.endsWith(".txt") || file.type === "text/plain";
}

export function isMobiOrAzw3File(file: Pick<File, "name" | "type">): boolean {
  const lower = file.name.toLowerCase();
  return (
    lower.endsWith(".mobi") ||
    lower.endsWith(".azw3") ||
    file.type === "application/x-mobipocket-ebook"
  );
}

export function isEbookFile(file: Pick<File, "name" | "type">): boolean {
  const lower = file.name.toLowerCase();
  if (
    file.type === "application/epub+zip" ||
    file.type === "application/x-mobipocket-ebook" ||
    file.type === "text/plain"
  ) {
    return true;
  }
  return EBOOK_EXTENSIONS.some(ext => lower.endsWith(ext));
}

export function isSupportedBookFile(file: Pick<File, "name" | "type">): boolean {
  const lower = file.name.toLowerCase();
  return file.type === "application/pdf" || lower.endsWith(".pdf") || isEbookFile(file);
}

export function detectEbookFormat(fileName: string): EbookFormat {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".mobi")) return "mobi";
  if (lower.endsWith(".azw3")) return "azw3";
  if (lower.endsWith(".fb2")) return "fb2";
  if (lower.endsWith(".cbz")) return "cbz";
  if (lower.endsWith(".txt")) return "txt";
  return "epub";
}

function toEbookIndexState(status: EbookIndexStatus | undefined): PdfIndexState {
  if (!status || status.state === "pending") return "none";
  if (status.state === "ready") return "ready";
  if (status.state === "failed") return "failed";
  return "building";
}

/** 将 ebooks 行投影为统一电子书库条目，与 PDF 条目共用书架、列表、多选与标签树 */
export function toUnifiedEbookEntry(
  item: EbookLibraryItem,
  status?: EbookIndexStatus,
  coverUrl: string | null = null
): PdfEntry {
  const compatRaw: PdfLibraryItem = {
    id: item.id,
    createTime: item.createTime,
    updateTime: item.updateTime,
    isLocal: item.isLocal,
    fileName: item.fileName,
    filePath: item.filePath,
    remoteUrl: item.remoteUrl,
    category: "",
    tags: item.tags,
    title: item.title ?? null,
    readingStatus: item.readingStatus,
    author: item.author ?? null,
    pubYear: item.pubYear ?? null,
    venue: item.publisher ?? null,
    summary: item.summary ?? null,
    doi: item.isbn ?? null,
    lastOpenTime: item.lastOpenTime ?? null,
    lastPage: null,
    pageCount: null,
    contentHash: item.contentHash ?? null,
    annotationCount: item.annotationCount,
    thumbnailPath: item.coverPath ?? null,
    thumbnailVersion: item.coverVersion,
    fileMissing: item.fileMissing,
  };

  return {
    id: item.id,
    title: ebookDisplayTitle(item),
    tags: item.tags ?? [],
    status: item.readingStatus ?? "unread",
    author: item.author ?? null,
    year: item.pubYear ?? null,
    venue: item.publisher ?? null,
    doi: item.isbn ?? null,
    summary: item.summary ?? null,
    isLocal: item.isLocal,
    pageCount: null,
    annotationCount: item.annotationCount,
    addedAt: item.createTime,
    openedAt: item.lastOpenTime ?? null,
    lastPage: null,
    thumbnailUrl: coverUrl,
    fileMissing: item.fileMissing,
    index: toEbookIndexState(status),
    raw: compatRaw,
    kind: "ebook",
    format: item.format,
    selectionKey: `ebook:${item.id}`,
    progress: item.progress,
    lastChapterTitle: item.lastChapterTitle ?? null,
    chapterCount: item.chapterCount ?? status?.chapterCount ?? null,
    publisher: item.publisher ?? null,
    isbn: item.isbn ?? null,
    language: item.language ?? null,
    ebookRaw: item,
  };
}

export function ebookNotePlainText(notes: Note[] | undefined): string {
  if (!notes?.length) return "";
  return notes
    .map(note => richTextPlainText(note.note).trim())
    .filter(Boolean)
    .join("\n\n");
}

export function sortEbookAnnotations(list: readonly EbookAnnotation[]): EbookAnnotation[] {
  return [...list].sort((a, b) => {
    if (a.spineIndex !== b.spineIndex) return a.spineIndex - b.spineIndex;
    const cfiOrder = compareCfi(a.cfi, b.cfi);
    if (cfiOrder !== 0) return cfiOrder;
    return a.createTime - b.createTime;
  });
}

export function filterEbookAnnotations(
  list: readonly EbookAnnotation[],
  filter: AnnotationFilter
): EbookAnnotation[] {
  if (filter === "all") return [...list];
  if (filter === "notes") return list.filter(item => ebookNotePlainText(item.notes).length > 0);
  return list.filter(item => item.color === filter);
}

const COLOR_LABEL: Record<EHighlightColor, string> = {
  [EHighlightColor.Yellow]: "黄",
  [EHighlightColor.Red]: "红",
  [EHighlightColor.Green]: "绿",
  [EHighlightColor.Blue]: "蓝",
  [EHighlightColor.Purple]: "紫",
  [EHighlightColor.Pink]: "粉",
};

export interface EbookExportOptions {
  groupByChapter: boolean;
  includeQuote: boolean;
  includeNotes: boolean;
  includeLocation: boolean;
}

export function formatEbookAnnotationsMarkdown(
  book: Pick<Ebook, "title" | "fileName" | "author" | "publisher" | "pubYear">,
  annotations: readonly EbookAnnotation[],
  options: EbookExportOptions
): string {
  const title = ebookDisplayTitle(book);
  const metaParts = [book.author, book.publisher, book.pubYear ? String(book.pubYear) : null]
    .filter(Boolean)
    .join(" · ");
  const lines: string[] = [`# ${title} · ${ebookText("export.notesTitleSuffix")}`];
  if (metaParts) lines.push("", `_${metaParts}_`);
  const sorted = sortEbookAnnotations(annotations);
  if (sorted.length === 0) return lines.join("\n");

  const renderItem = (ann: EbookAnnotation) => {
    const out: string[] = [];
    const quote = ann.quoteText.trim();
    const note = ebookNotePlainText(ann.notes);
    if (options.includeQuote && quote) {
      out.push(`> ${quote.replace(/\n+/g, "\n> ")}`);
    }
    if (options.includeLocation) {
      const pct = Math.round(Math.max(0, Math.min(1, ann.progress)) * 100);
      const loc = [ann.chapterTitle || null, `${pct}%`, COLOR_LABEL[ann.color] ?? ""]
        .filter(Boolean)
        .join(" · ");
      if (loc) out.push(`> — _${loc}_`);
    }
    if (options.includeNotes && note) {
      out.push("", note);
    }
    return out.join("\n");
  };

  if (options.groupByChapter) {
    const groups = new Map<string, EbookAnnotation[]>();
    for (const ann of sorted) {
      const key = ann.chapterTitle.trim() || `第 ${ann.spineIndex + 1} 章`;
      const bucket = groups.get(key) ?? [];
      bucket.push(ann);
      groups.set(key, bucket);
    }
    for (const [chapter, items] of groups) {
      lines.push("", `## ${chapter}`);
      for (const ann of items) {
        const block = renderItem(ann);
        if (block) lines.push("", block);
      }
    }
  } else {
    for (const ann of sorted) {
      const block = renderItem(ann);
      if (block) lines.push("", block);
    }
  }

  return lines.join("\n").trim() + "\n";
}

const MAX_ANNOTATIONS_CONTEXT_CHARS = 8000;

/** 构造「带入我的标注」上下文块，供 ChatDock 每轮注入 */
export function buildEbookAnnotationsContextBlock(
  annotations: readonly EbookAnnotation[],
  scope: AnnotationFilter = "all"
): { block: string; includedCount: number; totalMatched: number } {
  const matched = sortEbookAnnotations(filterEbookAnnotations(annotations, scope));
  if (matched.length === 0) return { block: "", includedCount: 0, totalMatched: 0 };

  const lines: string[] = [];
  let chars = 0;
  let includedCount = 0;
  for (const ann of matched) {
    const chapter = ann.chapterTitle.trim() || `第 ${ann.spineIndex + 1} 章`;
    const quote = ann.quoteText.trim().replace(/\s+/g, " ");
    const note = ebookNotePlainText(ann.notes).replace(/\s+/g, " ");
    const entry = note
      ? `- [${chapter}] 「${quote}」｜笔记：${note}`
      : `- [${chapter}] 「${quote}」`;
    if (chars + entry.length > MAX_ANNOTATIONS_CONTEXT_CHARS && includedCount > 0) break;
    lines.push(entry);
    chars += entry.length;
    includedCount += 1;
  }

  const block = [
    `<ebook_annotations included="${includedCount}" total="${matched.length}">`,
    ...lines,
    "</ebook_annotations>",
  ].join("\n");
  return { block, includedCount, totalMatched: matched.length };
}
