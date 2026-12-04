/**
 * 阅读区底部悬浮 HUD：翻页 / 页码 / 缩放 / 查找 / 更多（页边、双页、旋转、夜间页面、全屏、在文件夹中显示、
 * 重建 AI 索引），对话关着时末尾多一个对话开关。常驻显示。
 */

import { pdfText, pdfValue, usePdfI18n } from "../../i18n";
import type { ReactNode } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Columns2,
  CornerUpLeft,
  Download,
  Expand,
  FolderOpen,
  Hand,
  MessageCircle,
  Minus,
  Moon,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
} from "lucide-react";
import { IconButton, Menu, cn } from "@tau/ui";

interface HudProps {
  page: number;
  total: number;
  zoomLabel: string;
  onPrev: () => void;
  onNext: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onCycleZoom: () => void;
  onFind: () => void;
  /** 抓手工具常开（关着 = 选择文字） */
  handTool: boolean;
  onToggleHand: () => void;
  spread: boolean;
  onToggleSpread: () => void;
  onRotate: () => void;
  night: boolean;
  onToggleNight: () => void;
  margin: boolean;
  /** 双页 / 旋转时页边不展开 */
  marginAvailable: boolean;
  onToggleMargin: () => void;
  onFullscreen: () => void;
  onExport?: () => void;
  onReveal?: () => void;
  onRebuildIndex?: () => void;
  /** 宿主没有面包屑时（项目里的 PDF 条目）把左面板开关放进 HUD */
  onToggleLeft?: () => void;
  leftOpen?: boolean;
  /** 对话关着时给出开关 */
  onOpenChat?: () => void;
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

  return (
    <div className="bg-surface shadow-float absolute bottom-4 left-1/2 z-30 flex h-10 -translate-x-1/2 items-center gap-0.5 rounded-full px-1.5">
      {hasJumpHistory && (
        <div className="bg-surface border-line-2 shadow-float absolute top-0 right-[calc(100%+8px)] flex h-10 items-center gap-0.5 rounded-full border px-1 whitespace-nowrap">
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
      )}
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
      <span className="text-tau-sm text-ink-2 min-w-[64px] px-1 text-center tabular-nums">
        <b className="text-ink-1 font-semibold">{page}</b> / {total}
      </span>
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
          checked={props.margin}
          onCheckedChange={props.onToggleMargin}
          disabled={!props.marginAvailable}
          icon={<PanelRight {...ICON} />}
          kbd="M"
        >
          {props.marginAvailable ? pdfText("note.margin") : pdfText("note.marginUnavailable")}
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
        {(props.onExport || props.onReveal || props.onRebuildIndex) && <Menu.Separator />}
        {props.onExport && (
          <Menu.Item icon={<Download {...ICON} />} onSelect={props.onExport}>
            {pdfText("export.menuItem")}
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
  );
}
