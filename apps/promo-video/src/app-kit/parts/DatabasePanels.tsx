/**
 * 数据库宣传片的弹窗与页面重建：对话框外壳（@tau/ui Dialog）、添加新视图（packages/database ViewTypeSelectModal）、
 * 新建列与公式构造器（ColumnEditModal、components/FormulaBuilder）、表尾汇总菜单（FooterRow）、
 * 数据库列表与「新建数据库」菜单（features/databases/views/DatabasesView）、新建实时查询（CreateDatabaseDialog）、
 * 卡片库与新建卡片（features/cards CardsView、CreateCardDialog、AddTag）、文章列表与正文里的「查询数据库」块（editor-extensions/query-database）。
 * 都是静态画面：状态由场景按回放时间轴传入；要给光标点的元素带 data-hit，居中都不用 transform（外壳量位置时不计 transform）。
 */
import type { ReactNode } from "react";
import clsx from "clsx";
import {
  BookOpen,
  Calendar,
  CalendarDays,
  Check,
  ChevronDown,
  Code,
  FileText,
  Folder,
  Hash,
  Import,
  LayoutGrid,
  NotebookPen,
  PenTool,
  Plus,
  Radio,
  Sparkles,
  SquareCheck,
  SquareKanban,
  StickyNote,
  Table,
  Table2,
  X,
  type LucideIcon,
} from "lucide-react";
import { Tag } from "../pages/DatabasePromoPage";

const Caret = () => <i className="bg-accent ml-px inline-block h-[1.1em] w-[1.5px] translate-y-[2px]" />;
const fade = (t: number) => ({ opacity: Math.min(1, t * 1.4) });

// —— 对话框外壳：遮罩 + 卡片（标题行、正文、底栏），在窗口里居中

