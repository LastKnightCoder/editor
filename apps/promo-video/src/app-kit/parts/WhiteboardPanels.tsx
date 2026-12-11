/**
 * 白板上的面板与浮层重建：放入文档（shared/whiteboard/components/Document/QuickInsertPanel）、素材架（MaterialShelf）、
 * 展开阅读的 PDF 与划选工具条（DocumentReader、pdfs/reader/FloatToolbar）、浮动属性条与弹层（packages/whiteboard AttributeSetter）、
 * 导图「布局」、扩展工具菜单与火柴人面板（Toolbar/ExtensionTools、plugins/tau-plugin-stickman）、画风菜单、演示序列菜单与编辑面板（StatusBar、PresentationCreator）。
 * 都是静态画面：状态（打到的字、勾选、高亮、按下）由场景按回放时间轴传入；要给光标点的元素带 data-hit。
 */
import type { CSSProperties, ReactNode } from "react";
import clsx from "clsx";
import {
  AppWindow as AppWindowIcon,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  BoxSelect,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Clock3,
  Copy,
  CornerUpLeft,
  CreditCard,
  Download,
  Ellipsis,
  Eye,
  ExternalLink,
  Feather,
  File,
  FileText,
  Film,
  FlipHorizontal2,
  FoldHorizontal,
  FoldVertical,
  FolderOpen,
  GripVertical,
  Hand,
  Highlighter,
  Layers,
  LibraryBig,
  Link2,
  ListTree,
  Lock,
  Maximize2,
  MessageCircle,
  MessageSquarePlus,
  Minus,
  MoreHorizontal,
  Network,
  NotebookPen,
  Palette,
  PanelRight,
  PanelRightOpen,
  PenLine,
  PersonStanding,
  Play,
  Plus,
  Presentation,
  RotateCcw,
  ScanEye,
  Search,
  Sparkles,
  Spline,
  SquareArrowOutUpRight,
  Tag,
  Trash2,
  UserRound,
  Video,
  Waves,
  X,
  type LucideIcon,
} from "lucide-react";
import { InlineMath, InlineMathText } from "../doc/LiveDoc";
import { STICK_CATEGORIES, STICK_POSES } from "../whiteboard/stickman/poses";
import type { StickCategory } from "../whiteboard/stickman/types";
import { AttentionDiagramSvg, BookPage, StickGlyph } from "../whiteboard/PromoBoard";
import { CONTENT_BOX, PAPER_PDF, VIDEO_CARD, type ContentBoxVariant } from "../../mock/whiteboard";

const KIND_ICON: Record<string, LucideIcon> = { 卡片: Layers, 文章: FileText, 项目文档: File, PDF: BookOpen, 日记: Feather };
const KINDS = ["卡片", "文章", "项目文档", "PDF", "日记"];

/** 面板淡入：200ms，从上方 4px、0.97 倍放大到原位 */
export const popIn = (t: number, origin = "top left"): CSSProperties => ({
  opacity: Math.min(1, t * 1.4),
  transform: `translateY(${(1 - t) * -4}px) scale(${0.97 + 0.03 * t})`,
  transformOrigin: origin,
});

const Caret = () => <i className="bg-accent ml-px inline-block h-[1.1em] w-[1.5px] translate-y-[2px]" />;

// —— 放入文档

export type InsertRow = { id: string; title: string; kind: string; meta: string };

export function QuickInsertPanel({
  x,
  y,
  t,
  query,
  caret,
  rows,
  active,
  picked,
}: {
  x: number;
  y: number;
  t: number;
  query: string;
  caret: boolean;
  rows: readonly InsertRow[];
  active: number;
  picked: string[];
}) {
  if (t <= 0) return null;
  const any = picked.length > 0;
  return (
    <div className="bg-surface border-line-1 shadow-float rounded-tau-lg absolute z-[9] flex w-[380px] flex-col border" style={{ left: x, top: y, ...popIn(t) }}>
      <div className="border-line-1 flex h-[42px] items-center gap-2 border-b px-3">
        <Search className="text-ink-3 size-[15px] shrink-0" strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate text-[14px]">
          {query ? <span className="text-ink-1">{query}</span> : <span className="text-ink-3">放入卡片、文章、项目文档、PDF、日记</span>}
          {caret && <Caret />}
        </span>
        <span className="flex gap-0.5">
          {KINDS.map(kind => (
            <span key={kind} className="text-ink-3 h-[22px] rounded-[6px] px-1.5 text-[11.5px] leading-[22px]">
              {kind}
            </span>
          ))}
        </span>
      </div>
      <div className="flex-1 overflow-hidden p-1">
        <div className="text-ink-3 px-2.5 pt-2 pb-1 text-[11.5px]">{query ? "搜索结果" : "最近编辑"}</div>
        {rows.map((row, i) => {
          const Icon = KIND_ICON[row.kind] ?? Layers;
          const on = picked.includes(row.id);
          return (
            <div key={row.id} className={clsx("flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-[7px]", on ? "bg-selected" : i === active && "bg-hover")}>
              {any && (
                <span className={clsx("grid size-4 shrink-0 place-items-center rounded-[5px] border-[1.5px]", on ? "bg-accent border-accent text-ink-inverse" : "border-ink-3")}>
                  {on && <Check className="size-[11px]" strokeWidth={3} />}
                </span>
              )}
              <Icon className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.75} />
              <span className="text-ink-1 min-w-0 flex-1 truncate text-[13px]">
                <InlineMathText text={row.title} />
              </span>
              <span className="text-ink-3 shrink-0 text-[11.5px]">{row.meta}</span>
            </div>
          );
        })}
      </div>
      <div className="border-line-1 text-ink-3 flex gap-3 border-t px-3 py-[7px] text-[11.5px]">
        {any ? (
          <span className="text-ink-2">已选 {picked.length} 篇，↵ 一起放入</span>
        ) : (
          <>
            <span>↑↓ 选择</span>
            <span>↵ 放入</span>
            <span>⌘↵ 多选</span>
            <span>Tab 类型</span>
          </>
        )}
      </div>
    </div>
  );
}

// —— 素材架

export function MaterialShelf({ width, rows, placed, dragging }: { width: number; rows: readonly InsertRow[]; placed: string[]; dragging?: string }) {
  return (
    <aside className="bg-surface border-line-1 absolute top-0 bottom-0 left-0 z-[7] flex flex-col overflow-hidden border-r" style={{ width }}>
      <div className="flex w-[264px] flex-col gap-2 px-3 pt-3 pb-2">
        <div className="bg-surface border-line-1 flex h-8 items-center gap-2 rounded-[8px] border px-2.5">
          <Search className="text-ink-3 size-3.5" strokeWidth={1.75} />
          <span className="text-ink-3 truncate text-[13px] whitespace-nowrap">搜索卡片、文章、文档、PDF、日记</span>
        </div>
        <div className="flex gap-0.5">
          {["全部", ...KINDS].map((kind, i) => (
            <span key={kind} className={clsx("h-6 rounded-[6px] px-[5px] text-[12px] leading-6 whitespace-nowrap", i === 0 ? "bg-accent-soft text-accent-text" : "text-ink-3")}>
              {kind}
            </span>
          ))}
        </div>
      </div>
      <div className="w-[264px] flex-1 px-1.5 pb-2">
        <div className="text-ink-3 px-2 pt-2.5 pb-1 text-[11.5px]">最近编辑</div>
        {rows.map(row => {
          const Icon = KIND_ICON[row.kind] ?? Layers;
          return (
            <div
              key={row.id}
              data-hit={row.id === "flow" ? "select-from:shelf" : undefined}
              className={clsx("flex items-center gap-2 rounded-[8px] px-2 py-[7px]", dragging === row.id && "bg-selected")}
            >
              <Icon className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.75} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-ink-1 truncate text-[13px]">{row.title}</span>
                <span className="text-ink-3 text-[11.5px]">
                  {row.kind} · {row.meta}
                </span>
              </span>
              {placed.includes(row.id) ? <span className="bg-accent size-1.5 rounded-full" /> : dragging === row.id && <GripVertical className="text-ink-3 size-3.5" strokeWidth={1.75} />}
            </div>
          );
        })}
      </div>
      <div className="border-line-1 text-ink-3 w-[264px] border-t px-3 py-2 text-[11.5px]">拖到画布上放置 · ⌘ 点选多篇</div>
    </aside>
  );
}

