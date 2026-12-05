/**
 * 数据库宣传片的弹窗、浮层与辅助页面重建：
 * - 导入为新数据库（ImportNewDatabaseDialog）与拖入文件浮标
 * - 批量改值浮层（BatchEditPopover）
 * - 表头内联建列浮层（InlineColumnCreator）、跨表双向关联弹窗（RelationColumnDialog）、新版公式编辑器（NewFormulaDialog）
 * - 行详情（支持叠开作者行与引用汇总）
 * - 关联内容选择器（ContentLinkPicker）与卡片脉络反查页（CardDetailWithContextPage）
 * - 右侧 AI 对话助手（DbAssistDock：真实 MCP 写表工具卡 + 实时查询试跑工具卡）
 * - ⌘K 全局搜索面板（GlobalSearchModal：命中数据库记录与正文高亮）
 * - 数据库列表、卡片库与新建卡片、文章列表与正文查询块
 */
import type { ReactNode } from "react";
import clsx from "clsx";
import {
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  CircleChevronDown,
  Code,
  FileSpreadsheet,
  Hash,
  Import,
  Link2,
  ListChecks,
  MoreHorizontal,
  Paperclip,
  Pin,
  Plus,
  Radio,
  Search,
  Sigma,
  Sparkles,
  Star,
  StickyNote,
  Table,
  Table2,
  Type,
  Waypoints,
  X,
  type LucideIcon,
} from "lucide-react";
import { ContentLinkChip, RelationChip, Stars, Tag } from "../pages/DatabasePromoPage";
import { DockShell, UserBubble, appear } from "./AssistDock";
import { AI_ASSIST, AI_FORMULA, AUTHOR_DETAIL, BOOKS, CONTENT_LINKS, DB, GLOBAL_SEARCH, LINKED_CARD, LIVE_QUERY, type ShelfBook } from "../../mock/database";

const Caret = () => <i className="bg-accent ml-px inline-block h-[1.1em] w-[1.5px] translate-y-[2px]" />;
const fade = (t: number) => ({ opacity: Math.min(1, Math.max(0, t * 1.4)) });

// —— 对话框基础件

