/**
 * 白板详情重建：纸面摘自 features/whiteboards/views/WhiteboardDetailView.tsx，顶部工具栏 / 右下状态栏 / 左下页签条
 * 摘自 packages/whiteboard 的 Toolbar、StatusBar、SheetBar 与 chrome（ChromeBar / ChromeButton）。
 * 演示模式由外部用 PresentationScreen 画在全屏上（真实软件对白板容器 requestFullscreen）。
 */
import type { ReactNode } from "react";
import clsx from "clsx";
import {
  ArrowUpRight,
  AudioLines,
  Blocks,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Crosshair,
  FileText,
  Frame,
  Globe,
  Image,
  Maximize,
  Minus,
  MousePointer2,
  Network,
  PenLine,
  Play,
  Plus,
  Presentation,
  Shapes,
  Type,
  Video,
  X,
  type LucideIcon,
} from "lucide-react";
import { mix } from "../../brand/motion";
import { useAppTheme } from "../theme";

export type BoardTool = "select" | "shape" | "arrow" | "pen" | "text" | "mind" | "frame" | "ext";

const TOOL_GROUPS: { key: string; icon: LucideIcon }[][] = [
  [{ key: "select", icon: MousePointer2 }],
  [
    { key: "shape", icon: Shapes },
    { key: "arrow", icon: ArrowUpRight },
    { key: "pen", icon: PenLine },
    { key: "text", icon: Type },
    { key: "mind", icon: Network },
  ],
  [
    { key: "image", icon: Image },
    { key: "video", icon: Video },
    { key: "audio", icon: AudioLines },
    { key: "web", icon: Globe },
  ],
  [
    { key: "doc", icon: FileText },
    { key: "board", icon: Presentation },
  ],
  [
    { key: "frame", icon: Frame },
    { key: "column", icon: Columns3 },
  ],
];

const CHROME_BAR = "bg-surface shadow-lift ring-line-2 absolute z-[6] flex items-center gap-0.5 rounded-[12px] p-1 ring-1";
const CHROME_BUTTON = "text-ink-2 relative inline-grid size-[30px] flex-none place-items-center rounded-[8px] [&_svg]:size-4 [&_svg]:shrink-0";
const GHOST = "text-tau-meta text-ink-2 inline-flex h-[30px] items-center gap-[6px] whitespace-nowrap rounded-[8px] px-2.5 font-[550]";

/** 工具栏按钮的左缘（ChromeBar p-1 + 按钮 30 + 间距 2，组间 ChromeGap 8 + 两侧间距） */
function toolLeft(key: string, groups = TOOL_GROUPS) {
  let left = 4;
  for (let g = 0; g < groups.length; g++) {
    if (g > 0) left += 8 + 2;
    for (const tool of groups[g]) {
      if (tool.key === key) return left;
      left += 30 + 2;
    }
  }
  return 4;
}

/** 装了白板插件（如火柴人）时工具栏最右多一组「扩展工具」（packages/whiteboard Toolbar/ExtensionTools.tsx） */
const EXTENSION_GROUP = [{ key: "ext", icon: Blocks }];

/**
 * tool 为当前工具；toolFrom / toolMix 让高亮底块在两个工具间滑动（同软件 180ms 过渡）。
 * sketchPressed / presentPressed 是状态栏按钮被按下的高亮。extensions 为真时显示「扩展工具」；aside 是画布左侧的侧栏（素材架），画布不随它缩窄。
 * 工具按钮与状态栏按钮带 data-hit（tool:<key>、sketch-btn、present-btn），功能片的光标点它们。
 */
