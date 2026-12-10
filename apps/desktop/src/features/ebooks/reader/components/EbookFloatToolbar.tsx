/**
 * 电子书划词 / 标注浮条：
 * - 5 色 × 4 样式（高亮 / 下划线 / 波浪线 / 删除线）
 * - 写笔记 (N) · 转为卡片 (C) · 右栏打开时自适应「摘入「标题」」/「直落右侧白板」· 问 AI (Q) · 复制 · 删除
 */

import type { EbookMarkupStyle } from "@tau/epub-engine";
import {
  ChevronDown,
  Copy,
  FilePlus2,
  Highlighter,
  Layers,
  MessageCircle,
  MessageSquare,
  Presentation,
  Sparkles,
  Strikethrough,
  Trash2,
  Underline,
  Waves,
} from "lucide-react";
import { IconButton, Menu, cn } from "@tau/ui";
import type { EHighlightColor } from "@/types";
import type { ActiveDockTarget } from "@/services/active-dock-target";
import { COLOR_SPECS, PICKABLE_COLORS } from "@/features/pdfs/reader/annotationModel";
import type { QuickAiTextAction } from "@/features/pdfs/reader/pdfQuickAi";
import { pdfText, usePdfI18n } from "@/features/pdfs/i18n";

const STYLES = [
  { style: "highlight", icon: Highlighter, labelKey: "markup.highlight" },
  { style: "underline", icon: Underline, labelKey: "markup.underline" },
  { style: "squiggly", icon: Waves, labelKey: "markup.squiggly" },
  { style: "strikeout", icon: Strikethrough, labelKey: "markup.strikeout" },
] as const;

interface EbookFloatToolbarProps {
  x: number;
  y: number;
  activeColor: EHighlightColor;
  activeStyle: EbookMarkupStyle;
  isExisting: boolean;
  dockTarget: ActiveDockTarget | null;
  onSelectColor: (color: EHighlightColor) => void;
  onSelectStyle: (style: EbookMarkupStyle) => void;
  onWriteNote: () => void;
  onToCard: () => void;
  onSendToDock?: () => void;
  onQuickAi: (action: QuickAiTextAction) => void;
  onAskChat: () => void;
  onCopy: () => void;
  onDelete?: () => void;
}

export function EbookFloatToolbar({
  x,
  y,
  activeColor,
  activeStyle,
  isExisting,
  dockTarget,
  onSelectColor,
  onSelectStyle,
  onWriteNote,
  onToCard,
  onSendToDock,
  onQuickAi,
  onAskChat,
  onCopy,
  onDelete,
}: EbookFloatToolbarProps) {
  usePdfI18n();
  const currentStyleMeta = STYLES.find(item => item.style === activeStyle) ?? STYLES[0];
  const StyleIcon = currentStyleMeta.icon;

  return (
    <div
      role="toolbar"
      aria-label={pdfText("annotation.toolbar")}
      onPointerDown={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      style={{
        left: `${Math.max(12, x)}px`,
        top: `${Math.max(12, y)}px`,
        transform: "translate(-50%, -100%)",
      }}
      className="bg-surface border-line-1 shadow-float absolute z-40 flex items-center gap-1 rounded-full border px-2 py-1 whitespace-nowrap"
    >
      <div className="flex items-center gap-1 px-0.5">
        {PICKABLE_COLORS.map(color => (
          <button
            key={color}
            type="button"
            title={color}
            aria-label={color}
            onClick={() => onSelectColor(color)}
            className={cn(
              "size-[18px] rounded-full border-2 transition-transform hover:scale-110",
              COLOR_SPECS[color].swatch,
              activeColor === color ? "border-ink-1 scale-110" : "border-transparent"
            )}
          />
        ))}
      </div>

      <Menu
        side="bottom"
        align="start"
        trigger={
          <button
            type="button"
            title={pdfText(currentStyleMeta.labelKey)}
            className="text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex h-7 items-center gap-0.5 rounded-full px-1.5"
          >
            <StyleIcon size={14} strokeWidth={1.85} />
            <ChevronDown size={11} strokeWidth={1.8} />
          </button>
        }
      >
        {STYLES.map(item => {
          const Icon = item.icon;
          return (
            <Menu.Item
              key={item.style}
              icon={<Icon size={14} strokeWidth={1.75} />}
              onSelect={() => onSelectStyle(item.style)}
            >
              {pdfText(item.labelKey)}
            </Menu.Item>
          );
        })}
      </Menu>

      <span aria-hidden className="bg-line-1 mx-0.5 h-4 w-px" />

      <IconButton title={`${pdfText("note.write")} (N)`} onClick={onWriteNote} className="size-7">
        <MessageSquare size={14.5} strokeWidth={1.75} />
      </IconButton>

      {dockTarget && onSendToDock ? (
        <button
          type="button"
          onClick={onSendToDock}
          className="bg-accent-soft text-accent-text hover:bg-selected text-tau-micro inline-flex h-7 max-w-[164px] items-center gap-1 rounded-full px-2.5 font-medium transition-colors"
        >
          {dockTarget.kind === "content" ? (
            <FilePlus2 size={13} strokeWidth={1.8} className="shrink-0" />
          ) : (
            <Presentation size={13} strokeWidth={1.8} className="shrink-0" />
          )}
          <span className="truncate">
            {dockTarget.kind === "content"
              ? pdfText("dock.insertTo", { title: dockTarget.title })
              : pdfText("dock.dropToBoard")}
          </span>
        </button>
      ) : (
        <IconButton title={`${pdfText("card.convert")} (C)`} onClick={onToCard} className="size-7">
          <Layers size={14.5} strokeWidth={1.75} />
        </IconButton>
      )}

      <Menu
        side="bottom"
        align="end"
        trigger={
          <button
            type="button"
            className="text-accent-text hover:bg-accent-soft text-tau-micro inline-flex h-7 items-center gap-1 rounded-full px-2 font-medium transition-colors"
          >
            <Sparkles size={13} strokeWidth={1.85} />
            <span>{pdfText("chat.ask")}</span>
            <ChevronDown size={11} strokeWidth={1.8} />
          </button>
        }
      >
        <Menu.Item icon={<Sparkles size={14} />} onSelect={() => onQuickAi("explain")}>
          {pdfText("quickAi.action.explain")}
        </Menu.Item>
        <Menu.Item icon={<Sparkles size={14} />} onSelect={() => onQuickAi("translate")}>
          {pdfText("quickAi.action.translate")}
        </Menu.Item>
        <Menu.Item icon={<Sparkles size={14} />} onSelect={() => onQuickAi("summarize")}>
          {pdfText("quickAi.action.summarize")}
        </Menu.Item>
        <Menu.Separator />
        <Menu.Item icon={<MessageCircle size={14} />} onSelect={onAskChat}>
          {pdfText("quickAi.continueInChat")}
        </Menu.Item>
      </Menu>

      <IconButton title={pdfText("action.copy")} onClick={onCopy} className="size-7">
        <Copy size={14} strokeWidth={1.75} />
      </IconButton>

      {isExisting && onDelete && (
        <IconButton
          title={pdfText("action.delete")}
          onClick={onDelete}
          className="hover:text-danger size-7"
        >
          <Trash2 size={14} strokeWidth={1.75} />
        </IconButton>
      )}
    </div>
  );
}
