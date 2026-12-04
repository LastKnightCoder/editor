import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Tooltip, cn, usePortalContainer } from "@tau/ui";
import { AlignCenter, AlignLeft, AlignRight } from "lucide-react";
import { computeMediaToolbarPosition, type MediaToolbarPosition, type RectLike } from "./position";

/** 媒体块的三种水平对齐（属性条按钮用） */
export const MEDIA_ALIGNMENTS = [
  { align: "left", label: "左对齐", Icon: AlignLeft },
  { align: "center", label: "居中", Icon: AlignCenter },
  { align: "right", label: "右对齐", Icon: AlignRight },
] as const;

/** 锚点所属可视区：窗口视口与所有纵向滚动容器的交集 */
const getViewportRect = (anchor: HTMLElement): RectLike => {
  const vw = window.visualViewport?.width ?? window.innerWidth;
  const vh = window.visualViewport?.height ?? window.innerHeight;
  let top = 0;
  let bottom = vh;
  let left = 0;
  let right = vw;

  for (let node = anchor.parentElement; node; node = node.parentElement) {
    if (node === document.body || node === document.documentElement) continue;
    const { overflowY } = getComputedStyle(node);
    if (!/(auto|scroll|overlay)/.test(overflowY)) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
    left = Math.max(left, rect.left);
    right = Math.min(right, rect.right);
  }

  const clampedBottom = Math.max(top, bottom);
  const clampedRight = Math.max(left, right);
  return {
    top,
    bottom: clampedBottom,
    left,
    right: clampedRight,
    width: clampedRight - left,
    height: clampedBottom - top,
  };
};

/**
 * 媒体块（图片 / 视频 / 插件块）选中后浮出的属性条：
 * 经 Portal 挂到浮层容器，避免被 Slate 分块 `content-visibility: auto` 或滚动区裁切；
 * 默认在块上方居中，上方放不下时翻到下方，上下都放不下（如顶部高图）时贴在块可视顶部内侧。
 * 按下阻止冒泡与默认行为，不抢编辑器焦点，也不触发块外点击取消选中。
 */
export function MediaToolbar({
  children,
  label,
  className,
}: {
  children: ReactNode;
  /** 无障碍名称（如「图片属性」） */
  label: string;
  className?: string;
}) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const portalContainer = usePortalContainer();
  const [position, setPosition] = useState<MediaToolbarPosition | null>(null);

  const updatePosition = useCallback(() => {
    const anchor = anchorRef.current?.parentElement;
    const toolbar = toolbarRef.current;
    if (!anchor || !toolbar) return;

    const anchorRect = anchor.getBoundingClientRect();
    const toolbarRect = toolbar.getBoundingClientRect();
    const next = computeMediaToolbarPosition({
      anchor: anchorRect,
      viewport: getViewportRect(anchor),
      toolbar: {
        width: toolbar.offsetWidth || toolbarRect.width,
        height: toolbar.offsetHeight || toolbarRect.height,
      },
    });
    setPosition(prev =>
      prev && prev.top === next.top && prev.left === next.left && prev.visible === next.visible
        ? prev
        : next
    );
  }, []);

  // 每次渲染后同步测量，覆盖对齐切换、说明增删等不触发 ResizeObserver 的位移
  useLayoutEffect(() => {
    updatePosition();
  });

  useEffect(() => {
    const anchor = anchorRef.current?.parentElement;
    const toolbar = toolbarRef.current;
    if (!anchor || !toolbar) return;

    const handleMouseDown = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    toolbar.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("scroll", updatePosition, { capture: true, passive: true });
    window.addEventListener("resize", updatePosition);
    const visualViewport = window.visualViewport;
    visualViewport?.addEventListener("resize", updatePosition);
    visualViewport?.addEventListener("scroll", updatePosition);

    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(updatePosition) : null;
    observer?.observe(anchor);
    observer?.observe(toolbar);

    return () => {
      toolbar.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
      visualViewport?.removeEventListener("resize", updatePosition);
      visualViewport?.removeEventListener("scroll", updatePosition);
      observer?.disconnect();
    };
  }, [updatePosition]);

  return (
    <>
      <span ref={anchorRef} aria-hidden className="hidden" />
      {createPortal(
        <div
          ref={toolbarRef}
          role="toolbar"
          aria-label={label}
          className={cn(
            "tau-editor-surface rounded-tau-sm fixed z-[200] flex items-center gap-0.5 whitespace-nowrap bg-[var(--ed-bg-surface)] p-1 shadow-[var(--ed-shadow-float)]",
            className
          )}
          style={
            position
              ? {
                  top: position.top,
                  left: position.left,
                  ...(position.visible
                    ? undefined
                    : { visibility: "hidden", pointerEvents: "none" }),
                }
              : { top: 0, left: 0, visibility: "hidden", pointerEvents: "none" }
          }
        >
          {children}
        </div>,
        portalContainer
      )}
    </>
  );
}

const BUTTON_CLASS =
  "text-tau-sm rounded-tau-sm inline-flex h-[30px] min-w-[30px] shrink-0 cursor-pointer items-center justify-center gap-1.5 border-none bg-transparent px-1.5 text-[var(--ed-text-secondary)] transition-colors hover:bg-[var(--ed-bg-hover)] hover:text-[var(--ed-text)]";
const ACTIVE_CLASS =
  "bg-[var(--ed-accent-soft)] text-[var(--ed-accent-text)] hover:bg-[var(--ed-accent-soft)] hover:text-[var(--ed-accent-text)]";

/**
 * 属性条按钮：带文字的主操作（label）直接可读；纯图标按钮悬停给出名称与快捷键。
 */
export function ToolbarButton({
  title,
  shortcut,
  label,
  icon,
  active = false,
  mono = false,
  onClick,
}: {
  /** 按钮名称：图标按钮的提示 / 无障碍名称 */
  title: string;
  shortcut?: string;
  /** 显示在图标旁的文字（主操作用） */
  label?: string;
  icon?: ReactNode;
  active?: boolean;
  /** 等宽数字（如宽度百分比） */
  mono?: boolean;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const button = (
    <button
      type="button"
      aria-label={label ? undefined : title}
      aria-pressed={active || undefined}
      className={cn(
        BUTTON_CLASS,
        mono && "[font-family:var(--ed-font-mono)]",
        label && "px-2",
        active && ACTIVE_CLASS
      )}
      onClick={onClick}
    >
      {icon}
      {label}
    </button>
  );
  if (label && !shortcut) {
    return button;
  }
  return (
    <Tooltip
      content={
        <span className="flex items-center gap-2">
          {title}
          {shortcut && <kbd className="font-tau-mono opacity-70">{shortcut}</kbd>}
        </span>
      }
      delay={300}
    >
      {button}
    </Tooltip>
  );
}

/** 属性条内的分组间距（不用分隔线） */
export const ToolbarGap = () => <span aria-hidden className="w-2 shrink-0" />;