export function WhiteboardPage({
  canvas,
  tool,
  toolFrom,
  toolMix = 1,
  sketch,
  sketchPressed = 0,
  presentPressed = 0,
  zoomText = "100%",
  chrome = 1,
  extensions = false,
  overlay,
}: {
  canvas: ReactNode;
  tool: BoardTool;
  toolFrom?: BoardTool;
  toolMix?: number;
  sketch: boolean;
  sketchPressed?: number;
  presentPressed?: number;
  zoomText?: string;
  chrome?: number;
  extensions?: boolean;
  /** 画在工具栏之上的浮层（面板、菜单） */
  overlay?: ReactNode;
}) {
  const groups = extensions ? [...TOOL_GROUPS, EXTENSION_GROUP] : TOOL_GROUPS;
  const slider = mix(toolLeft(toolFrom ?? tool, groups), toolLeft(tool, groups), toolMix);
  return (
    <div className="relative flex h-full min-h-0 flex-col px-4 pt-1 pb-4">
      <div className="bg-surface shadow-card rounded-tau-lg relative min-h-0 flex-1 overflow-hidden">
        {canvas}
        <div style={{ opacity: chrome }}>
          {/* 居中不用 translate：外壳量 data-hit 位置时不计 transform */}
          <div className="absolute inset-x-0 top-3 z-[6] flex justify-center">
            <div className={CHROME_BAR.replace("absolute", "relative")}>
              <span className="bg-accent-soft pointer-events-none absolute top-1 h-[30px] w-[30px] rounded-[8px]" style={{ left: slider }} />
              {groups.map((group, g) => (
                <span key={g} className="contents">
                  {g > 0 && <span className="size-2 flex-none" />}
                  {group.map(t => (
                    <span key={t.key} data-hit={`tool:${t.key}`} className={clsx(CHROME_BUTTON, t.key === tool && toolMix > 0.5 && "text-accent-text")}>
                      <t.icon strokeWidth={1.75} />
                      {t.key === "ext" && <i className="border-ink-3 absolute right-[3px] bottom-[3px] size-0 border-t-[4px] border-l-[4px] border-t-transparent" />}
                    </span>
                  ))}
                </span>
              ))}
            </div>
          </div>

          <div className={clsx(CHROME_BAR, "bottom-3 left-3")}>
            <span className="text-ink-2 inline-flex h-[30px] items-center gap-1.5 rounded-[8px] pr-2.5 pl-2 text-[12.5px]">
              <Plus className="size-4" strokeWidth={1.75} />
              新建页
            </span>
          </div>

          <div className={clsx(CHROME_BAR, "right-3 bottom-3 text-[12px]")}>
            <span data-hit="sketch-btn" className={GHOST} style={sketchPressed > 0 ? { background: `color-mix(in srgb, var(--tau-bg-press) ${sketchPressed * 100}%, transparent)` } : undefined}>
              <PenLine className="size-4" strokeWidth={1.75} />
              {sketch ? "手绘 · 自然" : "普通"}
            </span>
            <span className="w-1 flex-none" />
            <span className={CHROME_BUTTON}>
              <Minus strokeWidth={1.75} />
            </span>
            <span className="text-ink-2 grid h-[30px] min-w-12 place-items-center rounded-[8px] text-center tabular-nums">{zoomText}</span>
            <span className={CHROME_BUTTON}>
              <Plus strokeWidth={1.75} />
            </span>
            <span className={CHROME_BUTTON}>
              <Maximize strokeWidth={1.75} />
            </span>
            <span className="w-1 flex-none" />
            <span data-hit="present-btn" className={GHOST} style={presentPressed > 0 ? { background: `color-mix(in srgb, var(--tau-bg-press) ${presentPressed * 100}%, transparent)` } : undefined}>
              <Play className="size-4" strokeWidth={1.75} />
              演示
            </span>
          </div>
        </div>
        {overlay}
      </div>
    </div>
  );
}

/** 演示模式：白板容器全屏，底部导航条 + 进入时的操作提示 */
export function PresentationScreen({ canvas, index, total, hint }: { canvas: ReactNode; index: number; total: number; hint: number }) {
  const appTheme = useAppTheme();
  return (
    <div data-theme={appTheme} data-mode="light" className="bg-surface font-tau text-ink-1 absolute inset-0 overflow-hidden">
      {canvas}
      <div className="pointer-events-none absolute inset-0 z-[1000] overflow-hidden">
        <div className={clsx(CHROME_BAR, "bottom-[22px] left-1/2 z-[1001] -translate-x-1/2 gap-0.5 text-[12.5px] select-none")}>
          <span className={CHROME_BUTTON}>
            <ChevronLeft strokeWidth={1.75} />
          </span>
          <span className="text-ink-2 min-w-[56px] text-center tabular-nums">
            <b className="text-ink-1 font-semibold">{index}</b> / {total}
          </span>
          <span className={CHROME_BUTTON}>
            <ChevronRight strokeWidth={1.75} />
          </span>
          <span className="size-2 flex-none" />
          <span className={CHROME_BUTTON}>
            <Crosshair strokeWidth={1.75} />
          </span>
          <span className="text-tau-meta text-ink-2 inline-flex h-[28px] items-center gap-[6px] rounded-[10px] px-[13px] font-[550]">
            <X className="size-4" strokeWidth={1.75} />
            退出
          </span>
        </div>
        {hint > 0 && (
          <div
            className="bg-ink-1 text-ink-inverse shadow-float absolute top-[22px] left-1/2 z-[1001] -translate-x-1/2 rounded-[10px] px-3.5 py-[7px] text-[12.5px] whitespace-nowrap"
            style={{ opacity: hint }}
          >
            使用方向键或滚轮导航，按 ESC 退出演示模式
          </div>
        )}
      </div>
    </div>
  );
}
