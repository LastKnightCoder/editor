import type { PdfResourceMeta, VLResource } from "@/types/vibe-learning";
import type { PdfCitationTarget } from "@/utils/pdfCitation";
import type { VLCitationTarget } from "@/utils/vlCitation";

export function parsePdfResourceMeta(
  sourceMetaInfo: string | null | undefined
): PdfResourceMeta | null {
  if (!sourceMetaInfo) return null;
  try {
    const parsed = JSON.parse(sourceMetaInfo) as Record<string, unknown>;
    if (
      typeof parsed?.pdfId === "number" &&
      Number.isSafeInteger(parsed.pdfId) &&
      parsed.pdfId > 0
    ) {
      const linkedFrom =
        parsed.linkedFrom === "library" ||
        parsed.linkedFrom === "upload" ||
        parsed.linkedFrom === "lazy"
          ? parsed.linkedFrom
          : undefined;
      return {
        pdfId: parsed.pdfId,
        ...(linkedFrom ? { linkedFrom } : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function serializePdfResourceMeta(meta: PdfResourceMeta): string {
  return JSON.stringify(meta);
}

export function canUseNativePdfStage(resource: VLResource, desktop: boolean): boolean {
  return (
    desktop &&
    resource.resourceType === "pdf" &&
    resource.sourceType !== "note" &&
    resource.sourceType !== "material" &&
    Boolean(resource.originalPath?.trim())
  );
}

/** 清理 Markdown 语法与行号前缀，提取可用于 PDF 原文搜索的干净片段 */
export function extractPdfSearchSnippet(rawText: string | undefined): string {
  if (!rawText) return "";
  const cleanedLines = rawText
    .split(/\r?\n/)
    .map(line =>
      line
        .replace(/^\s*L?\d+\s*[|:\t]\s*/i, "")
        .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, "")
        .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
        .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
        .replace(/[`*_~]/g, "")
        .replace(/\|/g, " ")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter(line => line.length >= 6 && !/^[-:=]+$/.test(line));

  const best = cleanedLines.find(line => line.length >= 12) ?? cleanedLines[0] ?? "";
  return best.slice(0, 80).trim();
}

export type ResolvedPdfCitationJump =
  | { kind: "annotation"; annotationId: number }
  | { kind: "page"; target: PdfCitationTarget }
  | { kind: "search"; snippet: string }
  | { kind: "fallback-markdown" };

/** 将 Notebook 的 :vlref 目标映射为 PDF 原件内的最优定位意图 */
export function resolvePdfCitationJump(
  target: VLCitationTarget,
  pdfId: number,
  options: { fallbackSnippet?: string; annotationExists?: boolean } = {}
): ResolvedPdfCitationJump {
  if (
    typeof target.annotationId === "number" &&
    Number.isSafeInteger(target.annotationId) &&
    target.annotationId > 0 &&
    options.annotationExists !== false
  ) {
    return { kind: "annotation", annotationId: target.annotationId };
  }
  if (typeof target.page === "number" && Number.isSafeInteger(target.page) && target.page > 0) {
    return {
      kind: "page",
      target: {
        pdfId,
        pageNumber: target.page,
        previewText:
          extractPdfSearchSnippet(target.previewText || options.fallbackSnippet) || undefined,
        label: target.label,
      },
    };
  }
  const snippet = extractPdfSearchSnippet(options.fallbackSnippet || target.previewText);
  if (snippet.length >= 6) {
    return { kind: "search", snippet };
  }
  return { kind: "fallback-markdown" };
}