export function Dialog({
  t,
  title,
  subtitle,
  width,
  children,
  footer,
  left,
}: {
  t: number;
  title: string;
  subtitle?: string;
  width: number;
  children: ReactNode;
  footer?: ReactNode;
  left?: ReactNode;
}) {
  if (t <= 0) return null;
  return (
    <div className="absolute inset-0 z-[500] flex items-center justify-center p-8" style={fade(t)}>
      <div className="bg-overlay absolute inset-0 backdrop-blur-[4px]" />
      <div className="bg-surface border-line-1 shadow-float rounded-tau-lg relative flex flex-col border" style={{ width }}>
        <div className="pt-[20px] pr-12 pl-6">
          <div className="text-[16px] font-[650] tracking-[-0.01em]">{title}</div>
          {subtitle && <div className="text-ink-3 text-tau-sm mt-0.5">{subtitle}</div>}
        </div>
        <span data-hit="dialog-close" className="text-ink-3 absolute top-3 right-3 grid size-[28px] place-items-center rounded-[8px]">
          <X className="size-4" strokeWidth={1.75} />
        </span>
        <div className="pt-[12px] pr-[24px] pb-[20px] pl-6">{children}</div>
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
        "text-tau-meta inline-flex h-[30px] items-center gap-1.5 rounded-[9px] px-[14px]",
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

// —— 导入为新数据库（Excel 拖入自动推断列类型）

const IMPORT_COLS = [
  { name: "书名", type: "文本", icon: Type },
  { name: "主题", type: "多选", icon: ListChecks },
  { name: "状态", type: "单选", icon: CircleChevronDown },
  { name: "评分", type: "评分", icon: Star },
  { name: "页数", type: "数字", icon: Hash },
  { name: "已读页数", type: "数字", icon: Hash },
  { name: "阅读计划", type: "日期区间", icon: CalendarDays },
];

export function ImportNewDatabaseDialog({ t, pressed }: { t: number; pressed?: string }) {
  return (
    <Dialog
      t={t}
      title="导入为新数据库"
      subtitle={`来自 ${DB.file} · 8 行 · 7 列 · 已自动推断每列类型`}
      width={860}
      left={<span className="text-ink-3 mr-auto text-[12px]">7 列：文本、多选、单选、评分、数字、日期区间。</span>}
      footer={
        <>
          <Button>取消</Button>
          <Button primary hit="import-confirm" pressed={pressed === "import-confirm"}>
            创建数据库（8 行）
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <Label>名称</Label>
          <div className="border-accent rounded-tau-sm text-tau-body text-ink-1 flex h-[34px] w-[280px] items-center border px-3 font-medium">{DB.title}</div>
          <span className="bg-ok-soft text-ok text-tau-tiny inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-medium">
            <Check className="size-3" strokeWidth={2.5} />
            全部可用
          </span>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="text-tau-sm text-ink-2 font-medium">列与类型（点类型可以改）</div>
          <div className="border-line-1 overflow-hidden rounded-[10px] border">
            <div className="border-line-1 bg-hover/60 grid grid-cols-[1.3fr_1.1fr_0.8fr_0.9fr_0.7fr_0.8fr_1.1fr] border-b">
              {IMPORT_COLS.map(col => (
                <div key={col.name} className="border-line-2 flex flex-col gap-1 border-r px-2.5 py-2 last:border-r-0">
                  <span className="text-tau-sm text-ink-1 font-semibold">{col.name}</span>
                  <span className="bg-surface border-line-1 text-accent-text text-tau-tiny inline-flex w-fit items-center gap-1 rounded-[5px] border px-1.5 py-0.5 font-medium">
                    <col.icon className="size-3" strokeWidth={1.75} />
                    {col.type}
                  </span>
                </div>
              ))}
            </div>
            {BOOKS.slice(0, 4).map(book => (
              <div key={book.id} className="border-line-2 text-tau-sm grid h-9 grid-cols-[1.3fr_1.1fr_0.8fr_0.9fr_0.7fr_0.8fr_1.1fr] items-center border-b last:border-b-0">
                <div className="text-ink-1 truncate px-2.5 font-medium">{book.title}</div>
                <div className="flex gap-1 overflow-hidden px-2">
                  {book.themes.map(th => (
                    <Tag key={th} value={th} compact />
                  ))}
                </div>
                <div className="px-2">
                  <Tag value={book.status} compact />
                </div>
                <div className="px-2">
                  <Stars value={book.rating} size={13} />
                </div>
                <div className="text-ink-1 px-2.5 text-right tabular-nums">{book.pages}</div>
                <div className="text-ink-1 px-2.5 text-right tabular-nums">{book.read}</div>
                <div className="text-ink-2 px-2 text-[12px] tabular-nums">
                  11/{String(book.plan[0]).padStart(2, "0")} → 11/{String(book.plan[1]).padStart(2, "0")}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

/** 拖入列表时的文件浮标 */
export function FileDragBadge({ x, y, t }: { x: number; y: number; t: number }) {
  if (t <= 0) return null;
  return (
    <div
      className="bg-surface border-accent shadow-float pointer-events-none absolute z-[600] flex items-center gap-2.5 rounded-[12px] border-[1.5px] px-3.5 py-2.5"
      style={{ left: x, top: y, opacity: Math.min(1, t * 2) }}
    >
      <span className="bg-ok-soft text-ok grid size-8 place-items-center rounded-[8px]">
        <FileSpreadsheet className="size-4" strokeWidth={1.75} />
      </span>
      <div className="flex flex-col">
        <span className="text-tau-body text-ink-1 font-semibold">{DB.file}</span>
        <span className="text-tau-tiny text-ink-3">松开导入为新数据库</span>
      </div>
    </div>
  );
}

// —— 底部批量改值浮层

export function BatchEditPopover({ t, pickedTag, pressed }: { t: number; pickedTag?: string; pressed?: string }) {
  if (t <= 0) return null;
  return (
    <div className="bg-surface border-line-1 shadow-float rounded-tau-lg absolute bottom-full left-1/2 z-[50] mb-2.5 -ml-[170px] w-[340px] border p-4" style={fade(t)}>
      <div className="mb-3 flex items-center justify-between">
        <span className="text-tau-body text-ink-1 font-semibold">批量改值</span>
        <span className="text-tau-tiny text-ink-3">已选 3 行</span>
      </div>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <Label>要修改的列</Label>
          <div className="border-line-1 rounded-tau-sm text-tau-body text-ink-1 flex h-8 items-center justify-between border px-2.5">
            <span className="flex items-center gap-1.5">
              <ListChecks className="text-ink-2 size-3.5" strokeWidth={1.75} />
              主题
            </span>
            <ChevronDown className="text-ink-3 size-3.5" />
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <Label>修改方式</Label>
          <div className="grid grid-cols-3 gap-1.5 text-[12px]">
            {["替换为", "追加", "移除"].map(mode => (
              <span key={mode} className={clsx("rounded-[7px] border py-1 text-center", mode === "追加" ? "border-accent bg-accent-soft text-accent-text font-medium" : "border-line-1 text-ink-2")}>
                {mode}
              </span>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <Label>新值</Label>
          <div className="border-accent rounded-tau-sm flex h-9 items-center gap-1.5 border px-2.5">
            {pickedTag ? <Tag value={pickedTag} compact /> : <span className="text-ink-3 text-tau-sm">选择标签…</span>}
          </div>
        </div>
        <div className="mt-1 flex justify-end gap-2">
          <Button>取消</Button>
          <Button primary hit="batch-apply" pressed={pressed === "batch-apply"}>
            应用到 3 行
          </Button>
        </div>
      </div>
    </div>
  );
}

// —— 表头内联建列浮层（新版，替代旧 8 行下拉）

const INLINE_GROUPS: { label: string; items: { name: string; icon: LucideIcon; config?: boolean }[] }[] = [
  {
    label: "常见字段",
    items: [
      { name: "文本", icon: Type },
      { name: "数字", icon: Hash },
      { name: "单选", icon: CircleChevronDown },
      { name: "多选", icon: ListChecks },
      { name: "日期", icon: CalendarDays },
      { name: "评分", icon: Star },
    ],
  },
  {
    label: "计算与关联",
    items: [
      { name: "关联", icon: Link2, config: true },
      { name: "引用", icon: ArrowUpRight, config: true },
      { name: "公式", icon: Sigma, config: true },
      { name: "关联内容", icon: Paperclip },
    ],
  },
];

export function InlineColumnCreator({ t, title, hover, pressed }: { t: number; title: string; hover?: string; pressed?: string }) {
  if (t <= 0) return null;
  return (
    <div className="bg-surface border-line-1 shadow-float rounded-tau-lg absolute top-full right-0 z-[60] mt-1.5 w-[310px] border p-3" style={fade(t)}>
      <div className="bg-surface ring-accent mb-2.5 flex h-[34px] items-center rounded-[8px] px-2.5 ring-[1.5px] ring-inset">
        <span className="text-tau-body truncate">{title ? <span className="text-ink-1">{title}</span> : <span className="text-ink-3">输入列名，回车快速创建</span>}</span>
        <Caret />
      </div>
      <div className="flex flex-col gap-2">
        {INLINE_GROUPS.map(group => (
          <div key={group.label}>
            <div className="text-ink-3 mb-1 px-0.5 text-[11.5px]">{group.label}</div>
            <div className="grid grid-cols-2 gap-1">
              {group.items.map(item => (
                <div
                  key={item.name}
                  data-hit={`inline-type:${item.name}`}
                  className={clsx(
                    "rounded-tau-sm flex h-8 items-center gap-2 px-2 text-[13px]",
                    hover === item.name || pressed === `inline-type:${item.name}` ? "bg-accent-soft text-accent-text font-medium" : "text-ink-1"
                  )}
                >
                  <item.icon className="size-3.5 shrink-0 opacity-80" strokeWidth={1.75} />
                  <span className="flex-1 truncate">{item.name}</span>
                  {item.config && <ArrowRight className="size-3 opacity-50" />}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// —— 新建列：跨表双向关联弹窗

export function RelationColumnDialog({ t, pressed }: { t: number; pressed?: string }) {
  return (
    <Dialog
      t={t}
      title="新建列 · 关联"
      width={520}
      footer={
        <>
          <Button>取消</Button>
          <Button primary hit="rel-save" pressed={pressed === "rel-save"}>
            保存
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label>列标题</Label>
          <div className="border-line-1 rounded-tau-sm text-tau-body text-ink-1 flex h-[34px] items-center border px-3 font-medium">作者</div>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label>关联到数据库</Label>
          <div className="border-accent bg-accent-soft/30 rounded-tau-sm text-tau-body text-ink-1 flex h-[36px] items-center justify-between border px-3">
            <span className="flex items-center gap-2 font-medium">
              <Table2 className="text-accent size-4" strokeWidth={1.75} />
              {DB.authors}
            </span>
            <Check className="text-accent size-4" strokeWidth={2} />
          </div>
        </div>
        <div className="border-line-1 bg-hover/50 flex items-center justify-between rounded-[10px] border px-3.5 py-2.5">
          <div>
            <div className="text-tau-body text-ink-1 font-medium">在「{DB.authors}」中也显示</div>
            <div className="text-tau-tiny text-ink-3 mt-0.5">开启双向同步，自动新增反向关联列并支持引用汇总</div>
          </div>
          <span className="bg-accent inline-flex h-5 w-9 items-center justify-end rounded-full p-0.5">
            <span className="bg-surface size-4 rounded-full shadow-xs" />
          </span>
        </div>
      </div>
    </Dialog>
  );
}

// —— 新版公式编辑器（AI 一句话生成 + 字段芯片高亮 + 实时前 5 行预览）

export function NewFormulaDialog({
  t,
  prompt,
  caret,
  generating,
  tokenCount,
  showPreview,
  pressed,
}: {
  t: number;
  prompt: string;
  caret: boolean;
  generating: boolean;
  tokenCount: number;
  showPreview: boolean;
  pressed?: string;
}) {
  const previewRows = BOOKS.slice(0, 5).map(b => ({
    title: b.title,
    read: b.read,
    pages: b.pages,
    result: b.read <= 0 ? "待读" : `${Math.round((b.read / b.pages) * 100)}%`,
  }));

  return (
    <Dialog
      t={t}
      title="新建列 · 公式"
      width={840}
      footer={
        <>
          <Button>取消</Button>
          <Button primary hit="formula-save" pressed={pressed === "formula-save"}>
            保存
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <div className="flex items-center gap-3">
          <div className="flex flex-1 flex-col gap-1">
            <Label>列标题</Label>
            <div className="border-line-1 rounded-tau-sm text-tau-body text-ink-1 flex h-[34px] items-center border px-3 font-medium">{AI_FORMULA.title}</div>
          </div>
          <div className="flex w-[180px] flex-col gap-1">
            <Label>列类型</Label>
            <div className="border-line-1 bg-accent-soft/40 text-accent-text rounded-tau-sm text-tau-body flex h-[34px] items-center gap-1.5 border px-3 font-medium">
              <Sigma className="size-3.5" strokeWidth={2} />
              公式
            </div>
          </div>
        </div>

        {/* AI 一句话描述栏 */}
        <div className={clsx("bg-surface rounded-tau-md flex h-10 items-center gap-2 border pr-1 pl-3", caret ? "border-accent" : "border-line-1")}>
          <Sparkles className="text-accent size-4 shrink-0" strokeWidth={1.75} />
          <span data-hit="ai-input" className="text-tau-body min-w-0 flex-1 truncate">
            {prompt ? <span className="text-ink-1">{prompt}</span> : <span className="text-ink-3">用一句话描述公式，例如：算阅读进度百分比，没开始显示待读</span>}
            {caret && <Caret />}
          </span>
          <span
            data-hit="ai-generate"
            className={clsx(
              "bg-accent text-ink-inverse rounded-tau-sm text-tau-sm inline-flex h-8 shrink-0 items-center gap-1.5 px-3 font-medium",
              (pressed === "ai-generate" || generating) && "brightness-90"
            )}
          >
            {generating ? "生成中…" : "生成"}
          </span>
        </div>

        {/* 芯片高亮公式编辑框 */}
        <div className="border-line-1 rounded-tau-md flex flex-col overflow-hidden border">
          <div className="border-line-2 bg-hover/40 flex items-center gap-2 border-b px-3 py-2 text-[12px]">
            <span className="text-ink-3">常用模板：</span>
            {["阅读进度", "剩余天数", "逾期预警", "状态拼接"].map((tpl, i) => (
              <span
                key={tpl}
                className={clsx("rounded-full border px-2.5 py-0.5", i === 0 && tokenCount > 0 ? "border-accent bg-accent-soft text-accent-text font-medium" : "border-line-1 bg-surface text-ink-2")}
              >
                {tpl}
              </span>
            ))}
          </div>
          <div className="font-tau-mono min-h-[76px] p-3.5 text-[13.5px] leading-[1.9]">
            {tokenCount > 0 ? (
              <div className="flex flex-wrap items-center gap-y-1">
                {AI_FORMULA.tokens.slice(0, tokenCount).map((tok, i) => {
                  if (tok.kind === "field") {
                    return (
                      <span key={i} className="bg-accent-soft text-accent-text border-accent/30 font-tau mx-0.5 inline-flex h-[22px] items-center rounded-[5px] border px-1.5 text-[12px] font-medium">
                        {tok.text}
                      </span>
                    );
                  }
                  if (tok.kind === "fn") {
                    return (
                      <span key={i} className="text-info font-semibold">
                        {tok.text}
                      </span>
                    );
                  }
                  if (tok.kind === "str") {
                    return (
                      <span key={i} className="text-ok">
                        {tok.text}
                      </span>
                    );
                  }
                  return (
                    <span key={i} className="text-ink-1 whitespace-pre">
                      {tok.text}
                    </span>
                  );
                })}
              </div>
            ) : (
              <span className="text-ink-3 font-tau text-tau-sm">输入公式，支持键入 [列名] 联想补全，或用上方 AI 一句话生成…</span>
            )}
          </div>
          <div className="border-line-2 text-ink-3 flex items-center justify-between border-t px-3 py-1.5 text-[11.5px]">
            <span>支持键入 [列名] 联想补全，只发送列结构不发送表内数据</span>
            <span className="text-ok font-medium">{showPreview ? "输出：文本" : ""}</span>
          </div>
        </div>

        {/* 预览 · 前 5 行 */}
        <div className="border-line-1 bg-hover/40 rounded-tau-md border px-4 py-3">
          <div className="text-tau-tiny text-ink-3 mb-2 font-semibold">预览 · 前 5 行</div>
          {showPreview ? (
            <table className="text-tau-sm w-full">
              <thead>
                <tr className="text-ink-3 border-line-1 border-b">
                  <th className="py-1 text-left font-normal">书名</th>
                  <th className="py-1 text-right font-normal">已读页数</th>
                  <th className="py-1 text-right font-normal">页数</th>
                  <th className="py-1 text-right font-normal">结果</th>
                </tr>
              </thead>
              <tbody>
                {previewRows.map(r => (
                  <tr key={r.title} className="border-line-2 border-b border-dashed last:border-b-0">
                    <td className="text-ink-1 py-1 font-medium">{r.title}</td>
                    <td className="text-ink-2 py-1 text-right tabular-nums">{r.read}</td>
                    <td className="text-ink-2 py-1 text-right tabular-nums">{r.pages}</td>
                    <td className="text-accent-text py-1 text-right font-semibold tabular-nums">{r.result}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="text-ink-3 text-tau-sm py-2">填完后在这里看结果</div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

// —— 行详情弹窗（左正文 + 右属性；支持点击作者叠开「作者库」与引用汇总）

export function RowDetailModal({ t, book, stackedAuthor, highlightKeyword, pressed }: { t: number; book: ShelfBook; stackedAuthor: number; highlightKeyword?: string; pressed?: string }) {
  if (t <= 0) return null;
  const links = book.links ?? CONTENT_LINKS;
  const noteText = book.note ?? "";

  const renderNote = () => {
    if (!highlightKeyword || !noteText.includes(highlightKeyword)) return noteText;
    const [before, after] = noteText.split(highlightKeyword);
    return (
      <>
        {before}
        <mark className="bg-warn-soft text-ink-1 rounded-[4px] px-1 font-medium">{highlightKeyword}</mark>
        {after}
      </>
    );
  };

  return (
    <div className="absolute inset-0 z-[500] flex items-center justify-center p-8" style={fade(t)}>
      <div className="bg-overlay absolute inset-0 backdrop-blur-[4px]" />
      <div className="bg-surface border-line-1 shadow-float rounded-tau-lg relative flex h-[620px] w-[960px] flex-col overflow-hidden border">
        {/* 顶栏 */}
        <div className="border-line-2 flex h-12 shrink-0 items-center gap-2 border-b px-5">
          {stackedAuthor > 0.5 ? (
            <>
              <span className="text-accent-text text-tau-meta inline-flex items-center gap-1 font-medium">
                <ChevronLeft className="size-4" />
                返回 · {book.title}
              </span>
              <span className="text-ink-3 text-tau-tiny">/ {DB.authors}</span>
            </>
          ) : (
            <>
              <Table2 className="text-ink-3 size-4" strokeWidth={1.75} />
              <span className="text-tau-meta text-ink-2">{DB.title}</span>
              <span className="text-ink-3 text-tau-tiny">· 第 1 / 8 条</span>
            </>
          )}
          <span className="flex-1" />
          <span data-hit="detail-close" className={clsx("text-ink-3 grid size-7 place-items-center rounded-[7px]", pressed === "detail-close" && "bg-hover")}>
            <X className="size-4" strokeWidth={1.75} />
          </span>
        </div>

        {/* 内容区：原行双栏 或 叠开的作者库详情 */}
        {stackedAuthor > 0.5 ? (
          <div className="flex flex-1 flex-col gap-5 p-8" style={{ opacity: Math.min(1, stackedAuthor * 1.5) }}>
            <div className="flex items-center gap-3">
              <span className="bg-accent-soft text-accent-text grid size-11 place-items-center rounded-[12px] text-[18px] font-bold">卡</span>
              <div>
                <div className="text-ink-1 text-[22px] font-bold">{AUTHOR_DETAIL.name}</div>
                <div className="text-ink-3 text-tau-sm">{AUTHOR_DETAIL.field}</div>
              </div>
              <span className="border-line-1 text-tau-tiny text-ink-2 ml-auto inline-flex items-center gap-1 rounded-[7px] border px-2.5 py-1">
                在「{DB.authors}」中打开
                <ArrowUpRight className="size-3.5" />
              </span>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="border-line-1 bg-hover/40 rounded-tau-md border p-4">
                <div className="text-ink-3 text-tau-tiny flex items-center gap-1.5">
                  <ArrowUpRight className="text-accent size-3.5" />
                  引用 · 平均评分（来自阅读与学习库）
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-ink-1 text-[28px] font-bold tabular-nums">{AUTHOR_DETAIL.avgRating}</span>
                  <Stars value={5} size={15} />
                </div>
              </div>
              <div className="border-line-1 bg-hover/40 rounded-tau-md border p-4">
                <div className="text-ink-3 text-tau-tiny flex items-center gap-1.5">
                  <ArrowUpRight className="text-accent size-3.5" />
                  引用 · 总页数（来自阅读与学习库）
                </div>
                <div className="mt-2 flex items-baseline gap-1.5">
                  <span className="text-ink-1 text-[28px] font-bold tabular-nums">{AUTHOR_DETAIL.totalPages}</span>
                  <span className="text-ink-3 text-tau-sm">页</span>
                </div>
              </div>
            </div>

            <div className="border-line-1 rounded-tau-md border p-4">
              <div className="text-ink-2 text-tau-meta mb-2.5 flex items-center gap-1.5 font-medium">
                <Link2 className="text-accent size-3.5" />
                反向关联 · {DB.title}（双向自动同步）
              </div>
              <div className="flex flex-col gap-2">
                {AUTHOR_DETAIL.books.map(title => (
                  <div key={title} className="border-line-2 bg-surface flex items-center justify-between rounded-[8px] border px-3.5 py-2.5">
                    <span className="text-ink-1 text-tau-body font-medium">{title}</span>
                    <Tag value={title === "深度工作" ? "在读" : "读完"} compact />
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-[1.25fr_0.95fr]">
            {/* 左侧完整行内正文 */}
            <div className="border-line-2 flex flex-col gap-4 border-r p-7">
              <h2 className="text-ink-1 text-[24px] font-bold tracking-[-0.015em]">{book.title}</h2>
              <div className="text-ink-3 text-tau-tiny">行内正文 · 支持完整 Markdown 与全局全文检索</div>
              <p className="text-ink-1 text-[15px] leading-[1.85]">{renderNote()}</p>
              <div className="border-accent/40 bg-accent-soft/35 text-ink-2 rounded-[10px] border-l-[3px] px-4 py-3 text-[13.5px] leading-[1.75]">
                实践清单：每天上午 9:00–11:00 关闭即时消息，把完整段落直接沉淀到卡片库，再在「相关资料」中与本书关联。
              </div>
            </div>

            {/* 右侧属性栏 */}
            <div className="bg-hover/25 flex flex-col gap-3.5 p-6 text-[13px]">
              <PropRow label="作者（关联）">
                <RelationChip label={book.author} hit="detail-author" pressed={pressed === "detail-author"} />
              </PropRow>
              <PropRow label="状态">
                <Tag value={book.status} compact />
              </PropRow>
              <PropRow label="主题">
                <div className="flex flex-wrap gap-1">
                  {book.themes.map(th => (
                    <Tag key={th} value={th} compact />
                  ))}
                </div>
              </PropRow>
              <PropRow label="阅读进度">
                <span className="text-accent-text font-semibold tabular-nums">{Math.round((book.read / book.pages) * 100)}%</span>
              </PropRow>
              <PropRow label="评分">
                <Stars value={book.rating} size={14} />
              </PropRow>
              <div className="border-line-2 mt-1 border-t pt-3">
                <div className="text-ink-3 text-tau-tiny mb-2">关联内容（点击直达原文）</div>
                <div className="flex flex-col gap-1.5">
                  {links.map(item => (
                    <ContentLinkChip key={item.id} item={item} />
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function PropRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-ink-3 text-tau-sm shrink-0">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

// —— 关联内容选择器（挂在单元格下方）

export function ContentLinkPicker({ t, selectedIds, pressed }: { t: number; selectedIds: string[]; pressed?: string }) {
  if (t <= 0) return null;
  return (
    <div className="bg-surface border-line-1 shadow-float rounded-tau-lg absolute top-full right-0 z-[70] mt-1 w-[310px] border p-2.5" style={fade(t)}>
      <div className="border-line-1 text-tau-sm text-ink-3 mb-2 flex h-8 items-center gap-2 rounded-[7px] border px-2.5">
        <Search className="size-3.5" />
        搜索卡片、文章、白板、PDF…
      </div>
      <div className="mb-2 flex gap-1 text-[11px]">
        {["全部", "PDF", "白板", "卡片", "文章"].map((k, i) => (
          <span key={k} className={clsx("rounded-full px-2 py-0.5", i === 0 ? "bg-accent-soft text-accent-text font-medium" : "bg-hover text-ink-3")}>
            {k}
          </span>
        ))}
      </div>
      <div className="flex flex-col gap-1">
        {CONTENT_LINKS.map(item => {
          const picked = selectedIds.includes(item.id);
          return (
            <div key={item.id} className={clsx("rounded-[7px] flex items-center justify-between px-2 py-1.5", picked && "bg-accent-soft/50")}>
              <ContentLinkChip item={item} />
              <span className={clsx("grid size-4 place-items-center rounded-[4px] border", picked ? "border-accent bg-accent text-ink-inverse" : "border-line-1")}>
                {picked && <Check className="size-3" strokeWidth={2.5} />}
              </span>
            </div>
          );
        })}
      </div>
      <div className="border-line-2 mt-2 flex justify-end border-t pt-2">
        <Button primary hit="pick-links-done" pressed={pressed === "pick-links-done"}>
          确认关联（3 项）
        </Button>
      </div>
    </div>
  );
}

// —— 真实卡片详情页 + 元信息行「1 处关联」脉络浮层（严格对齐 CardDetailView + ContextBadge + ContextPopoverContent）

function RealCardTag({ children }: { children: ReactNode }) {
  return <span className="text-tau-sm border-line-1 bg-surface text-ink-2 inline-flex h-[22px] max-w-full items-center gap-1.5 rounded-full border px-[9px] leading-none">{children}</span>;
}

export function CardDetailWithContextPage({ contextOpen, pressed }: { contextOpen: number; pressed?: string }) {
  return (
    <Paper>
      <div className="my-4 min-h-0 flex-1 overflow-hidden">
        <div className="grid grid-cols-[1fr_minmax(0,680px)_1fr] items-start px-[26px] pt-8 pb-8">
          <article className="col-start-2 min-w-0">
            {/* 卡头元信息行：时间 · 字数 · 「1 处关联」脉络入口 · AI 洞见 · 更多 */}
            <div className="mb-6 flex items-center gap-2.5">
              <span className="text-tau-meta text-ink-3 min-w-0 truncate tabular-nums">
                创建于 {LINKED_CARD.created} · 最后修改 刚刚 · {LINKED_CARD.words} 字
              </span>

              <div className="relative shrink-0">
                <span
                  data-hit="context-toggle"
                  className={clsx(
                    "text-tau-meta inline-flex h-[24px] shrink-0 items-center gap-[5px] rounded-full px-2 tabular-nums transition-colors",
                    contextOpen > 0.5 || pressed === "context-toggle" ? "bg-hover text-ink-1 font-medium" : "text-ink-2"
                  )}
                >
                  <Waypoints className="size-[13px]" strokeWidth={1.75} />1 处关联
                </span>

                {/* 真实 ContextPopoverContent 浮层（380px，分区标题「被使用」+ 单行 UsageLine） */}
                {contextOpen > 0 && (
                  <div className="bg-surface border-line-1 shadow-float rounded-tau-lg absolute top-full right-0 z-[60] mt-1.5 w-[380px] border p-2" style={fade(contextOpen)}>
                    <section>
                      <h5 className="text-ink-3 mx-2.5 mt-1 mb-1 text-[12px] font-normal">被使用</h5>
                      <div
                        data-hit="context-usage:deep"
                        className={clsx("rounded-tau-sm block w-full min-w-0 px-2.5 py-[7px] text-left transition-colors", pressed === "context-usage:deep" ? "bg-accent-soft" : "bg-hover/65")}
                      >
                        <span className="text-ink-3 flex min-w-0 items-center gap-1.5 text-[12px]">
                          <Table2 className="size-[13px] shrink-0" strokeWidth={1.75} />
                          <b className="text-ink-2 min-w-0 truncate font-medium">{LINKED_CARD.usage.rowTitle}</b>
                          <span className="shrink-0">{LINKED_CARD.usage.meta}</span>
                        </span>
                      </div>
                    </section>
                  </div>
                )}
              </div>

              <span className="text-tau-meta text-ink-2 inline-flex h-[24px] shrink-0 items-center gap-[5px] rounded-full px-2">
                <Sparkles className="size-[13px]" strokeWidth={1.75} />
                AI 洞见
              </span>

              <span className="ml-auto flex items-center gap-1">
                <span className="text-ink-3 grid size-[26px] place-items-center">
                  <MoreHorizontal className="size-4" strokeWidth={1.75} />
                </span>
              </span>
            </div>

            {/* 正文区（真实卡片没有独立标题字段，全篇即正文段落） */}
            <div className="flex flex-col gap-4">
              {LINKED_CARD.body.map((p, i) => (
                <p key={i} className="text-ink-1 text-[16px] leading-[1.85]">
                  {p}
                </p>
              ))}
            </div>

            {/* 底部标签行 */}
            <div className="border-line-2 mt-[34px] flex flex-wrap items-center gap-1.5 border-t pt-[18px]">
              {LINKED_CARD.tags.map(tag => (
                <RealCardTag key={tag}>{tag}</RealCardTag>
              ))}
              <RealCardTag>
                <Plus className="size-3" strokeWidth={2} />
                添加标签
              </RealCardTag>
            </div>
          </article>
        </div>
      </div>
    </Paper>
  );
}

// —— 右侧 AI 对话助手（真实 MCP 工具渲染卡：upsert_data_table_rows + create_query_database）

export function DbAssistDock({
  open,
  draft,
  sent,
  tool1,
  tool2,
  reply,
  pressed,
}: {
  open: number;
  draft: string;
  sent: number;
  /** 0 未出现，(0,1) 运行中，1 完成 */
  tool1: number;
  tool2: number;
  reply: number;
  pressed?: string;
}) {
  if (open <= 0) return null;
  return (
    <DockShell open={open} title={AI_ASSIST.title} model={AI_ASSIST.model} draft={sent > 0 ? "" : draft}>
      {sent > 0 && <UserBubble text={AI_ASSIST.prompt} t={sent} />}
      <div className="flex flex-col gap-2.5 pt-2">
        {tool1 > 0 && (
          <div className="border-line-1 bg-surface rounded-[12px] border p-3" style={appear(Math.min(1, tool1 * 3))}>
            <div className="flex items-center gap-2">
              <span className={clsx("grid size-5 place-items-center rounded-full", tool1 >= 1 ? "bg-ok-soft text-ok" : "bg-accent-soft text-accent")}>
                {tool1 >= 1 ? <Check className="size-3" strokeWidth={2.5} /> : <Sparkles className="size-3" />}
              </span>
              <span className="text-tau-sm text-ink-1 font-semibold">已更新「{DB.title}」</span>
              <span className="bg-ok-soft text-ok text-tau-tiny ml-auto rounded-full px-2 py-0.5 font-medium">新增 2 行</span>
            </div>
            {tool1 >= 1 && (
              <div className="mt-2 flex flex-col gap-1.5 pl-7">
                {AI_ASSIST.addedBooks.map(b => (
                  <div key={b.id} className="bg-hover/60 flex items-center justify-between rounded-[7px] px-2.5 py-1.5 text-[12px]">
                    <span className="text-ink-1 font-medium">{b.title}</span>
                    <Tag value={b.status} compact />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tool2 > 0 && (
          <div className="border-line-1 bg-surface rounded-[12px] border p-3" style={appear(Math.min(1, tool2 * 3))}>
            <div className="flex items-center gap-2">
              <span className={clsx("grid size-5 place-items-center rounded-full", tool2 >= 1 ? "bg-ok-soft text-ok" : "bg-accent-soft text-accent")}>
                {tool2 >= 1 ? <Check className="size-3" strokeWidth={2.5} /> : <Radio className="size-3" />}
              </span>
              <span className="text-tau-sm text-ink-1 font-semibold">已创建实时查询「{DB.query}」</span>
            </div>
            <div className="mt-1.5 flex items-center gap-1.5 pl-7">
              <span className="bg-accent-soft text-accent-text text-tau-tiny rounded-full px-2 py-0.5 font-semibold">JavaScript</span>
              <span className="bg-ok-soft text-ok text-tau-tiny rounded-full px-2 py-0.5 font-medium">已验证 · 5 行</span>
              <span className="text-ink-3 text-tau-tiny">跨源：卡片 + 文章</span>
            </div>
            {tool2 >= 1 && (
              <div className="mt-2.5 pl-7">
                <div className="bg-hover/60 font-tau-mono text-ink-2 mb-2 rounded-[7px] px-2.5 py-1.5 text-[10.5px] leading-[1.55]">
                  {LIVE_QUERY.code.slice(0, 4).map((line, i) => (
                    <div key={i} className="truncate">
                      {line}
                    </div>
                  ))}
                </div>
                <span
                  data-hit="tool-open-query"
                  className={clsx("bg-accent text-ink-inverse text-tau-tiny inline-flex h-7 items-center gap-1 rounded-[7px] px-3 font-semibold", pressed === "tool-open-query" && "brightness-90")}
                >
                  打开查询
                  <ArrowUpRight className="size-3.5" />
                </span>
              </div>
            )}
          </div>
        )}

        {reply > 0 && (
          <p className="text-tau-body text-ink-1 leading-[1.65]" style={appear(reply)}>
            {AI_ASSIST.reply}
          </p>
        )}
      </div>
    </DockShell>
  );
}

// —— ⌘K 全局全文搜索浮层（FTS5 命中数据库记录与正文）

export function GlobalSearchModal({ t, query, showHits, pressed }: { t: number; query: string; showHits: boolean; pressed?: string }) {
  if (t <= 0) return null;
  return (
    <div className="absolute inset-0 z-[550] flex items-start justify-center pt-[130px]" style={fade(t)}>
      <div className="bg-overlay absolute inset-0 backdrop-blur-[4px]" />
      <div className="bg-surface border-line-1 shadow-float rounded-tau-lg relative flex w-[680px] flex-col overflow-hidden border">
        <div className="border-line-2 flex h-[54px] items-center gap-3 border-b px-4">
          <Search className="text-accent size-[18px] shrink-0" strokeWidth={2} />
          <span className="text-ink-1 flex-1 text-[16px]">
            {query ? query : <span className="text-ink-3">搜索名称、正文或数据库记录…</span>}
            <Caret />
          </span>
          <kbd className="border-line-1 text-ink-3 rounded-[6px] border px-2 py-0.5 font-mono text-[11px]">⌘K</kbd>
        </div>

        <div className="border-line-2 flex items-center gap-1.5 border-b px-4 py-2 text-[12px]">
          {["全部", "数据库", "卡片", "文章", "白板"].map((scope, i) => (
            <span key={scope} className={clsx("rounded-full px-2.5 py-0.5", i === 0 ? "bg-accent-soft text-accent-text font-medium" : "bg-hover text-ink-3")}>
              {scope}
            </span>
          ))}
        </div>

        <div className="flex flex-col gap-1 p-2.5">
          {showHits ? (
            GLOBAL_SEARCH.hits.map((hit, i) => (
              <div
                key={hit.id}
                data-hit={`search-hit:${hit.id}`}
                className={clsx("rounded-[10px] flex items-center gap-3 px-3.5 py-3", i === 0 || pressed === `search-hit:${hit.id}` ? "bg-accent-soft/75 ring-accent/30 ring-1" : "")}
              >
                <span className={clsx("grid size-9 shrink-0 place-items-center rounded-[9px]", hit.isDbRow ? "bg-accent text-ink-inverse" : "bg-hover text-ink-2")}>
                  {hit.isDbRow ? <Table2 className="size-4" strokeWidth={1.75} /> : <StickyNote className="size-4" strokeWidth={1.75} />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-ink-1 text-[14.5px] font-semibold">{hit.title}</span>
                    <span className={clsx("rounded-full px-2 py-0.5 text-[11px] font-medium", hit.isDbRow ? "bg-surface text-accent-text" : "bg-hover text-ink-3")}>{hit.kind}</span>
                  </div>
                  <div className="text-ink-2 text-tau-sm mt-0.5 truncate">{hit.meta}</div>
                </div>
                {i === 0 && <kbd className="border-line-1 bg-surface text-ink-2 rounded-[5px] border px-1.5 py-0.5 font-mono text-[11px]">↵ 打开</kbd>}
              </div>
            ))
          ) : (
            <div className="text-ink-3 text-tau-sm px-3 py-6 text-center">输入关键词检索全部笔记与数据库记录…</div>
          )}
        </div>
      </div>
    </div>
  );
}

// —— 列表页（数据库、卡片库、文章）与正文查询块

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

export function DatabaseListPage({ items, dropActive, pressed }: { items: DbCard[]; dropActive?: boolean; pressed?: string }) {
  return (
    <Paper>
      <Toolbar title="数据库" summary={`${items.length} 个数据库`}>
        <span className="bg-accent text-ink-inverse text-tau-meta inline-flex h-[28px] items-center gap-1.5 rounded-[9px] px-[13px] font-[600]">
          <Plus className="size-3.5" strokeWidth={2} />
          新建数据库
          <ChevronDown className="-mr-1 size-3.5" strokeWidth={2} />
        </span>
      </Toolbar>
      <div className="relative flex-1 px-8 pt-6">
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

        {/* 拖入文件时的目标锚点与高亮框 */}
        <div
          data-hit="select-to:drop-file"
          className={clsx(
            "mt-8 flex h-[260px] flex-col items-center justify-center gap-2 rounded-[16px] border-2 border-dashed transition-colors",
            dropActive ? "border-accent bg-accent-soft/35" : "border-line-1/70 bg-hover/20"
          )}
        >
          <FileSpreadsheet className={clsx("size-8", dropActive ? "text-accent" : "text-ink-3")} strokeWidth={1.5} />
          <div className={clsx("text-tau-body font-medium", dropActive ? "text-accent-text" : "text-ink-2")}>
            {dropActive ? "松开导入「我的书单.xlsx」为新数据库" : "把 CSV 或 Excel（.xlsx）文件拖到这里，直接建成数据库"}
          </div>
          <div className="text-tau-tiny text-ink-3">自动推断列类型 · 保留数字、日期与标签</div>
        </div>
        {/* 拖入起点锚点（右上角外侧进入） */}
        <span data-hit="select-from:drop-file" className="pointer-events-none absolute top-2 right-12 size-4" />
      </div>
    </Paper>
  );
}

export type LibraryCard = {
  title: string;
  body: string;
  tags: string[];
  words: number;
  date: string;
  linkCount?: number;
  pinned?: boolean;
  appear?: number;
};

/** 真实卡片库卡片墙（严格对齐 CardItemView：细描边卡面、底部无#圆角标签 + 右下淡墨字数与日期、时间分组标题） */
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
      <div className="flex flex-col gap-3 px-8 pt-6">
        <div className="text-tau-sm text-ink-3 font-medium">本月 · {cards.length} 张</div>
        <div className="grid grid-cols-4 gap-3">
          {cards.map(card => (
            <article
              key={card.title}
              className="bg-surface border-line-1 flex h-[212px] flex-col gap-2 rounded-[var(--tau-radius-md)] border p-[13px] pb-[11px]"
              style={{
                borderColor: card.pinned ? "var(--tau-accent)" : undefined,
                opacity: card.appear ?? 1,
                transform: `translateY(${(1 - (card.appear ?? 1)) * 12}px)`,
              }}
            >
              <div className="flex h-4 items-center gap-1.5 text-[11px]">
                {card.pinned && <Pin className="text-accent size-3 shrink-0" strokeWidth={1.75} />}
                <span className="flex-1" />
              </div>
              <div className="min-h-0 flex-1 overflow-hidden">
                <p className="text-ink-1 line-clamp-6 text-[13.5px] leading-[1.72]">{card.body}</p>
              </div>
              <div className="flex min-w-0 items-center gap-1.5 pt-1">
                <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                  {card.tags.slice(0, 2).map(tag => (
                    <RealCardTag key={tag}>{tag}</RealCardTag>
                  ))}
                </div>
                <span className="text-ink-3 flex shrink-0 items-center gap-2 text-[10.5px] tabular-nums">
                  {card.linkCount ? <span className="text-info">{card.linkCount} 关联</span> : null}
                  <span>{card.words} 字</span>
                  <span>{card.date}</span>
                </span>
              </div>
            </article>
          ))}
        </div>
      </div>
    </Paper>
  );
}

export function NewCardDialog({ t, body, caret, tags, picker, pressed }: { t: number; body: string; caret: boolean; tags: string[]; picker?: { t: number; hover?: string }; pressed?: string }) {
  return (
    <Dialog
      t={t}
      title="新建卡片"
      width={680}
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
        {/* 卡片无标题，直接正文编辑 */}
        <div data-hit="card-editor" className="min-h-[180px] text-[15.5px] leading-[1.85]">
          {body ? <span className="text-ink-1">{body}</span> : <span className="text-ink-3">记录你的想法…</span>}
          {caret && <Caret />}
        </div>
        <div className="relative flex flex-wrap gap-2">
          {tags.map(tag => (
            <RealCardTag key={tag}>{tag}</RealCardTag>
          ))}
          <span data-hit="add-tag" className="border-line-1 bg-surface text-tau-meta text-ink-3 inline-flex h-[24px] items-center gap-1 rounded-full border border-dashed px-2.5">
            <Plus className="size-3.5" strokeWidth={1.75} />
            添加标签
          </span>
          {picker && picker.t > 0 && (
            <div className="bg-surface border-line-1 shadow-float rounded-tau-lg absolute top-full left-0 z-[6] mt-1 w-[240px] border p-1.5" style={fade(picker.t)}>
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

export function QueryBlock({
  t,
  source,
  code,
  codeShown = 0,
  table,
  tableAppear = 1,
  pressed,
  count,
  chips = 0,
}: {
  t: number;
  source?: string;
  code?: string[];
  codeShown?: number;
  table?: ReactNode;
  tableAppear?: number;
  pressed?: string;
  count: number;
  chips?: number;
}) {
  if (t <= 0) return null;
  const showCode = Boolean(source && code && code.length > 0 && codeShown > 0);
  return (
    <div className="relative py-[0.8em]" style={fade(t)}>
      <div className="border-line-1 flex h-[42px] items-center gap-3 border-b">
        <span className="pl-2 text-[14.5px] font-semibold">{source ?? "查询"}</span>
        <span className="text-ink-1 text-tau-body inline-flex h-full items-center gap-1.5 font-medium">
          <Table2 className="size-[14px] opacity-80" strokeWidth={1.75} />
          表格
        </span>
        <span className="flex-1" />
        {source && tableAppear > 0.2 && <span className="text-tau-meta text-ink-3">{count} 条 · 实时更新</span>}
        <span className="bg-accent-soft text-accent-text text-tau-meta inline-flex h-[26px] items-center gap-1.5 rounded-[8px] px-2.5 font-medium">
          <Code className="size-[13px]" strokeWidth={1.75} />
          查询
        </span>
      </div>
      {!source || chips > 0 ? (
        <div className={clsx("mt-1.5 mb-2 rounded-[11px] shadow-[inset_0_0_0_1px_var(--tau-line-1)]", source && "pointer-events-none absolute opacity-0")}>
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
        </div>
      ) : null}
      {showCode && code && (
        <div className="bg-hover/40 mt-2 mb-2.5 overflow-hidden rounded-[10px] shadow-[inset_0_0_0_1px_var(--tau-line-1)]">
          <div className="border-line-2 flex items-center gap-2 border-b px-3 py-1 text-[11.5px]">
            <span className="bg-accent-soft text-accent-text rounded-[5px] px-1.5 py-0.5 font-semibold">查询语言 DSL</span>
            <span className="text-ink-3">修改后自动运行并同步结果</span>
          </div>
          <div className="font-tau-mono px-3 py-2 text-[12px] leading-[1.65]">
            {code.map((line, i) => {
              const countChars = i < Math.floor(codeShown) ? line.length : i === Math.floor(codeShown) ? Math.round(line.length * (codeShown - i)) : 0;
              if (countChars <= 0) return null;
              return (
                <div key={i} className="flex">
                  <span className="text-ink-3 w-6 shrink-0 pr-2 text-right tabular-nums select-none">{i + 1}</span>
                  <span className="text-ink-1 whitespace-pre">{line.slice(0, countChars)}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {source && tableAppear > 0 && (
        <div className="max-h-[16rem] overflow-hidden" style={{ opacity: Math.min(1, tableAppear * 1.4) }}>
          {table}
        </div>
      )}
    </div>
  );
}
