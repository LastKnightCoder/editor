/**
 * 划线 / 点标注 / 框选后原地弹出的浮动工具条（纯展示，定位由调用方负责）。
 * - selection：5 色（点即按当前样式建标注）+ 高亮 / 下划线切换 + 写笔记 + 问 AI + 复制
 * - annotation：同上，当前色打勾，多一个删除
 * - area-new：存为区域标注 + 问 AI + 复制图片
 * - area：5 色 + 笔记 + 问 AI + 复制图片 + 删除
 * 按下不冒泡且不抢焦点：点工具条不能清掉页面上的选区。
 * extra 放在删除之前（插件动作的「⋯」），按钮样式用 TOOLBAR_ICON_BUTTON。
 */

import { pdfText, pdfValue, usePdfI18n } from "../../i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  Highlighter,
  Image as ImageIcon,
  Layers,
  MessageSquarePlus,
  Sparkles,
  BoxSelect,
  Strikethrough,
  Trash2,
  Underline,
  Waves,
  SquareArrowOutUpRight,
} from "lucide-react";
import { cn } from "@tau/ui";
import type { EHighlightColor } from "@/types";
import { COLOR_SPECS, PICKABLE_COLORS, type MarkupStyle } from "../annotationModel";
import { overlayProps } from "../readerContext";

export type FloatToolbarMode = "selection" | "annotation" | "area-new" | "area";

interface FloatToolbarProps {
  mode: FloatToolbarMode;
  /** 当前色：annotation / area 打勾用 */
  color?: EHighlightColor;
  /** annotation = 标注当前样式；selection = 新建时将用的样式 */
  markupStyle?: MarkupStyle;
  hasNote?: boolean;
  canAsk: boolean;
  onColor?: (color: EHighlightColor) => void;
  onSelectStyle?: (style: MarkupStyle) => void;
  onNote?: () => void;
  onToCard?: () => void;
  onAsk?: () => void;
  onCopy?: () => void;
  onDelete?: () => void;
  onSaveArea?: () => void;
  /** 给出时显示「放到白板」（宿主是白板） */
  onSendToBoard?: () => void;
  /** 「放到白板」也可以直接拖出纸面：宿主写入拖放数据 */
  onSendDragStart?: (event: React.DragEvent) => void;
  /** 删除之前的额外按钮 */
  extra?: ReactNode;
  className?: string;
}

const MARKUP_STYLES: readonly MarkupStyle[] = ["highlight", "underline", "squiggly", "strikeout"];

const STYLE_ICON = {
  highlight: Highlighter,
  underline: Underline,
  squiggly: Waves,
  strikeout: Strikethrough,
} as const;

const ICON = { size: 15, strokeWidth: 1.75 } as const;

/**
 * 4 档划线样式二级菜单（高亮 / 下划线 / 波浪线 / 删除线）：
 * 指针按下阻止默认与冒泡，确保在选区浮条上展开选样式时不抢焦点、不清空 PDF 文本选区。
 */
