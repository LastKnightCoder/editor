import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import { mediaNoteT } from "@/components/MediaNote/binding";
import { useMemo, useState, type ReactElement } from "react";
import { Plus } from "lucide-react";
import { Checkbox, Input, Popover, cn } from "@tau/ui";
import type { MediaNoteEntry } from "@/types/media-note";
import { normalizeTags } from "@/utils/tags";
import type { MediaTagNode } from "../model";

const flattenPaths = (nodes: MediaTagNode[]): string[] =>
  nodes.flatMap(node => [node.path, ...flattenPaths(node.children)]);

export function MediaTagPicker({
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
  anchor?: HTMLElement | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  entries: MediaNoteEntry[];
  tree: MediaTagNode[];
  onToggle: (tag: string, add: boolean) => void;
  placement?: "bottom-start" | "bottom-end";
}) {
  useMediaNoteI18n();
  const [query, setQuery] = useState("");
  const paths = useMemo(() => {
    const known = flattenPaths(tree);
    for (const entry of entries) {
      for (const tag of entry.tags) {
        if (!known.includes(tag)) known.push(tag);
      }
    }
    return known;
  }, [tree, entries]);

  const [needle] = normalizeTags([query], { hierarchical: true });
  const list = needle ? paths.filter(p => p.toLowerCase().includes(needle.toLowerCase())) : paths;
  const canCreate = needle ? !paths.includes(needle) : false;
  const total = entries.length;

  return (
    <Popover
      trigger={trigger}
      anchor={anchor}
      open={open}
      placement={placement}
      arrow={false}
      className="w-[272px]"
      onOpenChange={next => {
        if (!next) setQuery("");
        onOpenChange?.(next);
      }}
    >
      <div className="p-2">
        <Input
          size="sm"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder={mediaNoteT("library.tags.searchPlaceholder")}
          autoFocus
        />
        <div className="mt-1.5 max-h-[220px] space-y-0.5 overflow-y-auto">
          {list.length === 0 && !canCreate && (
            <div className="text-ink-3 px-2 py-4 text-center text-xs">
              {mediaNoteT("library.tags.empty")}
            </div>
          )}
          {list.map(tag => {
            const hit = entries.filter(e => e.tags.includes(tag)).length;
            const checked = total > 0 && hit === total;
            const indeterminate = hit > 0 && hit < total;
            return (
              <button
                key={tag}
                type="button"
                onClick={() => onToggle(tag, !checked)}
                className={cn(
                  "hover:bg-hover flex w-full cursor-pointer items-center gap-2 rounded-tau-sm px-2 py-1.5 text-left text-xs transition-colors",
                  checked && "text-accent-text font-medium"
                )}
              >
                <Checkbox
                  checked={checked}
                  indeterminate={indeterminate}
                  readOnly
                  tabIndex={-1}
                  className="pointer-events-none"
                />
                <span className="min-w-0 flex-1 truncate">{tag}</span>
                {total > 1 && hit > 0 && (
                  <span className="text-ink-3 text-[11px] tabular-nums">
                    {hit}/{total}
                  </span>
                )}
              </button>
            );
          })}
          {canCreate && needle && (
            <button
              type="button"
              onClick={() => {
                onToggle(needle, true);
                setQuery("");
              }}
              className="hover:bg-hover text-accent-text rounded-tau-sm flex w-full cursor-pointer items-center gap-1.5 px-2 py-1.5 text-left text-xs font-medium"
            >
              <Plus className="size-3.5 shrink-0" />
              <span className="truncate">
                {mediaNoteT("library.tags.createPrefix")}
                {needle}」
              </span>
            </button>
          )}
        </div>
      </div>
    </Popover>
  );
}
