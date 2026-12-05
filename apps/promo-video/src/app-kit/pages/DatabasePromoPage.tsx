/**
 * 数据库宣传片的数据库页：外壳、视图栏与工具栏摘自 features/shared/database/DatabaseWorkspace.tsx 与 packages/database，
 * 覆盖六种视图（表格含垂直对齐填充柄/多行勾选/分组小计/条件高亮/AI 新增行高亮、看板泳道、时间轴甘特图静态锚点拖拽、
 * 画廊、日历周视图、高冲击力 KPI + 柱折面积组合图表与下钻明细）以及 JavaScript 跨源实时查询编辑器。
 */
import type { ReactNode } from "react";
import clsx from "clsx";
import {
  ArrowDownUp,
  BarChart3,
  BookOpen,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleChevronDown,
  Code,
  Copy,
  Eye,
  FileText,
  Filter,
  GanttChart,
  GripVertical,
  Hash,
  Highlighter,
  Layers,
  LayoutGrid,
  Link2,
  ListChecks,
  MoreHorizontal,
  Paperclip,
  PenTool,
  Plus,
  RefreshCw,
  Search,
  Sigma,
  Sparkles,
  SquareKanban,
  Star,
  StickyNote,
  Table2,
  Trash2,
  Type,
  X,
  type LucideIcon,
} from "lucide-react";
import { COVER_GRADIENTS } from "../cover";
import { CHART_KPIS, CHART_SERIES, WEEK_DAYS, type BookStatus, type ContentLinkItem, type ContentLinkKind, type ShelfBook } from "../../mock/database";

// —— 列与行

export type ColType = "text" | "number" | "select" | "multiSelect" | "rating" | "dateRange" | "relation" | "contentLink" | "formula";
export type DbCol = { key: string; title: string; type: ColType; width: number };
export type DbValue = string | number | string[] | [number, number] | ContentLinkItem[] | undefined;
export type DbRow = {
  id: string;
  cells: Record<string, DbValue>;
  appear?: number;
  hasNote?: boolean;
  highlight?: "red" | "amber" | "green";
  /** AI 新增或实时同步新进来的行高亮强度（0→1） */
  aiNew?: number;
  aiBadge?: string;
};

const COL_ICON: Record<ColType, LucideIcon> = {
  text: Type,
  number: Hash,
  select: CircleChevronDown,
  multiSelect: ListChecks,
  rating: Star,
  dateRange: CalendarDays,
  relation: Link2,
  contentLink: Paperclip,
  formula: Sigma,
};

export const SELECT_TONE: Record<string, string> = {
  想读: "bg-info-soft text-info",
  在读: "bg-accent-soft text-accent-text",
  读完: "bg-ok-soft text-ok",
  待读: "bg-hover text-ink-3",
  效率: "bg-accent-soft text-accent-text",
  专注: "bg-info-soft text-info",
  认知: "bg-tag-3-soft text-tag-3",
  方法论: "bg-warn-soft text-warn",
  设计: "bg-ok-soft text-ok",
  精读: "bg-danger-soft text-danger",
  卡片: "bg-info-soft text-info",
  文章: "bg-accent-soft text-accent-text",
  读书: "bg-ok-soft text-ok",
  写作: "bg-warn-soft text-warn",
};

const DOT_TONE: Record<string, string> = {
  想读: "bg-info",
  在读: "bg-accent",
  读完: "bg-ok",
  精读: "bg-danger",
  卡片: "bg-info",
  文章: "bg-accent",
};

export function Tag({ value, compact }: { value: string; compact?: boolean }) {
  return (
    <span
      className={clsx(
        "inline-flex max-w-full items-center gap-1.5 rounded-full leading-none whitespace-nowrap",
        compact ? "h-[20px] px-[7px] text-[11.5px]" : "text-tau-sm h-[22px] px-[9px]",
        SELECT_TONE[value] ?? "border-line-1 bg-surface text-ink-2 border"
      )}
    >
      {DOT_TONE[value] && <span className={clsx("size-1.5 shrink-0 rounded-full", DOT_TONE[value])} />}
      <span className="truncate">{value}</span>
    </span>
  );
}

const CONTENT_KIND_ICON: Record<ContentLinkKind, LucideIcon> = {
  pdf: FileText,
  whiteboard: PenTool,
  card: StickyNote,
  article: BookOpen,
};

export function ContentLinkChip({ item, hit, pressed }: { item: ContentLinkItem; hit?: string; pressed?: boolean }) {
  const Icon = CONTENT_KIND_ICON[item.kind];
  return (
    <span
      data-hit={hit}
      className={clsx(
        "border-line-1 bg-surface text-ink-1 inline-flex h-[22px] max-w-full shrink-0 items-center gap-1 rounded-[6px] border px-1.5 text-[11.5px] leading-none",
        pressed && "border-accent bg-accent-soft text-accent-text"
      )}
    >
      <Icon className="text-ink-3 size-3 shrink-0" strokeWidth={1.75} />
      <span className="truncate">{item.title}</span>
    </span>
  );
}

export function RelationChip({ label, hit, pressed }: { label: string; hit?: string; pressed?: boolean }) {
  return (
    <span
      data-hit={hit}
      className={clsx(
        "border-line-1 bg-surface text-ink-1 inline-flex h-[22px] max-w-full items-center gap-1 rounded-[6px] border px-2 text-[12px] leading-none",
        pressed && "border-accent bg-accent-soft text-accent-text"
      )}
    >
      <Link2 className="text-ink-3 size-3 shrink-0" strokeWidth={1.75} />
      <span className="truncate">{label}</span>
    </span>
  );
}

const STAR_FULL = "M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z";
const STAR_BORDER =
  "M22 9.24l-7.19-.62L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21 12 17.27 18.18 21l-1.63-7.03L22 9.24zM12 15.4l-3.76 2.27 1-4.28-3.32-2.88 4.38-.38L12 6.1l1.71 4.04 4.38.38-3.32 2.88 1 4.28L12 15.4z";

export function Stars({ value, size = 16 }: { value: number; size?: number }) {
  return (
    <span className="text-warn flex items-center">
      {Array.from({ length: 5 }, (_, i) => (
        <span key={i} className="inline-flex">
          <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
            <path d={i < value ? STAR_FULL : STAR_BORDER} />
          </svg>
        </span>
      ))}
    </span>
  );
}

const fmtDateRange = (val: [number, number]) => {
  const s = `11/${String(val[0]).padStart(2, "0")}`;
  const e = `11/${String(val[1]).padStart(2, "0")}`;
  return val[0] === val[1] ? s : `${s} → ${e}`;
};

