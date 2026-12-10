/**
 * 电子书标注导出弹窗：支持按章分组 / 平铺、颜色筛选、Markdown 实时预览，一键复制或新建为文章。
 */

import { useMemo, useState } from "react";
import { Copy, Download, FileText } from "lucide-react";
import { Button, Checkbox, Dialog, DialogBody, cn, toast } from "@tau/ui";
import { saveFileWithDialog, showInFolder } from "@/commands";
import { createArticle } from "@/commands/article";
import { recordLineage } from "@/commands/lineage";
import { importFromMarkdown } from "@/utils/markdown";
import { openContentInDock } from "@/features/content-dock/openInDock";
import type { Ebook, EbookAnnotation } from "@/types";
import {
  COLOR_SPECS,
  PICKABLE_COLORS,
  type AnnotationFilter,
} from "@/features/pdfs/reader/annotationModel";
import { pdfText, usePdfI18n } from "@/features/pdfs/i18n";
import { ebookDisplayTitle, ebookText, useEbookI18n } from "../../i18n";
import { filterEbookAnnotations, formatEbookAnnotationsMarkdown } from "../../model";
import { invalidateEbookRelated } from "../ebookRelated";
import useSettingStore from "@/stores/useSettingStore";

export function EbookExportDialog({
  open,
  book,
  annotations,
  onClose,
}: {
  open: boolean;
  book: Ebook;
  annotations: EbookAnnotation[];
  onClose: () => void;
}) {
  usePdfI18n();
  useEbookI18n();
  const databaseName = useSettingStore(s => s.setting.database.active);
  const [filter, setFilter] = useState<AnnotationFilter>("all");
  const [groupByChapter, setGroupByChapter] = useState(true);
  const [includeQuote, setIncludeQuote] = useState(true);
  const [includeNotes, setIncludeNotes] = useState(true);
  const [includeLocation, setIncludeLocation] = useState(true);
  const [creating, setCreating] = useState(false);
  const [savingMd, setSavingMd] = useState(false);

  const filtered = useMemo(
    () => filterEbookAnnotations(annotations, filter),
    [annotations, filter]
  );

  const markdown = useMemo(
    () =>
      formatEbookAnnotationsMarkdown(book, filtered, {
        groupByChapter,
        includeQuote,
        includeNotes,
        includeLocation,
      }),
    [book, filtered, groupByChapter, includeQuote, includeNotes, includeLocation]
  );

  const copyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      toast.success(pdfText("export.markdownCopied"));
    } catch {
      toast.error(pdfText("feedback.copyFailed"));
    }
  };

  const saveMarkdownFile = async () => {
    if (savingMd || filtered.length === 0) return;
    setSavingMd(true);
    try {
      const base =
        ebookDisplayTitle(book)
          .replace(/[\\/:*?"<>|]/g, "_")
          .trim() || "ebook";
      const result = await saveFileWithDialog({
        defaultFileName: `${base}-notes.md`,
        filters: [{ name: "Markdown", extensions: ["md"] }],
        data: markdown,
      });
      if (result.canceled || !result.filePath) return;
      const savedPath = result.filePath;
      toast.success(pdfText("export.markdownSaved"), {
        action: {
          label: pdfText("file.reveal"),
          onClick: () => void showInFolder(savedPath),
        },
      });
    } catch (error) {
      console.error("[ebooks] 保存 Markdown 失败", error);
      toast.error(pdfText("export.markdownSaveFailed"));
    } finally {
      setSavingMd(false);
    }
  };

  const createArticleFromExport = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const content = importFromMarkdown(markdown);
      const article = await createArticle({
        title: `${ebookDisplayTitle(book)} · ${ebookText("export.notesTitleSuffix")}`,
        author: book.author ?? "",
        content,
        tags: book.tags ?? [],
        links: [],
        bannerBg: "",
        isTop: false,
        isDelete: false,
        count: markdown.length,
      });
      await recordLineage({
        src: { kind: "ebook", id: book.id },
        dst: { kind: "article", id: article.id },
        relation: "derived",
      });
      invalidateEbookRelated(databaseName, book.id);
      onClose();
      void openContentInDock({ kind: "article", id: article.id });
      toast.success(pdfText("export.articleCreated"));
    } catch (error) {
      console.error("[ebooks] 导出为文章失败", error);
      toast.error(pdfText("export.articleCreateFailed"));
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onClose()}
      title={ebookText("export.title")}
      size="lg"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {pdfText("action.cancel")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={Copy}
            disabled={filtered.length === 0}
            onClick={() => void copyMarkdown()}
          >
            {pdfText("export.copyMarkdown")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={Download}
            loading={savingMd}
            disabled={filtered.length === 0}
            onClick={() => void saveMarkdownFile()}
          >
            {pdfText("export.saveMarkdown")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={FileText}
            loading={creating}
            disabled={filtered.length === 0}
            onClick={() => void createArticleFromExport()}
          >
            {pdfText("export.createArticle")}
          </Button>
        </>
      }
    >
      <DialogBody className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center gap-2">
          {(["all", "notes"] as const).map(item => (
            <button
              key={item}
              type="button"
              onClick={() => setFilter(item)}
              className={cn(
                "text-tau-micro rounded-full border px-2.5 py-1 transition-colors",
                filter === item
                  ? "border-accent bg-accent-soft text-accent-text font-medium"
                  : "border-line-1 text-ink-2 hover:bg-hover"
              )}
            >
              {item === "all" ? pdfText("source.all") : pdfText("filter.hasNotes")}
            </button>
          ))}
          {PICKABLE_COLORS.map(color => (
            <button
              key={color}
              type="button"
              onClick={() => setFilter(prev => (prev === color ? "all" : color))}
              className={cn(
                "size-4 rounded-full border-2 transition-transform",
                COLOR_SPECS[color].swatch,
                filter === color ? "border-ink-1 scale-110" : "border-transparent opacity-70"
              )}
            />
          ))}
          <span className="text-tau-micro text-ink-3 ml-auto tabular-nums">
            {filtered.length} / {annotations.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <Checkbox
            checked={groupByChapter}
            onChange={e => setGroupByChapter(e.target.checked)}
            label={ebookText("export.byChapter")}
          />
          <Checkbox
            checked={includeQuote}
            onChange={e => setIncludeQuote(e.target.checked)}
            label={pdfText("copy.original")}
          />
          <Checkbox
            checked={includeNotes}
            onChange={e => setIncludeNotes(e.target.checked)}
            label={pdfText("copy.notes")}
          />
          <Checkbox
            checked={includeLocation}
            onChange={e => setIncludeLocation(e.target.checked)}
            label={pdfText("info.location")}
          />
        </div>

        <pre className="border-line-1 bg-canvas text-ink-2 max-h-[320px] overflow-auto rounded-[10px] border p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap">
          {markdown}
        </pre>
      </DialogBody>
    </Dialog>
  );
}
