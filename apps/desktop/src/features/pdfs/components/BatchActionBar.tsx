/**
 * 多选工具条：选中数 > 0 时在纸顶筛选行下方展开（推开内容而非盖住）。
 * 打标签（三态浮层）· 设状态 · 归档 / 取消归档 · 建索引 · 复制 BibTeX · 删除 · 取消（Esc）。
 */

import { pdfText, pdfValue, usePdfI18n } from "../i18n";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  CircleDot,
  Copy,
  Sparkles,
  Tag,
  Trash2,
} from "lucide-react";
import { Button, Menu } from "@tau/ui";
import type { PdfReadingStatus } from "@/types";
import type { PdfEntry, PdfTagNode } from "../model";
import { PdfTagPicker } from "./PdfTagPicker";

export function BatchActionBar({
  entries,
  tree,
  onToggleTag,
  onSetStatus,
  onBuildIndex,
  onCopyBibtex,
  onDelete,
  onCancel,
}: {
  entries: PdfEntry[];
  tree: PdfTagNode[];
  onToggleTag(tag: string, add: boolean): void;
  onSetStatus(status: PdfReadingStatus | "unarchive"): void;
  onBuildIndex(): void;
  onCopyBibtex(): void;
  onDelete(): void;
  onCancel(): void;
}) {
  usePdfI18n();
  const open = entries.length > 0;
  const allArchived = open && entries.every(e => e.status === "archived");

  return (
    <div
      className="ease-tau-out grid transition-[grid-template-rows] duration-200"
      style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
      aria-hidden={!open}
      inert={!open}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          role="toolbar"
          aria-label={pdfText("batch.label")}
          className="border-line-1 mt-2 flex h-11 items-center gap-1.5 rounded-[12px] border px-2.5"
        >
          <span className="text-tau-meta text-ink-1 mr-1.5 font-semibold tabular-nums">
            {pdfText("batch.count", { count: pdfValue(entries.length) })}
          </span>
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
          <Button
            variant="ghost"
            size="sm"
            icon={allArchived ? ArchiveRestore : Archive}
            onClick={() => onSetStatus(allArchived ? "unarchive" : "archived")}
          >
            {allArchived ? pdfText("status.unarchive") : pdfText("status.archive")}
          </Button>
          <Button variant="ghost" size="sm" icon={Sparkles} onClick={onBuildIndex}>
            {pdfText("batch.index")}
          </Button>
          <Button variant="ghost" size="sm" icon={Copy} onClick={onCopyBibtex}>
            {pdfText("bib.copy")}
          </Button>
          <span className="bg-line-1 mx-1 h-4 w-px" />
          <Button
            variant="ghost"
            size="sm"
            icon={Trash2}
            className="text-danger"
            onClick={onDelete}
          >
            {pdfText("action.delete")}
          </Button>
          <span className="flex-1" />
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {pdfText("action.cancel")}
            <kbd className="text-tau-micro text-ink-3 font-sans">Esc</kbd>
          </Button>
        </div>
      </div>
    </div>
  );
}
