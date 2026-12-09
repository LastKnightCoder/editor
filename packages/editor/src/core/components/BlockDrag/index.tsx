import type { ComponentType, MouseEvent, ReactNode, Ref } from "react";
import { MdDragIndicator } from "react-icons/md";
import { cn } from "@tau/ui";

/**
 * 块的拖拽手柄与放置指示，所有块共用。
 *
 * 显示逻辑按块隔离：块的外层容器加 `BLOCK_DRAG_GROUP`，带 `data-block-reveal` 的元素（手柄、标题折叠箭头）
 * 只在**最内层**被悬停的块里出现，规则见 `theme/editor.css`。
 * 不用 Tailwind 命名 group：`group-hover/x` 匹配的是「任意同名祖先被悬停」，嵌套块会一起亮。
 */
export const BLOCK_DRAG_GROUP = "ed-block";

export interface DragHandleProps {
  /** useDragAndDrop 返回的 drag 连接器 */
  dragRef: Ref<HTMLDivElement> | ((node: HTMLDivElement | null) => void);
  canDrag: boolean;
  onClick?: (event: MouseEvent) => void;
  /** 位置微调（经 cn 合并，可覆盖 top / left / height） */
  className?: string;
  /** 手柄图标；传 null 渲染无图标的热区 */
  icon?: ComponentType<{ className?: string }> | null;
  iconClassName?: string;
}

export function DragHandle({
  dragRef,
  canDrag,
  onClick,
  className,
  icon: Icon = MdDragIndicator,
  iconClassName,
}: DragHandleProps) {
  return (
    <div
      contentEditable={false}
      suppressContentEditableWarning
      ref={dragRef}
      onClick={onClick}
      data-drag-handle
      data-block-reveal={canDrag || undefined}
      className={cn(
        "absolute -left-[1.25em] top-0 flex h-[1.8em] w-[1.25em] cursor-grab select-none items-center justify-center rounded-[5px] text-[var(--ed-text-tertiary)] opacity-0 transition-[opacity,background-color,color] duration-150 active:cursor-grabbing",
        // 热区向四周、尤其向右（内容区）扩大，鼠标从正文移向手柄时不会中途消失；不拦截事件，不影响选中文字
        "before:pointer-events-none before:absolute before:-bottom-[0.5em] before:-left-[0.5em] before:-right-[2em] before:-top-[0.5em] before:content-['']",
        canDrag &&
          "hover:bg-[var(--ed-bg-hover)] hover:text-[var(--ed-text)] hover:opacity-100 active:bg-[var(--ed-bg-press)]",
        className
      )}
    >
      {Icon && <Icon className={cn("-translate-y-[2px]", iconClassName)} />}
    </div>
  );
}

export interface DropIndicatorProps {
  /** 当前是否有可放置的拖拽经过本块 */
  active: boolean;
  /** 插入到本块之前（上方）还是之后（下方） */
  before: boolean;
  /** 位置微调（经 cn 合并，可覆盖 top / bottom） */
  className?: string;
}

/** 拖拽经过时的 accent 插入线（带左端锚点圆环）；父元素需 position: relative */
export function DropIndicator({ active, before, className }: DropIndicatorProps): ReactNode {
  if (!active) return null;
  return (
    <div
      contentEditable={false}
      aria-hidden
      data-drop-indicator={before ? "before" : "after"}
      className={cn(
        "pointer-events-none absolute inset-x-0 z-10 h-[2px] rounded-full bg-[var(--ed-accent)]",
        "before:absolute before:-left-[6px] before:top-1/2 before:size-[7px] before:-translate-y-1/2 before:rounded-full before:border-2 before:border-solid before:border-[var(--ed-accent)] before:bg-[var(--ed-bg-surface)] before:content-['']",
        before ? "-top-[0.625em]" : "bottom-[0.375em]",
        className
      )}
    />
  );
}

export interface SideDropIndicatorProps {
  active: boolean;
  side: "left" | "right";
  className?: string;
}

/** 拖拽经过块左右边缘时的竖向 accent 分栏线与柔和边缘提示；父元素需 position: relative */
export function SideDropIndicator({ active, side, className }: SideDropIndicatorProps): ReactNode {
  if (!active) return null;
  return (
    <>
      <div
        contentEditable={false}
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-y-0 z-[2] w-[16%] min-w-[24px] max-w-[56px] rounded-[6px]",
          side === "left"
            ? "left-0 bg-gradient-to-r from-[var(--ed-accent-soft)] to-transparent"
            : "right-0 bg-gradient-to-l from-[var(--ed-accent-soft)] to-transparent"
        )}
      />
      <div
        contentEditable={false}
        aria-hidden
        data-drop-indicator={side}
        className={cn(
          "pointer-events-none absolute inset-y-0 z-10 w-[3px] rounded-full bg-[var(--ed-accent)]",
          side === "left" ? "-left-[8px]" : "-right-[8px]",
          className
        )}
      />
    </>
  );
}

/** 仅用于拖拽源块的原位退隐 + 细竖迹，规则见 `theme/editor.css` */
export const dimWhileDragging = (dragging: boolean) => (dragging ? "ed-block-dragging" : undefined);
