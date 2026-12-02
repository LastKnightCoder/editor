/**
 * 白板内容框混排示意：一张白板上放三张不同外观的内容框（公式与表格、内嵌视频与笔记、
 * 任务清单与引用卡片）并用箭头相连。点击任意卡片切换外观，点「内容框」或按 / 体验快捷插入。
 */
import { useState } from "react";
import {
  ArrowUpRight,
  AudioLines,
  Columns3,
  FileText,
  Frame as FrameIcon,
  Globe,
  Image as ImageIcon,
  MousePointer2,
  Network,
  Pause,
  PenLine,
  Play,
  Presentation,
  Shapes,
  SquareMenu,
  Video,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@tau/ui";
import { AppWindow } from "../AppWindow.tsx";

type CardStyle = "band" | "plain" | "tinted" | "none";
type CardId = "formula" | "video" | "tasks";

const TOOLS: { icon: LucideIcon; label: string; group: number; isContentBox?: boolean }[] = [
  { icon: MousePointer2, label: "选择", group: 0 },
  { icon: SquareMenu, label: "内容框", group: 1, isContentBox: true },
  { icon: Shapes, label: "形状", group: 1 },
  { icon: ArrowUpRight, label: "箭头", group: 1 },
  { icon: PenLine, label: "手写", group: 1 },
  { icon: Network, label: "思维导图", group: 1 },
  { icon: ImageIcon, label: "图片", group: 2 },
  { icon: Video, label: "视频", group: 2 },
  { icon: AudioLines, label: "音频", group: 2 },
  { icon: Globe, label: "网页", group: 2 },
  { icon: FileText, label: "文档", group: 3 },
  { icon: Presentation, label: "白板", group: 3 },
  { icon: FrameIcon, label: "画框", group: 4 },
  { icon: Columns3, label: "分栏", group: 4 },
];

const STYLE_OPTIONS: { value: CardStyle; label: string; swatch: string }[] = [
  { value: "plain", label: "白卡", swatch: "var(--tau-bg-surface)" },
  {
    value: "band",
    label: "色带",
    swatch: "linear-gradient(var(--tau-tag-2) 0 32%, var(--tau-bg-surface) 32%)",
  },
  { value: "tinted", label: "柔色", swatch: "var(--tau-tag-1-soft)" },
  {
    value: "none",
    label: "透明",
    swatch: "repeating-conic-gradient(var(--tau-line-1) 0% 25%, transparent 0% 50%) 50% / 6px 6px",
  },
];

const SLASH_ITEMS = [
  { badge: "∑", label: "数学公式", shortcut: "$$" },
  { badge: "▦", label: "表格", shortcut: "/表格" },
  { badge: "▶", label: "视频 / 音频", shortcut: "/视频" },
  { badge: "⌸", label: "数据库视图", shortcut: "/数据库" },
  { badge: "</>", label: "代码块 / 流程图", shortcut: "```" },
];

function cardSurfaceStyle(style: CardStyle, bandColor: string, tintBg: string, tintEdge: string) {
  if (style === "none") return { background: "transparent", boxShadow: "none" };
  if (style === "tinted") {
    return {
      background: tintBg,
      boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${tintEdge} 26%, transparent)`,
    };
  }
  return {
    background: "var(--tau-bg-surface)",
    boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--tau-ink-1) 11%, transparent)",
    borderTop: style === "band" ? `3px solid ${bandColor}` : undefined,
  };
}

export default function RichCanvasDemo() {
  const [selected, setSelected] = useState<CardId | null>("formula");
  const [styles, setStyles] = useState<Record<CardId, CardStyle>>({
    formula: "band",
    video: "plain",
    tasks: "tinted",
  });
  const [playing, setPlaying] = useState(false);
  const [showSlash, setShowSlash] = useState(false);
  const [tasks, setTasks] = useState([
    { id: "t1", text: "安排每天上午 90 分钟无打扰时段", done: true },
    { id: "t2", text: "把收件箱集中到 11:30 和 17:00 处理", done: false },
  ]);

  const setCardStyle = (style: CardStyle) => {
    if (!selected) return;
    setStyles(prev => ({ ...prev, [selected]: style }));
  };

  const toggleTask = (id: string) => {
    setTasks(prev => prev.map(item => (item.id === id ? { ...item, done: !item.done } : item)));
  };

  const renderPorts = (visible: boolean) =>
    visible ? (
      <>
        <span className="bg-surface border-accent pointer-events-none absolute -top-1.5 left-1/2 size-2 -translate-x-1/2 rounded-full border-[1.5px]" />
        <span className="bg-surface border-accent pointer-events-none absolute -bottom-1.5 left-1/2 size-2 -translate-x-1/2 rounded-full border-[1.5px]" />
        <span className="bg-surface border-accent pointer-events-none absolute top-1/2 -left-1.5 size-2 -translate-y-1/2 rounded-full border-[1.5px]" />
        <span className="bg-surface border-accent pointer-events-none absolute top-1/2 -right-1.5 size-2 -translate-y-1/2 rounded-full border-[1.5px]" />
      </>
    ) : null;

  return (
    <AppWindow active="whiteboard" crumb="白板 / 深度工作笔记" height={460}>
      <div
        onClick={() => {
          setSelected(null);
          setShowSlash(false);
        }}
        className="relative h-full overflow-hidden bg-[radial-gradient(var(--tau-line-1)_1px,transparent_1px)] bg-[length:20px_20px] select-none"
      >
        {/* 工具栏 */}
        <div
          onClick={event => event.stopPropagation()}
          className="bg-surface shadow-lift ring-line-2 absolute top-3 left-1/2 z-[6] flex -translate-x-1/2 items-center gap-0.5 rounded-[12px] p-1 ring-1"
        >
          {TOOLS.map((tool, index) => {
            const Icon = tool.icon;
            const active = tool.isContentBox ? showSlash : index === 0 && !showSlash;
            return (
              <span
                key={tool.label}
                className={cn(
                  "flex items-center",
                  (tool.group === 2 || tool.group === 3) && "max-sm:hidden"
                )}
              >
                {index > 0 && TOOLS[index - 1].group !== tool.group && (
                  <span className="size-2 flex-none" />
                )}
                <button
                  type="button"
                  title={tool.label}
                  aria-label={tool.label}
                  onClick={() => {
                    if (tool.isContentBox) {
                      setShowSlash(prev => !prev);
                      setSelected(null);
                    } else if (index === 0) {
                      setShowSlash(false);
                    }
                  }}
                  className={cn(
                    "grid size-[30px] place-items-center rounded-[8px] transition-colors",
                    active
                      ? "bg-accent-soft text-accent-text"
                      : "text-ink-2 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  <Icon className="size-4" strokeWidth={1.75} />
                </button>
              </span>
            );
          })}
        </div>

        {/* 选中卡片上方的样式条 */}
        {selected && !showSlash && (
          <div
            onClick={event => event.stopPropagation()}
            className="bg-surface shadow-lift ring-line-2 absolute top-[54px] left-1/2 z-[7] flex -translate-x-1/2 items-center gap-0.5 rounded-[10px] p-1 ring-1"
          >
            {STYLE_OPTIONS.map(option => {
              const active = styles[selected] === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setCardStyle(option.value)}
                  className={cn(
                    "flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-xs transition-colors",
                    active
                      ? "bg-accent-soft text-accent-text font-medium"
                      : "text-ink-2 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  <span
                    className="border-line-1 inline-block size-3.5 rounded-[4px] border"
                    style={{ background: option.swatch }}
                  />
                  {option.label}
                </button>
              );
            })}
          </div>
        )}

        {/* 连线层（桌面端双列布局下展示三张卡的关联） */}
        <svg
          className="pointer-events-none absolute inset-0 size-full max-md:hidden"
          viewBox="0 0 760 460"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <marker
              id="rich-canvas-arrow"
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path
                d="M1 1.5L8.5 5L1 8.5"
                fill="none"
                stroke="var(--tau-ink-2)"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </marker>
          </defs>
          <path
            d="M 358 188 C 392 188, 396 172, 424 172"
            fill="none"
            stroke="var(--tau-ink-2)"
            strokeWidth="1.5"
            markerEnd="url(#rich-canvas-arrow)"
          />
          <path
            d="M 358 292 C 392 292, 396 348, 424 348"
            fill="none"
            stroke="var(--tau-ink-2)"
            strokeWidth="1.5"
            strokeDasharray="4 4"
            markerEnd="url(#rich-canvas-arrow)"
          />
        </svg>

        {/* 三张富内容卡片 */}
        <div className="grid h-full grid-cols-1 gap-4 px-5 pt-[98px] pb-10 md:grid-cols-2 md:gap-12 md:px-7">
          {/* 左卡：文字 + 公式 + 对比表 */}
          <div className="flex flex-col justify-center">
            <div
              onClick={event => {
                event.stopPropagation();
                setSelected("formula");
                setShowSlash(false);
              }}
              className="relative cursor-pointer rounded-[6px] px-4 py-3 transition-shadow"
              style={{
                ...cardSurfaceStyle(
                  styles.formula,
                  "var(--tau-tag-2)",
                  "var(--tau-tag-2-soft)",
                  "var(--tau-tag-2)"
                ),
                outline: selected === "formula" ? "1.5px solid var(--tau-accent)" : undefined,
              }}
            >
              {renderPorts(selected === "formula")}
              <div className="text-ink-1 text-[13.5px] font-semibold">高质量产出公式</div>
              <p className="text-ink-2 mt-1 text-[12px] leading-relaxed">
                频繁切回消息会留下「注意力残留」，拉低后半段的专注强度。
              </p>
              <div className="bg-hover text-ink-1 my-2 rounded-[6px] px-2.5 py-1.5 text-center font-serif text-[12.5px]">
                高质量产出 = 投入时间 × 专注强度
              </div>
              <table className="border-line-1 w-full border-collapse text-[11.5px]">
                <thead>
                  <tr className="bg-hover text-ink-2">
                    <th className="border-line-1 border px-2 py-1 text-left font-medium">时段</th>
                    <th className="border-line-1 border px-2 py-1 text-left font-medium">做法</th>
                  </tr>
                </thead>
                <tbody className="text-ink-1">
                  <tr>
                    <td className="border-line-1 border px-2 py-1">深度时段</td>
                    <td className="border-line-1 border px-2 py-1">固定 90 分钟攻克单一难点</td>
                  </tr>
                  <tr>
                    <td className="border-line-1 border px-2 py-1">浮浅事务</td>
                    <td className="border-line-1 border px-2 py-1">打包到固定窗口统一回复</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* 右列：上卡（视频 + 笔记） + 下卡（任务清单 + 关联卡片） */}
          <div className="flex flex-col justify-center gap-3.5">
            <div
              onClick={event => {
                event.stopPropagation();
                setSelected("video");
                setShowSlash(false);
              }}
              className="relative cursor-pointer rounded-[6px] px-4 py-3 transition-shadow"
              style={{
                ...cardSurfaceStyle(
                  styles.video,
                  "var(--tau-tag-4)",
                  "var(--tau-tag-4-soft)",
                  "var(--tau-tag-4)"
                ),
                outline: selected === "video" ? "1.5px solid var(--tau-accent)" : undefined,
              }}
            >
              {renderPorts(selected === "video")}
              <div className="text-ink-1 text-[13px] font-semibold">作者访谈 · 注意力残留</div>
              <div className="border-line-1 mt-2 overflow-hidden rounded-[6px] border">
                <div className="relative flex h-[74px] items-center justify-center bg-gradient-to-br from-[#4b4135] to-[#2e271f]">
                  <button
                    type="button"
                    aria-label={playing ? "暂停视频" : "播放视频"}
                    onClick={event => {
                      event.stopPropagation();
                      setPlaying(prev => !prev);
                    }}
                    className="grid size-8 place-items-center rounded-full bg-[#fff8ef]/90 text-[#43392c] transition-transform hover:scale-105"
                  >
                    {playing ? (
                      <Pause className="size-3.5" strokeWidth={2} />
                    ) : (
                      <Play className="ml-0.5 size-3.5" strokeWidth={2} />
                    )}
                  </button>
                  <span className="absolute right-2 bottom-1.5 text-[10.5px] text-[#fff8ef]/80">
                    {playing ? "05:26 / 14:28" : "05:24 / 14:28"}
                  </span>
                </div>
                <div className="bg-surface border-line-1 text-ink-2 flex items-center gap-2 border-t px-2.5 py-1 text-[11px]">
                  <span className="bg-line-1 h-[3px] flex-1 overflow-hidden rounded-full">
                    <span
                      className="bg-accent block h-full transition-all"
                      style={{ width: playing ? "44%" : "38%" }}
                    />
                  </span>
                  <span>1.25x</span>
                </div>
              </div>
              <p className="text-ink-2 mt-1.5 text-[11.5px]">
                <span
                  className="text-ink-1 rounded px-1"
                  style={{ background: "var(--tau-tag-4-soft)" }}
                >
                  05:24
                </span>{" "}
                每切走看一眼消息，大脑需要二十分钟才能回到原来的深度。
              </p>
            </div>

            <div
              onClick={event => {
                event.stopPropagation();
                setSelected("tasks");
                setShowSlash(false);
              }}
              className="relative cursor-pointer rounded-[6px] px-4 py-3 transition-shadow"
              style={{
                ...cardSurfaceStyle(
                  styles.tasks,
                  "var(--tau-tag-1)",
                  "var(--tau-tag-1-soft)",
                  "var(--tau-tag-1)"
                ),
                outline: selected === "tasks" ? "1.5px solid var(--tau-accent)" : undefined,
              }}
            >
              {renderPorts(selected === "tasks")}
              <div className="text-ink-1 text-[13px] font-semibold">本周实践清单</div>
              <div className="mt-1.5 space-y-1">
                {tasks.map(task => (
                  <label
                    key={task.id}
                    onClick={event => event.stopPropagation()}
                    className="text-ink-1 flex cursor-pointer items-center gap-2 text-[12px]"
                  >
                    <input
                      type="checkbox"
                      checked={task.done}
                      onChange={() => toggleTask(task.id)}
                      className="accent-[var(--tau-accent)]"
                    />
                    <span className={cn(task.done && "text-ink-3 line-through")}>{task.text}</span>
                  </label>
                ))}
              </div>
              <div className="bg-surface border-line-1 text-ink-2 mt-2 inline-flex items-center gap-1 rounded-[5px] border px-2 py-0.5 text-[11px]">
                <FileText className="size-3" strokeWidth={1.75} />
                <span>读书卡片 · 注意力残留</span>
              </div>
            </div>
          </div>
        </div>

        {/* 点工具栏「内容框」时演示空框与 / 插入菜单 */}
        {showSlash && (
          <div
            onClick={event => event.stopPropagation()}
            className="bg-surface shadow-float ring-line-1 absolute top-[62px] left-1/2 z-[8] w-[290px] -translate-x-1/2 rounded-[8px] px-4 py-3 ring-1"
          >
            <div className="text-ink-3 text-[12.5px]">
              <span className="text-ink-1 font-medium">/</span> 输入关键词插入公式、表格、视频…
            </div>
            <div className="border-line-1 mt-2.5 space-y-0.5 border-t pt-2">
              {SLASH_ITEMS.map((item, idx) => (
                <div
                  key={item.label}
                  className={cn(
                    "flex h-7 items-center justify-between rounded-[6px] px-2 text-[12px]",
                    idx === 0 ? "bg-hover text-ink-1 font-medium" : "text-ink-2"
                  )}
                >
                  <span className="flex items-center gap-2">
                    <span className="bg-hover text-ink-2 grid size-4 place-items-center rounded text-[10px] font-semibold">
                      {item.badge}
                    </span>
                    {item.label}
                  </span>
                  <span className="text-ink-3 font-mono text-[10.5px]">{item.shortcut}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 底部操作提示 */}
        <div className="text-ink-3 text-tau-tiny absolute bottom-3 left-4 z-[3] flex flex-wrap items-center gap-3 max-sm:hidden">
          <span>点任意卡片在上方切换外观</span>
          <span>点工具栏「内容框」预览 / 插入菜单</span>
        </div>
      </div>
    </AppWindow>
  );
}