function CellView({
  col,
  value,
  isPrimary,
  hasNote,
  aiBadge,
  rowId,
  pressed,
}: {
  col: DbCol;
  value: DbValue;
  isPrimary?: boolean;
  hasNote?: boolean;
  aiBadge?: string;
  rowId: string;
  pressed?: string;
}) {
  if (col.type === "select") {
    return <div className="flex h-full items-center px-2.5">{typeof value === "string" && value ? <Tag value={value} /> : null}</div>;
  }
  if (col.type === "multiSelect") {
    const list = Array.isArray(value) ? (value as string[]) : [];
    return (
      <div className="flex h-full items-center gap-1 overflow-hidden px-2.5">
        {list.map(tag => (
          <Tag key={tag} value={tag} compact />
        ))}
      </div>
    );
  }
  if (col.type === "rating") {
    return <div className="flex h-full items-center px-2.5">{Number(value) > 0 && <Stars value={Number(value)} />}</div>;
  }
  if (col.type === "dateRange") {
    return (
      <div className="text-tau-sm text-ink-2 flex h-full items-center px-2.5 whitespace-nowrap tabular-nums">
        {Array.isArray(value) && value.length === 2 ? fmtDateRange(value as [number, number]) : ""}
      </div>
    );
  }
  if (col.type === "relation") {
    return <div className="flex h-full items-center px-2.5">{typeof value === "string" && value ? <RelationChip label={value} /> : null}</div>;
  }
  if (col.type === "contentLink") {
    const items = Array.isArray(value) ? (value as ContentLinkItem[]) : [];
    return (
      <div className="flex h-full items-center gap-1 overflow-hidden px-2.5">
        {items.map(item => (
          <ContentLinkChip key={item.id} item={item} hit={`link:${item.id}`} pressed={pressed === `link:${item.id}`} />
        ))}
      </div>
    );
  }
  if (col.type === "formula") {
    const text = value === undefined ? "" : String(value);
    const isPercent = text.endsWith("%");
    return (
      <div className="flex h-full items-center px-2.5">
        {text === "待读" ? (
          <Tag value="待读" compact />
        ) : isPercent ? (
          <div className="flex w-full items-center gap-2">
            <div className="bg-hover h-1.5 flex-1 overflow-hidden rounded-full">
              <div className="bg-accent h-full rounded-full" style={{ width: text }} />
            </div>
            <span className="text-tau-sm text-ink-1 w-9 text-right font-medium tabular-nums">{text}</span>
          </div>
        ) : (
          <span className="text-tau-sm text-ink-1 tabular-nums">{text}</span>
        )}
      </div>
    );
  }
  if (col.type === "number") {
    return (
      <div className="text-tau-body text-ink-1 flex h-full items-center justify-end px-3 whitespace-nowrap tabular-nums">
        {value !== undefined && value !== "" ? Number(value).toLocaleString("zh-CN") : ""}
      </div>
    );
  }
  return (
    <div className="text-tau-body text-ink-1 flex h-full items-center gap-1.5 px-2.5 whitespace-nowrap">
      <span className="truncate font-medium">{value !== undefined ? String(value) : ""}</span>
      {isPrimary && hasNote && <FileText className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.75} />}
      {isPrimary && aiBadge && (
        <span className="bg-accent text-ink-inverse ml-1 inline-flex h-[18px] shrink-0 items-center gap-0.5 rounded-full px-1.5 text-[10px] font-semibold">
          <Sparkles className="size-2.5" strokeWidth={2} />
          {aiBadge}
        </span>
      )}
      {isPrimary && (
        <span
          data-hit={`open-row:${rowId}`}
          className={clsx(
            "border-line-1 bg-surface text-ink-2 text-tau-tiny ml-auto shrink-0 rounded-[5px] border px-1.5 py-0.5 leading-none",
            pressed === `open-row:${rowId}` ? "border-accent text-accent-text opacity-100" : "opacity-0"
          )}
        >
          打开
        </span>
      )}
    </div>
  );
}

// —— 表格视图（统一左右呼吸感，垂直对齐填充柄、逐行勾选、分组小计、条件高亮与 AI 新增行高亮）

export type TableGroup = {
  key: string;
  label: string;
  rows: DbRow[];
  subtotals?: Record<string, [string, string]>;
};

export type TableState = {
  cols: DbCol[];
  rows: DbRow[];
  groups?: TableGroup[];
  selected?: { row: string; col: string };
  /** 选中区域向下跨越的行数（默认 1；填充松手后扩展为 3，保持高亮包住全部已填格子） */
  selectedSpan?: number;
  /** 填充松手后右下角显示轻量「填充选项」提示 */
  showFillOptions?: boolean;
  /** 填充柄拖动目标末格（常驻右下角锚点，与源格右下角严格竖直对齐） */
  fillTargetId?: string;
  /** 填充柄拖拽进度与预览 */
  fillPreview?: { col: string; targetIds: string[]; values: Record<string, string | number>; progress: number };
  /** 勾选行 ID 集合 */
  checkedIds?: string[];
  /** 是否显示勾选槽（多选交互开始前/中） */
  showCheckboxes?: boolean;
  /** 底部批量操作条 */
  batchBar?: { t: number; popover?: ReactNode };
  /** 挂在某格的浮层 */
  dropdown?: { row: string; col: string; node: ReactNode };
  /** 挂在表头 `+` 的内联建列浮层 */
  colCreator?: ReactNode;
  footer?: Record<string, [string, string]>;
  pressed?: string;
  colAppear?: Record<string, number>;
  fill?: Record<string, number>;
  readOnly?: boolean;
};

