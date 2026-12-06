import type { Descendant } from "slate";
import { toast } from "@tau/ui";
import { notebookCount, notebookTranslator } from "@/features/vibe-learning/i18n";
import { cleanReportHtmlContent } from "@/constants/prompts/report-generation";
import { compilePPT, decodePPTFiles } from "@/services/ppt/document";
import { cleanPPTHtmlContent } from "@/services/ppt/legacy-html";
import { originalPPTSource } from "@/services/ppt/migrate";
import { getMarkdown } from "@/utils";
import { buildDefaultEpubMetadata, exportSlateToEpubWithDialog } from "@/utils/epub-export";
import { sanitizeFileName } from "@/utils/file-name";
import { exportSlateToPdfWithDialog } from "@/utils/pdf-export";
import { withPPTRuntime } from "@/utils/ppt-runtime";
import { exportReportHtmlWithCitations } from "@/utils/reportCitations";
import { captureBlobWithSnapdom } from "@/utils/snapdom-export";

const t = notebookTranslator.t;

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function downloadTextFile(content: string, filename: string, mimeType: string) {
  downloadBlob(new Blob([content], { type: mimeType }), filename);
}

export function compileNotePpt(content: Descendant[]): { html: string; error?: string } {
  try {
    const files = decodePPTFiles(content);
    return {
      html: files
        ? compilePPT(files).html
        : withPPTRuntime(originalPPTSource(content) ?? cleanPPTHtmlContent(getMarkdown(content))),
    };
  } catch (error) {
    return { html: "", error: (error as Error).message };
  }
}

export function extractNoteReportHtml(content: Descendant[]): string {
  return cleanReportHtmlContent(getMarkdown(content));
}

export function exportNotePptHtml(content: Descendant[], title: string) {
  const { html } = compileNotePpt(content);
  if (!html.trim()) {
    toast.error(t("note.noPpt"));
    return;
  }
  const filename = `${sanitizeFileName(title, "演示文稿")}.html`;
  downloadTextFile(html, filename, "text/html;charset=utf-8");
  toast.success(t("note.pptDownloaded"));
}

export function exportNoteReportHtml(content: Descendant[], title: string) {
  const reportHtml = extractNoteReportHtml(content);
  if (!reportHtml.trim()) {
    toast.error(t("note.noReport"));
    return;
  }
  const filename = `${sanitizeFileName(title, "报告")}.html`;
  downloadTextFile(exportReportHtmlWithCitations(reportHtml), filename, "text/html;charset=utf-8");
  toast.success(t("note.reportDownloaded"));
}

export function exportNoteMarkdown(content: Descendant[], title: string) {
  const markdown = getMarkdown(content);
  if (!markdown.trim()) {
    toast.error(t("note.noContent"));
    return;
  }
  const filename = `${sanitizeFileName(title, "笔记")}.md`;
  downloadTextFile(markdown, filename, "text/markdown;charset=utf-8");
  toast.success(t("note.downloaded"));
}

export async function exportNoteEpub(content: Descendant[], title: string) {
  try {
    const metadata = buildDefaultEpubMetadata({ content, title });
    const result = await exportSlateToEpubWithDialog({
      content,
      metadata,
      defaultFileName: sanitizeFileName(title, "笔记"),
    });

    if (result.canceled) return;

    if (result.filePath) {
      if (result.warnings.length > 0) {
        toast.warning(notebookCount("note.epubWarnings", result.warnings.length));
      } else {
        toast.success(t("note.epubExported"));
      }
      return;
    }

    toast.error(result.warnings[0] || t("note.epubFailed"));
  } catch (error) {
    console.error("Export EPUB failed:", error);
    toast.error(t("note.epubFailed"));
  }
}

export async function exportNotePdf(content: Descendant[], title: string) {
  try {
    const metadata = buildDefaultEpubMetadata({ content, title });
    const result = await exportSlateToPdfWithDialog({
      content,
      metadata,
      defaultFileName: sanitizeFileName(title, "笔记"),
    });

    if (result.canceled) return;

    if (result.filePath) {
      if (result.warnings.length > 0) {
        toast.warning(notebookCount("note.pdfWarnings", result.warnings.length));
      } else {
        toast.success(t("note.pdfExported"));
      }
      return;
    }

    toast.error(result.warnings[0] || t("note.pdfFailed"));
  } catch (error) {
    console.error("Export PDF failed:", error);
    toast.error(t("note.pdfFailed"));
  }
}

export async function exportMindMapElementToPng(
  exportElement: HTMLElement | null,
  title: string,
  onExportingChange?: (exporting: boolean) => void
) {
  if (!exportElement) {
    toast.error(t("note.noMap"));
    return;
  }

  // 优先导出思维导图真实画布层（含 SVG 连线与节点），避免只截到外层视口
  const mindMapSvg = exportElement.querySelector("svg.pointer-events-none") as SVGSVGElement | null;
  const captureTarget = (mindMapSvg?.parentElement as HTMLElement | null) || exportElement;

  const rect = captureTarget.getBoundingClientRect();
  if (!rect.width || !rect.height) {
    toast.error(t("note.mapNotReady"));
    return;
  }

  onExportingChange?.(true);
  try {
    const originalStyle = {
      width: captureTarget.style.width,
      height: captureTarget.style.height,
      maxHeight: captureTarget.style.maxHeight,
      overflow: captureTarget.style.overflow,
      transform: captureTarget.style.transform,
      transformOrigin: captureTarget.style.transformOrigin,
      background: captureTarget.style.background,
    };

    const computed = window.getComputedStyle(captureTarget);
    const computedWidth = parseFloat(computed.width) || rect.width;
    const computedHeight = parseFloat(computed.height) || rect.height;

    captureTarget.style.width = `${Math.ceil(computedWidth)}px`;
    captureTarget.style.height = `${Math.ceil(computedHeight)}px`;
    captureTarget.style.maxHeight = "none";
    captureTarget.style.overflow = "visible";
    captureTarget.style.transformOrigin = "top left";
    captureTarget.style.transform = "none";
    if (!captureTarget.style.background) {
      captureTarget.style.background = computed.backgroundColor || "#ffffff";
    }

    let blob: Blob;
    try {
      await new Promise<void>(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });

      blob = await captureBlobWithSnapdom(captureTarget, {
        dpr: window.devicePixelRatio || 2,
        type: "png",
        quality: 0.95,
        filter: element => {
          const el = element as HTMLElement | null;
          return !el?.hasAttribute?.("data-export-mask");
        },
        filterMode: "hide",
      });
    } finally {
      captureTarget.style.width = originalStyle.width;
      captureTarget.style.height = originalStyle.height;
      captureTarget.style.maxHeight = originalStyle.maxHeight;
      captureTarget.style.overflow = originalStyle.overflow;
      captureTarget.style.transform = originalStyle.transform;
      captureTarget.style.transformOrigin = originalStyle.transformOrigin;
      captureTarget.style.background = originalStyle.background;
    }

    const filename = `${sanitizeFileName(title, "思维导图")}.png`;
    downloadBlob(blob, filename);
    toast.success(t("note.imageExported"));
  } catch (error) {
    console.error("Export mindmap image failed:", error);
    toast.error(t("note.exportFailed"));
  } finally {
    onExportingChange?.(false);
  }
}
