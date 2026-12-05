/**
 * 给一组 PDF 加减标签的浮层：三态勾选（全有 / 部分有 / 无），点一下部分或无 → 全加，全有 → 全摘。
 * 输入即按路径子串筛，没有同名标签时末行「新建」（`/` 分层）；面板不收，可连续勾。
 */

import { pdfText, pdfValue, usePdfI18n } from "../i18n";
import { useMemo, useState, type ReactElement } from "react";
import { Plus } from "lucide-react";
import { Checkbox, Input, Popover, cn } from "@tau/ui";
import { normalizeTags } from "@/utils/tags";
import type { PdfEntry, PdfTagNode } from "../model";

const flattenPaths = (nodes: PdfTagNode[]): string[] =>
  nodes.flatMap(node => [node.path, ...flattenPaths(node.children)]);

export function PdfTagPicker({
  trigger,
  anchor,
  open,
  onOpenChange,
  entries,
  tree,
  onToggle,
  placement = "bottom-start",
}: {
  trigger?: ReactElement;
  /** 无触发器时锚到已有元素（如菜单项选中后从入口按钮弹出），配合受控 open */
  anchor?: HTMLElement | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  entries: PdfEntry[];
  tree: PdfTagNode[];
  /** add = 给全部加上；否则从全部摘掉（只摘这一枚，不连带子标签） */
  onToggle: (tag: string, add: boolean) => void;
  placement?: "bottom-start" | "bottom-end";
}) {
  usePdfI18n();
  const [query, setQuery] = useState("");
  const paths = useMemo(() => {
    const known = flattenPaths(tree);
    // 选中文件上有、但树里没有的（理论上不会）也列出来，保证能摘掉
    for (const entry of entries)
      for (const tag of entry.tags) if (!known.includes(tag)) known.push(tag);
    return known;
  }, [tree, entries]);
  const [needle] = normalizeTags([query], { hierarchical: true });
  const list = needle ? paths.filter(p => p.toLowerCase().includes(needle.toLowerCase())) : paths;
  const canCreate = Boolean(needle) && !paths.includes(needle!);
  const total = entries.length;

  return (
    <Popover
      trigger={trigger}
      anchor={anchor}
      open={open}
      placement={placement}
      arrow={false}
      className="w-[280px]"
      onOpenChange={next => {
        if (!next) setQuery("");
        onOpenChange?.(next);
      }}
    >
      <div className="flex flex-col gap-1 p-2">
        <Input
          data-autofocus
          size="sm"
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && canCreate) {
              e.preventDefault();
              onToggle(needle!, true);
              setQuery("");
            }
          }}
          placeholder={pdfText("tags.pickerSearch")}
          aria-label={pdfText("tags.pickerSearch")}
        />
        <div className="max-h-[260px] overflow-y-auto" role="listbox" aria-multiselectable>
          {list.length === 0 && !canCreate && (
            <p className="text-tau-sm text-ink-3 px-2 py-2">{pdfText("tags.pickerEmpty")}</p>
          )}
          {list.map(path => {
            const have = entries.filter(e => e.tags.includes(path)).length;
            const all = total > 0 && have === total;
            const depth = needle ? 0 : path.split("/").length - 1;
            return (
              <div
                key={path}
                role="option"
                aria-selected={all}
                className="hover:bg-hover flex h-8 items-center gap-1 rounded-[8px] pr-2"
                style={{ paddingLeft: 2 + depth * 14 }}
              >
                <Checkbox
                  checked={all}
                  indeterminate={have > 0 && !all}
                  onChange={() => onToggle(path, !all)}
                  label={
                    <span className="text-tau-body truncate" title={path}>
                      {needle ? path : (path.split("/").pop() ?? path)}
                    </span>
                  }
                />
                <span className="flex-1" />
                {have > 0 && !all && (
                  <span className="text-tau-micro text-ink-3 tabular-nums">
                    {pdfValue(have)}/{pdfValue(total)}
                  </span>
                )}
              </div>
            );
          })}
        </div>
        {canCreate && (
          <button
            type="button"
            onClick={() => {
              onToggle(needle!, true);
              setQuery("");
            }}
            className={cn(
              "text-tau-body text-accent-text hover:bg-hover flex h-8 items-center gap-2 rounded-[8px] px-2 text-left",
              list.length > 0 && "border-line-1 mt-0.5 border-t pt-0.5"
            )}
          >
            <Plus className="size-[14px] shrink-0" strokeWidth={1.75} />
            <span className="truncate">{pdfText("tags.pickerCreate", { tag: needle! })}</span>
          </button>
        )}
      </div>
    </Popover>
  );
}