export function MarkupStyleMenu({
  value,
  onChange,
  placement = "bottom",
  showLabel = false,
}: {
  value: MarkupStyle;
  onChange: (style: MarkupStyle) => void;
  placement?: "top" | "bottom";
  showLabel?: boolean;
}) {
  usePdfI18n();

  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && rootRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const ActiveIcon = STYLE_ICON[value];
  const currentLabel = pdfText(`markup.${value}`);

  return (
    <div ref={rootRef} {...overlayProps} className="relative inline-flex">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={pdfText("markup.styleMenuHint", { style: pdfValue(currentLabel) })}
        onPointerDown={e => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onMouseDown={e => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={() => setOpen(v => !v)}
        className={cn(
          "ease-tau-out inline-flex shrink-0 items-center gap-1 transition-[background,color] duration-[160ms]",
          showLabel
            ? "border-line-1 bg-canvas text-tau-meta text-ink-1 hover:bg-hover h-6 rounded-full border pr-2 pl-2.5"
            : "rounded-tau-sm text-ink-2 hover:bg-hover hover:text-ink-1 h-7 px-1.5",
          (open || (!showLabel && value !== "highlight")) && "bg-selected text-accent-text"
        )}
      >
        <ActiveIcon size={showLabel ? 13 : 15} strokeWidth={1.75} />
        {showLabel && <span>{currentLabel}</span>}
        <ChevronDown size={11} strokeWidth={2} className="opacity-70" />
      </button>

      {open && (
        <div
          role="menu"
          aria-label={pdfText("markup.styleMenu")}
          onPointerDown={e => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onMouseDown={e => {
            e.preventDefault();
            e.stopPropagation();
          }}
          className={cn(
            "bg-surface border-line-1 shadow-float rounded-tau-md absolute left-1/2 z-40 flex w-[132px] -translate-x-1/2 flex-col border p-1",
            placement === "top" ? "bottom-[calc(100%+6px)]" : "top-[calc(100%+6px)]"
          )}
        >
          {MARKUP_STYLES.map(style => {
            const Icon = STYLE_ICON[style];
            const selected = style === value;
            return (
              <button
                key={style}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => {
                  onChange(style);
                  setOpen(false);
                }}
                className={cn(
                  "rounded-tau-sm text-tau-sm flex h-7 w-full items-center gap-2 px-2 text-left transition-colors duration-150",
                  selected
                    ? "bg-selected text-accent-text font-medium"
                    : "text-ink-1 hover:bg-hover"
                )}
              >
                <Icon size={14} strokeWidth={1.75} className="shrink-0" />
                <span className="flex-1">{pdfText(`markup.${style}`)}</span>
                {selected && <Check size={12} strokeWidth={2.2} className="shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Divider() {
  usePdfI18n();

  return <span aria-hidden className="bg-line-1 mx-1 h-4 w-px shrink-0" />;
}

/** 工具条里只有图标的按钮（供 extra 使用，与内置按钮同一外观） */
export const TOOLBAR_ICON_BUTTON =
  "rounded-tau-sm ease-tau-out text-ink-2 hover:bg-hover hover:text-ink-1 flex h-7 w-7 shrink-0 items-center justify-center transition-[background,color] duration-[160ms]";

function ToolButton({
  label,
  icon,
  children,
  onClick,
  active,
  danger,
  accent,
}: {
  label: string;
  icon: ReactNode;
  children?: ReactNode;
  onClick?: () => void;
  active?: boolean;
  danger?: boolean;
  accent?: boolean;
}) {
  usePdfI18n();

  return (
    <button
      type="button"
      title={label}
      aria-label={children ? undefined : label}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "rounded-tau-sm text-tau-sm ease-tau-out flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap transition-[background,color] duration-[160ms]",
        children ? "px-2" : "w-7 justify-center",
        danger
          ? "text-danger hover:bg-danger-soft"
          : accent
            ? "text-accent-text hover:bg-accent-soft"
            : "text-ink-2 hover:bg-hover hover:text-ink-1",
        active && "bg-selected text-accent-text"
      )}
    >
      {icon}
      {children}
    </button>
  );
}

export function FloatToolbar({
  mode,
  color,
  markupStyle = "highlight",
  hasNote,
  canAsk,
  onColor,
  onSelectStyle,
  onNote,
  onToCard,
  onAsk,
  onCopy,
  onDelete,
  onSaveArea,
  onSendToBoard,
  onSendDragStart,
  extra,
  className,
}: FloatToolbarProps) {
  usePdfI18n();

  const showColors = mode !== "area-new";
  const markChecked = mode === "annotation" || mode === "area";

  return (
    <div
      role="toolbar"
      aria-label={pdfText("annotation.toolbar")}
      onPointerDown={e => {
        // 拖出把手要走原生拖放，不能吞掉默认行为
        if ((e.target as Element).closest("[data-drag-out]")) return e.stopPropagation();
        e.preventDefault();
        e.stopPropagation();
      }}
      onMouseDown={e => {
        if ((e.target as Element).closest("[data-drag-out]")) return e.stopPropagation();
        e.preventDefault();
        e.stopPropagation();
      }}
      className={cn(
        "bg-surface shadow-float rounded-tau-md flex h-9 items-center gap-0.5 px-1.5",
        className
      )}
    >
      {showColors &&
        PICKABLE_COLORS.map(c => {
          const on = markChecked && c === color;
          return (
            <button
              key={c}
              type="button"
              title={
                mode === "selection"
                  ? pdfText("markup.highlightColor", { color: pdfValue(pdfText(`color.${c}`)) })
                  : pdfText(`color.${c}`)
              }
              aria-label={pdfText(`color.${c}`)}
              aria-pressed={on}
              onClick={() => onColor?.(c)}
              className="rounded-tau-sm hover:bg-hover grid size-7 shrink-0 place-items-center"
            >
              <span
                className={cn(
                  "text-ink-inverse grid size-[18px] place-items-center rounded-full",
                  COLOR_SPECS[c].swatch
                )}
              >
                {on && <Check size={12} strokeWidth={2.5} />}
              </span>
            </button>
          );
        })}

      {(mode === "selection" || mode === "annotation") && onSelectStyle && (
        <MarkupStyleMenu value={markupStyle} onChange={onSelectStyle} placement="bottom" />
      )}

      {mode === "area-new" && (
        <ToolButton
          label={pdfText("annotation.saveArea")}
          icon={<BoxSelect {...ICON} />}
          onClick={onSaveArea}
        >
          {pdfText("annotation.saveArea")}
        </ToolButton>
      )}

      {showColors && <Divider />}
      {mode !== "area-new" && (
        <ToolButton
          label={mode === "selection" ? pdfText("note.writeShortcut") : pdfText("field.note")}
          icon={<MessageSquarePlus {...ICON} />}
          onClick={onNote}
        >
          {mode === "selection" || !hasNote ? pdfText("note.write") : pdfText("field.note")}
        </ToolButton>
      )}
      {onToCard && (
        <ToolButton
          label={mode === "selection" ? pdfText("card.convertShortcut") : pdfText("card.convert")}
          icon={<Layers {...ICON} />}
          onClick={onToCard}
        />
      )}
      {onSendToBoard && (
        <span
          {...(onSendDragStart ? { "data-drag-out": "" } : {})}
          draggable={!!onSendDragStart}
          onDragStart={onSendDragStart}
          className="inline-flex"
          title={onSendDragStart ? pdfText("board.sendHint") : undefined}
        >
          <ToolButton
            label={pdfText("board.send")}
            icon={<SquareArrowOutUpRight {...ICON} />}
            onClick={onSendToBoard}
          >
            {pdfText("board.send")}
          </ToolButton>
        </span>
      )}
      {canAsk && (
        <ToolButton
          label={pdfText("chat.ask")}
          icon={<Sparkles {...ICON} />}
          onClick={onAsk}
          accent
        >
          {pdfText("chat.ask")}
        </ToolButton>
      )}
      {mode === "area-new" || mode === "area" ? (
        <ToolButton label={pdfText("copy.image")} icon={<ImageIcon {...ICON} />} onClick={onCopy}>
          {mode === "area-new" ? pdfText("copy.image") : undefined}
        </ToolButton>
      ) : (
        <ToolButton label={pdfText("copy.text")} icon={<Copy {...ICON} />} onClick={onCopy} />
      )}
      {extra}
      {(mode === "annotation" || mode === "area") && (
        <>
          <Divider />
          <ToolButton
            label={pdfText("annotation.delete")}
            icon={<Trash2 {...ICON} />}
            onClick={onDelete}
            danger
          />
        </>
      )}
    </div>
  );
}