export function TableView({ state }: { state: TableState }) {
  const {
    cols,
    rows,
    groups,
    selected,
    selectedSpan = 1,
    showFillOptions,
    fillTargetId,
    fillPreview,
    checkedIds = [],
    showCheckboxes,
    batchBar,
    dropdown,
    colCreator,
    footer = {},
    pressed,
    colAppear = {},
    fill = {},
    readOnly,
  } = state;
  const widthOf = (c: DbCol) => c.width * (colAppear[c.key] ?? 1);
  const hasChecks = checkedIds.length > 0 || Boolean(showCheckboxes);

  // 填充柄拖拽中覆盖到了第几行目标（随 progress 0→1 逐行扫过）
  const fillCoveredCount = fillPreview ? Math.min(fillPreview.targetIds.length, Math.floor(fillPreview.progress * fillPreview.targetIds.length + 0.15)) : 0;

  const renderRow = (row: DbRow, index: number) => {
    const checked = checkedIds.includes(row.id);
    const aiGlow = row.aiNew ?? 0;
    const hlClass =
      row.highlight === "red"
        ? "bg-[color-mix(in_srgb,var(--tau-danger)_9%,var(--tau-bg-surface))]"
        : row.highlight === "amber"
          ? "bg-[color-mix(in_srgb,var(--tau-warn)_10%,var(--tau-bg-surface))]"
          : row.highlight === "green"
            ? "bg-[color-mix(in_srgb,var(--tau-ok)_9%,var(--tau-bg-surface))]"
            : "";

    return (
      <div
        key={row.id}
        className={clsx("border-line-2 relative flex h-10 w-full border-b", hlClass, checked && "bg-accent-soft/45")}
        style={{
          opacity: row.appear ?? 1,
          backgroundColor: aiGlow > 0.01 ? `color-mix(in srgb, var(--tau-accent) ${Math.round(14 * aiGlow)}%, var(--tau-bg-surface))` : undefined,
        }}
      >
        {/* AI 新增/自动归队行左侧强调竖条 */}
        {aiGlow > 0.05 && <span className="bg-accent pointer-events-none absolute top-0 bottom-0 left-0 z-[5] w-[3px]" style={{ opacity: aiGlow }} />}

        {/* 序号 / 勾选槽（只读查询表也保留与普通表一致的 52px 左留白序号槽） */}
        <div className="border-line-2 text-ink-3 text-tau-sm flex w-[52px] min-w-[52px] items-center gap-1 border-r pl-2 tabular-nums">
          {!readOnly ? <GripVertical className="text-ink-3/50 size-3.5 shrink-0" strokeWidth={1.75} /> : <span className="size-3.5 shrink-0" />}
          <span
            data-hit={!readOnly ? `check:${row.id}` : undefined}
            className={clsx("grid size-[16px] shrink-0 place-items-center rounded-[4px]", checked ? "bg-accent text-ink-inverse" : hasChecks && !readOnly ? "border-line-1 bg-surface border" : "")}
          >
            {checked ? <Check className="size-3" strokeWidth={2.5} /> : hasChecks && !readOnly ? null : index + 1}
          </span>
        </div>

        {cols.map((c, ci) => {
          const isSelected = selected?.row === row.id && selected.col === c.key;
          const fillIdx = fillPreview && fillPreview.col === c.key ? fillPreview.targetIds.indexOf(row.id) : -1;
          const isFillCovered = fillIdx >= 0 && fillIdx < fillCoveredCount;
          const isFillAnchor = !!selected && selected.col === c.key && fillTargetId === row.id;
          const fillAnim = fill[c.key];
          const filled = fillAnim === undefined || index < Math.floor(fillAnim);
          const pop = fillAnim !== undefined && index === Math.floor(fillAnim) ? fillAnim - index : filled ? 1 : 0;
          const previewVal = isFillCovered && fillPreview ? fillPreview.values[row.id] : undefined;

          return (
            <div
              key={c.key}
              data-hit={`cell:${row.id}:${c.key}`}
              className={clsx(
                "border-line-2 relative h-10 border-r",
                dropdown?.row === row.id && dropdown.col === c.key ? "z-[30]" : isSelected || isFillAnchor || isFillCovered ? "overflow-visible" : "overflow-hidden"
              )}
              style={{ width: widthOf(c) }}
            >
              <div className="h-full overflow-hidden" style={{ width: c.width, opacity: filled ? 1 : pop }}>
                {previewVal !== undefined ? (
                  <div className="text-tau-body text-accent-text/75 flex h-full items-center justify-end px-3 font-medium tabular-nums">{previewVal}</div>
                ) : (
                  (filled || pop > 0) && (
                    <CellView col={c} value={row.cells[c.key]} isPrimary={ci === 0} hasNote={row.hasNote} aiBadge={aiGlow > 0.2 ? row.aiBadge : undefined} rowId={row.id} pressed={pressed} />
                  )
                )}
              </div>

              {/* 选中格/区域实线框（松手后 selectedSpan=3 完整包住全部 3 格并保留填充选项提示；select-from:fill 锚点始终静止在源格右下角） */}
              {isSelected && (
                <>
                  <span data-hit="select-from:fill" className="pointer-events-none absolute -right-[4px] -bottom-[4px] z-[1] size-[9px]" />
                  <div
                    className={clsx("border-accent pointer-events-none absolute top-0 right-0 left-0 z-[6] border-2", selectedSpan > 1 && "bg-accent-soft/25")}
                    style={{ height: selectedSpan * 40 }}
                  >
                    <span className="bg-accent border-surface absolute -right-[5px] -bottom-[5px] z-[8] size-[9px] rounded-[2px] border-[1.5px]" />
                    {showFillOptions && (
                      <span className="bg-surface border-accent/50 text-accent-text shadow-float absolute top-full right-0 mt-1.5 inline-flex h-[24px] items-center gap-1 rounded-[7px] border px-2 text-[11px] font-medium whitespace-nowrap">
                        <Sparkles className="size-3" strokeWidth={2} />
                        填充选项 ▾
                      </span>
                    )}
                  </div>
                  {/* 拖拽中连续虚线预览框（高度随 progress 0→1 精准跟手拉长） */}
                  {fillPreview && fillPreview.col === c.key && fillPreview.progress > 0.02 && (
                    <div
                      className="border-accent bg-accent-soft/20 pointer-events-none absolute top-full -right-px -left-px z-[7] border-2 border-t-0 border-dashed"
                      style={{ height: Math.round(fillPreview.progress * fillPreview.targetIds.length * 40) }}
                    >
                      <span className="bg-accent border-surface absolute -right-[5px] -bottom-[5px] size-[9px] rounded-[2px] border-[1.5px]" />
                      {fillCoveredCount > 0 && (
                        <span className="bg-ink-1 text-ink-inverse shadow-float absolute -bottom-2 left-full ml-2.5 rounded-[6px] px-2 py-0.5 text-[11px] font-medium whitespace-nowrap">
                          填充 {fillCoveredCount} 格
                        </span>
                      )}
                    </div>
                  )}
                </>
              )}

              {/* 目标末格右下角专属锚点：确保鼠标笔直垂直向下拉填充柄 */}
              {isFillAnchor && <span data-hit="select-to:fill" className="pointer-events-none absolute -right-[4px] -bottom-[4px] z-[1] size-[9px]" />}

              {dropdown?.row === row.id && dropdown.col === c.key && dropdown.node}
            </div>
          );
        })}
      </div>
    );
  };

  let flatIndex = 0;

  return (
    <div className="relative flex h-full flex-col px-6">
      <div className="border-line-1 bg-surface flex w-full border-b">
        <div className="border-line-2 text-ink-3 text-tau-tiny flex h-10 w-[52px] min-w-[52px] items-center justify-center border-r">
          {checkedIds.length > 0 && !readOnly ? (
            <span className="bg-accent text-ink-inverse grid size-4 place-items-center rounded-[4px]">
              <span className="bg-ink-inverse h-[2px] w-2 rounded-full" />
            </span>
          ) : (
            "#"
          )}
        </div>
        {cols.map(c => {
          const Icon = COL_ICON[c.type];
          return (
            <div key={c.key} className="border-line-2 relative h-10 overflow-hidden border-r" style={{ width: widthOf(c), opacity: Math.min(1, (colAppear[c.key] ?? 1) * 1.5) }}>
              <div className="flex h-full items-center px-2.5 py-2" style={{ width: c.width }}>
                <div className="flex h-full flex-1 items-center overflow-hidden font-medium whitespace-nowrap">
                  <span className="text-ink-2 mr-1.5 inline-flex items-center justify-center">
                    <Icon className="size-[14px]" strokeWidth={1.75} />
                  </span>
                  <span className="text-tau-sm text-ink-2 flex h-full items-center truncate">{c.title}</span>
                </div>
                <MoreHorizontal className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
              </div>
            </div>
          );
        })}
        {!readOnly && (
          <div className="relative flex w-[40px] min-w-[40px] items-center justify-center">
            <span data-hit="col-add" className={clsx("text-ink-3 grid h-6 w-6 place-items-center rounded-full", pressed === "col-add" && "bg-hover")}>
              <Plus className="size-4" strokeWidth={1.75} />
            </span>
            {colCreator}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {groups
          ? groups.map((group, gi) => (
              <div key={group.key} className={clsx(gi > 0 && "pt-3")}>
                <div className="border-line-1 bg-surface flex h-10 w-full items-center border-b">
                  <div className="flex h-full items-center gap-2 pl-3" style={{ width: 52 + widthOf(cols[0]) }}>
                    <ChevronDown className="text-ink-3 size-3.5" strokeWidth={2} />
                    <Tag value={group.label} />
                    <span className="text-ink-3 text-tau-sm tabular-nums">{group.rows.length}</span>
                  </div>
                  {cols.slice(1).map(c => (
                    <div key={c.key} className="flex h-full items-center justify-end px-3" style={{ width: widthOf(c) }}>
                      {group.subtotals?.[c.key] && (
                        <span className="flex items-baseline gap-1">
                          <span className="text-ink-3 text-tau-tiny">{group.subtotals[c.key][0]}</span>
                          <span className="text-ink-1 text-tau-sm font-medium tabular-nums">{group.subtotals[c.key][1]}</span>
                        </span>
                      )}
                    </div>
                  ))}
                </div>
                {group.rows.map(row => renderRow(row, flatIndex++))}
              </div>
            ))
          : rows.map((row, i) => renderRow(row, i))}

        {!readOnly && Object.keys(footer).length > 0 && (
          <div className="border-line-1 bg-surface flex w-full border-t">
            <div className="border-line-2 h-9 w-[52px] min-w-[52px] border-r" />
            {cols.map(c => (
              <div key={c.key} className="border-line-2 relative flex h-9 items-center border-r px-1" style={{ width: widthOf(c) }}>
                <span className="text-tau-sm flex h-7 w-full items-center justify-end px-2">
                  {footer[c.key] ? (
                    <span className="flex min-w-0 items-baseline justify-end gap-1.5">
                      <span className="text-ink-3 text-tau-tiny shrink-0">{footer[c.key][0]}</span>
                      <span className="text-ink-1 truncate font-medium tabular-nums">{footer[c.key][1]}</span>
                    </span>
                  ) : null}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 常驻不透明底部批量操作条 */}
      {batchBar && batchBar.t > 0 && (
        <div
          className="absolute right-0 bottom-5 left-0 z-[40] flex justify-center"
          style={{ opacity: Math.min(1, batchBar.t * 1.5), transform: `translateY(${(1 - Math.min(1, batchBar.t)) * 12}px)` }}
        >
          <div className="bg-surface border-line-1 shadow-float relative flex h-11 items-center gap-1.5 rounded-[12px] border px-3">
            <span className="text-tau-meta text-ink-1 pr-2 font-semibold tabular-nums">已选 {checkedIds.length} 行</span>
            <span className="bg-line-1 h-4 w-px" />
            <span
              data-hit="batch-edit"
              className={clsx("text-tau-meta inline-flex h-8 items-center gap-1.5 rounded-[8px] px-2.5 font-medium", pressed === "batch-edit" ? "bg-accent-soft text-accent-text" : "text-ink-1")}
            >
              <Sparkles className="text-accent size-3.5" strokeWidth={1.75} />
              批量改值
            </span>
            <span className="text-tau-meta text-ink-2 inline-flex h-8 items-center gap-1.5 rounded-[8px] px-2.5">
              <Copy className="size-3.5" strokeWidth={1.75} />
              复制行
            </span>
            <span className="text-tau-meta text-danger inline-flex h-8 items-center gap-1.5 rounded-[8px] px-2.5">
              <Trash2 className="size-3.5" strokeWidth={1.75} />
              删除
            </span>
            <span className="bg-line-1 h-4 w-px" />
            <span className="text-tau-meta text-ink-3 inline-flex h-8 items-center px-2">取消选择</span>
            {batchBar.popover}
          </div>
        </div>
      )}
    </div>
  );
}

// —— 看板视图（泳道 + 精准落点锚点）

const KANBAN_ORDER: BookStatus[] = ["想读", "在读", "读完"];

export type KanbanDrag = { id: string; t: number; done: boolean };

export function KanbanView({ books, drag }: { books: ShelfBook[]; drag?: KanbanDrag }) {
  const statusOf = (b: ShelfBook): BookStatus => (drag?.done && b.id === drag.id ? "读完" : b.status);
  const lanes = [
    { key: "focus", label: "专注与认知", match: (b: ShelfBook) => b.themes.includes("专注") || b.themes.includes("认知") },
    { key: "method", label: "方法与设计", match: (b: ShelfBook) => !b.themes.includes("专注") && !b.themes.includes("认知") },
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden px-8 pt-3 pb-4">
      <div className="grid grid-cols-3 gap-4 pb-2">
        {KANBAN_ORDER.map(status => {
          const count = books.filter(b => statusOf(b) === status).length;
          return (
            <div key={status} className="flex items-center justify-between px-2">
              <Tag value={status} />
              <span className="text-ink-3 text-tau-sm tabular-nums">{count}</span>
            </div>
          );
        })}
      </div>

      <div className="flex flex-1 flex-col gap-3 overflow-hidden">
        {lanes.map(lane => {
          const laneBooks = books.filter(lane.match);
          return (
            <div key={lane.key} className="border-line-1 rounded-tau-md flex flex-col border px-3 pt-2.5 pb-3">
              <div className="mb-2 flex items-center gap-2 px-1">
                <ChevronDown className="text-ink-3 size-3.5" strokeWidth={2} />
                <span className="text-tau-meta text-ink-1 font-semibold">{lane.label}</span>
                <span className="text-ink-3 text-tau-tiny tabular-nums">{laneBooks.length} 本</span>
              </div>
              <div className="grid grid-cols-3 gap-4">
                {KANBAN_ORDER.map(status => {
                  const list = laneBooks.filter(b => statusOf(b) === status);
                  const isDropCol = lane.key === "focus" && status === "读完";
                  return (
                    <div
                      key={status}
                      className={clsx(
                        "relative flex min-h-[120px] flex-col gap-2.5 rounded-[10px] p-1",
                        isDropCol && drag && !drag.done && drag.t > 0.15 && "bg-accent-soft/35 ring-accent/45 ring-1 ring-dashed"
                      )}
                    >
                      {list.map(book => (
                        <KanbanCard key={book.id} book={book} dim={!!drag && !drag.done && book.id === drag.id && drag.t > 0} hit={book.id === drag?.id ? "select-from:kanban" : undefined} />
                      ))}
                      {/* 精准落点槽位锚点：与落定后新卡高度/中心完全一致 */}
                      {isDropCol && <div data-hit="select-to:kanban" className="pointer-events-none h-[76px] w-full" />}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function KanbanCard({ book, dim, hit, ghost, width }: { book: ShelfBook; dim?: boolean; hit?: string; ghost?: boolean; width?: number }) {
  return (
    <div
      data-hit={hit}
      className={clsx("bg-surface border-line-1 rounded-tau-md relative border p-3", ghost ? "border-accent shadow-float" : "shadow-card")}
      style={{ opacity: dim ? 0.35 : ghost ? 0.96 : 1, width: ghost ? (width ?? 420) : undefined }}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-ink-1 text-tau-body font-medium">{book.title}</span>
        <span className="text-ink-3 text-tau-tiny shrink-0 tabular-nums">{book.pages} 页</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {book.themes.slice(0, 2).map(t => (
          <Tag key={t} value={t} compact />
        ))}
        {book.rating > 0 && (
          <span className="ml-auto">
            <Stars value={book.rating} size={13} />
          </span>
        )}
      </div>
    </div>
  );
}

// —— 时间轴视图（甘特图 + 静态锚点像素级同步拖动 + 菱形里程碑）

const STATUS_BAR_COLOR: Record<BookStatus, string> = {
  想读: "var(--tau-info)",
  在读: "var(--tau-accent)",
  读完: "var(--tau-ok)",
};

export function TimelineView({ books, drag }: { books: ShelfBook[]; drag?: { id: string; shiftDays: number; dragging: boolean } }) {
  const days = Array.from({ length: 30 }, (_, i) => i + 1);
  const colW = 38;
  const today = 22;

  return (
    <div className="flex h-full flex-col">
      <div className="border-line-2 flex h-10 items-center justify-between border-b px-8">
        <div className="flex items-center gap-2">
          <span className="text-tau-meta text-ink-1 font-semibold">2026年11月</span>
          <span className="border-line-1 text-tau-tiny text-ink-2 rounded-[6px] border px-2 py-0.5">今天</span>
        </div>
        <div className="border-line-1 bg-hover inline-flex rounded-[8px] border p-0.5 text-[12px]">
          {["日", "周", "月", "季"].map(z => (
            <span key={z} className={clsx("rounded-[6px] px-2.5 py-0.5", z === "日" ? "bg-surface text-ink-1 shadow-xs font-medium" : "text-ink-3")}>
              {z}
            </span>
          ))}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="border-line-1 flex w-[280px] shrink-0 flex-col border-r">
          <div className="border-line-2 text-tau-tiny text-ink-3 flex h-9 items-center justify-between border-b px-6">
            <span>书目</span>
            <span>工期</span>
          </div>
          {books.map(b => {
            const span = b.plan[1] - b.plan[0] + 1;
            const milestone = b.plan[0] === b.plan[1];
            return (
              <div key={b.id} className="border-line-2 flex h-12 items-center justify-between border-b px-6">
                <span className="text-tau-body text-ink-1 truncate font-medium">{b.title}</span>
                <span className="text-tau-tiny text-ink-3 shrink-0 tabular-nums">{milestone ? "里程碑" : `${span} 天`}</span>
              </div>
            );
          })}
        </div>

        <div className="relative min-w-0 flex-1 overflow-hidden">
          <div className="border-line-2 flex h-9 border-b">
            {days.map(d => (
              <div
                key={d}
                className={clsx(
                  "border-line-2/60 text-tau-tiny flex shrink-0 items-center justify-center border-r tabular-nums",
                  d === today ? "bg-accent-soft text-accent-text font-semibold" : "text-ink-3"
                )}
                style={{ width: colW }}
              >
                {d}
              </div>
            ))}
          </div>

          <div className="relative">
            <div className="bg-accent/70 pointer-events-none absolute top-0 bottom-0 z-[2] w-[1.5px]" style={{ left: (today - 0.5) * colW }} />

            {books.map(b => {
              const isDragged = drag?.id === b.id;
              const baseStart = b.plan[0];
              const baseEnd = b.plan[1];
              const shift = isDragged ? drag.shiftDays : 0;
              const start = baseStart + shift;
              const end = baseEnd + shift;
              const milestone = baseStart === baseEnd;
              const baseLeft = (baseStart - 1) * colW + 4;
              const width = Math.max(24, (baseEnd - baseStart + 1) * colW - 8);
              const left = baseLeft + shift * colW;

              return (
                <div key={b.id} className="border-line-2 relative flex h-12 items-center border-b">
                  {/* 绝对静止的起点与终点锚点，保证鼠标拖动轨迹与任务条 100% 同步不分离 */}
                  {b.id === "design" && (
                    <>
                      <span data-hit="select-from:timeline" className="pointer-events-none absolute h-7 w-7" style={{ left: baseLeft + width / 2 - 14 }} />
                      <span data-hit="select-to:timeline" className="pointer-events-none absolute h-7 w-7" style={{ left: baseLeft + 4 * colW + width / 2 - 14 }} />
                    </>
                  )}
                  {milestone ? (
                    <div className="absolute flex items-center gap-2" style={{ left: (start - 0.5) * colW - 8 }}>
                      <span className="bg-warn inline-block size-4 rotate-45 rounded-[3px] shadow-xs" />
                      <span className="text-tau-sm text-ink-1 font-medium whitespace-nowrap">{b.title} · 里程碑</span>
                    </div>
                  ) : (
                    <div
                      className={clsx(
                        "text-ink-inverse absolute flex h-7 items-center justify-between rounded-[7px] px-2.5 text-[12px] font-medium",
                        isDragged && drag.dragging && "shadow-float ring-ink-1/35 ring-2"
                      )}
                      style={{ left, width, backgroundColor: STATUS_BAR_COLOR[b.status] }}
                    >
                      <span className="truncate">{b.title}</span>
                      <span className="ml-2 shrink-0 text-[11px] text-white/85 tabular-nums">
                        11/{String(Math.round(start)).padStart(2, "0")}–{String(Math.round(end)).padStart(2, "0")}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

// —— 画廊视图

export function GalleryView({ books }: { books: ShelfBook[] }) {
  return (
    <div className="p-7">
      <div className="grid grid-cols-4 gap-4">
        {books.slice(0, 8).map(book => (
          <div key={book.id} className="bg-surface border-line-1 rounded-tau-md relative flex h-[230px] flex-col overflow-hidden border">
            <div className="relative min-h-0 flex-1 overflow-hidden">
              <div className="absolute inset-0" style={{ backgroundImage: COVER_GRADIENTS[book.cover % COVER_GRADIENTS.length] }} />
              <div className="font-display absolute right-5 bottom-4 left-5 text-[19px] leading-snug font-semibold text-white/90 [text-shadow:0_1px_2px_rgba(0,0,0,0.2)]">{book.title}</div>
            </div>
            <div className="border-line-2 bg-surface flex h-[56px] items-center gap-2.5 border-t px-4">
              <span className="text-ink-1 text-tau-body min-w-0 flex-1 truncate font-medium">{book.title}</span>
              <Tag value={book.status} compact />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// —— 日历周视图

const CAL_TONE = {
  accent: "bg-accent-soft border-accent/40 text-accent-text",
  ok: "bg-ok-soft border-ok/40 text-ok",
  info: "bg-info-soft border-info/40 text-info",
  danger: "bg-danger-soft border-danger/40 text-danger",
};

export function CalendarWeekView() {
  return (
    <div className="flex h-full flex-col">
      <div className="border-line-2 flex items-center justify-between border-b px-8 py-2.5">
        <div className="flex items-center gap-1">
          <span className="text-ink-2 grid size-7 place-items-center rounded-full">
            <ChevronLeft className="h-4 w-4" />
          </span>
          <span className="text-ink-2 grid size-7 place-items-center rounded-full">
            <ChevronRight className="h-4 w-4" />
          </span>
          <span className="text-tau-meta border-line-1 bg-surface text-ink-1 ml-1 inline-flex h-[28px] items-center rounded-[10px] border px-3 font-[550]">今天</span>
        </div>
        <h2 className="text-ink-1 text-tau-title-lg font-semibold">2026年11月 · 第 4 周</h2>
        <div className="border-line-1 bg-hover inline-flex rounded-[9px] border p-0.5 text-[12px]">
          <span className="text-ink-3 rounded-[7px] px-3 py-1">月</span>
          <span className="bg-surface text-ink-1 rounded-[7px] px-3 py-1 font-medium shadow-xs">周</span>
        </div>
      </div>

      <div className="grid flex-1 grid-cols-7 overflow-hidden">
        {WEEK_DAYS.map((d, i) => (
          <div key={d.date} className={clsx("border-line-2 flex flex-col p-3", i < 6 && "border-r")}>
            <div className="mb-3 flex items-center justify-between">
              <span className="text-tau-sm text-ink-3">{d.weekday}</span>
              <span className={clsx("text-tau-sm flex size-7 items-center justify-center rounded-full tabular-nums", d.today ? "bg-accent text-ink-inverse font-semibold" : "text-ink-1 font-medium")}>
                {d.date}
              </span>
            </div>
            <div className="flex flex-col gap-2">
              {d.items.map(item => (
                <div key={item.title} className={clsx("rounded-[9px] border px-2.5 py-2", CAL_TONE[item.tone])}>
                  <div className="text-[11px] tabular-nums opacity-80">{item.time}</div>
                  <div className="mt-0.5 text-[13px] leading-snug font-medium">{item.title}</div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// —— 图表视图（高冲击力：KPI 指标带 + 6 个月柱折面积双轴组合图 + 10 图表形态 + 点击下钻抽屉）

export function ChartView({ books, drill, pressed }: { books: ShelfBook[]; drill?: { key: string; t: number }; pressed?: string }) {
  const maxPages = 1000;
  const maxCum = 4000;
  const chartW = 980;
  const chartH = 385;
  const padL = 56;
  const padR = 64;
  const padT = 36;
  const padB = 42;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;
  const step = plotW / CHART_SERIES.length;

  const points = CHART_SERIES.map((s, i) => ({
    x: padL + step * i + step / 2,
    y: padT + plotH * (1 - s.cumulative / maxCum),
    s,
  }));
  const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
  const areaPath = `${linePath} L${points[points.length - 1].x},${padT + plotH} L${points[0].x},${padT + plotH} Z`;

  const drillItem = drill ? CHART_SERIES.find(s => s.key === drill.key) : undefined;
  const drillBooks = drillItem ? books.filter(b => drillItem.bookIds.includes(b.id)) : [];

  return (
    <div className="relative flex h-full">
      <div className="flex min-w-0 flex-1 flex-col px-8 pt-4 pb-5">
        {/* 顶部 4 张 KPI 概览卡 */}
        <div className="mb-4 grid grid-cols-4 gap-3">
          {CHART_KPIS.map((kpi, i) => (
            <div key={kpi.label} className="border-line-1 bg-hover/35 rounded-[11px] border px-4 py-3">
              <div className="text-ink-3 text-tau-tiny">{kpi.label}</div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <span className="text-ink-1 text-[21px] font-bold tracking-[-0.02em] tabular-nums">{kpi.value}</span>
                <span className={clsx("rounded-full px-2 py-0.5 text-[11px] font-medium", i === 0 ? "bg-ok-soft text-ok" : "bg-accent-soft text-accent-text")}>{kpi.delta}</span>
              </div>
            </div>
          ))}
        </div>

        <div className="mb-2 flex items-center justify-between">
          <div>
            <div className="text-ink-1 text-[15.5px] font-semibold">月度阅读页数与累计成长曲线</div>
            <div className="text-ink-3 text-tau-tiny mt-0.5">实时响应筛选与公式列 · 点击任意月份柱条下钻查看当月书目</div>
          </div>
          <div className="flex items-center gap-4 text-[12px]">
            <span className="text-ink-2 flex items-center gap-1.5">
              <span className="bg-accent inline-block size-2.5 rounded-[3px]" />
              当月页数
            </span>
            <span className="text-ink-2 flex items-center gap-1.5">
              <span className="bg-info inline-block h-0.5 w-4 rounded-full" />
              累计阅读面积
            </span>
          </div>
        </div>

        <div className="relative flex flex-1 items-center justify-center">
          <div className="relative" style={{ width: chartW, height: chartH }}>
            <svg width={chartW} height={chartH} className="overflow-visible">
              <defs>
                <linearGradient id="chartBarGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--tau-accent)" stopOpacity="0.95" />
                  <stop offset="100%" stopColor="var(--tau-accent)" stopOpacity="0.52" />
                </linearGradient>
                <linearGradient id="chartBarPeak" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--tau-accent)" stopOpacity="1" />
                  <stop offset="100%" stopColor="var(--tau-info)" stopOpacity="0.82" />
                </linearGradient>
                <linearGradient id="chartAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--tau-info)" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="var(--tau-info)" stopOpacity="0.01" />
                </linearGradient>
              </defs>

              {/* 横向网格与双轴刻度 */}
              {[0, 0.25, 0.5, 0.75, 1].map((r, i) => {
                const y = padT + plotH * (1 - r);
                return (
                  <g key={i}>
                    <line x1={padL} y1={y} x2={chartW - padR} y2={y} stroke="var(--tau-line-2)" strokeDasharray={i === 0 ? undefined : "4 4"} />
                    <text x={padL - 10} y={y + 4} textAnchor="end" fill="var(--tau-ink-3)" fontSize={11} className="tabular-nums">
                      {Math.round(maxPages * r)}
                    </text>
                    <text x={chartW - padR + 10} y={y + 4} textAnchor="start" fill="var(--tau-ink-3)" fontSize={11} className="tabular-nums">
                      {Math.round(maxCum * r)}
                    </text>
                  </g>
                );
              })}

              {/* 累计阅读面积与折线 */}
              <path d={areaPath} fill="url(#chartAreaGrad)" />

              {/* 均值虚线 */}
              <line
                x1={padL}
                y1={padT + plotH * (1 - 580 / maxPages)}
                x2={chartW - padR}
                y2={padT + plotH * (1 - 580 / maxPages)}
                stroke="var(--tau-warn)"
                strokeOpacity={0.75}
                strokeDasharray="6 4"
              />
              <text x={padL + 8} y={padT + plotH * (1 - 580 / maxPages) - 6} fill="var(--tau-warn)" fontSize={11} fontWeight={600}>
                月均 580 页
              </text>

              {/* 6 根渐变柱条 */}
              {CHART_SERIES.map((s, i) => {
                const barW = 66;
                const x = padL + step * i + (step - barW) / 2;
                const h = (s.pages / maxPages) * plotH;
                const y = padT + plotH - h;
                const isPeak = s.key === "11月";
                const active = drill?.key === s.key || pressed === `chart-bar:${s.key}`;
                return (
                  <g key={s.key}>
                    <rect
                      x={x}
                      y={y}
                      width={barW}
                      height={h}
                      rx={9}
                      fill={isPeak ? "url(#chartBarPeak)" : "url(#chartBarGrad)"}
                      fillOpacity={drill && !active ? 0.28 : 1}
                      stroke={active ? "var(--tau-ink-1)" : "none"}
                      strokeWidth={active ? 2 : 0}
                    />
                    <text x={x + barW / 2} y={y - 10} textAnchor="middle" fill={isPeak ? "var(--tau-accent-text)" : "var(--tau-ink-1)"} fontSize={12.5} fontWeight={700} className="tabular-nums">
                      {s.pages} 页
                    </text>
                    <text x={x + barW / 2} y={padT + plotH + 24} textAnchor="middle" fill={isPeak ? "var(--tau-ink-1)" : "var(--tau-ink-2)"} fontSize={13} fontWeight={isPeak ? 700 : 500}>
                      {s.key}
                    </text>
                  </g>
                );
              })}

              {/* 累计折线与节点 */}
              <path d={linePath} fill="none" stroke="var(--tau-info)" strokeWidth={2.5} strokeLinejoin="round" />
              {points.map(p => (
                <circle key={p.s.key} cx={p.x} cy={p.y} r={5} fill="var(--tau-bg-surface)" stroke="var(--tau-info)" strokeWidth={2.5} />
              ))}
            </svg>

            {/* DOM 热区供光标精确点击柱条 */}
            {CHART_SERIES.map((s, i) => {
              const barW = 66;
              const x = padL + step * i + (step - barW) / 2;
              const h = (s.pages / maxPages) * plotH;
              const y = padT + plotH - h;
              return <span key={s.key} data-hit={`chart-bar:${s.key}`} className="absolute" style={{ left: x, top: y, width: barW, height: h }} />;
            })}
          </div>
        </div>
      </div>

      {/* 右侧配置与下钻明细抽屉 */}
      <div className="border-line-1 bg-surface flex w-[348px] shrink-0 flex-col border-l p-5">
        {drill && drill.t > 0 && drillItem ? (
          <div className="flex h-full flex-col" style={{ opacity: Math.min(1, drill.t * 1.5), transform: `translateX(${(1 - Math.min(1, drill.t)) * 18}px)` }}>
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="bg-accent text-ink-inverse rounded-full px-2.5 py-0.5 text-[12px] font-semibold">
                  {drillItem.key} · {drillItem.pages} 页
                </span>
                <span className="text-tau-sm text-ink-3 tabular-nums">{drillBooks.length} 本书</span>
              </div>
              <X className="text-ink-3 size-4" strokeWidth={1.75} />
            </div>
            <div className="text-tau-tiny text-ink-3 mb-2.5">下钻明细 · 点击任意记录展开行详情</div>
            <div className="flex flex-col gap-2.5">
              {drillBooks.map(book => {
                const pct = Math.round((book.read / book.pages) * 100);
                return (
                  <div key={book.id} className="border-line-1 bg-surface rounded-[11px] border p-3 shadow-xs">
                    <div className="flex items-center gap-2.5">
                      <span className="size-8 shrink-0 rounded-[7px]" style={{ backgroundImage: COVER_GRADIENTS[book.cover % COVER_GRADIENTS.length] }} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ink-1 text-tau-body truncate font-semibold">{book.title}</span>
                          <Tag value={book.status} compact />
                        </div>
                        <div className="text-ink-3 text-tau-tiny mt-0.5 flex items-center justify-between">
                          <span>{book.author}</span>
                          <Stars value={book.rating} size={12} />
                        </div>
                      </div>
                    </div>
                    <div className="mt-2.5 flex items-center gap-2">
                      <div className="bg-hover h-1.5 flex-1 overflow-hidden rounded-full">
                        <div className="bg-accent h-full rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="text-ink-2 text-[11px] font-medium tabular-nums">{pct}%</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="text-tau-meta text-ink-1 font-semibold">10 种图表形态</div>
            <div className="grid grid-cols-2 gap-1.5">
              {["柱折组合", "柱状图", "折线面积", "环形图", "散点气泡", "雷达图", "漏斗图", "矩形树图", "日历热力", "单指标"].map(kind => (
                <div
                  key={kind}
                  className={clsx("rounded-tau-sm border px-2.5 py-1.5 text-[12px]", kind === "柱折组合" ? "border-accent bg-accent-soft text-accent-text font-medium" : "border-line-1 text-ink-2")}
                >
                  {kind}
                </div>
              ))}
            </div>
            <div className="border-line-2 space-y-2.5 border-t pt-3 text-[12.5px]">
              <div className="flex justify-between">
                <span className="text-ink-3">日期分桶</span>
                <span className="text-ink-1 font-medium">阅读计划 · 按月</span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-3">主指标</span>
                <span className="text-ink-1 font-medium">页数 · 求和</span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-3">次轴折线</span>
                <span className="text-ink-1 font-medium">累计页数</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// —— 外壳：标题行 + 6 视图标签栏 + 工具栏

export type ViewKind = "table" | "kanban" | "timeline" | "gallery" | "calendar" | "chart";
export type ViewTab = { key: string; name: string; kind: ViewKind };

const VIEW_ICON: Record<ViewKind, LucideIcon> = {
  table: Table2,
  kanban: SquareKanban,
  timeline: GanttChart,
  gallery: LayoutGrid,
  calendar: CalendarDays,
  chart: BarChart3,
};

export function DbWorkspace({
  title,
  titleSlot,
  tabs,
  active,
  pressed,
  readOnly,
  grouped,
  highlighted,
  panel,
  progress,
  children,
}: {
  title: string;
  titleSlot?: ReactNode;
  tabs: ViewTab[];
  active: string;
  pressed?: string;
  readOnly?: boolean;
  grouped?: boolean;
  highlighted?: boolean;
  panel?: ReactNode;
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
          <div className="flex h-full items-center gap-4">
            {tabs.map(v => {
              const on = v.key === active;
              const Icon = VIEW_ICON[v.kind];
              return (
                <span key={v.key} data-hit={`tab:${v.key}`} className={clsx("relative inline-flex h-full shrink-0 items-center gap-1.5 px-1", on ? "text-ink-1 font-medium" : "text-ink-3")}>
                  <Icon className="size-[14px] shrink-0 opacity-80" strokeWidth={1.75} />
                  <span className="text-tau-body flex h-7 items-center">{v.name}</span>
                  {on && <span className="bg-ink-1 absolute inset-x-0 -bottom-px h-0.5 rounded-full" />}
                </span>
              );
            })}
            {!readOnly && (
              <span data-hit="view-add" className={clsx("text-ink-3 grid size-6 shrink-0 place-items-center rounded-[6px]", pressed === "view-add" && "bg-hover")}>
                <Plus className="size-4" strokeWidth={1.75} />
              </span>
            )}
          </div>
          <div className="ml-auto flex items-center gap-0.5">
            {readOnly && <Pill icon={Eye} label="字段" />}
            <span className="text-ink-3 grid size-7 place-items-center rounded-[8px]">
              <Search className="size-[15px]" strokeWidth={1.75} />
            </span>
            <Pill icon={Filter} label="筛选" />
            <Pill icon={ArrowDownUp} label="排序" />
            <Pill icon={Layers} label={grouped ? "分组 · 状态" : "分组"} hit="tool:group" active={grouped} pressed={pressed === "tool:group"} />
            {!readOnly && <Pill icon={Highlighter} label={highlighted ? "高亮 · 1" : "高亮"} hit="tool:highlight" active={highlighted} pressed={pressed === "tool:highlight"} />}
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

function Pill({ icon: Icon, label, hit, active, pressed }: { icon: LucideIcon; label: string; hit?: string; active?: boolean; pressed?: boolean }) {
  return (
    <span
      data-hit={hit}
      className={clsx("flex h-7 items-center gap-1.5 rounded-[8px] px-2.5", active ? "bg-accent-soft text-accent-text font-medium" : pressed ? "bg-hover text-ink-1" : "text-ink-3")}
    >
      <Icon className="size-[13px]" strokeWidth={1.75} />
      <span className="text-tau-meta">{label}</span>
    </span>
  );
}

// —— 实时查询：状态、查询开关与 JavaScript / DSL 双模式编辑区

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

export function QueryEditor({
  lang = "JavaScript",
  params,
  lines,
  shown,
  prompt,
}: {
  lang?: "查询语言" | "JavaScript";
  params?: Record<string, string | number>;
  lines: string[];
  shown: number;
  prompt?: string;
}) {
  return (
    <div className="mx-8 mb-3 flex-none rounded-[11px] shadow-[inset_0_0_0_1px_var(--tau-line-1)]">
      <div className="border-line-2 flex min-h-10 items-center gap-2 border-b py-1.5 pr-2.5 pl-3">
        <span className="bg-accent-soft text-accent-text text-tau-tiny inline-flex h-[24px] items-center gap-1 rounded-[6px] px-2 font-semibold">
          {lang}
          <ChevronDown className="size-3" strokeWidth={2} />
        </span>
        <span className="text-ink-3 text-tau-tiny">支持 DSL / JavaScript 跨源查询</span>
        {params && (
          <div className="ml-2 flex items-center gap-1.5">
            {Object.entries(params).map(([k, v]) => (
              <span key={k} className="border-line-1 bg-hover/60 text-tau-tiny inline-flex h-[22px] items-center gap-1 rounded-full border px-2">
                <span className="text-ink-3">{k}</span>
                <span className="text-ink-1 font-medium">{String(v)}</span>
              </span>
            ))}
          </div>
        )}
        <span className="flex-1" />
        <ChevronUp className="text-ink-3 size-4" strokeWidth={1.75} />
      </div>
      <div className="font-tau-mono py-2 text-[12px]">
        {lines.map((line, i) => {
          const count = i < Math.floor(shown) ? line.length : i === Math.floor(shown) ? Math.round(line.length * (shown - i)) : 0;
          if (count <= 0) return null;
          return (
            <div key={i} className="flex leading-[1.65]">
              <span className="text-ink-3 w-9 shrink-0 pr-3 text-right tabular-nums select-none">{i + 1}</span>
              <span className="whitespace-pre">
                <CodeHighlight text={line.slice(0, count)} />
              </span>
            </div>
          );
        })}
      </div>
      {prompt && (
        <div className="bg-ok-soft border-line-2 text-ok text-tau-meta flex min-h-[36px] items-center gap-2 border-t pr-2 pl-3">
          <Check className="size-4" strokeWidth={2} />
          <span className="flex-1 truncate">{prompt}</span>
        </div>
      )}
    </div>
  );
}

function CodeHighlight({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /("[^"]*"?)|\b(const|await|return|TABLE|AS|FROM|WHERE|SORT|DESC|ASC|LIMIT)\b|\b(Promise|data|ctx|Math|cards|articles|collect|filter|sort|map|detail|params)\b/g;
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
