/**
 * 阅读区底部悬浮 HUD：翻页 / 页码 / 缩放 / 查找 / 更多（页边、双页、旋转、夜间页面、全屏、在文件夹中显示、
 * 重建 AI 索引），对话关着时末尾多一个对话开关。常驻显示。
 */

import { pdfText, pdfValue, usePdfI18n } from "../../i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowRight,
  BoxSelect,
  ChevronDown,
  ChevronUp,
  Columns2,
  CornerUpLeft,
  Download,
  Expand,
  FileDown,
  FilePenLine,
  FileText,
  FolderKanban,
  FolderOpen,
  Hand,
  Highlighter,
  Layers,
  Link2,
  MessageCircle,
  Minus,
  Moon,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Plus,
  Presentation,
  RefreshCw,
  RotateCw,
  Rows2,
  Search,
} from "lucide-react";
import { IconButton, Menu, cn } from "@tau/ui";
import type { EHighlightColor, PdfRelatedItems } from "@/types";
import { COLOR_SPECS, PICKABLE_COLORS, type MarkupStyle } from "../annotationModel";
import { overlayProps } from "../readerContext";
import { MarkupStyleMenu } from "./FloatToolbar";

interface HudProps {
  page: number;
  total: number;
  zoomLabel: string;
  onPrev: () => void;
  onNext: () => void;
  onJumpPage: (page: number) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onCycleZoom: () => void;
  onFind: () => void;
  /** 抓手工具常开（关着 = 选择文字） */
  handTool: boolean;
  onToggleHand: () => void;
  /** 显性区域框选开关（兼容 Alt 临时框选） */
  areaTool: boolean;
  onToggleAreaTool: () => void;
  /** 连续划线模式：拖选文字松手即按当前色/样式自动落标 */
  continuousHighlight: boolean;
  continuousColor: EHighlightColor;
  continuousStyle: MarkupStyle;
  onToggleContinuous: () => void;
  onSelectContinuousColor: (color: EHighlightColor) => void;
  onSelectContinuousStyle: (style: MarkupStyle) => void;
  /** 同文档分屏对照 */
  splitOpen: boolean;
  onToggleSplit: () => void;
  spread: boolean;
  onToggleSpread: () => void;
  onRotate: () => void;
  night: boolean;
  onToggleNight: () => void;
  margin: boolean;
  /** 双页 / 旋转时页边不展开 */
  marginAvailable: boolean;
  marginUnavailableLabel?: string;
  onToggleMargin: () => void;
  onFullscreen: () => void;
  onExport?: () => void;
  nativeAnnotationCount?: number;
  onImportNative?: () => void;
  onReveal?: () => void;
  onRebuildIndex?: () => void;
  /** 宿主没有面包屑时（项目里的 PDF 条目）把左面板开关放进 HUD */
  onToggleLeft?: () => void;
  leftOpen?: boolean;
  /** 对话关着时给出开关 */
  onOpenChat?: () => void;
  /** 关联文档与白板 HUD 快捷入口 */
  related?: PdfRelatedItems;
  activeDocKey?: string | null;
  activeWhiteboardId?: number | null;
  onOpenRelatedDoc?: (kind: "card" | "article" | "project-item", id: number) => void;
  onOpenRelatedWhiteboard?: (whiteboardId: number) => void;
  onCreateCard?: () => void;
  onCreateArticle?: () => void;
  onCreateProjectDoc?: () => void;
  onLinkExistingDoc?: () => void;
  onCreateWhiteboard?: () => void;
  onLinkExistingWhiteboard?: () => void;
  /** 本次阅读产生过跳转历史时，在主 HUD 左侧附着独立「返回第 X 页」胶囊（不改变主 HUD 居中位置） */
  hasJumpHistory?: boolean;
  jumpBack?: { page: number; section?: string; onBack: () => void } | null;
  jumpForward?: { page: number; section?: string; onForward: () => void } | null;
}

const ICON = { size: 16, strokeWidth: 1.75 } as const;

function Divider() {
  usePdfI18n();

  return <span aria-hidden className="bg-line-1 mx-1 h-4 w-px shrink-0" />;
}

function HudButton({
  title,
  onClick,
  children,
  className,
  pressed,
}: {
  title: string;
  onClick?: () => void;
  children: ReactNode;
  className?: string;
  pressed?: boolean;
}) {
  usePdfI18n();

  return (
    <IconButton
      title={title}
      aria-label={title}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn("size-8", className)}
    >
      {children}
    </IconButton>
  );
}

