/**
 * 电子书底部悬浮 HUD：
 * - 翻页 / 章节与进度滑块弹层 / Aa 排版弹层 / 连续划线 / 全书查找 / 更多菜单
 * - 末尾与 PDF 完全统一：关联文档 · 关联白板 · AI 对话
 */

import { useState } from "react";
import type {
  EbookColumnWidth,
  EbookFontFamily,
  EbookMarkupStyle,
  EbookPageTheme,
  EbookTypographyPrefs,
} from "@tau/epub-engine";
import {
  ArrowRight,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Columns2,
  CornerUpLeft,
  Download,
  Expand,
  FileText,
  FolderKanban,
  FolderOpen,
  Highlighter,
  Layers,
  Link2,
  MessageCircle,
  Minus,
  MoreHorizontal,
  PanelRight,
  Plus,
  Presentation,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  Type,
} from "lucide-react";
import { Button, IconButton, Menu, Popover, cn } from "@tau/ui";
import type { EHighlightColor, EbookRelatedItems } from "@/types";
import { COLOR_SPECS, PICKABLE_COLORS } from "@/features/pdfs/reader/annotationModel";
import { pdfText, usePdfI18n } from "@/features/pdfs/i18n";
import { ebookText, useEbookI18n } from "../../i18n";

interface EbookHudProps {
  progress: number;
  chapterTitle: string;
  sectionIndex: number;
  sectionCount: number;
  isBookmarked: boolean;
  onPrev: () => void;
  onNext: () => void;
  onPrevChapter: () => void;
  onNextChapter: () => void;
  onSeekFraction: (fraction: number) => void;
  onToggleBookmark: () => void;
  typography: EbookTypographyPrefs;
  onPatchTypography: (patch: Partial<EbookTypographyPrefs>) => void;
  onResetTypography: () => void;
  continuousHighlight: boolean;
  continuousColor: EHighlightColor;
  continuousStyle: EbookMarkupStyle;
  onToggleContinuous: () => void;
  onSelectContinuousColor: (color: EHighlightColor) => void;
  onSelectContinuousStyle: (style: EbookMarkupStyle) => void;
  onFind: () => void;
  marginOpen: boolean;
  marginAvailable: boolean;
  onToggleMargin: () => void;
  onFullscreen?: () => void;
  onExport: () => void;
  onResplit?: () => void;
  onReveal?: () => void;
  onRebuildIndex?: () => void;
  hasJumpHistory: boolean;
  jumpBack?: { label: string; onBack: () => void } | null;
  jumpForward?: { label: string; onForward: () => void } | null;
  related: EbookRelatedItems;
  activeDocKey?: string | null;
  activeWhiteboardId?: number | null;
  onOpenRelatedDoc: (kind: "card" | "article" | "project-item", id: number) => void;
  onOpenRelatedWhiteboard: (whiteboardId: number) => void;
  onCreateCard: () => void;
  onCreateArticle: () => void;
  onCreateProjectDoc: () => void;
  onLinkExistingDoc: () => void;
  onCreateWhiteboard: () => void;
  onLinkExistingWhiteboard: () => void;
  onOpenChat?: () => void;
}

const ICON = { size: 16, strokeWidth: 1.75 } as const;

type FlowChoice = "single" | "spread" | "scrolled";

const FLOW_MODES = [
  { value: "single" as FlowChoice, labelKey: "reader.flowSingle" },
  { value: "spread" as FlowChoice, labelKey: "reader.flowSpread" },
  { value: "scrolled" as FlowChoice, labelKey: "reader.flowScrolled" },
] as const;

const PAGE_THEMES = [
  {
    value: "paper" as EbookPageTheme,
    labelKey: "reader.themePaper",
    swatch: "bg-[#f8f5ef] text-[#2c2a26] border-[#d6cfc2]",
  },
  {
    value: "white" as EbookPageTheme,
    labelKey: "reader.themeWhite",
    swatch: "bg-[#ffffff] text-[#222222] border-[#d8d8d8]",
  },
  {
    value: "green" as EbookPageTheme,
    labelKey: "reader.themeGreen",
    swatch: "bg-[#e9f2e6] text-[#243326] border-[#c2d4be]",
  },
  {
    value: "night" as EbookPageTheme,
    labelKey: "reader.themeNight",
    swatch: "bg-[#1a1a1d] text-[#d9d6cf] border-[#3a3a40]",
  },
] as const;