/** 拖出素材架的那一行：跟着光标走的小卡 */
export function DragGhost({ x, y, title, kind }: { x: number; y: number; title: string; kind: string }) {
  const Icon = KIND_ICON[kind] ?? Layers;
  return (
    <div
      className="bg-surface border-line-1 shadow-float pointer-events-none absolute z-[20] flex h-9 items-center gap-2 rounded-[8px] border px-2.5 text-[13px]"
      style={{ left: x + 8, top: y + 6, transform: "rotate(-3deg)" }}
    >
      <Icon className="text-ink-3 size-3.5" strokeWidth={1.75} />
      {title}
    </div>
  );
}

/** 标题栏面包屑：元素树、素材架开关 + 「白板 / 标题」 */
export function BoardCrumb({ title, shelfOpen, pressed }: { title: string; shelfOpen: boolean; pressed?: boolean }) {
  return (
    <span className="text-tau-meta flex items-center gap-1.5">
      <span className="text-ink-2 grid size-[30px] place-items-center rounded-[8px]">
        <ListTree size={17} strokeWidth={1.75} />
      </span>
      <span data-hit="shelf-toggle" className={clsx("grid size-[30px] place-items-center rounded-[8px]", shelfOpen ? "bg-selected text-accent-text" : "text-ink-2", pressed && "bg-press")}>
        <LibraryBig size={17} strokeWidth={1.75} />
      </span>
      <span className="text-ink-3">白板</span>
      <span className="text-ink-3">/</span>
      <span className="text-ink-1 rounded-[6px] px-1.5 py-0.5 font-medium">{title}</span>
    </span>
  );
}
const HL = "bg-tag-4/45 rounded-[2px] pointer-events-auto";

// —— 展开阅读的 PDF（停靠在画布右侧）与划选工具条

