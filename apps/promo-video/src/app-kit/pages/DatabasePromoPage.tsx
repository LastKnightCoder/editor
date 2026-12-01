/**
 * 数据库宣传片的数据库页：外壳、视图栏与工具栏摘自 features/shared/database/DatabaseWorkspace.tsx 与 packages/database 的 ViewTabs，
 * 表格（单元格编辑、单选下拉、表尾汇总）、看板（拖动）、画廊、日历摘自 packages/database/src/views，实时查询页摘自 features/shared/query-database。
 * 列与行都由外部传入，每个状态（正在编辑哪一格、拖到哪、表尾算了什么）按回放时间轴给；要给光标点的元素带 data-hit。
 */
import type { ReactNode } from "react";
import clsx from "clsx";
import {
  ArrowDownUp,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleChevronDown,
  Code,
  Eye,
  Filter,
  Hash,
  Layers,
  LayoutGrid,
  MoreHorizontal,
  PanelRight,
  Plus,
  RefreshCw,
  Search,
  Sigma,
  Sparkles,
  SquareKanban,
  Star,
  Table2,
  Type,
  type LucideIcon,
} from "lucide-react";
import { COVER_GRADIENTS } from "../cover";
import type { BookStatus, ShelfBook } from "../../mock/database";

// —— 列与行

export type ColType = "text" | "number" | "select" | "rating" | "date" | "formula";
export type DbCol = { key: string; title: string; type: ColType; width: number };
/** 一格的值：文字、数字、单选、星级、日期（11 月的日）、公式结果（文字结果画成标签） */
export type DbValue = string | number | undefined;
export type DbRow = { id: string; cells: Record<string, DbValue>; appear?: number };

const COL_ICON: Record<ColType, LucideIcon> = { text: Type, number: Hash, select: CircleChevronDown, rating: Star, date: CalendarDays, formula: Sigma };

export const SELECT_TONE: Record<string, string> = {
  想读: "bg-info-soft text-info",
  在读: "bg-accent-soft text-accent-text",
  读完: "bg-ok-soft text-ok",
  大部头: "bg-warn-soft text-warn",
  薄书: "bg-tag-3-soft text-tag-3",
};
const DOT_TONE: Record<string, string> = { 想读: "bg-info", 在读: "bg-accent", 读完: "bg-ok", 大部头: "bg-warn", 薄书: "bg-tag-3" };

export function Tag({ value }: { value: string }) {
  return (
    <span className={clsx("text-tau-sm inline-flex h-[22px] max-w-full items-center gap-1.5 rounded-full px-[9px] leading-none", SELECT_TONE[value] ?? "border-line-1 bg-surface text-ink-2 border")}>
      {DOT_TONE[value] && <span className={clsx("size-1.5 shrink-0 rounded-full", DOT_TONE[value])} />}
      <span className="truncate">{value}</span>
    </span>
  );
}

const STAR_FULL = "M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z";
const STAR_BORDER =
  "M22 9.24l-7.19-.62L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21 12 17.27 18.18 21l-1.63-7.03L22 9.24zM12 15.4l-3.76 2.27 1-4.28-3.32-2.88 4.38-.38L12 6.1l1.71 4.04 4.38.38-3.32 2.88 1 4.28L12 15.4z";

/** 评分：满星实心、未满描边（StarPlugin，size 18）；hitPrefix 给每颗星一个 data-hit */
function Stars({ value, hitPrefix }: { value: number; hitPrefix?: string }) {
  return (
    <span className="text-warn flex items-center">
      {Array.from({ length: 5 }, (_, i) => (
        <span key={i} data-hit={hitPrefix ? `${hitPrefix}${i + 1}` : undefined} className="inline-flex">
          <svg width={18} height={18} viewBox="0 0 24 24" fill="currentColor">
            <path d={i < value ? STAR_FULL : STAR_BORDER} />
          </svg>
        </span>
      ))}
    </span>
  );
}

const fmt = (type: ColType, value: DbValue) => {
  if (value === undefined || value === "") return "";
  if (type === "date") return `2026/11/${String(value).padStart(2, "0")}`;
  if (type === "formula" && typeof value === "number") return value.toFixed(2);
  return String(value);
};

