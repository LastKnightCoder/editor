import React from "react";
import { ArrowUpRight, X } from "lucide-react";
import { cn } from "@tau/ui";

/** 关联行胶囊：与表面同色 + 细描边，不铺底色，和单选的彩色标签区分开 */
export const RelationChip: React.FC<{
  title: string;
  /** 点击打开这一行；缺省时只展示 */
  onOpen?: () => void;
  onRemove?: () => void;
  muted?: boolean;
  removeLabel?: string;
}> = ({ title, onOpen, onRemove, muted, removeLabel }) => (
  <span
    className={cn(
      "group/chip bg-surface ring-line-1 text-tau-sm inline-flex h-[22px] max-w-full flex-none items-center gap-0.5 overflow-hidden rounded-md px-1.5 ring-1 ring-inset",
      muted ? "text-ink-3" : "text-ink-1",
      onOpen && "hover:ring-ink-3 cursor-pointer"
    )}
    onClick={
      onOpen
        ? event => {
            event.stopPropagation();
            onOpen();
          }
        : undefined
    }
  >
    <span className="min-w-0 truncate">{title}</span>
    {onOpen && !onRemove && (
      <ArrowUpRight className="text-ink-3 size-3 flex-none opacity-0 group-hover/chip:opacity-100" />
    )}
    {onRemove && (
      <button
        type="button"
        aria-label={removeLabel}
        className="text-ink-3 hover:text-ink-1 -mr-0.5 grid size-4 flex-none place-items-center rounded"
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
