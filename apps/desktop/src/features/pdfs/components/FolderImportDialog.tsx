/**
 * 文件夹导入预览：子文件夹映射为层级标签（接在当前标签下 / 以文件夹名为起点 / 只打当前标签），
 * 逐份列出格式徽标、标签与「新增 / 已存在 / 含 DRM 加密」；
 * 包含 TXT 时支持预览默认分章数、单本点「调整」定制或一键「全部 AI 识别」（前本规则可命中时智能复用，省 Token）。
 */

import { pdfText, pdfValue, usePdfI18n } from "../i18n";
import { ebookText, useEbookI18n } from "@/features/ebooks/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { Folder, Sparkles } from "lucide-react";
import { Button, Dialog, DialogBody, Radio, RadioGroup, cn, toast } from "@tau/ui";
import {
  DEFAULT_TXT_PARSE_OPTIONS,
  decodeTxtBytes,
  isMobiDrmProtected,
  type TxtParseOptions,
} from "@tau/epub-engine";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import useSettingStore from "@/stores/useSettingStore";
import { folderImportTag, type FolderImportMode } from "../model";
import type { ScannedPdf } from "../import-scan";
import { existingPdfHashes, hashPdfFile, useDatabaseReady, type PdfImportItem } from "../queries";
import { existingEbookHashes } from "@/features/ebooks/queries";
import { detectEbookFormat, isMobiOrAzw3File, isTxtFile } from "@/features/ebooks/model";
import { splitTxtInWorker } from "@/features/ebooks/txtSplitPreview";
import { generateTxtSplitRuleWithAi } from "@/features/ebooks/txtSplitAi";
import {
  TxtSplitDialog,
  type TxtSplitSourceFile,
} from "@/features/ebooks/components/TxtSplitDialog";

const PREVIEW_COMMANDS = { existingPdfHashes, existingEbookHashes };