function CellView({ col, value, caret, starHits }: { col: DbCol; value: DbValue; caret?: boolean; starHits?: string }) {
  if (col.type === "select" || (col.type === "formula" && typeof value === "string" && value)) {
    return <div className="flex h-full items-center px-2">{value ? <Tag value={String(value)} /> : null}</div>;
  }
  if (col.type === "rating") return <div className="flex h-full items-center px-2">{(Number(value) > 0 || starHits) && <Stars value={Number(value) || 0} hitPrefix={starHits} />}</div>;
  return (
    <div
      className={clsx(
        "text-tau-body flex h-full items-center px-2 whitespace-nowrap",
        col.type === "date" ? "text-ink-2 tabular-nums" : "text-ink-1",
        (col.type === "number" || col.type === "formula") && "tabular-nums"
      )}
    >
      {fmt(col.type, value)}
      {caret && <i className="bg-ink-1 ml-px inline-block h-[1.1em] w-[1.5px]" />}
    </div>
  );
}

/** 单选下拉：值为空时贴在格子下方，输入框 + 提示 + 选项列表（SelectEditor / VerticalSelectList） */
export function SelectDropdown({ options, hover, t = 1 }: { options: string[]; hover?: string; t?: number }) {
  return (
    <div className="bg-surface border-line-1 shadow-float rounded-tau-lg absolute top-full left-0 z-[20] mt-1 flex w-[236px] flex-col border" style={{ opacity: Math.min(1, t * 1.4) }}>
      <div className="border-line-2 text-tau-body text-ink-3 border-b px-3 py-2">选择或输入...</div>
      <div className="text-tau-sm text-ink-3 mt-2 mb-1 px-3">选择或创建一个选项</div>
      <div className="my-1 flex flex-col gap-1 px-2 pb-1">
        {options.map(option => (
          <div key={option} data-hit={`option:${option}`} className={clsx("rounded-tau-sm flex justify-between p-1", hover === option && "bg-hover")}>
            <Tag value={option} />
          </div>
        ))}
      </div>
    </div>
  );
}

export type TableState = {
  cols: DbCol[];
  rows: DbRow[];
  /** 正在编辑的格子（2px 强调色框 + 光标） */
  editing?: { row: string; col: string; caret?: boolean };
  /** 选中的格子（2px 强调色描边） */
  selected?: { row: string; col: string };
  /** 下拉挂在哪一格 */
  dropdown?: { row: string; col: string; node: ReactNode };
  /** 表尾汇总：列 key → [方式, 值] */
  footer?: Record<string, [string, string]>;
  /** 新行的星级可点（光标点第几颗） */
  starHits?: string;
  pressed?: string;
  /** 新列从左往右长出来（0→1） */
  colAppear?: Record<string, number>;
  /** 某列的格子从上往下逐格填出（已填行数，带小数） */
  fill?: Record<string, number>;
  readOnly?: boolean;
  /** 表尾某格弹出的汇总菜单 */
  footerMenu?: { col: string; node: ReactNode };
};

