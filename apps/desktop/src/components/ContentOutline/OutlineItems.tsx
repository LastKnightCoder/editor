import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { Tooltip, cn } from "@tau/ui";
import type { OutlineHeader } from "./types";
import { getOutlineBaseLevel } from "./useOutlineSync";

/** 大纲条目列表（常驻列与刻度条浮层共用） */
export function OutlineItems({
  headers,
  activeId,
  onSelect,
}: {
  headers: readonly OutlineHeader[];
  activeId: string | null;
  onSelect(header: OutlineHeader, index: number): void;
}) {
  const baseLevel = getOutlineBaseLevel(headers);
  return headers.map((header, index) => (
    <OutlineItem
      key={header.id}
      header={header}
      index={index}
      depth={header.level - baseLevel}
      active={activeId === header.id}
      onSelect={onSelect}
    />
  ));
}

/** 单条大纲：超长标题单行省略，仅在确实截断时悬停出全文 Tooltip */
const OutlineItem = memo(function OutlineItem({
  header,
  index,
  depth,
  active,
  onSelect,
}: {
  header: OutlineHeader;
  index: number;
  depth: number;
  active: boolean;
  onSelect(header: OutlineHeader, index: number): void;
}) {
  const textRef = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const check = () => setTruncated(el.scrollWidth > el.clientWidth + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [header.title]);

  return (
    <Tooltip content={header.title} placement="left" disabled={!truncated}>
      <button
        type="button"
        aria-current={active ? "location" : undefined}
        onClick={() => onSelect(header, index)}
        style={{ "--outline-indent": `${depth}rem` } as CSSProperties}
        className={cn(
          // 高亮从缩进后开始，宽度扣除缩进量以保持右缘对齐。
          "rounded-tau-sm text-ink-3 ease-tau-out ms-(--outline-indent) mt-1 block w-[calc(100%-var(--outline-indent))] border-l-2 border-transparent py-[5px] pl-2.5 pr-2 text-left leading-snug transition-colors duration-150",
          header.level >= 2 && "text-tau-micro",
          // 选中项不再叠 hover 样式，避免高亮被 hover 底色盖掉
          active
            ? "border-accent bg-selected text-accent-text font-medium"
            : "hover:bg-hover hover:text-ink-1"
        )}
      >
        <span ref={textRef} className="block truncate">
          {header.title}
        </span>
      </button>
    </Tooltip>
  );
});