const FONTS = [
  { value: "default" as EbookFontFamily, labelKey: "reader.fontDefault" },
  { value: "serif" as EbookFontFamily, labelKey: "reader.fontSerif" },
  { value: "sans" as EbookFontFamily, labelKey: "reader.fontSans" },
  { value: "kai" as EbookFontFamily, labelKey: "reader.fontKai" },
  { value: "publisher" as EbookFontFamily, labelKey: "reader.fontPublisher" },
] as const;

const WIDTHS = [
  { value: "narrow" as EbookColumnWidth, labelKey: "reader.widthNarrow" },
  { value: "medium" as EbookColumnWidth, labelKey: "reader.widthMedium" },
  { value: "wide" as EbookColumnWidth, labelKey: "reader.widthWide" },
] as const;

const PARAGRAPH_SPACINGS = [
  { value: 0.45, labelKey: "reader.spacingCompact" },
  { value: 0.75, labelKey: "reader.spacingNormal" },
  { value: 1.15, labelKey: "reader.spacingRelaxed" },
] as const;

const MARKUP_STYLES: EbookMarkupStyle[] = ["highlight", "underline", "squiggly", "strikeout"];

export function EbookHud(props: EbookHudProps) {
  usePdfI18n();
  useEbookI18n();
  const [progressOpen, setProgressOpen] = useState(false);
  const [aaOpen, setAaOpen] = useState(false);

  const pct = Math.round(Math.max(0, Math.min(1, props.progress)) * 100);
  const { typography } = props;
  const flowChoice: FlowChoice =
    typography.flow === "scrolled" ? "scrolled" : typography.spread ? "spread" : "single";
  const applyFlowChoice = (choice: FlowChoice) => {
    if (choice === "scrolled") props.onPatchTypography({ flow: "scrolled", spread: false });
    else if (choice === "spread") props.onPatchTypography({ flow: "paginated", spread: true });
    else props.onPatchTypography({ flow: "paginated", spread: false });
  };

  return (
    <div className="pointer-events-none absolute bottom-4 left-1/2 z-30 flex max-w-[calc(100%-1rem)] -translate-x-1/2 flex-col items-center gap-2">
      {props.continuousHighlight && (
        <div
          role="toolbar"
          aria-label={pdfText("continuous.toolbar")}
          onPointerDown={e => e.stopPropagation()}
          className="bg-surface border-line-2 shadow-float pointer-events-auto flex items-center gap-1.5 rounded-full border px-2.5 py-1"
        >
          <span className="text-tau-micro text-accent-text font-medium">
            {pdfText("continuous.activeBadge")}
          </span>
          <span className="bg-line-1 h-3.5 w-px" />
          {PICKABLE_COLORS.map(color => (
            <button
              key={color}
              type="button"
              onClick={() => props.onSelectContinuousColor(color)}
              className={cn(
                "size-4 rounded-full border-2 transition-transform",
                COLOR_SPECS[color].swatch,
                props.continuousColor === color ? "border-ink-1 scale-110" : "border-transparent"
              )}
            />
          ))}
          <span className="bg-line-1 h-3.5 w-px" />
          {MARKUP_STYLES.map(style => (
            <button
              key={style}
              type="button"
              onClick={() => props.onSelectContinuousStyle(style)}
              className={cn(
                "text-tau-micro rounded-full px-1.5 py-0.5 transition-colors",
                props.continuousStyle === style
                  ? "bg-selected text-accent-text font-medium"
                  : "text-ink-2 hover:bg-hover"
              )}
            >
              {pdfText(`markup.${style}`)}
            </button>
          ))}
        </div>
      )}

      <div className="relative flex items-center">
        {props.hasJumpHistory && (
          <div className="bg-surface border-line-2 shadow-float pointer-events-auto absolute top-0 right-[calc(100%+8px)] flex h-10 items-center gap-0.5 rounded-full border px-1 whitespace-nowrap">
            <button
              type="button"
              disabled={!props.jumpBack}
              onClick={props.jumpBack?.onBack}
              className={cn(
                "text-tau-sm inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 font-medium transition-colors",
                props.jumpBack
                  ? "text-accent-text hover:bg-accent-soft cursor-pointer"
                  : "text-ink-3 cursor-default opacity-60"
              )}
            >
              <CornerUpLeft size={14} strokeWidth={1.85} />
              <span className="max-w-[120px] truncate">
                {props.jumpBack
                  ? ebookText("reader.jumpBack", { label: props.jumpBack.label })
                  : pdfText("navigation.jumpBackAtOrigin")}
              </span>
            </button>
            <IconButton
              disabled={!props.jumpForward}
              title={pdfText("navigation.jumpForwardEmpty")}
              onClick={props.jumpForward?.onForward}
              className="size-8 rounded-full"
            >
              <ArrowRight size={14} strokeWidth={1.85} />
            </IconButton>
          </div>
        )}

        <div
          onPointerDown={e => e.stopPropagation()}
          className="bg-surface border-line-2 shadow-float pointer-events-auto flex h-10 items-center gap-0.5 rounded-full border px-1.5 whitespace-nowrap"
        >
          <IconButton
            title={ebookText("reader.prev")}
            onClick={props.onPrev}
            className="size-8 rounded-full"
          >
            <ChevronLeft {...ICON} />
          </IconButton>

          <Popover
            open={progressOpen}
            onOpenChange={setProgressOpen}
            placement="top"
            arrow={false}
            className="w-[320px]"
            trigger={
              <button
                type="button"
                title={ebookText("reader.progressTitle")}
                className={cn(
                  "text-tau-sm text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex h-8 max-w-[180px] items-center gap-1.5 rounded-full px-2.5 tabular-nums transition-colors",
                  progressOpen && "bg-selected text-accent-text"
                )}
              >
                <span className="font-medium">{pct}%</span>
                {props.chapterTitle && (
                  <>
                    <span className="text-ink-3">·</span>
                    <span className="truncate">{props.chapterTitle}</span>
                  </>
                )}
              </button>
            }
          >
            <div className="flex flex-col gap-3 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-tau-sm text-ink-1 truncate font-medium">
                  {props.chapterTitle || `Ch.${props.sectionIndex + 1}`}
                </span>
                <span className="text-tau-micro text-ink-3 shrink-0 tabular-nums">
                  {pct}% · {props.sectionIndex + 1} / {Math.max(1, props.sectionCount)}
                </span>
              </div>
              <div className="relative flex flex-col gap-1">
                <input
                  type="range"
                  min={0}
                  max={1000}
                  value={Math.round(Math.max(0, Math.min(1, props.progress)) * 1000)}
                  onChange={e => props.onSeekFraction(Number(e.target.value) / 1000)}
                  aria-label={ebookText("reader.progressTitle")}
                  className="w-full cursor-pointer accent-[var(--tau-accent)]"
                />
                {props.sectionCount > 1 && (
                  <div aria-hidden className="pointer-events-none relative mx-[6px] h-1.5">
                    {Array.from({ length: Math.min(props.sectionCount, 40) }, (_, i) => {
                      const totalTicks = Math.min(props.sectionCount, 40);
                      const leftPct = totalTicks > 1 ? (i / (totalTicks - 1)) * 100 : 0;
                      const activeTick =
                        Math.round(
                          (props.sectionIndex / Math.max(1, props.sectionCount - 1)) *
                            (totalTicks - 1)
                        ) === i;
                      return (
                        <span
                          key={i}
                          style={{ left: `${leftPct}%` }}
                          className={cn(
                            "absolute top-0 -translate-x-1/2 rounded-full",
                            activeTick ? "bg-accent h-1.5 w-[2.5px]" : "bg-line-1 h-1 w-[1.5px]"
                          )}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <Button variant="ghost" size="sm" onClick={props.onPrevChapter}>
                  {ebookText("reader.prevChapter")}
                </Button>
                <Button variant="ghost" size="sm" onClick={props.onNextChapter}>
                  {ebookText("reader.nextChapter")}
                </Button>
              </div>
            </div>
          </Popover>

          <IconButton
            title={ebookText("reader.next")}
            onClick={props.onNext}
            className="size-8 rounded-full"
          >
            <ChevronRight {...ICON} />
          </IconButton>

          <span aria-hidden className="bg-line-1 mx-1 h-4 w-px shrink-0" />

          <Popover
            open={aaOpen}
            onOpenChange={setAaOpen}
            placement="top"
            arrow={false}
            className="w-[310px]"
            trigger={
              <IconButton
                title={ebookText("reader.typography")}
                aria-pressed={aaOpen}
                className={cn(
                  "size-8 rounded-full",
                  aaOpen && "bg-selected text-accent-text enabled:hover:bg-selected"
                )}
              >
                <Type {...ICON} />
              </IconButton>
            }
          >
            <div className="flex flex-col gap-3.5 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-tau-sm text-ink-1 font-semibold">
                  {ebookText("reader.typography")}
                </span>
                <button
                  type="button"
                  onClick={props.onResetTypography}
                  className="text-tau-micro text-ink-3 hover:text-ink-1 inline-flex items-center gap-1"
                >
                  <RotateCcw size={11.5} />
                  <span>{ebookText("reader.reset")}</span>
                </button>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-tau-micro text-ink-3">{ebookText("reader.flow")}</span>
                <div className="bg-canvas grid grid-cols-3 gap-1 rounded-[9px] p-1">
                  {FLOW_MODES.map(item => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => applyFlowChoice(item.value)}
                      className={cn(
                        "text-tau-micro h-7 rounded-[7px] font-medium transition-colors",
                        flowChoice === item.value
                          ? "bg-surface text-accent-text shadow-sm"
                          : "text-ink-2 hover:text-ink-1"
                      )}
                    >
                      {ebookText(item.labelKey)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-tau-micro text-ink-3">{ebookText("reader.pageTheme")}</span>
                <div className="grid grid-cols-4 gap-1.5">
                  {PAGE_THEMES.map(item => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => props.onPatchTypography({ pageTheme: item.value })}
                      className={cn(
                        "text-tau-micro h-8 rounded-[8px] border font-medium transition-all",
                        item.swatch,
                        typography.pageTheme === item.value &&
                          "ring-2 ring-[var(--tau-accent)] ring-offset-1"
                      )}
                    >
                      {ebookText(item.labelKey)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-tau-micro text-ink-3">{ebookText("reader.font")}</span>
                <div className="flex flex-wrap gap-1">
                  {FONTS.map(item => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => props.onPatchTypography({ fontFamily: item.value })}
                      className={cn(
                        "text-tau-micro rounded-full border px-2.5 py-1 transition-colors",
                        typography.fontFamily === item.value
                          ? "border-accent bg-accent-soft text-accent-text font-medium"
                          : "border-line-1 text-ink-2 hover:bg-hover"
                      )}
                    >
                      {ebookText(item.labelKey)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-tau-micro text-ink-3">{ebookText("reader.fontSize")}</span>
                <div className="flex items-center gap-1.5">
                  <IconButton
                    title="-"
                    onClick={() =>
                      props.onPatchTypography({ fontSize: Math.max(13, typography.fontSize - 1) })
                    }
                    className="border-line-1 size-7 border"
                  >
                    <Minus size={13} />
                  </IconButton>
                  <span className="text-tau-sm text-ink-1 w-10 text-center tabular-nums">
                    {typography.fontSize}px
                  </span>
                  <IconButton
                    title="+"
                    onClick={() =>
                      props.onPatchTypography({ fontSize: Math.min(28, typography.fontSize + 1) })
                    }
                    className="border-line-1 size-7 border"
                  >
                    <Plus size={13} />
                  </IconButton>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-tau-micro text-ink-3">{ebookText("reader.lineHeight")}</span>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={130}
                    max={220}
                    step={5}
                    value={Math.round(typography.lineHeight * 100)}
                    onChange={e =>
                      props.onPatchTypography({ lineHeight: Number(e.target.value) / 100 })
                    }
                    className="w-[130px] accent-[var(--tau-accent)]"
                  />
                  <span className="text-tau-micro text-ink-2 w-8 text-right tabular-nums">
                    {typography.lineHeight.toFixed(2)}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-tau-micro text-ink-3">
                  {ebookText("reader.paragraphSpacing")}
                </span>
                <div className="bg-canvas grid grid-cols-3 gap-1 rounded-[8px] p-0.5">
                  {PARAGRAPH_SPACINGS.map(item => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => props.onPatchTypography({ paragraphSpacing: item.value })}
                      className={cn(
                        "text-tau-micro rounded-[6px] px-2.5 py-1 transition-colors",
                        Math.abs(typography.paragraphSpacing - item.value) < 0.12
                          ? "bg-surface text-accent-text font-medium shadow-sm"
                          : "text-ink-2 hover:text-ink-1"
                      )}
                    >
                      {ebookText(item.labelKey)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-tau-micro text-ink-3">{ebookText("reader.columnWidth")}</span>
                <div className="bg-canvas grid grid-cols-3 gap-1 rounded-[8px] p-0.5">
                  {WIDTHS.map(item => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => props.onPatchTypography({ columnWidth: item.value })}
                      className={cn(
                        "text-tau-micro rounded-[6px] px-2.5 py-1 transition-colors",
                        typography.columnWidth === item.value
                          ? "bg-surface text-accent-text font-medium shadow-sm"
                          : "text-ink-2 hover:text-ink-1"
                      )}
                    >
                      {ebookText(item.labelKey)}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex cursor-pointer items-center justify-between">
                <span className="text-tau-micro text-ink-3">{ebookText("reader.justify")}</span>
                <input
                  type="checkbox"
                  checked={typography.justify}
                  onChange={e => props.onPatchTypography({ justify: e.target.checked })}
                  className="size-4 accent-[var(--tau-accent)]"
                />
              </label>
            </div>
          </Popover>

          <IconButton
            title={pdfText("continuous.inactiveHint")}
            aria-pressed={props.continuousHighlight}
            onClick={props.onToggleContinuous}
            className={cn(
              "size-8 rounded-full",
              props.continuousHighlight && "bg-selected text-accent-text enabled:hover:bg-selected"
            )}
          >
            <Highlighter {...ICON} />
          </IconButton>

          <IconButton
            title={pdfText("bookmark.addShortcut")}
            aria-pressed={props.isBookmarked}
            onClick={props.onToggleBookmark}
            className={cn("size-8 rounded-full", props.isBookmarked && "text-accent-text")}
          >
            <Bookmark {...ICON} fill={props.isBookmarked ? "currentColor" : "none"} />
          </IconButton>

          <IconButton
            title={pdfText("find.shortcut")}
            onClick={props.onFind}
            className="size-8 rounded-full"
          >
            <Search {...ICON} />
          </IconButton>

          <Menu
            side="top"
            align="end"
            trigger={
              <IconButton title={pdfText("action.moreActions")} className="size-8 rounded-full">
                <MoreHorizontal {...ICON} />
              </IconButton>
            }
          >
            <Menu.Item
              icon={<PanelRight size={14} />}
              disabled={!props.marginAvailable}
              onSelect={props.onToggleMargin}
            >
              {props.marginAvailable
                ? `${pdfText("note.margin")} (M)`
                : ebookText("reader.marginUnavailable")}
            </Menu.Item>
            <Menu.Item
              icon={<Columns2 size={14} />}
              onSelect={() => applyFlowChoice(flowChoice === "spread" ? "single" : "spread")}
            >
              {`${ebookText("reader.flowSpread")} (D)`}
            </Menu.Item>
            {props.onFullscreen && (
              <Menu.Item icon={<Expand size={14} />} onSelect={props.onFullscreen}>
                {pdfText("reader.fullscreen")}
              </Menu.Item>
            )}
            <Menu.Separator />
            <Menu.Item icon={<Download size={14} />} onSelect={props.onExport}>
              {ebookText("export.title")}…
            </Menu.Item>
            {props.onResplit && (
              <Menu.Item icon={<Scissors size={14} />} onSelect={props.onResplit}>
                {ebookText("reader.resplitMenu")}
              </Menu.Item>
            )}
            {props.onReveal && (
              <Menu.Item icon={<FolderOpen size={14} />} onSelect={props.onReveal}>
                {pdfText("file.reveal")}
              </Menu.Item>
            )}
            {props.onRebuildIndex && (
              <Menu.Item icon={<RefreshCw size={14} />} onSelect={props.onRebuildIndex}>
                {pdfText("index.rebuild")}
              </Menu.Item>
            )}
          </Menu>

          <span aria-hidden className="bg-line-1 mx-1 h-4 w-px shrink-0" />

          {/* 关联文档 */}
          <Menu
            align="end"
            side="top"
            className="w-[220px]"
            trigger={
              <IconButton
                title={pdfText("links.documents")}
                aria-label={pdfText("links.documents")}
                aria-pressed={Boolean(props.activeDocKey)}
                className={cn(
                  "relative size-8 rounded-full",
                  props.activeDocKey && "bg-selected text-accent-text enabled:hover:bg-selected"
                )}
              >
                <FileText {...ICON} />
                {props.related.documents.length > 0 && (
                  <span
                    aria-hidden
                    className="bg-accent text-ink-inverse pointer-events-none absolute top-1 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-0.5 text-[9.5px] leading-none font-semibold tabular-nums"
                  >
                    {props.related.documents.length}
                  </span>
                )}
              </IconButton>
            }
          >
            {props.related.documents.slice(0, 6).map(doc => {
              const DocIcon =
                doc.kind === "card" ? Layers : doc.kind === "article" ? FileText : FolderKanban;
              return (
                <Menu.Item
                  key={`${doc.kind}:${doc.id}`}
                  icon={<DocIcon size={14} />}
                  onSelect={() => props.onOpenRelatedDoc(doc.kind, doc.id)}
                >
                  <span className="truncate">{doc.title}</span>
                </Menu.Item>
              );
            })}
            {props.related.documents.length > 0 && <Menu.Separator />}
            <Menu.Item icon={<Layers size={14} />} onSelect={props.onCreateCard}>
              {pdfText("links.newCard")}
            </Menu.Item>
            <Menu.Item icon={<FileText size={14} />} onSelect={props.onCreateArticle}>
              {pdfText("links.newArticle")}
            </Menu.Item>
            <Menu.Item icon={<FolderKanban size={14} />} onSelect={props.onCreateProjectDoc}>
              {pdfText("links.newProjectDoc")}
            </Menu.Item>
            <Menu.Item icon={<Link2 size={14} />} onSelect={props.onLinkExistingDoc}>
              {pdfText("links.linkExistingDoc")}
            </Menu.Item>
          </Menu>

          {/* 关联白板 */}
          <Menu
            align="end"
            side="top"
            className="w-[220px]"
            trigger={
              <IconButton
                title={pdfText("links.whiteboards")}
                aria-label={pdfText("links.whiteboards")}
                aria-pressed={props.activeWhiteboardId != null}
                className={cn(
                  "relative size-8 rounded-full",
                  props.activeWhiteboardId != null &&
                    "bg-selected text-accent-text enabled:hover:bg-selected"
                )}
              >
                <Presentation {...ICON} />
                {props.related.whiteboards.length > 0 && (
                  <span
                    aria-hidden
                    className="bg-accent text-ink-inverse pointer-events-none absolute top-1 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-0.5 text-[9.5px] leading-none font-semibold tabular-nums"
                  >
                    {props.related.whiteboards.length}
                  </span>
                )}
              </IconButton>
            }
          >
            {props.related.whiteboards.slice(0, 6).map(wb => (
              <Menu.Item
                key={wb.id}
                icon={<Presentation size={14} />}
                onSelect={() => props.onOpenRelatedWhiteboard(wb.id)}
              >
                <span className="truncate">{wb.title}</span>
              </Menu.Item>
            ))}
            {props.related.whiteboards.length > 0 && <Menu.Separator />}
            <Menu.Item icon={<Presentation size={14} />} onSelect={props.onCreateWhiteboard}>
              {pdfText("links.newWhiteboard")}
            </Menu.Item>
            <Menu.Item icon={<Link2 size={14} />} onSelect={props.onLinkExistingWhiteboard}>
              {pdfText("links.linkExistingWhiteboard")}
            </Menu.Item>
          </Menu>

          {/* 打开右侧 AI 对话 */}
          {props.onOpenChat && (
            <>
              <span aria-hidden className="bg-line-1 mx-1 h-4 w-px shrink-0" />
              <IconButton
                title={pdfText("chat.openShortcut")}
                onClick={props.onOpenChat}
                className="text-accent-text size-8 rounded-full"
              >
                <MessageCircle {...ICON} />
              </IconButton>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