export function FolderImportDialog({
  files,
  inherit,
  onClose,
  onImport,
}: {
  /** null = 关闭 */
  files: ScannedPdf[] | null;
  /** 侧栏当前选中的标签 */
  inherit: string | null;
  onClose(): void;
  onImport(items: PdfImportItem[]): void;
}) {
  usePdfI18n();
  useEbookI18n();
  const { database } = useDatabaseReady();
  const activeDb = useSettingStore(s => s.setting.database.active);
  const { commands, connectionId } = useDatabaseCommands(PREVIEW_COMMANDS, database);
  const [mode, setMode] = useState<FolderImportMode>(inherit ? "under" : "root");
  const [hashes, setHashes] = useState<string[] | null>(null);
  const [existing, setExisting] = useState<Set<string>>(new Set());
  const [drmFlags, setDrmFlags] = useState<boolean[]>([]);
  const [txtBytesByIdx, setTxtBytesByIdx] = useState<Record<number, Uint8Array>>({});
  const [txtOptionsByIdx, setTxtOptionsByIdx] = useState<Record<number, TxtParseOptions>>({});
  const [txtChapterCountByIdx, setTxtChapterCountByIdx] = useState<Record<number, number>>({});
  const [editingTxtIndices, setEditingTxtIndices] = useState<number[] | null>(null);
  const [batchAiRunning, setBatchAiRunning] = useState(false);

  const batchAiRef = useRef<AbortController | null>(null);
  const cancelBatchAi = () => {
    batchAiRef.current?.abort();
    batchAiRef.current = null;
  };

  useEffect(() => {
    cancelBatchAi();
    setMode(inherit ? "under" : "root");
    setHashes(null);
    setExisting(new Set());
    setDrmFlags([]);
    setTxtBytesByIdx({});
    setTxtOptionsByIdx({});
    setTxtChapterCountByIdx({});
    setEditingTxtIndices(null);
    setBatchAiRunning(false);
    if (!files) return;
    let cancelled = false;
    const previewController = new AbortController();
    void (async () => {
      const list: string[] = [];
      const drmList: boolean[] = [];
      const nextTxtBytes: Record<number, Uint8Array> = {};
      const nextTxtOpts: Record<number, TxtParseOptions> = {};
      const nextTxtCounts: Record<number, number> = {};

      for (let i = 0; i < files.length; i += 1) {
        if (cancelled) return;
        const f = files[i].file;
        list.push(await hashPdfFile(f));
        if (isMobiOrAzw3File(f)) {
          const head = new Uint8Array(await f.arrayBuffer());
          drmList.push(isMobiDrmProtected(head));
        } else {
          drmList.push(false);
        }
        if (isTxtFile(f)) {
          const bytes = new Uint8Array(await f.arrayBuffer());
          nextTxtBytes[i] = bytes;
          nextTxtOpts[i] = DEFAULT_TXT_PARSE_OPTIONS;
          const decoded = decodeTxtBytes(bytes);
          nextTxtCounts[i] = (
            await splitTxtInWorker(
              decoded.text,
              DEFAULT_TXT_PARSE_OPTIONS,
              decoded.detectedEncoding,
              previewController.signal
            )
          ).chapters.length;
        }
      }
      const [foundPdf, foundEbook] = await Promise.all([
        commands.existingPdfHashes(list),
        commands.existingEbookHashes(list),
      ]);
      if (cancelled) return;
      const mergedFound = new Set([...foundPdf, ...foundEbook]);
      setHashes(list);
      setExisting(mergedFound);
      setDrmFlags(drmList);
      setTxtBytesByIdx(nextTxtBytes);
      setTxtOptionsByIdx(nextTxtOpts);
      setTxtChapterCountByIdx(nextTxtCounts);
    })().catch(error => {
      if (cancelled) return;
      console.error("[pdfs] 导入预览失败", error);
      toast.error(pdfText("feedback.addFailed"));
    });
    return () => {
      cancelled = true;
      previewController.abort();
      cancelBatchAi();
    };
  }, [files, inherit, commands, connectionId]);

  const rows = useMemo(() => {
    const seen = new Set<string>();
    return (files ?? []).map((item, index) => {
      const hash = hashes?.[index];
      const drm = Boolean(drmFlags[index]);
      const duplicate = !drm && hash ? existing.has(hash) || seen.has(hash) : false;
      if (!drm && hash) seen.add(hash);
      const isTxt = isTxtFile(item.file);
      const formatLabel = item.file.name.toLowerCase().endsWith(".pdf")
        ? "PDF"
        : detectEbookFormat(item.file.name).toUpperCase();
      return {
        ...item,
        index,
        hash,
        drm,
        isTxt,
        formatLabel,
        duplicate,
        tag: folderImportTag(item.dirs, mode, inherit),
      };
    });
  }, [files, hashes, drmFlags, existing, mode, inherit]);

  const importableRows = rows.filter(r => !r.drm);
  const txtRows = importableRows.filter(r => r.isTxt && !r.duplicate);
  const root = files?.find(item => item.dirs.length)?.dirs[0] ?? "";
  const folders = new Set(rows.map(row => row.dirs.slice(1).join("/")).filter(Boolean)).size;
  const duplicates = importableRows.filter(row => row.duplicate).length;
  const drmCount = rows.filter(row => row.drm).length;

  const runBatchAiForTxts = async () => {
    if (batchAiRef.current || txtRows.length === 0) return;
    const controller = new AbortController();
    batchAiRef.current = controller;
    setBatchAiRunning(true);
    let reusedCount = 0;
    let generatedCount = 0;
    let lastAiRule: TxtParseOptions | null = null;
    try {
      for (const row of txtRows) {
        if (controller.signal.aborted) return;
        const bytes = txtBytesByIdx[row.index];
        if (!bytes) continue;
        const { text, detectedEncoding } = decodeTxtBytes(bytes, "auto");
        // 优先尝试复用前一本 AI 规则，命中合理章数则省一次模型调用
        if (lastAiRule && lastAiRule.chapterPattern.trim()) {
          const reusedRule = lastAiRule;
          const trySplit = await splitTxtInWorker(
            text,
            reusedRule,
            detectedEncoding,
            controller.signal
          );
          if (controller.signal.aborted) return;
          if (trySplit.matchedByRule && trySplit.chapters.length >= 2) {
            setTxtOptionsByIdx(prev => ({ ...prev, [row.index]: reusedRule }));
            setTxtChapterCountByIdx(prev => ({
              ...prev,
              [row.index]: trySplit.chapters.length,
            }));
            reusedCount += 1;
            continue;
          }
        }
        const res = await generateTxtSplitRuleWithAi({
          fileName: row.file.name,
          text,
          encoding: "auto",
          mainDbName: activeDb,
          signal: controller.signal,
        });
        if (controller.signal.aborted || res.aborted || batchAiRef.current !== controller) return;
        if (res.ok && res.options) {
          const options = res.options;
          lastAiRule = options;
          const nextSplit = await splitTxtInWorker(
            text,
            options,
            detectedEncoding,
            controller.signal
          );
          if (controller.signal.aborted) return;
          setTxtOptionsByIdx(prev => ({ ...prev, [row.index]: options }));
          setTxtChapterCountByIdx(prev => ({
            ...prev,
            [row.index]: nextSplit.chapters.length,
          }));
          generatedCount += 1;
        } else if (res.error) {
          toast.error(`${row.file.name}: ${res.error}`);
          break;
        }
      }
      if (generatedCount + reusedCount > 0) {
        toast.success(
          reusedCount > 0
            ? `已完成 ${generatedCount + reusedCount} 本 TXT 智能分章（复用规则 ${reusedCount} 本）`
            : `已完成 ${generatedCount} 本 TXT 智能分章`
        );
      }
    } catch (error) {
      if (!controller.signal.aborted)
        toast.error(error instanceof Error ? error.message : "TXT 智能分章失败");
    } finally {
      if (batchAiRef.current === controller) {
        batchAiRef.current = null;
        setBatchAiRunning(false);
      }
    }
  };

  const editingTxtSources: TxtSplitSourceFile[] = useMemo(() => {
    if (!editingTxtIndices || !files) return [];
    const list: TxtSplitSourceFile[] = [];
    for (const idx of editingTxtIndices) {
      const bytes = txtBytesByIdx[idx];
      const f = files[idx]?.file;
      if (!bytes || !f) continue;
      list.push({
        id: String(idx),
        fileName: f.name,
        bytes,
        initialOptions: txtOptionsByIdx[idx] ?? DEFAULT_TXT_PARSE_OPTIONS,
      });
    }
    return list;
  }, [editingTxtIndices, files, txtBytesByIdx, txtOptionsByIdx]);

  return (
    <>
      <Dialog
        open={files !== null}
        onOpenChange={open => {
          if (!open) {
            cancelBatchAi();
            onClose();
          }
        }}
        title={pdfText("import.folderTitle")}
        size="lg"
        footer={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                cancelBatchAi();
                onClose();
              }}
            >
              {pdfText("action.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!importableRows.length || !hashes || batchAiRunning}
              onClick={() =>
                onImport(
                  importableRows.map(row => ({
                    file: row.file,
                    hash: row.hash,
                    tags: row.tag ? [row.tag] : [],
                    ...(row.isTxt
                      ? {
                          parseOptions: {
                            txt: txtOptionsByIdx[row.index] ?? DEFAULT_TXT_PARSE_OPTIONS,
                          },
                        }
                      : {}),
                  }))
                )
              }
            >
              {pdfText("import.confirm", { count: pdfValue(importableRows.length) })}
            </Button>
          </>
        }
      >
        <DialogBody>
          <div className="flex flex-col gap-3.5">
            <div className="border-line-2 flex items-center gap-3 rounded-[11px] border px-3.5 py-2.5">
              <Folder className="text-ink-3 size-[18px] shrink-0" strokeWidth={1.6} />
              <div className="min-w-0 flex-1">
                <p className="text-tau-body truncate font-semibold">
                  {root || pdfText("import.files")}
                </p>
                <p className="text-tau-sm text-ink-3">
                  {folders
                    ? ebookText("library.importSummaryFolders", {
                        count: rows.length,
                        folders,
                      })
                    : ebookText("library.importSummary", { count: rows.length })}
                  {drmCount > 0 ? ` · ${drmCount} 本含 DRM 加密已跳过` : ""}
                </p>
              </div>
            </div>

            {txtRows.length > 0 && hashes && (
              <div className="border-line-1 flex items-center justify-between gap-2 rounded-[10px] border border-dashed px-3 py-2 text-[12px]">
                <span className="text-ink-2">
                  含 <strong className="text-ink-1">{txtRows.length} 本 TXT</strong>
                  ：默认智能分章，可一键批量 AI 识别或点单本调整
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={batchAiRunning}
                    onClick={() => void runBatchAiForTxts()}
                    className="text-accent-text hover:bg-accent-soft inline-flex items-center gap-1 rounded px-2 py-1 text-[11.5px] font-medium disabled:opacity-50"
                  >
                    <Sparkles size={12} />
                    {batchAiRunning ? "AI 识别中…" : "全部 AI 识别"}
                  </button>
                  <button
                    type="button"
                    disabled={batchAiRunning}
                    onClick={() => setEditingTxtIndices(txtRows.map(r => r.index))}
                    className="text-ink-2 hover:bg-hover hover:text-ink-1 rounded px-2 py-1 text-[11.5px]"
                  >
                    统一预览
                  </button>
                </div>
              </div>
            )}

            <RadioGroup
              label={pdfText("import.tagMode")}
              value={mode}
              onValueChange={value => setMode(value as FolderImportMode)}
              orientation="vertical"
            >
              {inherit && (
                <Radio
                  value="under"
                  label={pdfText("import.modeUnder", { tag: inherit })}
                  description={pdfText("import.modeUnderHint")}
                />
              )}
              <Radio
                value="root"
                label={pdfText("import.modeRoot")}
                description={
                  inherit
                    ? pdfText("import.modeRootHintWithout", { tag: inherit })
                    : pdfText("import.modeRootHint")
                }
              />
              <Radio
                value="flat"
                label={
                  inherit
                    ? pdfText("import.modeFlat", { tag: inherit })
                    : pdfText("import.modeNone")
                }
                description={pdfText("import.modeFlatHint")}
              />
            </RadioGroup>

            <div className="border-line-2 max-h-[240px] overflow-y-auto rounded-[11px] border">
              {rows.map(row => (
                <div
                  key={row.index}
                  className={cn(
                    "border-line-2 flex min-h-9 items-center gap-2.5 border-b px-3 py-1.5 last:border-b-0",
                    row.drm && "bg-danger-soft/50"
                  )}
                >
                  <span className="bg-hover text-ink-2 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold">
                    {row.formatLabel}
                  </span>
                  <span className="text-tau-sm min-w-0 flex-1 truncate">
                    {row.dirs.length > 0 && (
                      <span className="text-ink-3">{row.dirs.join("/")}/</span>
                    )}
                    {row.file.name}
                  </span>
                  {row.tag ? (
                    <span className="text-tau-micro bg-accent-soft text-accent-text max-w-[150px] shrink-0 truncate rounded-full px-2 py-px">
                      {row.tag}
                    </span>
                  ) : (
                    <span className="text-tau-micro text-ink-3 shrink-0">
                      {pdfText("import.noTag")}
                    </span>
                  )}
                  {row.isTxt && !row.duplicate && hashes ? (
                    <button
                      type="button"
                      disabled={batchAiRunning}
                      onClick={() => setEditingTxtIndices([row.index])}
                      className="text-accent-text hover:bg-accent-soft shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium"
                    >
                      {txtOptionsByIdx[row.index]?.ruleLabel ?? "默认智能"} (
                      {txtChapterCountByIdx[row.index] ?? 1}章) · 调整
                    </button>
                  ) : (
                    <span
                      className={cn(
                        "text-tau-micro shrink-0 text-right",
                        row.drm
                          ? "text-danger font-medium"
                          : row.duplicate
                            ? "text-ink-3"
                            : "text-ok"
                      )}
                    >
                      {!hashes
                        ? "…"
                        : row.drm
                          ? "含 DRM 加密"
                          : row.duplicate
                            ? pdfText("import.duplicate")
                            : pdfText("import.new")}
                    </span>
                  )}
                </div>
              ))}
            </div>

            <p className="text-tau-sm text-ink-3 tabular-nums">
              {duplicates > 0
                ? pdfText("import.footDuplicate", {
                    added: pdfValue(importableRows.length - duplicates),
                    merged: pdfValue(duplicates),
                  })
                : pdfText("import.footNew", { count: pdfValue(importableRows.length) })}
            </p>
          </div>
        </DialogBody>
      </Dialog>

      <TxtSplitDialog
        open={Boolean(editingTxtIndices && editingTxtSources.length > 0)}
        mode="import"
        sources={editingTxtSources}
        onClose={() => setEditingTxtIndices(null)}
        onConfirm={({ optionsById, chapterCountById }) => {
          setTxtOptionsByIdx(prev => {
            const next = { ...prev };
            for (const [key, options] of Object.entries(optionsById)) next[Number(key)] = options;
            return next;
          });
          setTxtChapterCountByIdx(prev => {
            const next = { ...prev };
            for (const [key, count] of Object.entries(chapterCountById)) next[Number(key)] = count;
            return next;
          });
          setEditingTxtIndices(null);
        }}
      />
    </>
  );
}
