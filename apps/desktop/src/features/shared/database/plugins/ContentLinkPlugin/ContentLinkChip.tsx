import React from "react";
import { ArrowUpRight, X } from "lucide-react";
import { cn } from "@tau/ui";
import type { ContentLinkKind } from "./types";
import { CONTENT_LINK_KIND_ICON } from "./kindMeta";

/** 关联内容胶囊：与表面同色 + line-1 细描边 + 左侧中性类型小图标，区分于单选彩色标签 */
export const ContentLinkChip: React.FC<{
  kind: ContentLinkKind;
  title: string;
  missing?: boolean;
  onOpen?: () => void;
  onRemove?: () => void;
  removeLabel?: string;
}> = ({ kind, title, missing, onOpen, onRemove, removeLabel }) => {
  const Icon = CONTENT_LINK_KIND_ICON[kind];
  const clickable = Boolean(onOpen && !missing);
  return (
    <span
      className={cn(
        "group/chip ring-line-1 text-tau-sm inline-flex h-[22px] max-w-full flex-none items-center gap-1 overflow-hidden rounded-md px-1.5 ring-1 ring-inset transition-colors",
        missing ? "bg-hover text-ink-3 line-through" : "bg-surface text-ink-1",
        clickable && "hover:ring-ink-3 cursor-pointer"
      )}
      onClick={
        clickable
          ? event => {
              event.stopPropagation();
              onOpen?.();
            }
          : undefined
      }
    >
      <Icon
        className={cn("text-ink-3 size-3 flex-none", missing && "opacity-60")}
        strokeWidth={1.75}
      />
      <span className="max-w-[160px] min-w-0 truncate">{title}</span>
      {clickable && !onRemove && (
        <ArrowUpRight className="text-ink-3 size-3 flex-none opacity-0 transition-opacity group-hover/chip:opacity-100" />
      )}
      {onRemove && (
        <button
          type="button"
          aria-label={removeLabel}
          className="text-ink-3 hover:text-ink-1 hover:bg-hover -mr-0.5 grid size-4 flex-none cursor-pointer place-items-center rounded"
          onMouseDown={event => event.preventDefault()}
          onClick={event => {
            event.stopPropagation();
            onRemove();
          }}
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
};
