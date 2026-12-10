/**
 * PDF 多选工具条：基于共享 BatchDeleteBar 统一收展外壳与计数/全选/删除/完成布局，
 * 中段保留 PDF 专属批量整理动作（打标签 · 设状态 · 归档 / 取消归档 · 建索引 · 复制 BibTeX）。
 */

import { pdfText, pdfValue, usePdfI18n } from "../i18n";
import { Archive, ArchiveRestore, ChevronDown, CircleDot, Copy, Sparkles, Tag } from "lucide-react";
import { Button, Menu } from "@tau/ui";
import { BatchDeleteBar } from "@/features/shared/list/BatchControls";
import { useListI18n } from "@/features/shared/list/i18n";
import type { PdfReadingStatus } from "@/types";
import { isEbookEntry, type PdfEntry, type PdfTagNode } from "../model";
import { PdfTagPicker } from "./PdfTagPicker";

export function BatchActionBar({
  open,
  entries,
  totalVisible,
  allSelected,
  tree,
  onToggleAll,
  onToggleTag,
  onSetStatus,
  onBuildIndex,
  onCopyBibtex,
  onDelete,
  onCancel,
}: {
  open: boolean;
  entries: PdfEntry[];
  totalVisible: number;
  allSelected: boolean;
  tree: PdfTagNode[];
  onToggleAll(): void;
  onToggleTag(tag: string, add: boolean): void;
  onSetStatus(status: PdfReadingStatus | "unarchive"): void;
  onBuildIndex(): void;
  onCopyBibtex(): void;
  onDelete(): void;
  onCancel(): void;
}) {
  usePdfI18n();
  const { t: tList } = useListI18n();
  const count = entries.length;
  const disabled = count === 0;
  const allArchived = count > 0 && entries.every(e => e.status === "archived");
  const hasPdf = entries.some(e => !isEbookEntry(e));

  return (
    <BatchDeleteBar
      open={open}
      count={count}
      ariaLabel={pdfText("batch.label")}
      selectedLabel={pdfText("batch.count", { count: pdfValue(count) })}
      allSelected={allSelected}
      selectAllLabel={tList("batch.selectAll", { count: totalVisible })}
      selectAllDisabled={totalVisible === 0}
      onToggleAll={onToggleAll}
      onDelete={onDelete}
      onExit={onCancel}
      actions={
        <>
          {disabled ? (
            <Button variant="ghost" size="sm" icon={Tag} disabled>
              {pdfText("batch.tag")}
            </Button>
          ) : (
            <PdfTagPicker
              entries={entries}
              tree={tree}
              onToggle={onToggleTag}
              trigger={
                <Button variant="ghost" size="sm" icon={Tag}>
                  {pdfText("batch.tag")}
                </Button>
              }
            />
          )}
          {disabled ? (
            <Button variant="ghost" size="sm" icon={CircleDot} disabled>
              {pdfText("batch.status")}
              <ChevronDown className="text-ink-3 size-3.5" strokeWidth={1.75} />
            </Button>
          ) : (
            <Menu
              trigger={
                <Button variant="ghost" size="sm" icon={CircleDot}>
                  {pdfText("batch.status")}
                  <ChevronDown className="text-ink-3 size-3.5" strokeWidth={1.75} />
                </Button>
              }
            >
              {(["unread", "reading", "done"] as const).map(status => (
                <Menu.Item key={status} onSelect={() => onSetStatus(status)}>
                  {pdfText(`status.mark.${status}`)}
                </Menu.Item>
              ))}
            </Menu>
          )}
          <Button
            variant="ghost"
            size="sm"
            icon={allArchived ? ArchiveRestore : Archive}
            disabled={disabled}
            onClick={() => onSetStatus(allArchived ? "unarchive" : "archived")}
          >
            {allArchived ? pdfText("status.unarchive") : pdfText("status.archive")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon={Sparkles}
            disabled={disabled}
            onClick={onBuildIndex}
          >
            {pdfText("batch.index")}
          </Button>
          {hasPdf && (
            <Button
              variant="ghost"
              size="sm"
              icon={Copy}
              disabled={disabled}
              onClick={onCopyBibtex}
            >
              {pdfText("bib.copy")}
            </Button>
          )}
        </>
      }
    />
  );
}