export function TableView({ state }: { state: TableState }) {
  const { cols, rows, editing, selected, dropdown, footer = {}, pressed, colAppear = {}, fill = {}, readOnly } = state;
  const widthOf = (c: DbCol) => c.width * (colAppear[c.key] ?? 1);
  return (
    <div className="flex h-full flex-col">
      <div className="border-line-1 bg-surface flex w-full border-b">
        {!readOnly && <div className="border-line-2 h-10 w-[50px] min-w-[50px] border-r" />}
        {cols.map(c => {
          const Icon = COL_ICON[c.type];
          return (
            <div key={c.key} className="border-line-2 relative h-10 overflow-hidden border-r" style={{ width: widthOf(c), opacity: Math.min(1, (colAppear[c.key] ?? 1) * 1.5) }}>
              <div className="flex h-full items-center px-2 py-2" style={{ width: c.width }}>
                <div className="flex h-full flex-1 items-center overflow-hidden font-medium whitespace-nowrap">
                  {!(readOnly && c.key === "source") && (
                    <span className="text-ink-2 mr-1.5 inline-flex items-center justify-center">
                      <Icon className="size-[14px]" strokeWidth={1.75} />
                    </span>
                  )}
                  <span className="text-tau-sm text-ink-2 flex h-full items-center truncate">{c.title}</span>
                </div>
                <MoreHorizontal className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
              </div>
            </div>
          );
        })}
        {!readOnly && (
          <div className="flex w-[40px] min-w-[40px] items-center justify-center">
            <span data-hit="col-add" className={clsx("text-ink-3 grid h-6 w-6 place-items-center rounded-full", pressed === "col-add" && "bg-hover")}>
              <Plus className="size-4" strokeWidth={1.75} />
            </span>
          </div>
        )}
      </div>
      {rows.map((row, i) => (
        <div key={row.id} className="border-line-2 flex h-10 w-full border-b" style={{ opacity: row.appear ?? 1 }}>
          {!readOnly && (
            <div className="border-line-2 text-ink-3 text-tau-sm flex w-[50px] min-w-[50px] items-center gap-1 border-r py-2 pl-[7px] tabular-nums">
              <span className="size-[18px]" />
              {i + 1}
            </div>
          )}
          {cols.map(c => {
            const isEditing = editing?.row === row.id && editing.col === c.key;
            const isSelected = selected?.row === row.id && selected.col === c.key;
            const filled = fill[c.key] === undefined || i < Math.floor(fill[c.key]);
            const pop = fill[c.key] !== undefined && i === Math.floor(fill[c.key]) ? fill[c.key] - i : filled ? 1 : 0;
            return (
              <div
                key={c.key}
                data-hit={`cell:${row.id}:${c.key}`}
                className={clsx("border-line-2 relative h-10 border-r", isEditing ? "ring-accent z-[3] ring-2" : "overflow-hidden")}
                style={{ width: widthOf(c) }}
              >
                <div className="h-full overflow-hidden" style={{ width: c.width, opacity: filled ? 1 : pop }}>
                  {(filled || pop > 0) && (
                    <CellView col={c} value={row.cells[c.key]} caret={isEditing && editing?.caret} starHits={state.starHits && row.id === state.starHits ? "star:" : undefined} />
                  )}
                </div>
                {readOnly && c.key === "source" && (
                  <span className="bg-surface-hover text-ink-2 rounded-tau-sm absolute top-1/2 right-1 hidden -translate-y-1/2 items-center px-1.5 py-1">
                    <PanelRight className="h-4 w-4" strokeWidth={1.75} />
                  </span>
                )}
                {isSelected && <div className="border-accent pointer-events-none absolute inset-0 border-2" />}
                {dropdown?.row === row.id && dropdown.col === c.key && dropdown.node}
              </div>
            );
          })}
        </div>
      ))}
      {!readOnly && (
        <div className="border-line-1 bg-surface flex w-full border-t">
          <div className="border-line-2 h-9 w-[50px] min-w-[50px] border-r" />
          {cols.map(c => (
            <div key={c.key} className="border-line-2 relative flex h-9 items-center border-r px-1" style={{ width: widthOf(c) }}>
              <span data-hit={`agg:${c.key}`} className={clsx("text-tau-sm rounded-tau-sm flex h-7 w-full items-center justify-end px-2", pressed === `agg:${c.key}` && "bg-hover")}>
                {footer[c.key] ? (
                  <span className="flex min-w-0 items-baseline justify-end gap-1.5">
                    <span className="text-ink-3 text-tau-tiny shrink-0">{footer[c.key][0]}</span>
                    <span className="text-ink-1 truncate tabular-nums">{footer[c.key][1]}</span>
                  </span>
                ) : null}
              </span>
              {state.footerMenu?.col === c.key && state.footerMenu.node}
            </div>
          ))}
        </div>
      )}
      {!readOnly && (
        <div className="flex h-12 items-center gap-[10px]">
          <span data-hit="add-row" className={clsx("text-ink-2 rounded-tau-sm text-tau-sm flex items-center gap-1.5 p-2", pressed === "add-row" && "bg-hover")}>
            <Plus className="size-[14px]" strokeWidth={1.75} />
            添加行
          </span>
        </div>
      )}
    </div>
  );
}
// —— 看板、画廊、日历

const KANBAN_ORDER: BookStatus[] = ["想读", "在读", "读完"];

export type KanbanDrag = { id: string; t: number; done: boolean; ghost?: { x: number; y: number } };