/** quote 在 paragraphs[paragraph] 里：sel 0→1 是划选进度（从句首往句末刷高亮），toolbar 出现后显示工具条 */
export function PdfReader({
  width,
  t,
  title,
  chapter,
  page,
  heading,
  paragraphs,
  paragraph,
  quote,
  sel,
  toolbar,
  added = 0,
  pressed,
}: {
  width: number;
  t: number;
  title: string;
  chapter: string;
  page: number;
  heading: string;
  paragraphs: string[];
  paragraph: number;
  quote: string;
  sel: number;
  toolbar: number;
  /** 点「放到白板」后划线闪一下（0→1→0） */
  added?: number;
  pressed?: string;
}) {
  if (t <= 0) return null;
  const flash =
    added > 0
      ? { boxShadow: `0 0 0 ${3 * added}px color-mix(in srgb, var(--tau-accent) 45%, transparent)`, background: `color-mix(in srgb, var(--tau-tag-4) ${45 + 30 * added}%, transparent)` }
      : undefined;
  return (
    <div
      className="bg-surface shadow-float ring-line-2 absolute top-3 right-3 bottom-3 z-[8] flex flex-col overflow-hidden rounded-[16px] ring-1"
      style={{ width, opacity: Math.min(1, t * 1.5), transform: `translateX(${(1 - t) * 40}px)` }}
    >
      <div className="flex h-[46px] flex-none items-center gap-2 px-3.5">
        <BookOpen className="text-ink-3 size-3.5" strokeWidth={1.75} />
        <span className="text-ink-3 text-[12.5px]">
          PDF / <span className="text-ink-2 font-medium">{title}</span>
        </span>
        <span className="flex-1" />
        {[PanelRight, AppWindowIcon, ExternalLink].map((Icon, i) => (
          <span key={i} className="text-ink-2 grid size-7 place-items-center rounded-[8px]">
            <Icon size={15} strokeWidth={1.75} />
          </span>
        ))}
        <span data-hit="reader-close" className={clsx("text-ink-2 grid size-7 place-items-center rounded-[8px]", pressed === "reader-close" && "bg-press")}>
          <X size={15} strokeWidth={1.75} />
        </span>
      </div>
      <div className="bg-page relative min-h-0 flex-1 overflow-hidden pt-6">
        {/* 连续滚动的 PDF：当前页之下露出下一页的页头 */}
        <div className="relative mx-auto" style={{ width: 560, height: 792 }}>
          <div className="shadow-paper absolute inset-0" />
          <BookPage
            page={{ book: title, chapter, heading, paragraphs, number: page }}
            body={paragraphs.map((p, i) => {
              if (i !== paragraph) {
                return (
                  <p key={i} className="mb-[10px] text-justify indent-[2em] text-[13.5px] leading-[1.95]">
                    {p}
                  </p>
                );
              }
              const at = p.indexOf(quote);
              const shown = Math.round(quote.length * sel);
              const last = quote.length - 1;
              const mid = Math.max(1, Math.min(shown, last));
              return (
                <p key={i} className="relative mb-[10px] text-justify indent-[2em] text-[13.5px] leading-[1.95]">
                  {p.slice(0, at)}
                  <span className="relative">
                    <span data-hit="select-from:quote" className={clsx(shown > 0 && HL)} style={shown > 0 ? flash : undefined}>
                      {quote[0]}
                    </span>
                    <span className={HL} style={flash}>
                      {quote.slice(1, mid)}
                    </span>
                    {quote.slice(mid, last)}
                    <span data-hit="select-to:quote" className={clsx(shown >= quote.length && HL)} style={shown >= quote.length ? flash : undefined}>
                      {quote.slice(last)}
                    </span>
                    {toolbar > 0 && <FloatToolbar t={toolbar} pressed={pressed === "to-board"} />}
                  </span>
                  {p.slice(at + quote.length)}
                </p>
              );
            })}
          />
        </div>
        <div className="shadow-paper mx-auto mt-4 h-[120px] bg-white" style={{ width: 560 }}>
          <div className="font-display flex justify-between border-b border-[#d8d4cc] px-[56px] pt-[34px] pb-2 text-[11px] tracking-[0.12em] text-[#8a857c]">
            <span>{title}</span>
            <span>{chapter}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function FloatToolbar({ t, pressed }: { t: number; pressed: boolean }) {
  const button = "rounded-tau-sm text-tau-sm text-ink-2 flex h-7 items-center gap-1.5 px-2 whitespace-nowrap [&_svg]:size-[15px]";
  return (
    <span
      className="bg-surface shadow-float rounded-tau-md font-tau absolute bottom-full left-0 z-[2] mb-2 flex h-9 items-center gap-0.5 px-1.5 text-left indent-0 leading-none whitespace-nowrap"
      style={popIn(t, "bottom left")}
    >
      {["bg-tag-4", "bg-tag-5", "bg-tag-1", "bg-tag-2", "bg-tag-3"].map(color => (
        <span key={color} className="grid size-7 place-items-center">
          <span className={clsx("size-[18px] rounded-full", color)} />
        </span>
      ))}
      <span className="bg-line-1 mx-1 h-4 w-px" />
      <span className={button}>
        <MessageSquarePlus strokeWidth={1.75} />
        写笔记
      </span>
      <span data-hit="to-board" className={clsx(button, pressed && "bg-press text-ink-1")}>
        <SquareArrowOutUpRight strokeWidth={1.75} />
        放到白板
      </span>
      <span className={button}>
        <Copy strokeWidth={1.75} />
        复制原文
      </span>
    </span>
  );
}

// —— 浮动属性条（选中元素上方 12px，居中）与弹层

export type AttrButton = { key: string; icon: LucideIcon; label?: string; hit?: string; active?: boolean; pressed?: boolean };

/** 弹层画在属性条上方：属性条在元素上方，弹层往上开才不挡住要看的元素（导图换布局的预览、人物换姿势） */
export function FloatingAttrBar({ x, y, t, buttons, children }: { x: number; y: number; t: number; buttons: AttrButton[]; children?: ReactNode }) {
  if (t <= 0) return null;
  // 不用 translate 居中、贴底：外壳量 data-hit 位置时不计 transform，所以用一块以 (x, y) 为底边中点的定位区，让内容在里面靠下居中
  const box = 720;
  return (
    <div className="pointer-events-none absolute z-[8] flex flex-col items-center justify-end" style={{ left: x - box / 2, top: y - box, width: box, height: box }}>
      {children && <div className="mb-2">{children}</div>}
      <div className="bg-surface shadow-lift ring-line-2 flex items-center gap-0.5 rounded-[12px] p-1 ring-1" style={popIn(t, "bottom center")}>
        {buttons.map(b => (
          <span
            key={b.key}
            data-hit={b.hit}
            className={clsx(
              "relative inline-flex h-[30px] flex-none items-center gap-1.5 rounded-[8px] [&_svg]:size-4",
              b.label ? "px-2 text-[12.5px]" : "w-[30px] justify-center",
              b.active ? "bg-accent-soft text-accent-text" : "text-ink-2",
              b.pressed && "bg-press"
            )}
          >
            <b.icon strokeWidth={1.75} />
            {b.label}
          </span>
        ))}
      </div>
    </div>
  );
}

function Popover({ width, title, t, children, origin = "top center" }: { width: number; title?: string; t: number; children: ReactNode; origin?: string }) {
  return (
    <div className="bg-surface shadow-float ring-line-2 rounded-[12px] px-3.5 pt-3 pb-3.5 ring-1" style={{ width, ...popIn(t, origin) }}>
      {title && <div className="text-ink-1 mb-2.5 h-5 text-[12.5px] font-semibold">{title}</div>}
      {children}
    </div>
  );
}

/** 「布局」：四张缩略图卡，悬停时画布先预览 */
export function LayoutPopover({ t, current, hover }: { t: number; current: string; hover?: string }) {
  const options = [
    { id: "mindmap", label: "思维导图" },
    { id: "logic", label: "逻辑图" },
    { id: "org", label: "组织结构图" },
    { id: "tree", label: "树状图" },
  ];
  return (
    <Popover width={300} title="布局" t={t}>
      <div className="grid grid-cols-2 gap-1.5">
        {options.map(o => (
          <span
            key={o.id}
            data-hit={`layout:${o.id}`}
            className={clsx(
              "flex flex-col gap-1 rounded-[9px] p-1.5 text-left text-[11.5px] ring-1 ring-inset",
              o.id === current ? "bg-accent-soft text-accent-text ring-accent/45 font-medium" : "ring-line-1 text-ink-2",
              o.id === hover && o.id !== current && "bg-hover"
            )}
          >
            <LayoutThumb id={o.id} />
            {o.label}
          </span>
        ))}
      </div>
    </Popover>
  );
}

function LayoutThumb({ id }: { id: string }) {
  const node = (x: number, y: number, w = 18) => <rect x={x} y={y} width={w} height={8} rx={4} fill="currentColor" opacity={0.35} />;
  const root = (x: number, y: number) => <rect x={x} y={y} width={22} height={10} rx={5} fill="currentColor" opacity={0.7} />;
  const line = (d: string) => <path d={d} fill="none" stroke="currentColor" strokeOpacity={0.45} strokeWidth={1.2} />;
  return (
    <svg viewBox="0 0 96 46" className="h-[46px] w-full">
      {id === "mindmap" && (
        <>
          {line("M37 23 C30 23 30 10 22 10 M37 23 C30 23 30 36 22 36 M59 23 C66 23 66 10 74 10 M59 23 C66 23 66 36 74 36")}
          {root(37, 18)}
          {node(4, 6)}
          {node(4, 32)}
          {node(74, 6)}
          {node(74, 32)}
        </>
      )}
      {id === "logic" && (
        <>
          {line("M28 23 C38 23 38 6 48 6 M28 23 C38 23 38 18 48 18 M28 23 C38 23 38 30 48 30 M28 23 C38 23 38 42 48 42")}
          {root(6, 18)}
          {node(48, 2)}
          {node(48, 14)}
          {node(48, 26)}
          {node(48, 38)}
        </>
      )}
      {id === "org" && (
        <>
          {line("M48 13 L48 19 M14 19 L82 19 M14 19 L14 26 M37 19 L37 26 M59 19 L59 26 M82 19 L82 26")}
          {root(37, 3)}
          {node(5, 26)}
          {node(28, 26)}
          {node(50, 26)}
          {node(73, 26)}
        </>
      )}
      {id === "tree" && (
        <>
          {line("M14 13 L14 39 M14 17 L22 17 M14 27 L22 27 M14 37 L22 37")}
          {root(6, 3)}
          {node(22, 13, 30)}
          {node(22, 23, 26)}
          {node(22, 33, 34)}
        </>
      )}
    </svg>
  );
}
// —— 扩展工具与火柴人

/** 工具栏「扩展工具」弹层：列出插件提供的工具（标签 + 火柴人）；选了「人物」后换成火柴人的姿势面板 */
export function ExtensionMenu({ t, panel, category, pressed, showTag = false, hover }: { t: number; panel: boolean; category: StickCategory; pressed?: string; showTag?: boolean; hover?: string }) {
  if (t <= 0) return null;
  return (
    <div className="bg-surface shadow-float ring-line-2 rounded-[12px] ring-1" style={popIn(t, "top center")}>
      {panel ? (
        <div className="w-[340px] p-2">
          <div className="text-tau-meta text-ink-2 mb-1 flex items-center gap-1.5 px-1 py-1">
            <ArrowLeft className="size-3.5" strokeWidth={1.75} />
            人物
          </div>
          <PosePicker category={category} pressed={pressed} />
        </div>
      ) : (
        <div className="w-[236px] space-y-0.5 p-1.5">
          <div className="text-tau-micro text-ink-3 px-2 pt-[3px] pb-[5px]">扩展工具</div>
          {showTag && (
            <div data-hit="ext:tag" className={clsx("flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5", pressed === "ext:tag" ? "bg-press" : hover === "ext:tag" && "bg-hover")}>
              <span className="bg-hover text-ink-2 grid size-7 place-items-center rounded-[7px] [&_svg]:size-[15px]">
                <Tag strokeWidth={1.75} />
              </span>
              <span className="flex flex-col">
                <span className="text-tau-meta text-ink-1">标签</span>
                <span className="text-tau-micro text-ink-3">来自 标签</span>
              </span>
            </div>
          )}
          <div
            data-hit="ext:person"
            className={clsx("flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5", pressed === "ext:person" ? "bg-press" : (!showTag || hover === "ext:person") && "bg-hover")}
          >
            <span className="bg-hover text-ink-2 grid size-7 place-items-center rounded-[7px] [&_svg]:size-[15px]">
              <PersonStanding strokeWidth={1.75} />
            </span>
            <span className="flex flex-col">
              <span className="text-tau-meta text-ink-1">人物</span>
              <span className="text-tau-micro text-ink-3">来自 火柴人</span>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/** 姿势面板：分类分段 + 4 列图块（84 高，图 52）；value 是当前姿势（属性条里换姿势时高亮） */
export function PosePicker({ category, value, pressed }: { category: StickCategory; value?: string; pressed?: string }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="bg-hover flex rounded-[9px] p-0.5">
        {STICK_CATEGORIES.map(c => (
          <span
            key={c.key}
            data-hit={`pose-tab:${c.key}`}
            className={clsx(
              "h-[26px] flex-1 rounded-[7px] text-center text-[12px] leading-[26px]",
              c.key === category ? "bg-surface text-ink-1 shadow-card font-medium" : "text-ink-2",
              pressed === `pose-tab:${c.key}` && "bg-press"
            )}
          >
            {c.label}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-4 gap-1">
        {STICK_POSES.filter(p => p.cat === category)
          .slice(0, 12)
          .map(pose => (
            <span
              key={pose.key}
              data-hit={`pose:${pose.key}`}
              className={clsx(
                "flex h-[84px] flex-col items-center justify-center gap-1 rounded-[10px] text-[11.5px]",
                pose.key === value ? "bg-accent-soft text-accent-text" : "text-ink-2",
                pressed === `pose:${pose.key}` && "bg-hover text-ink-1"
              )}
            >
              <StickGlyph pose={pose.key} sketch={false} size={52} />
              {pose.name}
            </span>
          ))}
      </div>
    </div>
  );
}

/** 选中人物的属性条按钮：姿态、形体、着色、水平翻转、画风 */
export const stickAttrButtons = (pressed?: string): AttrButton[] => [
  { key: "pose", icon: PersonStanding, label: "姿态", hit: "attr:pose", pressed: pressed === "attr:pose" },
  { key: "body", icon: UserRound },
  { key: "tint", icon: Palette, active: true },
  { key: "flip", icon: FlipHorizontal2 },
  { key: "sketch", icon: PenLine },
];

export function PosePopover({ t, category, value, pressed }: { t: number; category: StickCategory; value: string; pressed?: string }) {
  if (t <= 0) return null;
  return (
    <div className="bg-surface shadow-float ring-line-2 w-[348px] rounded-[12px] p-2 ring-1" style={popIn(t, "top center")}>
      <PosePicker category={category} value={value} pressed={pressed} />
    </div>
  );
}

/** 选好工具后画布顶部的放置提示 */
export function PlaceHint({ t, text }: { t: number; text: string }) {
  if (t <= 0) return null;
  return (
    <div className="bg-ink-1 text-ink-inverse shadow-float absolute top-[58px] left-1/2 z-[8] -translate-x-1/2 rounded-[10px] px-3.5 py-[7px] text-[12.5px] whitespace-nowrap" style={{ opacity: t }}>
      {text}
    </div>
  );
}

/** 导图中心主题的属性条按钮：布局、配色 */
export const mindRootButtons = (pressed?: string, open?: boolean): AttrButton[] => [
  { key: "layout", icon: Network, label: "布局", hit: "attr:layout", active: open, pressed: pressed === "attr:layout" },
  { key: "palette", icon: Palette, label: "配色" },
];

// —— 状态栏的画风菜单与演示序列

export function SketchMenu({ t, hand, pressed }: { t: number; hand: boolean; pressed?: boolean }) {
  if (t <= 0) return null;
  const row = "flex h-8 items-center gap-2 rounded-[8px] px-2 text-[12.5px]";
  return (
    <div className="bg-surface shadow-float ring-line-2 absolute right-[150px] bottom-[58px] z-[8] w-[220px] rounded-[12px] p-1.5 ring-1" style={popIn(t, "bottom right")}>
      <div className="text-tau-micro text-ink-3 px-2 pt-[3px] pb-[5px]">画风</div>
      <div className={clsx(row, !hand ? "text-accent-text" : "text-ink-1")}>
        <span className="flex-1">普通</span>
        {!hand && <Check className="size-3.5" strokeWidth={2} />}
      </div>
      <div data-hit="sketch:hand" className={clsx(row, hand ? "text-accent-text" : "text-ink-1", pressed && "bg-press")}>
        <span className="flex-1">手绘</span>
        {hand && <Check className="size-3.5" strokeWidth={2} />}
      </div>
      <div className="bg-line-1 mx-2 my-1.5 h-px" />
      <div className="text-tau-micro text-ink-3 px-2 pt-[3px] pb-[5px]">默认笔触</div>
      <div className="bg-hover mx-1 mb-1 flex rounded-[9px] p-0.5 text-[12px]">
        {["工整", "自然", "潦草"].map(level => (
          <span key={level} className={clsx("h-[26px] flex-1 rounded-[7px] text-center leading-[26px]", level === "自然" ? "bg-surface text-ink-1 shadow-card font-medium" : "text-ink-2")}>
            {level}
          </span>
        ))}
      </div>
    </div>
  );
}

/** 状态栏「演示」弹出的「演示序列」：已保存的序列 + 新建 */
export function PresentMenu({ t, sequences, pressed }: { t: number; sequences: { name: string; frames: number }[]; pressed?: string }) {
  if (t <= 0) return null;
  return (
    <div className="bg-surface shadow-float ring-line-2 absolute right-3 bottom-[58px] z-[8] w-[268px] rounded-[12px] p-1.5 ring-1" style={popIn(t, "bottom right")}>
      <div className="text-tau-micro text-ink-3 px-2 pt-[3px] pb-[5px]">演示序列</div>
      {sequences.map((seq, i) => (
        <div key={seq.name} data-hit={`seq:${i}`} className={clsx("flex h-10 items-center gap-2.5 rounded-[9px] px-1.5", pressed === `seq:${i}` ? "bg-press" : "bg-hover")}>
          <span className="bg-accent-soft text-accent-text grid size-[26px] place-items-center rounded-[7px]">
            <Play className="size-3.5" strokeWidth={2} />
          </span>
          <span className="flex flex-col leading-tight">
            <span className="text-ink-1 text-[13px]">{seq.name}</span>
            <span className="text-ink-3 text-[11.5px]">{seq.frames} 帧</span>
          </span>
        </div>
      ))}
      <div
        data-hit="present:new"
        className={clsx("bg-hover text-ink-1 mt-1 flex h-8 items-center justify-center gap-1.5 rounded-[9px] text-[12.5px] font-medium", pressed === "present:new" && "bg-press")}
      >
        <Clapperboard className="size-3.5" strokeWidth={1.75} />
        新建演示序列
      </div>
    </div>
  );
}

/** 演示序列编辑面板：右上角浮层，名称、添加帧 / 调整视口 / 预览、帧列表、取消 / 保存 */
export function PresentCreator({
  t,
  name,
  caret,
  frames,
  active,
  pressed,
}: {
  t: number;
  name: string;
  caret: boolean;
  frames: { count: number; appear: number }[];
  active: number;
  pressed?: string;
}) {
  if (t <= 0) return null;
  const ghost = "text-ink-2 inline-flex h-7 items-center gap-1.5 rounded-[8px] px-2 text-[12.5px] [&_svg]:size-3.5";
  return (
    <div className="bg-surface shadow-float ring-line-1 absolute top-3 right-3 z-[1000] flex w-[300px] flex-col rounded-[14px] ring-1" style={popIn(t, "top right")}>
      <div className="flex items-center gap-1 px-3.5 pt-3 pb-2">
        <span data-hit="seq-name" className="text-ink-1 flex h-8 flex-1 items-center rounded-[8px] px-1.5 text-[14px] font-semibold">
          {name ? name : <span className="text-ink-3 font-normal">演示序列名称</span>}
          {caret && <Caret />}
        </span>
        <span className="text-ink-3 grid size-7 place-items-center">
          <X className="size-4" strokeWidth={1.75} />
        </span>
      </div>
      <div className="flex gap-1.5 px-3.5 pt-1 pb-2.5">
        <span
          data-hit="add-frame"
          className={clsx("bg-accent-soft text-accent-text inline-flex h-7 items-center gap-1.5 rounded-[8px] px-2.5 text-[12.5px] font-medium", pressed === "add-frame" && "brightness-95")}
        >
          <Plus className="size-3.5" strokeWidth={2} />
          添加帧
        </span>
        <span className={ghost}>
          <ScanEye strokeWidth={1.75} />
          调整视口
        </span>
        <span className={ghost}>
          <Eye strokeWidth={1.75} />
          预览
        </span>
      </div>
      <div className="border-line-1 min-h-[120px] border-t px-2 py-2">
        {frames.length === 0 ? (
          <div className="text-ink-3 flex flex-col items-center gap-2 py-6 text-[12px]">
            <Film className="size-[22px]" strokeWidth={1.5} />
            选中画布上的元素，点「添加帧」
          </div>
        ) : (
          frames.map((f, i) => (
            <div
              key={i}
              className={clsx("flex h-[46px] items-center gap-2.5 rounded-[10px] pr-1 pl-1.5", i === active && "bg-selected")}
              style={{ opacity: Math.min(1, f.appear * 1.5), transform: `translateY(${(1 - f.appear) * 6}px)` }}
            >
              <span className={clsx("w-[18px] text-center text-[12px] tabular-nums", i === active ? "text-accent-text font-semibold" : "text-ink-3")}>{i + 1}</span>
              <span className="flex flex-1 flex-col leading-tight">
                <span className="text-ink-1 text-[13px]">第 {i + 1} 帧</span>
                <span className="text-ink-3 text-[11.5px]">{f.count} 个元素</span>
              </span>
              {i === active && (
                <span className="text-ink-3 flex">
                  <span className="grid size-[26px] place-items-center">
                    <Eye className="size-3.5" strokeWidth={1.75} />
                  </span>
                  <span className="grid size-[26px] place-items-center">
                    <Trash2 className="size-3.5" strokeWidth={1.75} />
                  </span>
                </span>
              )}
            </div>
          ))
        )}
      </div>
      <div className="flex justify-end gap-2 px-3.5 pt-2.5 pb-3.5">
        <span className="border-line-1 text-ink-1 inline-flex h-8 items-center rounded-[9px] border px-3 text-[12.5px]">取消</span>
        <span data-hit="seq-save" className={clsx("bg-accent text-ink-inverse inline-flex h-8 items-center rounded-[9px] px-3 text-[12.5px] font-medium", pressed === "seq-save" && "brightness-90")}>
          保存
        </span>
      </div>
    </div>
  );
}

// —— v2 新增面板：PDF 宽分屏伴写、WhiteboardDock 顶栏、白板视频笔记抽屉、内容框属性与斜杠菜单、箭头属性条、⌘F 查找栏

/** PDF 阅读左栏（Attention Is All You Need 第 3 页 + 第 8 页可滚动双页：高亮/区域框直接拖进右侧白板 + 滚到别页后点页码平滑跳回闪烁） */
export function PdfSplitLeftPane({
  grabTarget,
  draggingTarget,
  scrollAway = 0,
  jumpFlash,
}: {
  /** 光标悬停或按住准备拖出的标注（hl = 黄色文本高亮，area = Figure 2 区域框） */
  grabTarget?: "hl" | "area";
  /** 正在拖出中的标注（原位轻淡，表现被拖走的手感） */
  draggingTarget?: "hl" | "area";
  /** 滚动离开第 3 页的进度 0（第 3 页）→ 1（第 8 页） */
  scrollAway?: number;
  /** 从白板页码来源跳回左页时的脉冲 0→1→0 */
  jumpFlash: number;
}) {
  // Figure 2 区域框坐标（紧贴第 3 页 Figure 2 图框，不压下方 3.2.1 小标题）
  const boxX = 50;
  const boxY = 158;
  const boxW = 460;
  const boxH = 254;
  const clampedScroll = Math.max(0, Math.min(1, scrollAway));
  const scrollOffsetY = clampedScroll * 748;
  const currentPage = Math.round(PAPER_PDF.page + clampedScroll * 5);
  const resultsRows = [
    ["ByteNet", "23.75", "—", "—"],
    ["ConvS2S", "25.16", "40.46", "9.6 × 10¹⁸"],
    ["MoE", "26.03", "40.56", "2.0 × 10¹⁹"],
    ["Transformer (base)", "27.3", "38.1", "3.3 × 10¹⁸"],
    ["Transformer (big)", "28.4", "41.8", "2.3 × 10¹⁹"],
  ] as const;

  return (
    <div className="flex h-full min-h-0 flex-col px-3.5 pt-1 pb-4">
      <div className="bg-surface shadow-card rounded-tau-lg relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="rounded-tau-lg inset-ring-line-2 bg-page/75 relative m-2 flex min-h-0 flex-1 items-start justify-center overflow-hidden pt-5 inset-ring">
          {/* 模拟连续滚动的论文双页（第 3 页 ↔ 第 8 页） */}
          <div className="flex flex-col items-center gap-5" style={{ transform: `translateY(${-scrollOffsetY}px)` }}>
            {/* 第 3 页：3.2 Attention + Figure 2 */}
            <div className="shadow-paper relative h-[728px] w-[560px] bg-white px-[46px] pt-[30px] pb-[32px] text-[#22262c]">
              <div className="mb-4 flex items-center justify-between border-b border-[#e5e7eb] pb-1.5 text-[10.5px] tracking-[0.04em] text-[#78828e]">
                <span>Attention Is All You Need</span>
                <span>Vaswani et al. · NeurIPS</span>
              </div>

              <div className="text-[14px] font-bold tracking-[-0.01em] text-[#171c22]">{PAPER_PDF.section}</div>
              <p className="mt-1.5 text-justify text-[11.5px] leading-[1.62] text-[#353d47]">{PAPER_PDF.leadText}</p>

              {/* Figure 2 示意图区域 */}
              <div className="relative mt-4 rounded-[8px] border border-[#e6ebf2] bg-[#fafcff] px-6 pt-3 pb-2.5">
                <div className="h-[208px] w-full">
                  <AttentionDiagramSvg />
                </div>
                <div className="mt-1 text-center text-[11px] font-medium text-[#4a5768]">{PAPER_PDF.caption}</div>
              </div>

              <div className="mt-4 text-[12.5px] font-semibold text-[#171c22]">3.2.1 Scaled Dot-Product Attention</div>
              <p className="mt-1.5 text-justify text-[11.5px] leading-[1.66] text-[#353d47]">
                <span
                  className={clsx(
                    "relative inline rounded-[3px] px-[2px] py-[1px] transition-all duration-100",
                    grabTarget === "hl" && "ring-accent/65 ring-1",
                    draggingTarget === "hl" && "opacity-65"
                  )}
                  style={{
                    background: grabTarget === "hl" ? "color-mix(in srgb, #fde58b 82%, var(--tau-accent) 18%)" : "rgba(253, 229, 139, 0.78)",
                  }}
                >
                  {/* 黄色文本高亮拖出起锚点 */}
                  <span data-hit="select-from:pdf-hl" className="pointer-events-none absolute top-[6px] left-[42%] size-3" />
                  {PAPER_PDF.highlightSentence}
                </span>
                {PAPER_PDF.bodyTail}
              </p>
              <div className="mt-2.5 flex items-center justify-between rounded-[6px] bg-[#f7f9fc] px-3 py-2 text-[12px] text-[#1f2937]">
                <span className="w-6" />
                <InlineMath tex="\mathrm{Attention}(Q, K, V) = \mathrm{softmax}\!\left(\frac{QK^\top}{\sqrt{d_k}}\right)V" />
                <span className="w-6 text-right font-serif text-[11px] text-[#4a5768]">(1)</span>
              </div>

              <div className="absolute right-0 bottom-5 left-0 text-center text-[11px] text-[#8a94a2] tabular-nums">{PAPER_PDF.page}</div>

              {/* 已有区域标注框（直接按住即可拖入右侧白板；点击白板页码来源跳回时原地脉冲闪烁） */}
              <div
                className={clsx(
                  "border-tag-2 bg-tag-2/12 pointer-events-none absolute rounded-[8px] border-2 transition-all duration-100",
                  grabTarget === "area" && "ring-accent/65 ring-2",
                  draggingTarget === "area" && "opacity-65"
                )}
                style={{
                  left: boxX,
                  top: boxY,
                  width: boxW,
                  height: boxH,
                  boxShadow:
                    jumpFlash > 0
                      ? `0 0 0 ${2 + 5 * jumpFlash}px color-mix(in srgb, var(--tau-accent) ${82 * jumpFlash}%, transparent), 0 0 ${28 * jumpFlash}px color-mix(in srgb, var(--tau-accent) ${42 * jumpFlash}%, transparent)`
                      : undefined,
                }}
              >
                {/* 区域标注框拖出起锚点 */}
                <span data-hit="select-from:pdf-area" className="pointer-events-none absolute top-[48%] left-[52%] size-3" />
              </div>
            </div>

            {/* 第 8 页：6 Results · Table 2（滚动离开后点击白板页码平滑跳回第 3 页） */}
            <div className="shadow-paper relative h-[728px] w-[560px] bg-white px-[46px] pt-[30px] pb-[32px] text-[#22262c]">
              <div className="mb-4 flex items-center justify-between border-b border-[#e5e7eb] pb-1.5 text-[10.5px] tracking-[0.04em] text-[#78828e]">
                <span>Attention Is All You Need</span>
                <span>6 Results</span>
              </div>

              <div className="text-[14px] font-bold tracking-[-0.01em] text-[#171c22]">6 Results</div>
              <div className="mt-2.5 text-[12.5px] font-semibold text-[#171c22]">6.1 Machine Translation</div>
              <p className="mt-1.5 text-justify text-[11.5px] leading-[1.64] text-[#353d47]">
                On the WMT 2014 English-to-German translation task, the big transformer model outperforms the best previously reported models including ensembles by more than 2.0 BLEU, establishing a
                new state-of-the-art BLEU score of 28.4.
              </p>

              <div className="mt-4 rounded-[8px] border border-[#e6ebf2] bg-[#fafcff] p-3">
                <div className="mb-2 text-[10.5px] font-semibold text-[#334155]">Table 2: The Transformer achieves better BLEU scores than previous state-of-the-art models on WMT 2014.</div>
                <table className="w-full border-collapse text-left text-[10.5px]">
                  <thead>
                    <tr className="border-b border-[#cbd5e1] text-[#475569]">
                      <th className="py-1.5 font-semibold">Model</th>
                      <th className="py-1.5 text-right font-semibold">EN-DE</th>
                      <th className="py-1.5 text-right font-semibold">EN-FR</th>
                      <th className="py-1.5 text-right font-semibold">Training FLOPs</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resultsRows.map((row, idx) => (
                      <tr key={row[0]} className={clsx("border-b border-[#e2e8f0]", idx === 4 && "bg-[#eff6ff] font-semibold text-[#1e3a8a]")}>
                        <td className="py-1.5">{row[0]}</td>
                        <td className="py-1.5 text-right tabular-nums">{row[1]}</td>
                        <td className="py-1.5 text-right tabular-nums">{row[2]}</td>
                        <td className="py-1.5 text-right tabular-nums">{row[3]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mt-4 text-[12.5px] font-semibold text-[#171c22]">6.2 Model Variations</div>
              <p className="mt-1.5 text-justify text-[11.5px] leading-[1.64] text-[#353d47]">
                To evaluate the importance of different components of the Transformer, we varied our base model in different ways, measuring the change in performance on English-to-German translation
                on the development set, newstest2013.
              </p>
              <p className="mt-2 text-justify text-[11.5px] leading-[1.64] text-[#353d47]">
                Single-head attention is 0.9 BLEU worse than the best setting, while quality also drops off with too many heads. We also observed that bigger models are better, and dropout is very
                helpful in avoiding over-fitting.
              </p>

              <div className="absolute right-0 bottom-5 left-0 text-center text-[11px] text-[#8a94a2] tabular-nums">8</div>
            </div>
          </div>

          {/* 右侧滚动条指示滑块（随翻页上下滑动） */}
          <div className="pointer-events-none absolute top-3 right-1.5 bottom-3 w-1.5 rounded-full bg-black/[0.04]">
            <div className="bg-ink-3/40 absolute right-0 left-0 h-[18%] rounded-full" style={{ top: `${14 + clampedScroll * 38}%` }} />
          </div>

          {/* 底部居中悬浮 HUD 胶囊 + 原地回跳历史胶囊 */}
          <div className="absolute bottom-4 left-1/2 z-[15] flex -translate-x-1/2 flex-col items-center gap-2">
            <div className="relative flex items-center">
              {jumpFlash > 0 && (
                <div
                  className="bg-surface border-line-2 shadow-float absolute top-0 right-[calc(100%+8px)] flex h-10 items-center gap-1 rounded-full border px-2.5 text-[12px] whitespace-nowrap"
                  style={{ opacity: Math.min(1, jumpFlash * 1.4) }}
                >
                  <CornerUpLeft size={14} className="text-accent-text" strokeWidth={1.8} />
                  <span className="text-ink-1 font-medium">已定位第 {PAPER_PDF.page} 页</span>
                </div>
              )}
              <div className="bg-surface shadow-float text-ink-2 flex h-10 items-center gap-0.5 rounded-full px-1.5">
                <span className="grid size-8 place-items-center rounded-full">
                  <ChevronUp size={15} strokeWidth={1.75} />
                </span>
                <span className="min-w-[54px] text-center text-[12.5px] tabular-nums">
                  <b className="text-ink-1 font-semibold">{currentPage}</b> / {PAPER_PDF.pages}
                </span>
                <span className="grid size-8 place-items-center rounded-full">
                  <ChevronDown size={15} strokeWidth={1.75} />
                </span>
                <span className="bg-line-1 mx-1 h-4 w-px" />
                <span className="grid size-8 place-items-center rounded-full">
                  <Minus size={15} strokeWidth={1.75} />
                </span>
                <span className="min-w-[42px] text-center text-[12px]">适宽</span>
                <span className="grid size-8 place-items-center rounded-full">
                  <Plus size={15} strokeWidth={1.75} />
                </span>
                <span className="bg-line-1 mx-1 h-4 w-px" />
                <span className="grid size-8 place-items-center rounded-full">
                  <Highlighter size={15} strokeWidth={1.75} />
                </span>
                <span className="text-ink-2 grid size-8 place-items-center rounded-full">
                  <BoxSelect size={15} strokeWidth={1.8} />
                </span>
                <span className="grid size-8 place-items-center rounded-full">
                  <Hand size={15} strokeWidth={1.75} />
                </span>
                <span className="grid size-8 place-items-center rounded-full">
                  <Search size={15} strokeWidth={1.75} />
                </span>
                <span className="bg-line-1 mx-1 h-4 w-px" />
                <span className="bg-selected text-accent-text relative grid size-8 place-items-center rounded-full">
                  <Presentation size={15} strokeWidth={1.8} />
                  <span className="bg-accent text-ink-inverse absolute top-0.5 right-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full px-0.5 text-[9px] font-semibold">1</span>
                </span>
                <span className="text-accent-text grid size-8 place-items-center rounded-full">
                  <MessageCircle size={15} strokeWidth={1.75} />
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 拖动 PDF 高亮或区域框时的随行摘录预览卡（与桌面端 setExcerptDrag 预览卡一致） */
export function ExcerptDragGhost({ x, y, quote, source, barClass = "bg-tag-4", isArea = false }: { x: number; y: number; quote: string; source: string; barClass?: string; isArea?: boolean }) {
  return (
    <div
      className="bg-surface/96 border-line-2 shadow-float pointer-events-none absolute z-[30] flex w-[248px] overflow-hidden rounded-[9px] border"
      style={{
        left: x - 22,
        top: y - 16,
        transform: "rotate(-2.2deg)",
      }}
    >
      <span aria-hidden className={clsx("w-1 shrink-0", barClass)} />
      <div className="flex min-w-0 flex-1 flex-col gap-1 px-2.5 py-2">
        {isArea ? (
          <div className="flex items-center gap-2">
            <div className="border-line-2 h-[34px] w-[46px] shrink-0 overflow-hidden rounded-[4px] border bg-white p-0.5">
              <AttentionDiagramSvg />
            </div>
            <div className="text-ink-1 text-[12.5px] leading-snug font-medium">{quote}</div>
          </div>
        ) : (
          <div className="text-ink-1 line-clamp-2 text-[12px] leading-snug">{quote}</div>
        )}
        <div className="text-ink-3 truncate text-[10.5px]">{source}</div>
      </div>
    </div>
  );
}

/** PDF 右侧停靠的 WhiteboardDock 外壳（50% 宽度，48px 真实顶栏含「在页面中打开」按钮） */
export function WhiteboardDockShell({ width, title, pageName, pressed, children }: { width: number; title: string; pageName: string; pressed?: string; children: ReactNode }) {
  return (
    <aside className="bg-surface rounded-tau-lg shadow-card relative mr-4 mb-4 flex min-h-0 flex-none flex-col overflow-hidden" style={{ width }}>
      <div className="border-line-2 flex h-12 flex-none items-center gap-0.5 border-b px-2">
        <div className="text-ink-1 flex min-w-0 flex-1 items-center gap-1.5 px-1.5">
          <Presentation size={14} strokeWidth={1.75} className="text-ink-3 flex-none" />
          <span className="text-tau-sm truncate font-medium">{title}</span>
          <span className="text-tau-meta text-ink-2 bg-hover ml-1 inline-flex h-6 items-center gap-0.5 rounded-[5px] px-1.5 text-[11.5px]">
            {pageName}
            <ChevronDown size={11} strokeWidth={1.75} />
          </span>
        </div>
        <span data-hit="dock-open-page" className={clsx("text-ink-2 grid size-7 place-items-center rounded-[7px]", pressed === "dock-open-page" ? "bg-press text-accent-text" : "hover:bg-hover")}>
          <PanelRightOpen size={15} strokeWidth={1.75} />
        </span>
        <span className="text-ink-2 grid size-7 place-items-center rounded-[7px]">
          <Maximize2 size={14} strokeWidth={1.75} />
        </span>
        <span className="text-ink-2 grid size-7 place-items-center rounded-[7px]">
          <X size={15} strokeWidth={1.75} />
        </span>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">{children}</div>
    </aside>
  );
}

/** 白板视频右键菜单（「打开视频笔记」排第一项，同 desktop VideoPlugin） */
export function VideoContextMenu({ x, y, t, pressed }: { x: number; y: number; t: number; pressed?: string }) {
  if (t <= 0) return null;
  const row = "flex h-8 items-center gap-2 rounded-[8px] px-2.5 text-[12.5px] whitespace-nowrap";
  return (
    <div className="bg-surface shadow-float ring-line-2 absolute z-[25] w-[176px] rounded-[11px] p-1 ring-1" style={{ left: x, top: y, ...popIn(t) }}>
      <div data-hit="ctx:open-video-note" className={clsx(row, pressed === "ctx:open-video-note" ? "bg-press text-accent-text font-medium" : "bg-hover text-ink-1 font-medium")}>
        <FileText size={14} className="text-accent-text" strokeWidth={1.8} />
        打开视频笔记
      </div>
      <div className={clsx(row, "text-ink-2")}>
        <Link2 size={14} strokeWidth={1.75} />
        复制链接
      </div>
      <div className={clsx(row, "text-ink-2")}>
        <Download size={14} strokeWidth={1.75} />
        下载视频
      </div>
    </div>
  );
}

/** 白板视频笔记右侧滑出抽屉（420px 宽，上 48% 滚动字幕、下 52% 笔记，不重复画播放器） */
export function WhiteboardVideoNoteDrawer({ t, pressed }: { t: number; pressed?: string }) {
  if (t <= 0) return null;
  return (
    <div
      className="bg-surface shadow-float ring-line-1 absolute top-3 right-3 bottom-3 z-[30] flex w-[420px] flex-col overflow-hidden rounded-[14px] ring-1"
      style={{ opacity: Math.min(1, t * 1.5), transform: `translateX(${(1 - t) * 34}px)` }}
    >
      {/* 52px 顶栏（无独立对话按钮，真实桌面 fe9790848 规格） */}
      <div className="border-line-2 flex h-[52px] shrink-0 items-center gap-2 border-b pr-2.5 pl-4">
        <Video size={16} className="text-ink-2 shrink-0" strokeWidth={1.75} />
        <span className="text-tau-body text-ink-1 min-w-0 flex-1 truncate font-semibold">{VIDEO_CARD.shortTitle}</span>
        <span className="text-tau-sm text-ink-3 shrink-0 whitespace-nowrap">
          {VIDEO_CARD.channel} · {VIDEO_CARD.status}
        </span>
        <span className="text-ink-2 grid size-7 place-items-center rounded-[7px]">
          <MoreHorizontal size={15} strokeWidth={1.75} />
        </span>
        <span data-hit="vdrawer-close" className={clsx("text-ink-2 grid size-7 place-items-center rounded-[7px]", pressed === "vdrawer-close" && "bg-press")}>
          <X size={15} strokeWidth={1.75} />
        </span>
      </div>

      {/* 上半 48%：转录字幕 */}
      <div className="border-line-2 flex h-[48%] shrink-0 flex-col border-b">
        <div className="flex h-9 shrink-0 items-center gap-1.5 px-4 text-[12.5px]">
          <span className="text-ink-1 font-semibold">转录</span>
          <span className="text-ink-3">· {VIDEO_CARD.transcriptMeta}</span>
        </div>
        <div className="flex-1 space-y-1 overflow-hidden px-2.5 pb-2">
          {VIDEO_CARD.transcript.map(row => (
            <div key={row.time} className={clsx("grid grid-cols-[44px_1fr] gap-2 rounded-[8px] px-2.5 py-1.5 text-[12.5px] leading-relaxed", row.active ? "bg-selected" : "bg-transparent")}>
              <span className={clsx("font-mono text-[11.5px] tabular-nums", row.active ? "text-accent-text font-semibold" : "text-ink-3")}>{row.time}</span>
              <span className="text-ink-1">
                <span className={clsx(row.quoted && "bg-accent-soft rounded-[3px] px-0.5")}>
                  <InlineMathText text={row.text} />
                </span>
                {row.quoted && <NotebookPen size={11} className="text-accent-text ml-1 inline-block align-[-1px]" />}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* 下半 52%：笔记区 */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center gap-1 px-3.5">
          <span className="bg-selected text-ink-1 rounded-full px-2.5 py-1 text-[12px] font-medium">笔记 1</span>
          <span className="text-ink-3 grid size-6 place-items-center rounded-full">
            <Plus size={13} strokeWidth={1.75} />
          </span>
          <span className="flex-1" />
          <span className="text-ink-2 grid size-7 place-items-center rounded-[7px]">
            <Clock3 size={14} strokeWidth={1.75} />
          </span>
          <span className="text-ink-2 grid size-7 place-items-center rounded-[7px]">
            <Camera size={14} strokeWidth={1.75} />
          </span>
          <span className="text-ink-2 grid size-7 place-items-center rounded-[7px]">
            <MoreHorizontal size={14} strokeWidth={1.75} />
          </span>
        </div>
        <div className="flex-1 space-y-2.5 px-4 pb-3">
          <div className="text-ink-1 text-[15px] font-semibold">{VIDEO_CARD.noteTitle}</div>
          <div className="border-accent bg-page/70 rounded-[8px] border-l-[3px] px-3 py-2 text-[12.5px] leading-relaxed">
            <span className="bg-accent-soft text-accent-text mr-1.5 inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums">{VIDEO_CARD.noteQuoteTime}</span>
            <span className="text-ink-2">{VIDEO_CARD.noteQuote}</span>
          </div>
          <p className="text-ink-1 text-[13px] leading-relaxed">{VIDEO_CARD.noteBody}</p>
        </div>
      </div>
    </div>
  );
}

/** 内容框内 `/` 斜杠块菜单 */
export function ContentBoxSlashMenu({ x, y, t, activeId, pressed }: { x: number; y: number; t: number; activeId?: string; pressed?: string }) {
  if (t <= 0) return null;
  return (
    <div className="bg-surface shadow-float ring-line-2 absolute z-[24] w-[228px] rounded-[12px] p-1.5 ring-1" style={{ left: x, top: y, ...popIn(t) }}>
      <div className="text-tau-micro text-ink-3 px-2 pt-0.5 pb-1">插入块</div>
      {CONTENT_BOX.slashItems.map(item => (
        <div
          key={item.id}
          data-hit={`cslash:${item.id}`}
          className={clsx("flex items-center gap-2.5 rounded-[9px] px-2 py-1.5 text-[13px]", pressed === `cslash:${item.id}` ? "bg-press" : activeId === item.id && "bg-hover")}
        >
          <span className="bg-page text-ink-2 grid size-7 shrink-0 place-items-center rounded-[7px] font-mono text-[12.5px] font-semibold">{item.badge}</span>
          <span className="text-ink-1 flex-1 font-medium">{item.label}</span>
          <span className="text-ink-3 font-mono text-[11px]">{item.hint}</span>
        </div>
      ))}
    </div>
  );
}

/** 内容框浮动属性条按钮（顺序：样式 | 字号 A 100% | 适应高度 | 适应宽度 | 笔触 | 锁定 | 更多） */
export const contentAttrButtons = (fontScale: number, activePopover?: "style" | "font", pressed?: string): AttrButton[] => [
  { key: "style", icon: Palette, label: "样式", hit: "cattr:style", active: activePopover === "style", pressed: pressed === "cattr:style" },
  {
    key: "font",
    icon: Sparkles,
    label: `A ${Math.round(fontScale * 100)}%`,
    hit: "cattr:font",
    active: activePopover === "font" || Math.round(fontScale * 100) !== 100,
    pressed: pressed === "cattr:font",
  },
  { key: "fitH", icon: FoldVertical },
  { key: "fitW", icon: FoldHorizontal },
  { key: "sketch", icon: PenLine },
  { key: "lock", icon: Lock },
  { key: "more", icon: Ellipsis },
];

/** 内容框「样式」弹层：基础（透明 / 白卡）、色带（5 色）、柔色（5 色） */
export function ContentStylePopover({ t, variant, tone, pressed }: { t: number; variant: ContentBoxVariant; tone: number; pressed?: string }) {
  if (t <= 0) return null;
  const tones = [1, 2, 3, 4, 5] as const;
  const dot = (active: boolean, hit: string, style: CSSProperties) => (
    <span
      key={hit}
      data-hit={hit}
      className={clsx("relative grid size-[24px] place-items-center rounded-full ring-1 ring-inset", active ? "ring-accent ring-2 ring-offset-1" : "ring-line-1", pressed === hit && "scale-95")}
      style={style}
    />
  );
  return (
    <Popover width={224} t={t} origin="bottom center">
      <div className="space-y-2.5 text-[11.5px]">
        <div>
          <div className="text-ink-3 mb-1.5">基础</div>
          <div className="flex items-center gap-2">
            {dot(variant === "none", "cstyle:none", {
              background: "linear-gradient(135deg, var(--tau-bg-surface) 45%, var(--tau-danger) 48%, var(--tau-danger) 52%, var(--tau-bg-surface) 55%)",
            })}
            {dot(variant === "plain", "cstyle:plain", { background: "var(--tau-bg-surface)" })}
          </div>
        </div>
        <div>
          <div className="text-ink-3 mb-1.5">色带</div>
          <div className="flex items-center gap-2">
            {tones.map(n =>
              dot(variant === "band" && tone === n, `cstyle:band:${n}`, {
                background: `linear-gradient(var(--tau-tag-${n}) 0 34%, var(--tau-bg-surface) 34%)`,
              })
            )}
          </div>
        </div>
        <div>
          <div className="text-ink-3 mb-1.5">柔色</div>
          <div className="flex items-center gap-2">
            {tones.map(n =>
              dot(variant === "tinted" && tone === n, `cstyle:tinted:${n}`, {
                background: `var(--tau-tag-${n}-soft)`,
              })
            )}
          </div>
        </div>
      </div>
    </Popover>
  );
}

/** 相对字号弹层：小 75% / 标准 100% / 大 135% / 特大 200% + 百分比步进器 */
export function FontScalePopover({ t, scale, pressed }: { t: number; scale: number; pressed?: string }) {
  if (t <= 0) return null;
  const pct = Math.round(scale * 100);
  const presets = [
    { id: "75", label: "小", val: 75 },
    { id: "100", label: "标准", val: 100 },
    { id: "135", label: "大", val: 135 },
    { id: "200", label: "特大", val: 200 },
  ];
  return (
    <div className="bg-surface shadow-float ring-line-2 flex items-center gap-0.5 rounded-[12px] p-1 ring-1" style={popIn(t, "bottom center")}>
      {presets.map(p => (
        <span
          key={p.id}
          data-hit={`fscale:${p.id}`}
          className={clsx(
            "inline-flex h-[30px] items-center rounded-[8px] px-2.5 text-[12px] whitespace-nowrap",
            pct === p.val ? "bg-accent-soft text-accent-text font-medium" : "text-ink-2",
            pressed === `fscale:${p.id}` && "bg-press"
          )}
        >
          {p.label}
        </span>
      ))}
      <span className="w-1.5 flex-none" />
      <span className="bg-hover text-ink-1 inline-flex h-[26px] items-center gap-1 rounded-[7px] px-2 text-[11.5px] font-medium tabular-nums">
        <span className="text-ink-3">−</span>
        <span>{pct}%</span>
        <span className="text-ink-3">+</span>
      </span>
    </div>
  );
}

/** 内容框右键菜单 + 「创建为 › 卡片 / 文章 / 项目文档」子菜单 */
export function ContentCreateAsMenu({ x, y, t, subOpen, pressed }: { x: number; y: number; t: number; subOpen: boolean; pressed?: string }) {
  if (t <= 0) return null;
  const row = "flex h-8 items-center gap-2 rounded-[8px] px-2.5 text-[12.5px] whitespace-nowrap";
  return (
    <div className="absolute z-[26] flex items-start gap-1" style={{ left: x, top: y }}>
      <div className="bg-surface shadow-float ring-line-2 w-[156px] rounded-[11px] p-1 ring-1" style={popIn(t)}>
        <div className={clsx(row, "text-ink-2")}>
          <Copy size={14} strokeWidth={1.75} />
          复制样式
        </div>
        <div data-hit="ctx:create-as" className={clsx(row, subOpen ? "bg-hover text-ink-1 font-medium" : "text-ink-2")}>
          <FolderOpen size={14} strokeWidth={1.75} />
          <span className="flex-1">创建为</span>
          <ArrowRight size={12} className="text-ink-3" />
        </div>
      </div>
      {subOpen && (
        <div className="bg-surface shadow-float ring-line-2 mt-7 w-[144px] rounded-[11px] p-1 ring-1" style={popIn(1)}>
          <div data-hit="ctx:as-card" className={clsx(row, pressed === "ctx:as-card" ? "bg-press text-accent-text font-medium" : "bg-hover text-ink-1 font-medium")}>
            <CreditCard size={14} className="text-accent-text" strokeWidth={1.8} />
            卡片
          </div>
          <div className={clsx(row, "text-ink-2")}>
            <FileText size={14} strokeWidth={1.75} />
            文章
          </div>
          <div className={clsx(row, "text-ink-2")}>
            <FolderOpen size={14} strokeWidth={1.75} />
            项目文档
          </div>
        </div>
      )}
    </div>
  );
}

/** 正交箭头浮动属性条按钮（线型 | 重置自动路由 | 样式 | 流动动画 | 笔触） */
export const arrowAttrButtons = (flowing: boolean, hasManualBend: boolean, pressed?: string): AttrButton[] => [
  { key: "lineType", icon: Spline, label: "正交线" },
  ...(hasManualBend ? [{ key: "reset", icon: RotateCcw, hit: "aattr:reset" }] : []),
  { key: "style", icon: Palette },
  { key: "flow", icon: Waves, label: "流动动画", hit: "aattr:flow", active: flowing, pressed: pressed === "aattr:flow" },
  { key: "sketch", icon: PenLine },
  { key: "lock", icon: Lock },
];

/** ⌘F 画布内查找浮层（右上 top-[58px] right-6 h-10，真实 GlobalFindBar 规格） */
export function CanvasFindBar({ t, query, caret, countText }: { t: number; query: string; caret: boolean; countText: string }) {
  if (t <= 0) return null;
  return (
    <div className="bg-surface text-ink-1 shadow-float ring-line-1 rounded-tau-md absolute top-[58px] right-6 z-[35] flex h-10 items-center gap-0.5 pr-1.5 pl-3 ring-1" style={popIn(t, "top right")}>
      <Search size={14} className="text-ink-3 shrink-0" strokeWidth={1.75} />
      <span className="flex h-7 w-[190px] items-center px-2 text-[13px]">
        {query ? <span className="text-ink-1">{query}</span> : <span className="text-ink-3">搜索当前窗口</span>}
        {caret && <Caret />}
      </span>
      <span className="text-tau-sm text-ink-3 min-w-10 text-right tabular-nums">{countText}</span>
      <span className="text-ink-2 grid size-[26px] place-items-center rounded-[6px] text-[11px] font-medium">Aa</span>
      <span className="text-ink-2 grid size-[26px] place-items-center rounded-[6px]">
        <ChevronUp size={14} strokeWidth={1.75} />
      </span>
      <span className="text-ink-2 grid size-[26px] place-items-center rounded-[6px]">
        <ChevronDown size={14} strokeWidth={1.75} />
      </span>
      <span className="bg-line-1 mx-1 h-4 w-px" />
      <span className="text-ink-2 grid size-[26px] place-items-center rounded-[6px]">
        <X size={14} strokeWidth={1.75} />
      </span>
    </div>
  );
}
