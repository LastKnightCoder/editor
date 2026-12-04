/**
 * PDF 导出弹窗（带标注 PDF / 标注笔记 Markdown & 生成文章）：
 * - HUD 溢出菜单进入默认落到「带标注的 PDF」；左面板「标注」导出图标进入默认落到「标注笔记」并继承当前筛选；
 * - 筛选条件（全部 / 仅含批注 / 颜色多选）在双 Tab 间共享，实时更新命中计数与 Markdown 预览；
 * - 导出 PDF 与生成文章期间锁定关闭，避免半途打断；保存成功后 toast 附带「在文件夹中显示 / 打开文章」。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BookOpen, Check, Copy, Download, FileText, Info } from "lucide-react";
import { useRender } from "@embedpdf/react/render";
import { usePageList } from "@embedpdf/react/runtime";
import { Button, Dialog, DialogBody, FilterPill, cn, toast } from "@tau/ui";
import { saveFileWithDialog, showInFolder } from "@/commands";
import { getWindowDatabaseConnection } from "@/services/command-context";
import type { EHighlightColor, PdfAnnotation } from "@/types";
import { pdfFileTitle, pdfText, pdfValue, usePdfI18n } from "../../i18n";
import { COLOR_SPECS, PICKABLE_COLORS, type AnnotationFilter } from "../annotationModel";
import { getPdfEngine } from "../engine";
import type { OutlineRow } from "../outline";
import {
  DEFAULT_NOTES_OPTIONS,
  DEFAULT_PDF_INCLUDE,
  PdfAreaImageError,
  buildAnnotatedPdfBytes,
  createArticleFromPdfAnnotations,
  filterExportRecords,
  formatAnnotationsMarkdown,
  isPdfExportScopeActive,
  openPdfExportArticle,
  partitionExportRecords,
  selectPdfExportRecords,
  suggestedExportFileName,
  type ExportMarkdownLabels,
  type NotesExportOptions,
  type NotesGroupBy,
  type PdfExportInclude,
} from "../pdfExport";

export type PdfExportTab = "pdf" | "notes";

export interface PdfExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab: PdfExportTab;
  initialFilter?: AnnotationFilter;
  databaseName: string;
  fileName: string;
  fileBytes: Uint8Array | null;
  getPassword?: () => string | undefined;
  records: readonly PdfAnnotation[];
  outline: readonly OutlineRow[];
}

function initialFilterState(filter?: AnnotationFilter): {
  onlyWithNotes: boolean;
  colors: Set<EHighlightColor>;
} {
  if (!filter || filter === "all") {
    return { onlyWithNotes: false, colors: new Set() };
  }
  if (filter === "notes") {
    return { onlyWithNotes: true, colors: new Set() };
  }
  return { onlyWithNotes: false, colors: new Set([filter]) };
}

export function PdfExportDialog({
  open,
  onOpenChange,
  initialTab,
  initialFilter,
  databaseName,
  fileName,
  fileBytes,
  getPassword,
  records,
  outline,
}: PdfExportDialogProps) {
  const { t } = usePdfI18n();

  const render = useRender();
  const pages = usePageList();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<PdfExportTab>(initialTab);
  const [onlyWithNotes, setOnlyWithNotes] = useState(false);
  const [colors, setColors] = useState<Set<EHighlightColor>>(() => new Set());
  const [pdfInclude, setPdfInclude] = useState<PdfExportInclude>(DEFAULT_PDF_INCLUDE);
  const [notesOptions, setNotesOptions] = useState<NotesExportOptions>(DEFAULT_NOTES_OPTIONS);
  const [busyAction, setBusyAction] = useState<"pdf" | "md" | "article" | null>(null);
  const lifetime = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setBusyAction(null);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    const next = initialFilterState(initialFilter);
    setOnlyWithNotes(next.onlyWithNotes);
    setColors(next.colors);
    setPdfInclude(DEFAULT_PDF_INCLUDE);
  }, [open, initialTab, initialFilter]);

  const title = pdfFileTitle(fileName);

  const filtered = useMemo(
    () => filterExportRecords(records, { onlyWithNotes, colors }),
    [records, onlyWithNotes, colors]
  );

  const partitions = useMemo(() => partitionExportRecords(filtered), [filtered]);
  const pdfSelected = useMemo(
    () => selectPdfExportRecords(filtered, pdfInclude),
    [filtered, pdfInclude]
  );
  const pdfSelectedCount =
    pdfSelected.markups.length + pdfSelected.areas.length + pdfSelected.margins.length;

  const labels = useMemo<ExportMarkdownLabels>(
    () => ({
      titleSuffix: t("export.notesTitleSuffix"),
      pageHeading: page => t("page.number", { page: pdfValue(page) }),
      pageBadge: page => `p.${page}`,
      areaLabel: t("export.areaPlaceholder"),
      marginLabel: t("note.margin"),
      colorLabel: color => t(`color.${color}`),
    }),
    [t]
  );

  const markdownPreview = useMemo(() => {
    if (!open || tab !== "notes") return "";
    return formatAnnotationsMarkdown({
      title,
      records: filtered,
      outline,
      options: notesOptions,
      labels,
    });
  }, [open, tab, title, filtered, outline, notesOptions, labels]);

  const toggleColor = (color: EHighlightColor) => {
    setColors(prev => {
      const next = new Set(prev);
      if (next.has(color)) next.delete(color);
      else next.add(color);
      return next;
    });
  };

  const handleExportPdf = async () => {
    const signal = lifetime.current?.signal;
    if (!fileBytes || busyAction || !signal || signal.aborted) return;
    setBusyAction("pdf");
    try {
      const bytes = await buildAnnotatedPdfBytes({
        engine: getPdfEngine(),
        fileBytes,
        password: getPassword?.(),
        records: filtered,
        include: pdfInclude,
      });
      signal.throwIfAborted();
      const result = await saveFileWithDialog({
        defaultFileName: suggestedExportFileName(fileName, "-annotated", "pdf"),
        filters: [{ name: "PDF", extensions: ["pdf"] }],
        data: bytes,
      });
      signal.throwIfAborted();
      if (result.canceled || !result.filePath) return;
      const savedPath = result.filePath;
      onOpenChange(false);
      toast.success(
        pdfSelectedCount > 0
          ? pdfText("export.pdfSavedWithCount", { count: pdfValue(pdfSelectedCount) })
          : pdfText("export.pdfSavedClean"),
        {
          action: {
            label: pdfText("file.reveal"),
            onClick: () => void showInFolder(savedPath),
          },
        }
      );
    } catch (error) {
      if (signal.aborted) return;
      console.error("[pdf-export] 导出 PDF 失败", error);
      toast.error(pdfText("export.pdfFailed"));
    } finally {
      if (!signal.aborted) setBusyAction(null);
    }
  };

  const handleCopyMarkdown = async () => {
    const signal = lifetime.current?.signal;
    if (filtered.length === 0 || !signal || signal.aborted) return;
    const md =
      markdownPreview ||
      formatAnnotationsMarkdown({
        title,
        records: filtered,
        outline,
        options: notesOptions,
        labels,
      });
    try {
      await navigator.clipboard.writeText(md);
      if (!signal.aborted) toast.success(pdfText("export.markdownCopied"));
    } catch {
      if (!signal.aborted) toast.error(pdfText("feedback.copyFailed"));
    }
  };

  const handleSaveMarkdown = async () => {
    const signal = lifetime.current?.signal;
    if (filtered.length === 0 || busyAction || !signal || signal.aborted) return;
    setBusyAction("md");
    try {
      const md =
        markdownPreview ||
        formatAnnotationsMarkdown({
          title,
          records: filtered,
          outline,
          options: notesOptions,
          labels,
        });
      const result = await saveFileWithDialog({
        defaultFileName: suggestedExportFileName(fileName, "-notes", "md"),
        filters: [{ name: "Markdown", extensions: ["md"] }],
        data: md,
      });
      signal.throwIfAborted();
      if (result.canceled || !result.filePath) return;
      const savedPath = result.filePath;
      onOpenChange(false);
      toast.success(pdfText("export.markdownSaved"), {
        action: {
          label: pdfText("file.reveal"),
          onClick: () => void showInFolder(savedPath),
        },
      });
    } catch (error) {
      if (signal.aborted) return;
      console.error("[pdf-export] 保存 Markdown 失败", error);
      toast.error(pdfText("export.markdownSaveFailed"));
    } finally {
      if (!signal.aborted) setBusyAction(null);
    }
  };

  const handleCreateArticle = async () => {
    const signal = lifetime.current?.signal;
    if (filtered.length === 0 || busyAction || !signal || signal.aborted) return;
    const scope = { ...getWindowDatabaseConnection(), databaseName, signal };
    if (!isPdfExportScopeActive(scope)) return;
    setBusyAction("article");
    try {
      const article = await createArticleFromPdfAnnotations({
        title,
        records: filtered,
        outline,
        options: notesOptions,
        labels,
        render,
        pages,
        scope,
      });
      if (!isPdfExportScopeActive(scope)) return;
      void queryClient.invalidateQueries({ queryKey: ["articles"] });
      onOpenChange(false);
      toast.success(pdfText("export.articleCreated"), {
        action: {
          label: pdfText("export.openArticle"),
          onClick: () => {
            void openPdfExportArticle(scope, article.id).catch(error => {
              console.error("[pdf-export] 打开文章失败", error);
              toast.error(
                pdfText(
                  isPdfExportScopeActive(scope)
                    ? "export.articleOpenFailed"
                    : "export.sourceChanged"
                )
              );
            });
          },
        },
      });
    } catch (error) {
      if (!isPdfExportScopeActive(scope)) return;
      console.error("[pdf-export] 生成文章失败", error);
      toast.error(
        pdfText(
          error instanceof PdfAreaImageError
            ? "export.articleImagesFailed"
            : "export.articleCreateFailed"
        )
      );
    } finally {
      if (!signal.aborted) setBusyAction(null);
    }
  };

  const busy = busyAction !== null;
  const impact =
    tab === "pdf"
      ? pdfSelectedCount > 0
        ? pdfText("export.pdfCountHint", { count: pdfValue(pdfSelectedCount) })
        : pdfText("export.pdfCleanHint")
      : pdfText("export.notesCountHint", { count: pdfValue(filtered.length) });

  const footer =
    tab === "pdf" ? (
      <>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => onOpenChange(false)}>
          {pdfText("action.cancel")}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={!fileBytes || busy}
          onClick={() => void handleExportPdf()}
        >
          <Download size={14} strokeWidth={1.85} />
          {busyAction === "pdf" ? pdfText("export.exporting") : pdfText("export.pdfAction")}
        </Button>
      </>
    ) : (
      <>
        <Button
          variant="secondary"
          size="sm"
          disabled={filtered.length === 0 || busy}
          onClick={() => void handleCopyMarkdown()}
        >
          <Copy size={14} strokeWidth={1.85} />
          {pdfText("export.copyMarkdown")}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={filtered.length === 0 || busy}
          onClick={() => void handleSaveMarkdown()}
        >
          <Download size={14} strokeWidth={1.85} />
          {busyAction === "md" ? pdfText("export.saving") : pdfText("export.saveMarkdown")}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={filtered.length === 0 || busy}
          onClick={() => void handleCreateArticle()}
        >
          <BookOpen size={14} strokeWidth={1.85} />
          {busyAction === "article"
            ? pdfText("export.creatingArticle")
            : pdfText("export.createArticle")}
        </Button>
      </>
    );

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={pdfText("export.title")}
      context={title}
      width={540}
      locked={busy}
      impact={impact}
      footer={footer}
    >
      {/* 顶部分段切换钉在滚动区外 */}
      <div className="px-5 pt-1 pb-2">
        <div
          role="tablist"
          aria-label={pdfText("export.format")}
          className="bg-surface-hover grid grid-cols-2 gap-1 rounded-[10px] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "pdf"}
            disabled={busy}
            onClick={() => setTab("pdf")}
            className={cn(
              "text-tau-sm inline-flex h-8 items-center justify-center gap-1.5 rounded-[7px] font-medium transition-all duration-150",
              tab === "pdf" ? "bg-surface text-ink-1 shadow-xs" : "text-ink-2 hover:text-ink-1"
            )}
          >
            <FileText size={14} strokeWidth={1.85} />
            {pdfText("export.tabPdf")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "notes"}
            disabled={busy}
            onClick={() => setTab("notes")}
            className={cn(
              "text-tau-sm inline-flex h-8 items-center justify-center gap-1.5 rounded-[7px] font-medium transition-all duration-150",
              tab === "notes" ? "bg-surface text-ink-1 shadow-xs" : "text-ink-2 hover:text-ink-1"
            )}
          >
            <BookOpen size={14} strokeWidth={1.85} />
            {pdfText("export.tabNotes")}
          </button>
        </div>
      </div>

      <DialogBody className="flex flex-col gap-3.5 pt-2">
        <fieldset disabled={busy} className="contents">
          {/* 共享筛选栏 */}
          <div>
            <div className="text-tau-meta text-ink-3 mb-1.5 flex items-center justify-between font-medium">
              <span>{pdfText("export.scopeLabel")}</span>
              <span className="font-normal tabular-nums">
                {records.length === 0
                  ? pdfText("export.noAnnotationsYet")
                  : pdfText("export.matchedCount", {
                      matched: pdfValue(filtered.length),
                      total: pdfValue(records.length),
                    })}
              </span>
            </div>
            <div className="bg-surface-hover/65 border-line-2 rounded-tau-md flex flex-wrap items-center gap-2 border px-3 py-2">
              <FilterPill
                active={!onlyWithNotes}
                onClick={() => setOnlyWithNotes(false)}
                label={pdfText("export.scopeAll")}
              />
              <FilterPill
                active={onlyWithNotes}
                onClick={() => setOnlyWithNotes(true)}
                label={pdfText("filter.hasNotes")}
              />
              <span aria-hidden className="bg-line-1 mx-0.5 h-4 w-px shrink-0" />
              <div className="flex items-center gap-2">
                {PICKABLE_COLORS.map(color => {
                  const active = colors.has(color);
                  const label = pdfText(`color.${color}`);
                  return (
                    <button
                      key={color}
                      type="button"
                      aria-pressed={active}
                      title={label}
                      aria-label={label}
                      onClick={() => toggleColor(color)}
                      className={cn(
                        "size-3.5 rounded-full transition-transform duration-150 hover:scale-110",
                        COLOR_SPECS[color].swatch,
                        active && "ring-accent ring-offset-surface ring-2 ring-offset-1"
                      )}
                    />
                  );
                })}
              </div>
              {colors.size > 0 && (
                <button
                  type="button"
                  onClick={() => setColors(new Set())}
                  className="text-tau-meta text-ink-3 hover:text-ink-1 ml-auto"
                >
                  {pdfText("export.resetColors")}
                </button>
              )}
            </div>
          </div>

          {tab === "pdf" ? (
            <>
              <div className="bg-surface-hover/65 border-line-2 rounded-tau-md flex flex-col gap-2.5 border p-3">
                <div className="grid grid-cols-3 gap-2">
                  <StatChip
                    count={partitions.markups.length}
                    label={pdfText("export.statMarkup")}
                    dimmed={!pdfInclude.markup || partitions.markups.length === 0}
                  />
                  <StatChip
                    count={partitions.areas.length}
                    label={pdfText("export.statArea")}
                    dimmed={!pdfInclude.area || partitions.areas.length === 0}
                  />
                  <StatChip
                    count={partitions.margins.length}
                    label={pdfText("export.statMargin")}
                    dimmed={!pdfInclude.margin || partitions.margins.length === 0}
                  />
                </div>
                <div className="text-tau-meta text-ink-2 flex items-start gap-1.5 leading-relaxed">
                  {pdfSelectedCount > 0 ? (
                    <Check size={14} strokeWidth={2} className="text-accent mt-0.5 shrink-0" />
                  ) : (
                    <Info size={14} strokeWidth={1.85} className="text-ink-3 mt-0.5 shrink-0" />
                  )}
                  <span>
                    {pdfSelectedCount > 0
                      ? pdfText("export.pdfCompatHint")
                      : pdfText("export.pdfEmptyCopyHint")}
                  </span>
                </div>
              </div>

              <div>
                <div className="text-tau-meta text-ink-3 mb-1.5 font-medium">
                  {pdfText("export.includeLabel")}
                </div>
                <div className="flex flex-col gap-1">
                  <IncludeRow
                    checked={pdfInclude.markup}
                    onChange={checked => setPdfInclude(prev => ({ ...prev, markup: checked }))}
                    label={pdfText("export.includeMarkup")}
                    hint={pdfText("export.includeMarkupHint")}
                  />
                  <IncludeRow
                    checked={pdfInclude.area}
                    onChange={checked => setPdfInclude(prev => ({ ...prev, area: checked }))}
                    label={pdfText("export.includeArea")}
                    hint={pdfText("export.includeAreaHint")}
                  />
                  <IncludeRow
                    checked={pdfInclude.margin}
                    onChange={checked => setPdfInclude(prev => ({ ...prev, margin: checked }))}
                    label={pdfText("export.includeMargin")}
                    hint={pdfText("export.includeMarginHint")}
                  />
                </div>
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="bg-surface-hover inline-flex gap-0.5 rounded-[7px] p-0.5">
                  {(
                    [
                      ["section", pdfText("export.groupSection")],
                      ["page", pdfText("export.groupPage")],
                      ["flat", pdfText("export.groupFlat")],
                    ] as Array<[NotesGroupBy, string]>
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setNotesOptions(prev => ({ ...prev, groupBy: value }))}
                      className={cn(
                        "text-tau-meta rounded-[5px] px-2.5 py-1 transition-all duration-150",
                        notesOptions.groupBy === value
                          ? "bg-surface text-ink-1 font-medium shadow-xs"
                          : "text-ink-2 hover:text-ink-1"
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="text-tau-meta text-ink-2 flex items-center gap-3">
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={notesOptions.showPage}
                      onChange={e =>
                        setNotesOptions(prev => ({ ...prev, showPage: e.target.checked }))
                      }
                      className="accent-accent size-3.5"
                    />
                    {pdfText("export.showPage")}
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={notesOptions.showColor}
                      onChange={e =>
                        setNotesOptions(prev => ({ ...prev, showColor: e.target.checked }))
                      }
                      className="accent-accent size-3.5"
                    />
                    {pdfText("export.showColor")}
                  </label>
                </div>
              </div>

              {filtered.length === 0 ? (
                <div className="bg-surface-hover/65 border-line-2 rounded-tau-md text-tau-meta text-ink-3 flex h-[196px] items-center justify-center border px-4 text-center">
                  {records.length === 0
                    ? pdfText("export.notesEmptyDoc")
                    : pdfText("export.notesEmptyFiltered")}
                </div>
              ) : (
                <pre className="bg-surface-hover/65 border-line-2 rounded-tau-md text-ink-1 h-[196px] overflow-y-auto border px-3.5 py-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap select-text">
                  {markdownPreview}
                </pre>
              )}

              {partitions.areas.length > 0 && (
                <p className="text-tau-meta text-ink-3 leading-relaxed">
                  {pdfText("export.articleAreaImageHint")}
                </p>
              )}
            </div>
          )}
        </fieldset>
      </DialogBody>
    </Dialog>
  );
}

function StatChip({ count, label, dimmed }: { count: number; label: string; dimmed: boolean }) {
  return (
    <div
      className={cn(
        "bg-surface border-line-2 rounded-tau-sm flex flex-col gap-0.5 border px-2.5 py-2 transition-opacity duration-150",
        dimmed && "opacity-45"
      )}
    >
      <span className="text-ink-1 text-[16px] leading-tight font-semibold tabular-nums">
        {count}
      </span>
      <span className="text-tau-meta text-ink-3">{label}</span>
    </div>
  );
}

function IncludeRow({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint: string;
}) {
  return (
    <label className="rounded-tau-sm hover:bg-hover flex cursor-pointer items-center gap-2.5 px-2.5 py-1.5 transition-colors duration-150">
      <input
        type="checkbox"
        checked={checked}
        onChange={e => onChange(e.target.checked)}
        className="accent-accent size-3.5 shrink-0"
      />
      <span className="text-tau-sm text-ink-1">{label}</span>
      <span className="text-tau-meta text-ink-3 ml-auto">{hint}</span>
    </label>
  );
}