export function Hud(props: HudProps) {
  usePdfI18n();

  const { page, total, zoomLabel, hasJumpHistory, jumpBack, jumpForward } = props;
  const [editingPage, setEditingPage] = useState(false);
  const [pageDraft, setPageDraft] = useState(String(page));
  const pageInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editingPage) return;
    pageInputRef.current?.focus();
    pageInputRef.current?.select();
  }, [editingPage]);

  const commitPageJump = () => {
    setEditingPage(false);
    const parsed = Number.parseInt(pageDraft.trim(), 10);
    if (Number.isNaN(parsed)) return;
    const clamped = Math.min(Math.max(1, total), Math.max(1, parsed));
    if (clamped !== page) props.onJumpPage(clamped);
  };
  const backTitle = jumpBack
    ? jumpBack.section
      ? pdfText("navigation.jumpBackSectionShortcut", {
          page: pdfValue(jumpBack.page),
          section: jumpBack.section,
        })
      : pdfText("navigation.jumpBackPageShortcut", { page: pdfValue(jumpBack.page) })
    : pdfText("navigation.jumpBackEmpty");
  const forwardTitle = jumpForward
    ? jumpForward.section
      ? pdfText("navigation.jumpForwardSectionShortcut", {
          page: pdfValue(jumpForward.page),
          section: jumpForward.section,
        })
      : pdfText("navigation.jumpForwardPageShortcut", { page: pdfValue(jumpForward.page) })
    : pdfText("navigation.jumpForwardEmpty");

  const jumpControls = hasJumpHistory && (
    <div
      className={cn(
        "bg-surface border-line-2 flex h-10 items-center gap-0.5 rounded-full border px-1 whitespace-nowrap",
        !props.splitOpen && "shadow-float absolute top-0 right-[calc(100%+8px)]"
      )}
    >
      <button
        type="button"
        disabled={!jumpBack}
        title={backTitle}
        aria-label={backTitle}
        onClick={jumpBack?.onBack}
        className={cn(
          "text-tau-sm inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 font-medium transition-colors duration-150",
          jumpBack
            ? "text-accent-text hover:bg-accent-soft cursor-pointer"
            : "text-ink-3 cursor-default opacity-60"
        )}
      >
        <CornerUpLeft size={14} strokeWidth={1.85} />
        <span className="tabular-nums">
          {jumpBack
            ? pdfText("navigation.jumpBackLabel", { page: pdfValue(jumpBack.page) })
            : pdfText("navigation.jumpBackAtOrigin")}
        </span>
      </button>
      <IconButton
        disabled={!jumpForward}
        title={forwardTitle}
        aria-label={forwardTitle}
        onClick={jumpForward?.onForward}
        className="size-8 rounded-full"
      >
        <ArrowRight size={14} strokeWidth={1.85} />
      </IconButton>
    </div>
  );

  return (
    <div
      {...overlayProps}
      className={cn(
        "z-30 flex max-w-full flex-col items-center gap-2",
        props.splitOpen
          ? "relative shrink-0 px-2 py-2"
          : "absolute bottom-4 left-1/2 max-w-[calc(100%-1rem)] -translate-x-1/2"
      )}
    >
      {props.continuousHighlight && (
        <div
          {...overlayProps}
          role="toolbar"
          aria-label={pdfText("continuous.toolbar")}
          onPointerDown={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
          className="bg-surface border-line-1 shadow-float flex min-h-9 max-w-full flex-wrap items-center justify-center gap-2 rounded-2xl border px-2.5 py-1.5 [&>*]:shrink-0"
        >
          <span className="text-tau-meta text-accent-text font-semibold">
            {pdfText("continuous.activeBadge")}
          </span>
          <div className="flex items-center gap-1.5">
            {PICKABLE_COLORS.map(color => {
              const active = props.continuousColor === color;
              const label = pdfText(`color.${color}`);
              return (
                <button
                  key={color}
                  type="button"
                  aria-pressed={active}
                  title={label}
                  aria-label={label}
                  onClick={() => props.onSelectContinuousColor(color)}
                  className={cn(
                    "size-3.5 shrink-0 rounded-full transition-opacity duration-150 hover:opacity-80",
                    COLOR_SPECS[color].swatch,
                    active && "ring-ink-1 ring-offset-surface ring-2 ring-offset-1"
                  )}
                />
              );
            })}
          </div>
          <span aria-hidden className="bg-line-1 h-3.5 w-px shrink-0" />
          <MarkupStyleMenu
            value={props.continuousStyle}
            onChange={props.onSelectContinuousStyle}
            placement="top"
            showLabel
          />
          <button
            type="button"
            onClick={props.onToggleContinuous}
            className="text-tau-meta text-ink-3 hover:bg-hover hover:text-ink-1 h-6 rounded-full px-2 transition-colors duration-150"
          >
            {pdfText("continuous.exit")}
          </button>
        </div>
      )}
      {!props.continuousHighlight && props.areaTool && (
        <div
          {...overlayProps}
          onPointerDown={e => e.stopPropagation()}
          onMouseDown={e => e.stopPropagation()}
          className="bg-surface border-line-1 shadow-float flex min-h-8 max-w-full items-center justify-center gap-2 rounded-2xl border px-3 py-1"
        >
          <span className="text-tau-meta text-accent-text font-medium">
            {pdfText("areaTool.activeBanner")}
          </span>
          <button
            type="button"
            onClick={props.onToggleAreaTool}
            className="text-tau-meta text-ink-3 hover:bg-hover hover:text-ink-1 h-6 rounded-full px-2 transition-colors duration-150"
          >
            {pdfText("continuous.exit")}
          </button>
        </div>
      )}
      <div className="relative max-w-full">
        {!props.splitOpen && jumpControls}
        <div className="bg-surface shadow-float flex h-10 max-w-full items-center gap-0.5 overflow-x-auto rounded-full px-1.5 [&>*]:shrink-0">
          {props.splitOpen && jumpControls}
          {props.onToggleLeft && (
            <>
              <HudButton
                title={pdfText("reader.leftPanel")}
                onClick={props.onToggleLeft}
                pressed={props.leftOpen}
                className={props.leftOpen ? "text-accent-text" : undefined}
              >
                <PanelLeft {...ICON} />
              </HudButton>
              <Divider />
            </>
          )}
          <HudButton title={pdfText("navigation.previousShortcut")} onClick={props.onPrev}>
            <ChevronUp {...ICON} />
          </HudButton>
          {editingPage ? (
            <span className="text-tau-sm text-ink-3 inline-flex items-center gap-1 px-1 tabular-nums">
              <input
                ref={pageInputRef}
                type="text"
                inputMode="numeric"
                aria-label={pdfText("navigation.jumpToPage")}
                value={pageDraft}
                onChange={e => setPageDraft(e.target.value.replace(/[^\d]/g, ""))}
                onKeyDown={e => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitPageJump();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setEditingPage(false);
                  }
                }}
                onBlur={commitPageJump}
                className="border-accent bg-canvas text-ink-1 rounded-tau-sm h-6 w-11 border px-1 text-center text-[12.5px] tabular-nums outline-none"
              />
              <span>/ {total}</span>
            </span>
          ) : (
            <button
              type="button"
              title={pdfText("navigation.jumpToPageHint")}
              aria-label={pdfText("navigation.jumpToPageHint")}
              onClick={() => {
                setPageDraft(String(page));
                setEditingPage(true);
              }}
              className="rounded-tau-sm text-tau-sm text-ink-2 hover:bg-hover hover:text-ink-1 h-7 min-w-[64px] px-1.5 text-center tabular-nums transition-colors duration-150"
            >
              <b className="text-ink-1 font-semibold">{page}</b> / {total}
            </button>
          )}
          <HudButton title={pdfText("navigation.nextShortcut")} onClick={props.onNext}>
            <ChevronDown {...ICON} />
          </HudButton>
          <Divider />
          <HudButton title={pdfText("zoom.out")} onClick={props.onZoomOut}>
            <Minus {...ICON} />
          </HudButton>
          <button
            type="button"
            title={pdfText("zoom.cycle")}
            onClick={props.onCycleZoom}
            className="rounded-tau-sm text-tau-sm text-ink-2 hover:bg-hover hover:text-ink-1 h-7 min-w-[52px] px-1.5 tabular-nums"
          >
            {zoomLabel}
          </button>
          <HudButton title={pdfText("zoom.in")} onClick={props.onZoomIn}>
            <Plus {...ICON} />
          </HudButton>
          <Divider />
          <HudButton
            title={
              props.continuousHighlight
                ? pdfText("continuous.activeHint")
                : pdfText("continuous.inactiveHint")
            }
            onClick={props.onToggleContinuous}
            pressed={props.continuousHighlight}
            className={cn(
              "relative",
              props.continuousHighlight && "bg-selected text-accent-text enabled:hover:bg-selected"
            )}
          >
            <Highlighter {...ICON} />
            <span
              aria-hidden
              className={cn(
                "border-surface pointer-events-none absolute right-1 bottom-1 size-2 rounded-full border-[1.5px]",
                COLOR_SPECS[props.continuousColor].swatch
              )}
            />
          </HudButton>
          <HudButton
            title={
              props.areaTool ? pdfText("areaTool.activeHint") : pdfText("areaTool.inactiveHint")
            }
            onClick={props.onToggleAreaTool}
            pressed={props.areaTool}
            className={
              props.areaTool ? "bg-selected text-accent-text enabled:hover:bg-selected" : undefined
            }
          >
            <BoxSelect {...ICON} />
          </HudButton>
          <HudButton
            title={props.handTool ? pdfText("pan.activeHint") : pdfText("pan.inactiveHint")}
            onClick={props.onToggleHand}
            pressed={props.handTool}
            className={
              props.handTool ? "bg-selected text-accent-text enabled:hover:bg-selected" : undefined
            }
          >
            <Hand {...ICON} />
          </HudButton>
          <HudButton title={pdfText("find.shortcut")} onClick={props.onFind}>
            <Search {...ICON} />
          </HudButton>
          <Menu
            align="end"
            className="w-[210px]"
            trigger={
              <IconButton
                title={pdfText("action.more")}
                aria-label={pdfText("action.more")}
                className="size-8"
              >
                <MoreHorizontal {...ICON} />
              </IconButton>
            }
          >
            <Menu.CheckboxItem
              checked={props.splitOpen}
              onCheckedChange={props.onToggleSplit}
              icon={<Rows2 {...ICON} />}
              kbd="S"
            >
              {pdfText("split.menuItem")}
            </Menu.CheckboxItem>
            <Menu.CheckboxItem
              checked={props.margin}
              onCheckedChange={props.onToggleMargin}
              disabled={!props.marginAvailable}
              icon={<PanelRight {...ICON} />}
              kbd="M"
            >
              {props.marginAvailable
                ? pdfText("note.margin")
                : (props.marginUnavailableLabel ?? pdfText("note.marginUnavailable"))}
            </Menu.CheckboxItem>
            <Menu.CheckboxItem
              checked={props.spread}
              onCheckedChange={props.onToggleSpread}
              icon={<Columns2 {...ICON} />}
              kbd="D"
            >
              {pdfText("reader.spread")}
            </Menu.CheckboxItem>
            <Menu.Item icon={<RotateCw {...ICON} />} kbd="R" onSelect={props.onRotate}>
              {pdfText("reader.rotate")}
            </Menu.Item>
            <Menu.CheckboxItem
              checked={props.night}
              onCheckedChange={props.onToggleNight}
              icon={<Moon {...ICON} />}
            >
              {pdfText("reader.night")}
            </Menu.CheckboxItem>
            <Menu.Item icon={<Expand {...ICON} />} onSelect={props.onFullscreen}>
              {pdfText("reader.fullscreen")}
            </Menu.Item>
            {(props.onExport ||
              (props.onImportNative && (props.nativeAnnotationCount ?? 0) > 0) ||
              props.onReveal ||
              props.onRebuildIndex) && <Menu.Separator />}
            {props.onExport && (
              <Menu.Item icon={<Download {...ICON} />} onSelect={props.onExport}>
                {pdfText("export.menuItem")}
              </Menu.Item>
            )}
            {props.onImportNative && (props.nativeAnnotationCount ?? 0) > 0 && (
              <Menu.Item icon={<FileDown {...ICON} />} onSelect={props.onImportNative}>
                {pdfText("nativeImport.menuItem", {
                  count: pdfValue(props.nativeAnnotationCount ?? 0),
                })}
              </Menu.Item>
            )}
            {props.onReveal && (
              <Menu.Item icon={<FolderOpen {...ICON} />} onSelect={props.onReveal}>
                {pdfText("file.reveal")}
              </Menu.Item>
            )}
            {props.onRebuildIndex && (
              <Menu.Item icon={<RefreshCw {...ICON} />} onSelect={props.onRebuildIndex}>
                {pdfText("index.rebuild")}
              </Menu.Item>
            )}
          </Menu>
          {(props.onCreateCard || props.onCreateWhiteboard) && (
            <>
              <Divider />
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
                      "relative size-8",
                      props.activeDocKey && "bg-selected text-accent-text enabled:hover:bg-selected"
                    )}
                  >
                    <FilePenLine {...ICON} />
                    {(props.related?.documents.length ?? 0) > 0 && (
                      <span
                        aria-hidden
                        className="bg-accent text-ink-inverse pointer-events-none absolute top-1 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-0.5 text-[9.5px] leading-none font-semibold tabular-nums"
                      >
                        {props.related!.documents.length}
                      </span>
                    )}
                  </IconButton>
                }
              >
                {(props.related?.documents ?? []).slice(0, 6).map(doc => {
                  const DocIcon =
                    doc.kind === "card" ? Layers : doc.kind === "article" ? FileText : FolderKanban;
                  return (
                    <Menu.Item
                      key={`${doc.kind}:${doc.id}`}
                      icon={<DocIcon size={14} />}
                      onSelect={() => props.onOpenRelatedDoc?.(doc.kind, doc.id)}
                    >
                      <span className="truncate">{doc.title}</span>
                    </Menu.Item>
                  );
                })}
                {(props.related?.documents.length ?? 0) > 0 && <Menu.Separator />}
                {props.onCreateCard && (
                  <Menu.Item icon={<Layers size={14} />} onSelect={props.onCreateCard}>
                    {pdfText("links.newCard")}
                  </Menu.Item>
                )}
                {props.onCreateArticle && (
                  <Menu.Item icon={<FileText size={14} />} onSelect={props.onCreateArticle}>
                    {pdfText("links.newArticle")}
                  </Menu.Item>
                )}
                {props.onCreateProjectDoc && (
                  <Menu.Item icon={<FolderKanban size={14} />} onSelect={props.onCreateProjectDoc}>
                    {pdfText("links.newProjectDoc")}
                  </Menu.Item>
                )}
                {props.onLinkExistingDoc && (
                  <Menu.Item icon={<Link2 size={14} />} onSelect={props.onLinkExistingDoc}>
                    {pdfText("links.linkExistingDoc")}
                  </Menu.Item>
                )}
              </Menu>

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
                      "relative size-8",
                      props.activeWhiteboardId != null &&
                        "bg-selected text-accent-text enabled:hover:bg-selected"
                    )}
                  >
                    <Presentation {...ICON} />
                    {(props.related?.whiteboards.length ?? 0) > 0 && (
                      <span
                        aria-hidden
                        className="bg-accent text-ink-inverse pointer-events-none absolute top-1 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-0.5 text-[9.5px] leading-none font-semibold tabular-nums"
                      >
                        {props.related!.whiteboards.length}
                      </span>
                    )}
                  </IconButton>
                }
              >
                {(props.related?.whiteboards ?? []).slice(0, 6).map(wb => (
                  <Menu.Item
                    key={wb.id}
                    icon={<Presentation size={14} />}
                    onSelect={() => props.onOpenRelatedWhiteboard?.(wb.id)}
                  >
                    <span className="truncate">{wb.title}</span>
                  </Menu.Item>
                ))}
                {(props.related?.whiteboards.length ?? 0) > 0 && <Menu.Separator />}
                {props.onCreateWhiteboard && (
                  <Menu.Item icon={<Presentation size={14} />} onSelect={props.onCreateWhiteboard}>
                    {pdfText("links.newWhiteboard")}
                  </Menu.Item>
                )}
                {props.onLinkExistingWhiteboard && (
                  <Menu.Item icon={<Link2 size={14} />} onSelect={props.onLinkExistingWhiteboard}>
                    {pdfText("links.linkExistingWhiteboard")}
                  </Menu.Item>
                )}
              </Menu>
            </>
          )}
          {props.onOpenChat && (
            <>
              <Divider />
              <HudButton
                title={pdfText("chat.openShortcut")}
                onClick={props.onOpenChat}
                className="text-accent-text"
              >
                <MessageCircle {...ICON} />
              </HudButton>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
