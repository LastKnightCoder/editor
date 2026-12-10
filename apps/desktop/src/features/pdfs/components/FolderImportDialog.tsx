/**
 * 文件夹导入预览：子文件夹映射为层级标签（接在当前标签下 / 以文件夹名为起点 / 只打当前标签），
 * 逐份列出将打的标签与「新增 / 已存在」；内容相同的已有条目不重复建，标签追加上去。
 */

import { pdfText, pdfValue, usePdfI18n } from "../i18n";
import { ebookText, useEbookI18n } from "@/features/ebooks/i18n";
import { useEffect, useMemo, useState } from "react";
import { Folder } from "lucide-react";
import { Button, Dialog, DialogBody, Radio, RadioGroup, cn, toast } from "@tau/ui";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { folderImportTag, type FolderImportMode } from "../model";
import type { ScannedPdf } from "../import-scan";
import { existingPdfHashes, hashPdfFile, useDatabaseReady, type PdfImportItem } from "../queries";
import { existingEbookHashes } from "@/features/ebooks/queries";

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
  const { commands } = useDatabaseCommands(PREVIEW_COMMANDS, database);
  const [mode, setMode] = useState<FolderImportMode>(inherit ? "under" : "root");
  const [hashes, setHashes] = useState<string[] | null>(null);
  const [existing, setExisting] = useState<Set<string>>(new Set());

  useEffect(() => {
    setMode(inherit ? "under" : "root");
    setHashes(null);
    setExisting(new Set());
    if (!files) return;
    let cancelled = false;
    void (async () => {
      const list: string[] = [];
      for (const item of files) {
        if (cancelled) return;
        list.push(await hashPdfFile(item.file));
      }
      const [foundPdf, foundEbook] = await Promise.all([
        commands.existingPdfHashes(list),
        commands.existingEbookHashes(list),
      ]);
      if (cancelled) return;
      const mergedFound = new Set([...foundPdf, ...foundEbook]);
      setHashes(list);
      setExisting(mergedFound);
    })().catch(error => {
      if (cancelled) return;
      console.error("[pdfs] 导入预览失败", error);
      toast.error(pdfText("feedback.addFailed"));
    });
    return () => {
      cancelled = true;
    };
  }, [files, inherit, commands]);

  const rows = useMemo(() => {
    const seen = new Set<string>();
    return (files ?? []).map((item, index) => {
      const hash = hashes?.[index];
      // 同批第二份相同内容也算已存在
      const duplicate = hash ? existing.has(hash) || seen.has(hash) : false;
      if (hash) seen.add(hash);
      return { ...item, hash, duplicate, tag: folderImportTag(item.dirs, mode, inherit) };
    });
  }, [files, hashes, existing, mode, inherit]);

  const root = files?.find(item => item.dirs.length)?.dirs[0] ?? "";
  const folders = new Set(rows.map(row => row.dirs.slice(1).join("/")).filter(Boolean)).size;
  const duplicates = rows.filter(row => row.duplicate).length;

  return (
    <Dialog
      open={files !== null}
      onOpenChange={open => !open && onClose()}
      title={pdfText("import.folderTitle")}
      size="lg"
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {pdfText("action.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!rows.length || !hashes}
            onClick={() =>
              onImport(
                rows.map(row => ({
                  file: row.file,
                  hash: row.hash,
                  tags: row.tag ? [row.tag] : [],
                }))
              )
            }
          >
            {pdfText("import.confirm", { count: pdfValue(rows.length) })}
          </Button>
        </>
      }
    >
      <DialogBody>
        <div className="flex flex-col gap-4">
          <div className="border-line-1 flex items-center gap-3 rounded-[12px] border px-3.5 py-3">
            <Folder className="text-ink-3 size-[18px] shrink-0" strokeWidth={1.6} />
            <div className="min-w-0">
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
              </p>
            </div>
          </div>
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
                inherit ? pdfText("import.modeFlat", { tag: inherit }) : pdfText("import.modeNone")
              }
              description={pdfText("import.modeFlatHint")}
            />
          </RadioGroup>
          <div className="border-line-1 max-h-[240px] overflow-y-auto rounded-[12px] border">
            {rows.map((row, index) => (
              <div
                key={index}
                className="border-line-1 flex h-9 items-center gap-3 border-b px-3 last:border-b-0"
              >
                <span className="text-tau-sm min-w-0 flex-1 truncate">
                  {row.dirs.length > 0 && <span className="text-ink-3">{row.dirs.join("/")}/</span>}
                  {row.file.name}
                </span>
                {row.tag ? (
                  <span className="text-tau-micro bg-accent-soft text-accent-text max-w-[200px] shrink-0 truncate rounded-full px-2 py-px">
                    {row.tag}
                  </span>
                ) : (
                  <span className="text-tau-micro text-ink-3 shrink-0">
                    {pdfText("import.noTag")}
                  </span>
                )}
                <span
                  className={cn(
                    "text-tau-micro w-[92px] shrink-0 text-right",
                    row.duplicate ? "text-ink-3" : "text-ok"
                  )}
                >
                  {!hashes
                    ? "…"
                    : row.duplicate
                      ? pdfText("import.duplicate")
                      : pdfText("import.new")}
                </span>
              </div>
            ))}
          </div>
          <p className="text-tau-sm text-ink-3 tabular-nums">
            {duplicates > 0
              ? pdfText("import.footDuplicate", {
                  added: pdfValue(rows.length - duplicates),
                  merged: pdfValue(duplicates),
                })
              : pdfText("import.footNew", { count: pdfValue(rows.length) })}
          </p>
        </div>
      </DialogBody>
    </Dialog>
  );
}
