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
  BookOpen,
  Check,
  Clapperboard,
  Copy,
  Eye,
  ExternalLink,
  File,
  FileText,
  Film,
  FlipHorizontal2,
  GripVertical,
  Feather,
  Layers,
  LibraryBig,
  ListTree,
  MessageSquarePlus,
  Network,
  Palette,
  PanelRight,
  PenLine,
  PersonStanding,
  Play,
  Plus,
  ScanEye,
  Search,
  SquareArrowOutUpRight,
  Trash2,
  UserRound,
  X,
  type LucideIcon,
} from "lucide-react";
import { STICK_CATEGORIES, STICK_POSES } from "../whiteboard/stickman/poses";
import type { StickCategory } from "../whiteboard/stickman/types";
import { BookPage, StickGlyph } from "../whiteboard/PromoBoard";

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
              <span className="text-ink-1 min-w-0 flex-1 truncate text-[13px]">{row.title}</span>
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

/** 工具栏「扩展工具」弹层：列出插件提供的工具；选了「人物」后换成火柴人的姿势面板（顶部一行返回） */
export function ExtensionMenu({ t, panel, category, pressed }: { t: number; panel: boolean; category: StickCategory; pressed?: string }) {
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
        <div className="w-[236px] p-1.5">
          <div className="text-tau-micro text-ink-3 px-2 pt-[3px] pb-[5px]">扩展工具</div>
          <div data-hit="ext:person" className={clsx("flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5", pressed === "ext:person" ? "bg-press" : "bg-hover")}>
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