/** 看板：按状态三列；拖动时原卡变半透明（react-dnd 默认，没有自定义拖影），松手后卡片进了目标列 */
export function KanbanView({ books, drag }: { books: ShelfBook[]; drag?: KanbanDrag }) {
  const statusOf = (b: ShelfBook): BookStatus => (drag?.done && b.id === drag.id ? "读完" : b.status);
  return (
    <div className="flex h-full w-max gap-2 px-2 pt-3 pb-2">
      {KANBAN_ORDER.map(status => {
        const rows = books.filter(b => statusOf(b) === status);
        return (
          <div key={status} data-hit={status === "读完" ? "select-to:kanban" : undefined} className="flex h-full shrink-0 flex-col px-2" style={{ width: 308 }}>
            <div className="mb-1 flex items-center justify-between px-2 py-2">
              <Tag value={status} />
              <span className="text-ink-3 text-tau-sm px-1 tabular-nums">{rows.length}</span>
            </div>
            <div className="px-1">
              {rows.map(book => (
                <div key={book.id} className="pt-2">
                  <KanbanCard book={book} dim={!!drag && !drag.done && book.id === drag.id && drag.t > 0} hit={book.id === drag?.id && !drag.done ? "select-from:kanban" : undefined} />
                </div>
              ))}
            </div>
            <div className="p-2">
              <div className="text-ink-3 rounded-tau-md flex h-9 items-center justify-center gap-1.5">
                <Plus className="size-3.5" strokeWidth={1.75} />
                <span className="text-tau-sm">添加卡片</span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function KanbanCard({ book, dim, hit, ghost }: { book: ShelfBook; dim?: boolean; hit?: string; ghost?: boolean }) {
  return (
    <div
      data-hit={hit}
      className={clsx("bg-surface border-line-1 rounded-tau-md relative border p-3", ghost ? "shadow-float" : "shadow-card")}
      style={{ opacity: dim ? 0.5 : ghost ? 0.85 : 1, width: ghost ? 276 : undefined }}
    >
      <div className="space-y-2">
        <div className="text-ink-1 text-tau-body px-2 py-2 font-medium">{book.title}</div>
        <div className="border-line-2 space-y-1.5 border-t pt-2">
          <div className="text-ink-2 text-tau-body px-2">{book.author}</div>
          <div className="px-2">{book.rating > 0 ? <Stars value={book.rating} /> : <span className="text-ink-3 text-tau-sm">未评分</span>}</div>
        </div>
      </div>
    </div>
  );
}

export function GalleryView({ books }: { books: ShelfBook[] }) {
  return (
    <div className="p-6">
      <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
        {books.map(book => (
          <div key={book.id} className="bg-surface border-line-1 rounded-tau-md relative flex h-[240px] flex-col overflow-hidden border">
            <div className="relative min-h-0 flex-1 overflow-hidden">
              <div className="absolute inset-0" style={{ backgroundImage: COVER_GRADIENTS[book.cover % COVER_GRADIENTS.length] }} />
              <div className="font-display absolute right-5 bottom-4 left-5 text-[19px] leading-snug font-semibold text-white/90 [text-shadow:0_1px_2px_rgba(0,0,0,0.2)]">{book.title}</div>
            </div>
            <div className="border-line-2 bg-surface flex h-[60px] items-center gap-3 border-t px-4 py-3">
              <span className="text-ink-1 text-tau-body-lg min-w-0 flex-1 truncate font-medium">{book.title}</span>
              <Tag value={book.status} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const WEEK = ["一", "二", "三", "四", "五", "六", "日"];

export function CalendarView({ events, month }: { events: { day: number; title: string }[]; month: { year: number; month: number; firstWeekday: number; days: number; today: number } }) {
  const cells: (number | null)[] = [...Array.from({ length: month.firstWeekday }, () => null), ...Array.from({ length: month.days }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  const rows = cells.length / 7;
  return (
    <div className="flex h-full flex-col">
      <div className="border-line-2 flex items-center justify-between border-b py-2.5 pr-7 pl-8">
        <div className="flex items-center gap-1">
          <span className="text-ink-2 grid size-7 place-items-center rounded-full">
            <ChevronLeft className="h-4 w-4" />
          </span>
          <span className="text-ink-2 grid size-7 place-items-center rounded-full">
            <ChevronRight className="h-4 w-4" />
          </span>
          <span className="text-tau-meta border-line-1 bg-surface text-ink-1 ml-1 inline-flex h-[28px] items-center rounded-[10px] border px-[13px] font-[550]">今天</span>
        </div>
        <h2 className="text-ink-1 text-tau-title-lg font-semibold">
          {month.year}年{month.month}月
        </h2>
        <div className="w-32" />
      </div>
      <div className="border-line-2 grid grid-cols-7 border-b">
        {WEEK.map((w, i) => (
          <div key={w} className={clsx("border-line-2 text-ink-2 text-tau-sm py-3 text-center font-medium", i < 6 && "border-r")}>
            {w}
          </div>
        ))}
      </div>
      <div className="relative grid flex-1 grid-cols-7 overflow-hidden" style={{ gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}>
        {cells.map((day, i) => {
          const event = events.find(e => e.day === day);
          return (
            <div key={i} className={clsx("border-line-2 relative flex flex-col p-2", i % 7 < 6 && "border-r", i < cells.length - 7 && "border-b")}>
              {day && (
                <div className="mb-1 flex justify-end">
                  <span
                    className={clsx("text-tau-sm flex h-7 w-7 items-center justify-center rounded-full tabular-nums", day === month.today ? "bg-accent text-ink-inverse font-semibold" : "text-ink-1")}
                  >
                    {day}
                  </span>
                </div>
              )}
              {event && (
                <div
                  className="text-ink-inverse absolute flex items-center shadow-sm"
                  style={{ left: 4, right: 4, top: 40, height: 18, paddingLeft: 6, paddingRight: 6, fontSize: 11, borderRadius: 4, backgroundColor: "var(--tau-accent)" }}
                >
                  <div className="truncate font-medium">{event.title}</div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// —— 外壳：标题行 + 视图栏 + 工具栏

export type ViewTab = { key: string; name: string; kind: "table" | "kanban" | "gallery" | "calendar" };
const VIEW_ICON: Record<ViewTab["kind"], LucideIcon> = { table: Table2, kanban: SquareKanban, gallery: LayoutGrid, calendar: CalendarDays };

export function DbWorkspace({
  title,
  titleSlot,
  tabs,
  active,
  pressed,
  readOnly,
  panel,
  progress,
  children,
}: {
  title: string;
  /** 标题右侧（实时查询的状态与「查询」开关） */
  titleSlot?: ReactNode;
  tabs: ViewTab[];
  active: string;
  pressed?: string;
  readOnly?: boolean;
  /** 视图栏上方展开的查询编辑区 */
  panel?: ReactNode;
  /** 结果在更新：视图栏下沿一条流动的强调色细条 */
  progress?: number;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1760px] min-w-0 flex-col px-4 pt-1 pb-4">
      <div className="bg-surface shadow-card rounded-tau-lg relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="mt-5 flex h-10 flex-none items-center gap-2 pr-7 pl-8">
          <span className="text-tau-title-lg min-w-0 truncate font-semibold tracking-[-0.01em]">{title}</span>
          {titleSlot}
          <span className="text-ink-2 grid size-8 shrink-0 place-items-center rounded-[8px]">
            <ChevronDown className="size-4" strokeWidth={1.75} />
          </span>
          <span className="flex-1" />
        </div>
        {panel}
        <div className="border-line-1 relative flex h-[46px] flex-none items-center gap-2 border-b pr-7 pl-8">
          <div className="flex h-full items-center gap-5">
            {tabs.map(v => {
              const on = v.key === active;
              const Icon = VIEW_ICON[v.kind];
              return (
                <span key={v.key} data-hit={`tab:${v.key}`} className={clsx("relative inline-flex h-full shrink-0 items-center gap-1.5", on ? "text-ink-1 font-medium" : "text-ink-3")}>
                  <Icon className="size-[14px] shrink-0 opacity-80" strokeWidth={1.75} />
                  <span className="text-tau-body flex h-7 items-center">{v.name}</span>
                  <span className="-mr-1 size-[22px]" />
                  {on && <span className="bg-ink-1 absolute inset-x-0 -bottom-px h-0.5 rounded-full" />}
                </span>
              );
            })}
            {!readOnly && (
              <span data-hit="view-add" className={clsx("text-ink-3 -ml-2 grid size-6 shrink-0 place-items-center rounded-[6px]", pressed === "view-add" && "bg-hover")}>
                <Plus className="size-4" strokeWidth={1.75} />
              </span>
            )}
          </div>
          <div className="ml-auto flex items-center gap-0.5">
            {readOnly && <Pill icon={Eye} label="显示列" />}
            <span className="text-ink-3 grid size-7 place-items-center rounded-[8px]">
              <Search className="size-[15px]" strokeWidth={1.75} />
            </span>
            <Pill icon={Filter} label="筛选" />
            <Pill icon={ArrowDownUp} label="排序" />
            <Pill icon={Layers} label="分组" />
          </div>
          {progress !== undefined && progress > 0 && (
            <div className="absolute inset-x-8 -bottom-px h-0.5 overflow-hidden" style={{ opacity: progress }}>
              <div className="bg-accent h-full w-1/3 rounded-full" style={{ transform: `translateX(${((progress * 7) % 1) * 300 - 100}%)` }} />
            </div>
          )}
        </div>
        <div className="relative min-h-0 w-full flex-1 overflow-hidden">{children}</div>
      </div>
    </div>
  );
}

function Pill({ icon: Icon, label }: { icon: LucideIcon; label: string }) {
  return (
    <span className="text-ink-3 flex h-7 items-center gap-1.5 rounded-[8px] px-2.5">
      <Icon className="size-[13px]" strokeWidth={1.75} />
      <span className="text-tau-meta">{label}</span>
    </span>
  );
}

// —— 实时查询：状态、「查询」开关与编辑区

export function QueryStatus({ text, running }: { text: string; running?: boolean }) {
  return (
    <span className="text-tau-meta text-ink-3 inline-flex h-7 items-center gap-[7px] rounded-full pr-1.5 pl-2.5">
      <span className={clsx("size-1.5 rounded-full", running ? "bg-accent" : "bg-ok shadow-[0_0_0_3px_var(--tau-ok-soft)]")} />
      {text}
      <span className="grid size-[22px] place-items-center rounded-full">
        <RefreshCw className="size-[13px]" strokeWidth={1.75} />
      </span>
    </span>
  );
}

export function QueryToggle({ open }: { open: boolean }) {
  return (
    <span
      className={clsx(
        "text-tau-meta inline-flex h-[30px] items-center gap-1.5 rounded-[8px] px-3",
        open ? "bg-accent-soft text-accent-text font-medium" : "text-ink-2 shadow-[inset_0_0_0_1px_var(--tau-line-1)]"
      )}
    >
      <Code className="size-[13px]" strokeWidth={1.75} />
      查询
    </span>
  );
}

/** 查询编辑区：语言、代码（行号 + SQL 着色）、底部 AI 行；writing 时 AI 行显示「正在编写」，done 后显示改写结果 */
export function QueryEditor({ lines, shown, writing, done, prompt }: { lines: string[]; shown: number; writing: boolean; done: boolean; prompt: string }) {
  return (
    <div className="mx-8 mb-3.5 flex-none rounded-[11px] shadow-[inset_0_0_0_1px_var(--tau-line-1)]">
      <div className="border-line-2 flex min-h-10 items-center gap-2 border-b py-1.5 pr-2 pl-2.5">
        <span className="text-tau-meta text-ink-1 inline-flex h-[26px] items-center gap-1 rounded-[7px] px-2 font-medium">
          查询语言
          <ChevronDown className="size-3" strokeWidth={1.75} />
        </span>
        <span className="flex-1" />
        <MoreHorizontal className="text-ink-3 size-4" strokeWidth={1.75} />
        <ChevronUp className="text-ink-3 size-4" strokeWidth={1.75} />
      </div>
      <div className="font-tau-mono text-tau-body min-h-[108px] py-1.5">
        {lines.map((line, i) => {
          const count = i < Math.floor(shown) ? line.length : i === Math.floor(shown) ? Math.round(line.length * (shown - i)) : 0;
          if (count <= 0) return null;
          return (
            <div key={i} className="flex leading-[1.75]">
              <span className="text-ink-3 w-10 shrink-0 pr-3 text-right tabular-nums select-none">{i + 1}</span>
              <span className="whitespace-pre">
                <Sql text={line.slice(0, count)} />
              </span>
            </div>
          );
        })}
      </div>
      <div className={clsx("text-tau-meta flex min-h-[42px] items-center gap-2 border-t pr-2 pl-3", done ? "bg-ok-soft border-line-2 text-ok" : "border-line-2 text-ink-3")}>
        {done ? <Check className="size-4" strokeWidth={2} /> : <Sparkles className="size-4" strokeWidth={1.75} />}
        <span className="flex-1">{done ? `已按「${prompt}」写好查询` : writing ? "正在编写" : "描述想看什么，AI 帮你写查询。比如「按标签分组统计字数」"}</span>
        {writing && !done && <span className="text-ink-2 rounded-[7px] px-2 py-0.5">停止</span>}
        {done && <span className="text-ink-2 px-2">撤销</span>}
      </div>
    </div>
  );
}

/** 简单的 SQL 着色：关键字强调色、字符串绿色、函数名蓝色 */
function Sql({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /("[^"]*"?)|\b(TABLE|AS|FROM|WHERE|SORT|DESC|ASC|LIMIT)\b|\b([a-zA-Z]+)(?=\()/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[1])
      parts.push(
        <span key={k++} className="text-ok">
          {m[1]}
        </span>
      );
    else if (m[2])
      parts.push(
        <span key={k++} className="text-accent-text font-semibold">
          {m[2]}
        </span>
      );
    else
      parts.push(
        <span key={k++} className="text-info">
          {m[3]}
        </span>
      );
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}