export function Dialog({ t, title, width, children, footer, left }: { t: number; title: string; width: number; children: ReactNode; footer?: ReactNode; left?: ReactNode }) {
  if (t <= 0) return null;
  return (
    <div className="absolute inset-0 z-[500] flex items-center justify-center p-8" style={fade(t)}>
      <div className="bg-overlay absolute inset-0 backdrop-blur-[4px]" />
      <div className="bg-surface border-line-1 shadow-float rounded-tau-lg relative flex flex-col border" style={{ width }}>
        <div className="pt-[22px] pr-12 pl-6 text-[16px] font-[650] tracking-[-0.01em]">{title}</div>
        <span className="text-ink-3 absolute top-3 right-3 grid size-[28px] place-items-center rounded-[8px]">
          <X className="size-4" strokeWidth={1.75} />
        </span>
        <div className="pt-[8px] pr-[18px] pb-[22px] pl-6">{children}</div>
        {footer && (
          <div className="border-line-2 flex items-center justify-end gap-2 border-t px-6 py-[14px]">
            {left}
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function Button({ primary, hit, pressed, children, disabled }: { primary?: boolean; hit?: string; pressed?: boolean; children: ReactNode; disabled?: boolean }) {
  return (
    <span
      data-hit={hit}
      className={clsx(
        "text-tau-meta inline-flex h-[28px] items-center gap-1.5 rounded-[9px] px-[13px]",
        primary ? "bg-accent text-ink-inverse font-[600]" : "border-line-1 bg-surface text-ink-1 border",
        pressed && "brightness-90",
        disabled && "opacity-50"
      )}
    >
      {children}
    </span>
  );
}

const Label = ({ children }: { children: ReactNode }) => <div className="text-tau-meta text-ink-2 font-medium">{children}</div>;

function Field({ hit, value, placeholder, caret, focus, trailing }: { hit?: string; value: string; placeholder?: string; caret?: boolean; focus?: boolean; trailing?: ReactNode }) {
  return (
    <div data-hit={hit} className={clsx("rounded-tau-sm text-tau-body flex h-[34px] items-center border px-3", focus ? "border-accent" : "border-line-1")}>
      <span className="min-w-0 flex-1 truncate">{value ? <span className="text-ink-1">{value}</span> : <span className="text-ink-3">{placeholder}</span>}</span>
      {caret && <Caret />}
      {trailing}
    </div>
  );
}

/** 下拉选择（Select）：触发框 + 展开的选项列表（文字、右侧对勾） */
/** open 是展开程度（0 收起）：收起后还留一点点（看不见）给光标量位置，见场景里的 keep() */
function Select({
  hit,
  value,
  placeholder,
  open,
  options,
  hover,
  optionHit,
  scroll = 0,
}: {
  hit: string;
  value?: string;
  placeholder: string;
  open: number;
  options: string[];
  hover?: string;
  optionHit: (o: string) => string;
  /** 选项多时列表限高 8 行，scroll 是往下滚的像素（用负 margin 排，外壳量位置才准） */
  scroll?: number;
}) {
  return (
    <div className="relative">
      <Field hit={hit} value={value ?? ""} placeholder={placeholder} focus={open > 0.5} trailing={<ChevronDown className="text-ink-3 size-4" strokeWidth={1.75} />} />
      {open > 0 && (
        <div
          className="bg-surface border-line-1 shadow-float rounded-tau-lg absolute top-full right-0 left-0 z-[5] mt-1 overflow-hidden border p-[6px]"
          style={{ ...fade(open), maxHeight: 8 * 32 + 12 }}
        >
          <div style={{ marginTop: -scroll }} />
          {options.map(o => (
            <div key={o} data-hit={optionHit(o)} className={clsx("text-tau-body rounded-tau-sm flex h-8 items-center px-2.5", hover === o && "bg-hover")}>
              <span className="flex-1">{o}</span>
              {o === value && <Check className="text-accent size-4" strokeWidth={2} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// —— 添加新视图

const VIEW_CARDS: { kind: string; name: string; icon: LucideIcon }[] = [
  { kind: "table", name: "表格", icon: Table2 },
  { kind: "gallery", name: "画廊", icon: LayoutGrid },
  { kind: "calendar", name: "日历", icon: CalendarDays },
  { kind: "kanban", name: "看板", icon: SquareKanban },
];

export function ViewTypeDialog({
  t,
  picked,
  field,
  pressed,
}: {
  t: number;
  picked?: string;
  /** 看板的「分组列」、日历的「日期列」 */
  field?: { label: string; placeholder: string; value?: string; open: number; options: string[]; hover?: string };
  pressed?: string;
}) {
  const name = VIEW_CARDS.find(v => v.kind === picked)?.name ?? "";
  return (
    <Dialog
      t={t}
      title="添加新视图"
      width={600}
      footer={
        <>
          <Button>取消</Button>
          <Button primary hit="view-create" pressed={pressed === "view-create"} disabled={!picked || (field && !field.value)}>
            创建
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5 py-1">
        <div className="grid grid-cols-2 gap-3">
          {VIEW_CARDS.map(v => (
            <div
              key={v.kind}
              data-hit={`viewtype:${v.kind}`}
              className={clsx(
                "rounded-tau-md flex flex-col items-center justify-center gap-1.5 border p-5",
                v.kind === picked ? "border-accent bg-accent-soft text-accent-text" : "border-line-1 bg-surface text-ink-2"
              )}
            >
              <v.icon className={clsx("size-8", v.kind === picked && "text-accent")} strokeWidth={1.5} />
              <span className="text-tau-body font-medium">{v.name}</span>
            </div>
          ))}
        </div>
        {picked && (
          <div className="flex flex-col gap-1.5">
            <Label>视图名称</Label>
            <Field value={name} />
          </div>
        )}
        {picked && field && (
          <div className="flex flex-col gap-1.5">
            <Label>{field.label}</Label>
            <Select hit="view-field" value={field.value} placeholder={field.placeholder} open={field.open} options={field.options} hover={field.hover} optionHit={o => `field:${o}`} />
          </div>
        )}
      </div>
    </Dialog>
  );
}
// —— 新建列 + 公式构造器

export const COLUMN_TYPES = ["文本", "数字", "日期", "单选", "多选", "复选框", "链接", "评分", "进度", "公式", "图片", "附件", "富文本"];

export function ColumnDialog({
  t,
  title,
  caret,
  type,
  typeOpen,
  hover,
  typeScroll = 0,
  formula,
  pressed,
}: {
  t: number;
  title: string;
  caret: boolean;
  type: string;
  typeOpen: number;
  hover?: string;
  /** 类型列表往下滚的像素 */
  typeScroll?: number;
  /** 类型是公式时下方的构造器 */
  formula?: ReactNode;
  pressed?: string;
}) {
  return (
    <Dialog
      t={t}
      title="新建列"
      width={formula ? 880 : 400}
      footer={
        <>
          <Button>取消</Button>
          <Button primary hit="col-save" pressed={pressed === "col-save"}>
            保存
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className={clsx("gap-4", formula ? "grid grid-cols-[1fr_1fr_120px]" : "flex flex-col")}>
          <div className="flex flex-col gap-1.5">
            <Label>列标题</Label>
            <Field hit="col-title" value={title} placeholder="请输入列标题" caret={caret} focus={caret} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>列类型</Label>
            <Select hit="col-type" value={type} placeholder="" open={typeOpen} options={COLUMN_TYPES} hover={hover} optionHit={o => `type:${o}`} scroll={typeScroll} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>列宽度</Label>
            <Field value="200" />
          </div>
        </div>
        {formula && (
          <div className="flex flex-col gap-1.5">
            <Label>公式</Label>
            {formula}
          </div>
        )}
      </div>
    </Dialog>
  );
}

export type FormulaState = {
  ai: { text: string; caret: boolean; generating: boolean; pressed?: boolean };
  mode?: "calc" | "if";
  /** menus：三个下拉各自的展开程度（0 收起） */
  calc?: { terms: (string | undefined)[]; op?: string; menus: Partial<Record<"term0" | "term1" | "add", number>>; hover?: string };
  cond?: { col: string; cmp: string; value: string; show: string; otherwise: string; t: number };
  sentence?: string;
  preview?: { head: string[]; rows: (string | number)[][] };
  /** 光标停在哪张意图卡上 */
  hoverIntent?: string;
};

const INTENTS = [
  { key: "calc", glyph: "±", title: "计算", text: "几列或数字之间加减乘除", example: "例：成本 × 数量" },
  { key: "if", glyph: "?", title: "按条件显示", text: "满足某个条件就显示某个值", example: "例：成本大于 500 显示「高」" },
  { key: "concat", glyph: "“", title: "拼接文字", text: "把几列的内容连成一段文字", example: "例：任务 · 状态" },
];

const NUMBER_COLS = ["页数", "已读页数", "评分"];

export function FormulaBuilder({ state }: { state: FormulaState }) {
  const { ai, mode, calc, cond, sentence, preview } = state;
  return (
    <div className="border-line-1 rounded-tau-md flex flex-col border">
      <div className="flex flex-col gap-3.5 p-4">
        <div className={clsx("bg-surface rounded-tau-md flex h-10 items-center gap-2 border pr-1 pl-3", ai.caret ? "border-accent" : "border-line-1")}>
          <Sparkles className="text-ink-3 size-4" strokeWidth={1.75} />
          <span data-hit="ai-input" className="text-tau-body min-w-0 flex-1 truncate">
            {ai.text ? <span className="text-ink-1">{ai.text}</span> : <span className="text-ink-3">用一句话描述，例如：成本乘数量超过 500 就显示「高」</span>}
            {ai.caret && <Caret />}
          </span>
          <span data-hit="ai-generate" className={clsx("bg-accent text-ink-inverse rounded-tau-sm text-tau-sm inline-flex h-8 items-center px-3", (ai.pressed || ai.generating) && "brightness-90")}>
            {ai.generating ? "生成中…" : "生成"}
          </span>
        </div>
        {!mode && (
          <>
            <div className="text-tau-body font-semibold">想算什么？</div>
            <div className="grid grid-cols-3 gap-2.5">
              {INTENTS.map(intent => (
                <div
                  key={intent.key}
                  data-hit={`intent:${intent.key}`}
                  className={clsx("rounded-tau-md flex flex-col items-start gap-1.5 border p-3.5", state.hoverIntent === intent.key ? "border-accent bg-accent-soft" : "border-line-1")}
                >
                  <span className="bg-hover text-accent-text rounded-tau-sm grid size-7 place-items-center font-bold">{intent.glyph}</span>
                  <span className="font-semibold">{intent.title}</span>
                  <span className="text-ink-2 text-tau-sm">{intent.text}</span>
                  <span className="text-ink-3 text-tau-sm">{intent.example}</span>
                </div>
              ))}
            </div>
          </>
        )}
        {mode === "calc" && calc && <CalcStep calc={calc} />}
        {mode === "if" && cond && <IfStep cond={cond} />}
        {sentence && <div className="text-ink-2 text-tau-sm bg-surface-hover rounded-tau-sm px-3 py-2 leading-[1.8]">{sentence}</div>}
      </div>
      {mode && (
        <div className="border-line-1 bg-surface-hover rounded-b-tau-md flex flex-col gap-2 border-t px-4 py-3">
          <div className="text-tau-tiny text-ink-3 font-semibold tracking-[0.03em]">预览 · 前 5 行</div>
          {preview ? (
            <table className="text-tau-sm w-full">
              <thead>
                <tr className="text-ink-3 border-line-1 border-b">
                  {preview.head.map((h, i) => (
                    <th key={h} className={clsx("py-1 font-normal", i === 0 ? "text-left" : "text-right")}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row, r) => (
                  <tr key={r} className="border-line-1 border-b border-dashed">
                    {row.map((cell, i) => (
                      <td key={i} className={clsx("py-1", i === 0 ? "text-left" : "text-right tabular-nums", i === row.length - 1 && "text-ink-1 font-semibold")}>
                        {i === row.length - 1 && typeof cell === "string" ? <Tag value={cell} /> : cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="text-ink-3 text-tau-sm">填完后在这里看结果</div>
          )}
        </div>
      )}
    </div>
  );
}

function ColumnChip({ value, hit, open }: { value?: string; hit: string; open?: boolean }) {
  return (
    <span data-hit={hit} className={clsx("bg-surface rounded-tau-sm relative inline-flex h-8 items-center border", open ? "border-accent" : "border-line-1")}>
      <span className="px-1">
        {value ? (
          <span className="bg-accent-soft text-accent-text rounded-tau-sm text-tau-sm inline-flex h-6 items-center gap-1 pr-1 pl-2">
            {value}
            <X className="size-3" strokeWidth={2} />
          </span>
        ) : (
          <span className="text-ink-3 text-tau-sm px-1.5">选择列</span>
        )}
      </span>
      <span className="border-line-1 text-ink-3 border-l px-2 text-[11px]">▾</span>
    </span>
  );
}

function ColumnMenu({ hover, t }: { hover?: string; t: number }) {
  return (
    <div className="bg-surface border-line-1 shadow-float rounded-tau-lg absolute top-full left-0 z-[6] mt-1 w-[200px] border p-[6px]" style={fade(t)}>
      <div className="text-tau-tiny text-ink-3 px-2.5 pt-1 pb-1">用这一列的值</div>
      {NUMBER_COLS.map(c => (
        <div key={c} data-hit={`pick:${c}`} className={clsx("text-tau-body rounded-tau-sm flex h-[34px] items-center gap-[9px] px-2.5", hover === c && "bg-hover")}>
          <Hash className="text-ink-2 size-[14px]" strokeWidth={1.75} />
          {c}
        </div>
      ))}
      <div className="bg-line-1 mx-1 my-1.5 h-px" />
      <div className="text-tau-body text-ink-2 flex h-[34px] items-center px-2.5">改成计算…</div>
      <div className="text-tau-body text-ink-2 flex h-[34px] items-center px-2.5">改成条件…</div>
    </div>
  );
}

function CalcStep({ calc }: { calc: NonNullable<FormulaState["calc"]> }) {
  const { terms, op, menus, hover } = calc;
  const open = (k: "term0" | "term1" | "add") => menus[k] ?? 0;
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center">
        <span className="font-semibold">计算</span>
        <span className="text-ink-3 text-tau-sm ml-auto">换一种</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="relative">
          <ColumnChip value={terms[0]} hit="term:0" open={open("term0") > 0.5} />
          {open("term0") > 0 && <ColumnMenu hover={hover} t={open("term0")} />}
        </span>
        {op && <span className="border-line-1 bg-surface rounded-tau-sm inline-flex h-8 min-w-10 items-center justify-center border pr-2 pl-2.5 font-semibold">{op}</span>}
        {op && (
          <span className="relative">
            <ColumnChip value={terms[1]} hit="term:1" open={open("term1") > 0.5} />
            {open("term1") > 0 && <ColumnMenu hover={hover} t={open("term1")} />}
          </span>
        )}
        <span className="relative">
          <span data-hit="add-term" className={clsx("text-tau-sm text-ink-2 inline-flex h-7 items-center rounded-[7px] px-2.5", open("add") > 0.5 && "bg-hover")}>
            ＋ 再加一项
          </span>
          {open("add") > 0 && (
            <div className="bg-surface border-line-1 shadow-float rounded-tau-lg absolute top-full left-0 z-[6] mt-1 w-[140px] border p-[6px]" style={fade(open("add"))}>
              {[
                ["+", "加"],
                ["−", "减"],
                ["×", "乘"],
                ["÷", "除"],
              ].map(([sym, name]) => (
                <div key={sym} data-hit={`op:${sym}`} className={clsx("text-tau-body rounded-tau-sm flex h-[34px] items-center gap-[9px] px-2.5", hover === sym && "bg-hover")}>
                  <span className="w-4 text-center font-semibold">{sym}</span>
                  {name}
                </div>
              ))}
            </div>
          )}
        </span>
      </div>
    </div>
  );
}

function IfStep({ cond }: { cond: NonNullable<FormulaState["cond"]> }) {
  const chip = (text: string, accent = false) => (
    <span className={clsx("rounded-tau-sm text-tau-sm inline-flex h-8 items-center border px-2.5", accent ? "border-line-1 bg-surface" : "border-line-1 bg-surface text-ink-1")}>
      {accent ? <span className="bg-accent-soft text-accent-text rounded-tau-sm inline-flex h-6 items-center px-2">{text}</span> : text}
    </span>
  );
  const show = (i: number) => ({ opacity: Math.min(1, Math.max(0, cond.t * 4 - i)) });
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center">
        <span className="font-semibold">按条件显示</span>
        <span className="text-ink-3 text-tau-sm ml-auto">换一种</span>
      </div>
      <div className="border-line-1 rounded-tau-md flex flex-col gap-2 border px-3 py-2.5">
        <span className="text-ink-3 text-tau-sm">情况 1</span>
        <div className="flex items-center gap-1.5" style={show(0)}>
          <span className="text-tau-body text-ink-2 w-[58px]">如果</span>
          {chip(cond.col, true)}
          {chip(cond.cmp)}
          {chip(cond.value)}
        </div>
        <div className="flex items-center gap-1.5" style={show(1)}>
          <span className="text-tau-body text-ink-2 w-[58px]">显示</span>
          {chip(cond.show)}
        </div>
      </div>
      <span className="text-tau-sm text-ink-2 px-2.5" style={show(2)}>
        ＋ 再加一种情况
      </span>
      <div className="flex items-center gap-1.5 px-3" style={show(3)}>
        <span className="text-tau-body text-ink-2">都不满足时显示</span>
        {chip(cond.otherwise)}
      </div>
    </div>
  );
}

/** 表尾汇总菜单（数字列）：无 | 求和、平均、中位数、最小值、最大值 | 计数、非空、空值、去重 | 公式… */
export function AggregateMenu({ t, hover, current }: { t: number; hover?: string; current?: string }) {
  if (t <= 0) return null;
  const groups = [["无"], ["求和", "平均", "中位数", "最小值", "最大值"], ["计数", "非空", "空值", "去重"], ["公式…"]];
  return (
    <div className="bg-surface border-line-1 shadow-float rounded-tau-lg absolute top-full right-0 z-[20] mt-1 w-[180px] border p-[6px]" style={fade(t)}>
      {groups.map((group, g) => (
        <div key={g}>
          {g > 0 && <div className="bg-line-1 mx-1 my-1.5 h-px" />}
          {group.map(item => (
            <div key={item} data-hit={`agg:${item}`} className={clsx("text-tau-body rounded-tau-sm flex h-[34px] items-center gap-[9px] px-2.5", hover === item && "bg-hover")}>
              {item !== "公式…" && (
                <span className={clsx("grid size-[15px] place-items-center rounded-full border", (current ?? "无") === item ? "border-accent" : "border-line-1")}>
                  {(current ?? "无") === item && <span className="bg-accent size-[7px] rounded-full" />}
                </span>
              )}
              {item}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
// —— 列表页（数据库、文章、卡片库）：纸面 + 工具栏 + 卡片网格

function Paper({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1760px] min-w-0 flex-col px-4 pt-1 pb-4">
      <div className="bg-surface shadow-card rounded-tau-lg relative flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
    </div>
  );
}

function Toolbar({ title, summary, children }: { title: string; summary: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-10 flex-none items-center gap-3.5 px-8 pt-5">
      <h1 className="text-tau-title-lg font-semibold tracking-[-0.01em]">{title}</h1>
      <span className="text-tau-meta text-ink-2">{summary}</span>
      <span className="flex-1" />
      {children}
    </div>
  );
}

export type DbCard = { id: string; title: string; meta: string; live?: boolean; appear?: number };

/** 数据库列表：「新建数据库」下拉（空白数据库 / 实时查询），卡片显示行数或「实时查询」 */
export function DatabaseListPage({ items, menu, pressed }: { items: DbCard[]; menu?: { t: number; hover?: string }; pressed?: string }) {
  return (
    <Paper>
      <Toolbar title="数据库" summary={`${items.length} 个数据库 · ${items.filter(i => !i.live).length ? "7 行" : ""}`}>
        <span className="relative">
          <span
            data-hit="db-new"
            className={clsx("bg-accent text-ink-inverse text-tau-meta inline-flex h-[28px] items-center gap-1.5 rounded-[9px] px-[13px] font-[600]", pressed === "db-new" && "brightness-90")}
          >
            <Plus className="size-3.5" strokeWidth={2} />
            新建数据库
            <ChevronDown className="-mr-1 size-3.5" strokeWidth={2} />
          </span>
          {menu && menu.t > 0 && (
            <div className="bg-surface border-line-1 shadow-float rounded-tau-lg absolute top-full right-0 z-[20] mt-1 w-[280px] border p-[6px]" style={fade(menu.t)}>
              {[
                { key: "blank", icon: Table, title: "空白数据库", sub: "自己定义列，手动录入" },
                { key: "live", icon: Radio, title: "实时查询", sub: "从卡片、待办、日记等汇总，随原文更新" },
              ].map(item => (
                <div key={item.key} data-hit={`db-new:${item.key}`} className={clsx("rounded-tau-sm flex items-start gap-[9px] px-2.5 py-2", menu.hover === item.key && "bg-hover")}>
                  <item.icon className="text-ink-2 mt-0.5 size-4" strokeWidth={1.75} />
                  <span className="flex flex-col">
                    <span className="text-tau-body text-ink-1">{item.title}</span>
                    <span className="text-ink-3 text-[11.5px]">{item.sub}</span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </span>
      </Toolbar>
      <div className="px-8 pt-6">
        <div className="mb-3 flex items-baseline gap-2">
          <span className="text-[16px] font-semibold">全部</span>
        </div>
        <div className="grid grid-cols-4 gap-3">
          {items.map(item => (
            <div
              key={item.id}
              data-hit={`db:${item.id}`}
              className={clsx("border-line-1 flex items-center gap-3 rounded-[var(--tau-radius-md)] border px-4 pt-3.5 pb-[13px]", pressed === `db:${item.id}` && "shadow-lift")}
              style={{ opacity: item.appear ?? 1 }}
            >
              <span className="grid size-8 place-items-center rounded-[10px] bg-[rgba(111,83,150,0.13)] text-[#6f5396]">
                {item.live ? <Radio className="size-4" strokeWidth={1.75} /> : <Table className="size-4" strokeWidth={1.75} />}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-[14.5px] font-semibold">{item.title}</span>
                <span className="text-ink-3 text-[11.5px]">{item.meta}</span>
              </span>
            </div>
          ))}
        </div>
      </div>
    </Paper>
  );
}

const SOURCES: { name: string; icon: LucideIcon; hint: string }[] = [
  { name: "卡片", icon: StickyNote, hint: "标题、标签、字数、更新时间" },
  { name: "文章", icon: BookOpen, hint: "标题、标签、字数、置顶" },
  { name: "项目文档", icon: FileText, hint: "标题、所属项目、类型" },
  { name: "项目", icon: Folder, hint: "标题、归档、根文档数" },
  { name: "待办", icon: SquareCheck, hint: "待办、完成、截止日期、清单" },
  { name: "日程", icon: Calendar, hint: "日程、开始、结束、全天" },
  { name: "日记", icon: NotebookPen, hint: "日期、标签、字数" },
  { name: "白板", icon: PenTool, hint: "标题、标签、页数" },
];

export function LiveQueryDialog({ t, text, caret, pressed }: { t: number; text: string; caret: boolean; pressed?: string }) {
  return (
    <Dialog
      t={t}
      title="新建实时查询"
      width={720}
      left={<span className="text-ink-3 mr-auto text-[12px]">{text ? "AI 会在打开的数据库里编写查询，写完即保存。" : "结果随原内容自动更新，只能查看。"}</span>}
      footer={
        <>
          <span className="text-tau-meta text-ink-2 inline-flex h-[28px] items-center px-[13px]">写代码</span>
          <Button primary hit="live-generate" pressed={pressed === "live-generate"}>
            {text ? "生成并打开" : "创建"}
          </Button>
        </>
      }
    >
      <div
        data-hit="live-input"
        className="flex h-[46px] items-center gap-2.5 rounded-[11px] px-3.5"
        style={{ boxShadow: text || caret ? "inset 0 0 0 1.5px var(--tau-accent)" : "inset 0 0 0 1px var(--tau-line-1)" }}
      >
        <Sparkles className="text-accent-text size-[15px]" strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate text-[13px]">{text ? <span className="text-ink-1">{text}</span> : <span className="text-ink-3">描述你想看的数据，AI 写好查询</span>}</span>
        {caret && <Caret />}
      </div>
      <div className="text-ink-3 mt-[18px] mb-2 text-[12px]">或者从一个来源开始</div>
      <div className="grid grid-cols-3 gap-2">
        {SOURCES.map(source => (
          <div key={source.name} className="flex gap-2.5 rounded-[10px] px-3 py-2.5 shadow-[inset_0_0_0_1px_var(--tau-line-1)]">
            <source.icon className="text-ink-2 mt-0.5 size-[15px]" strokeWidth={1.75} />
            <span className="flex min-w-0 flex-col">
              <span className="text-[13px] font-medium">{source.name}</span>
              <span className="text-ink-3 truncate text-[11.5px]">{source.hint}</span>
            </span>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
// —— 卡片库与新建卡片

export type LibraryCard = { title: string; body: string; tags: string[]; appear?: number };

export function CardLibraryPage({ cards, pressed }: { cards: LibraryCard[]; pressed?: string }) {
  return (
    <Paper>
      <Toolbar
        title="卡片库"
        summary={
          <>
            共 <b className="text-ink-1">{cards.length + 120}</b> 张 · 累计 <b className="text-ink-1">8.6 万</b> 字
          </>
        }
      >
        <span className="border-line-1 bg-surface text-tau-meta text-ink-1 inline-flex h-[28px] items-center gap-1.5 rounded-[9px] border px-[13px]">
          <Import className="size-3.5" strokeWidth={1.75} />
          导入
        </span>
        <span
          data-hit="card-new"
          className={clsx("bg-accent text-ink-inverse text-tau-meta inline-flex h-[28px] items-center gap-1.5 rounded-[9px] px-[13px] font-[600]", pressed === "card-new" && "brightness-90")}
        >
          <Plus className="size-3.5" strokeWidth={2} />
          新建卡片
        </span>
      </Toolbar>
      <div className="grid grid-cols-4 gap-4 px-8 pt-6">
        {cards.map(card => (
          <div
            key={card.title}
            className="bg-surface shadow-paper flex h-[200px] flex-col overflow-hidden rounded-[16px] px-6 pt-5 pb-4"
            style={{ opacity: card.appear ?? 1, transform: `translateY(${(1 - (card.appear ?? 1)) * 16}px)` }}
          >
            <div className="mb-2 flex gap-1.5">
              {card.tags.map(tag => (
                <span key={tag} className="bg-hover text-ink-2 rounded-[5px] px-1.5 text-[11px] leading-[18px]">
                  #{tag}
                </span>
              ))}
            </div>
            <div className="text-ink-1 mb-2 text-[16px] leading-snug font-semibold">{card.title}</div>
            <p className="text-ink-2 line-clamp-3 text-[13px] leading-[1.7]">{card.body}</p>
          </div>
        ))}
      </div>
    </Paper>
  );
}

export function NewCardDialog({ t, text, caret, tags, picker, pressed }: { t: number; text: string; caret: boolean; tags: string[]; picker?: { t: number; hover?: string }; pressed?: string }) {
  return (
    <Dialog
      t={t}
      title="新建卡片"
      width={720}
      footer={
        <>
          <Button>取消</Button>
          <Button primary hit="card-save" pressed={pressed === "card-save"}>
            保存
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div data-hit="card-editor" className="min-h-[200px] text-[16px] leading-[1.8]">
          {text ? <span className="text-ink-1 text-[20px] font-semibold">{text}</span> : <span className="text-ink-3">记录你的想法…</span>}
          {caret && <Caret />}
        </div>
        <div className="relative flex flex-wrap gap-2">
          {tags.map(tag => (
            <span key={tag} className="border-line-1 bg-surface text-tau-meta text-ink-2 inline-flex h-[26px] items-center gap-1 rounded-full border px-2.5">
              {tag}
              <span className="grid size-4 place-items-center rounded-full">
                <X className="size-[11px]" strokeWidth={2} />
              </span>
            </span>
          ))}
          <span data-hit="add-tag" className="border-line-1 bg-surface text-tau-meta text-ink-3 inline-flex h-[26px] items-center gap-1 rounded-full border border-dashed px-2.5">
            <Plus className="size-3.5" strokeWidth={1.75} />
            添加标签
          </span>
          {picker && picker.t > 0 && (
            <div className="bg-surface border-line-1 shadow-float rounded-tau-lg absolute top-full left-0 z-[6] mt-1 w-[280px] border p-1.5" style={fade(picker.t)}>
              <div className="border-line-1 rounded-tau-sm text-tau-body text-ink-3 mb-1 flex h-8 items-center gap-2 border px-2.5">
                <Hash className="size-3.5" strokeWidth={1.75} />
                搜索或新建标签
              </div>
              <div className="text-tau-tiny text-ink-3 px-2 pt-1 pb-0.5">最近用过</div>
              {[
                ["读书", 42],
                ["专注", 18],
                ["写作", 11],
              ].map(([name, count]) => (
                <div key={name} data-hit={`tag:${name}`} className={clsx("text-tau-body flex h-8 items-center gap-2 rounded-[8px] px-2", picker.hover === name && "bg-hover")}>
                  <Hash className="text-ink-3 size-3.5" strokeWidth={1.75} />
                  <span className="flex-1">{name}</span>
                  <span className="text-ink-3 text-tau-sm tabular-nums">{count}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

// —— 文章列表与正文里的「查询数据库」块

export type ArticleItem = { title: string; meta: string; cover: string };

export function ArticleListPage({ items, pressed }: { items: ArticleItem[]; pressed?: string }) {
  return (
    <Paper>
      <Toolbar title="文章" summary={`${items.length + 9} 篇`}>
        <span className="bg-accent text-ink-inverse text-tau-meta inline-flex h-[28px] items-center gap-1.5 rounded-[9px] px-[13px] font-[600]">
          <Plus className="size-3.5" strokeWidth={2} />
          新建文章
        </span>
      </Toolbar>
      <div className="grid grid-cols-4 gap-4 px-8 pt-6">
        {items.map((item, i) => (
          <div
            key={item.title}
            data-hit={`article:${i}`}
            className={clsx("bg-surface shadow-paper flex h-[230px] flex-col overflow-hidden rounded-[16px]", pressed === `article:${i}` && "brightness-[0.98]")}
          >
            <div className="h-[110px]" style={{ backgroundImage: item.cover }} />
            <div className="flex flex-col gap-1.5 px-5 pt-4">
              <span className="text-ink-1 text-[16px] leading-snug font-semibold">{item.title}</span>
              <span className="text-ink-3 text-[12px]">{item.meta}</span>
            </div>
          </div>
        ))}
      </div>
    </Paper>
  );
}

/** 「/」菜单只剩命中的一项（玻璃面板 + 图标块 + 标题） */
export function SlashQueryMenu({ t, pressed }: { t: number; pressed?: boolean }) {
  if (t <= 0) return null;
  return (
    <div
      className="absolute top-full left-0 z-[10] mt-1 min-w-[220px] rounded-[18px] border border-[var(--ed-border-soft,var(--tau-line-1))] bg-[var(--ed-glass-bg,var(--tau-bg-surface))] p-[8px] shadow-[var(--ed-shadow-float,var(--tau-shadow-float))]"
      style={fade(t)}
    >
      <div
        data-hit="slash:query"
        className={clsx(
          "flex items-center gap-[10px] rounded-[12px] px-[10px] py-[6px] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--tau-accent)_25%,transparent)]",
          pressed ? "bg-press" : "bg-selected"
        )}
      >
        <span className="bg-press grid size-[28px] place-items-center rounded-[9px]">
          <Code className="size-4" strokeWidth={1.75} />
        </span>
        <span className="text-[14px] font-medium">查询数据库</span>
      </div>
    </div>
  );
}

export const BLOCK_SOURCES = ["卡片", "文章", "项目文档", "待办", "日程", "日记", "白板"];

/** 正文里的查询块：刚插入时查询为空，编辑区展开、给出「从来源开始」；选了来源后上方是来源名与视图栏，下面是结果表 */
/** chips 给出时（刚选了来源的一小会儿）「从来源开始」仍留着、但看不见，光标量得到刚点的位置 */
export function QueryBlock({ t, source, table, pressed, count, chips = 0 }: { t: number; source?: string; table?: ReactNode; pressed?: string; count: number; chips?: number }) {
  if (t <= 0) return null;
  return (
    <div className="relative py-[1.1em]" style={fade(t)}>
      <div className="border-line-1 flex h-[46px] items-center gap-3 border-b">
        <span className="pl-2 text-[15px] font-semibold">{source ?? "查询"}</span>
        <span className="text-ink-1 text-tau-body inline-flex h-full items-center gap-1.5 font-medium">
          <Table2 className="size-[14px] opacity-80" strokeWidth={1.75} />
          表格
        </span>
        <span className="flex-1" />
        {source && <span className="text-tau-meta text-ink-3">{count} 条</span>}
        <span
          className={clsx(
            "text-tau-meta inline-flex h-[26px] items-center gap-1.5 rounded-[8px] px-2.5",
            !source ? "bg-accent-soft text-accent-text font-medium" : "text-ink-2 shadow-[inset_0_0_0_1px_var(--tau-line-1)]"
          )}
        >
          <Code className="size-[13px]" strokeWidth={1.75} />
          查询
        </span>
      </div>
      {!source || chips > 0 ? (
        <div className={clsx("mt-1 mb-2.5 rounded-[11px] shadow-[inset_0_0_0_1px_var(--tau-line-1)]", source && "absolute opacity-0")}>
          <div className="flex flex-wrap items-center gap-1.5 px-3 py-3">
            <span className="text-ink-3 mr-1 text-[12px]">从来源开始</span>
            {BLOCK_SOURCES.map(name => (
              <span
                key={name}
                data-hit={`source:${name}`}
                className={clsx("inline-flex h-[26px] items-center rounded-[7px] px-2.5 text-[12px] shadow-[inset_0_0_0_1px_var(--tau-line-1)]", pressed === `source:${name}` && "bg-hover")}
              >
                {name}
              </span>
            ))}
          </div>
          <div className="border-line-2 text-tau-meta text-ink-3 flex min-h-[42px] items-center gap-2 border-t pr-2 pl-3">
            <Sparkles className="size-4" strokeWidth={1.75} />
            <span className="flex-1">描述想看什么，AI 帮你写查询。比如「按标签分组统计字数」</span>
            <kbd className="rounded-[4px] px-1 font-mono text-[10.5px] shadow-[inset_0_0_0_1px_var(--tau-line-1)]">⌘ J</kbd>
          </div>
        </div>
      ) : null}
      {source && <div className="max-h-[28rem] overflow-hidden">{table}</div>}
    </div>
  );
}
