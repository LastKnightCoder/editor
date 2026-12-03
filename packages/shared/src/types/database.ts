// ============ Core Database Types ============
import type { ContentEntityTarget } from "@tau/db-schema/content-identities";
export type DataTableTarget = ContentEntityTarget;

export interface ColumnDef<T = unknown> {
  id: string;
  title: string;
  type: string;
  width?: number;
  config?: T;
  validation?: ValidationRule;
  hidden?: boolean;
  isPrimary?: boolean;
  readonly?: boolean;
}

export type CellValue = string | number | boolean | string[] | any;

export interface RowData {
  id: string;
  detailContentId?: number;
  [columnId: string]: CellValue;
}

export interface DataTable {
  id: number;
  createTime: number;
  updateTime: number;
  columns: ColumnDef[];
  rows: RowData[];
  activeViewId: number | null;
  refCount?: number;
  query?: { definition: import("../query-database/types").QueryDefinition; revision: number };
}

export interface DatabaseData {
  columns: ColumnDef[];
  rows: RowData[];
  /** 宿主返回的撤销凭据，公共包不解析其内容。 */
  undoReceipt?: string;
}

export interface DatabaseRowChanges {
  upsert: RowData[];
  remove: string[];
  inserted?: string[];
  expected?: RowData[];
}

export interface DatabaseDataChange {
  restore?: string;
  rows: DatabaseRowChanges;
  columnsChanged?: boolean;
  expectedColumns?: ColumnDef[];
}

// ============ View Types ============

/**
 * 数据表视图类型：内置六值为 BUILT_IN_VIEW_TYPES（"table" / "gallery" / "calendar" / "kanban" / "timeline" / "chart"）；
 * 扩展贡献的视图要求带命名空间（如 "acme.timeline"，含 "."），以免与内置及其它扩展冲突。
 * 持久化列 data_table_views.type 为 TEXT，不约束取值。
 */
export type DataTableViewType = string;

/** 内置视图类型（顺序即创建弹窗与类型下拉的展示顺序） */
export const BUILT_IN_VIEW_TYPES = [
  "table",
  "gallery",
  "calendar",
  "kanban",
  "timeline",
  "chart",
] as const;

export interface GalleryViewConfig {
  coverType: "detail" | "image";
  coverImageColumnId?: string;
}

export type CalendarViewMode = "month" | "week";

export interface CalendarViewConfig {
  dateColumnId?: string;
  mode?: CalendarViewMode;
  /** 周起始日：1 为周一（默认），0 为周日 */
  weekStartsOn?: 0 | 1;
}

export type KanbanCardTemplate = "compact" | "task" | "detail";

export type KanbanDateBucketMode = "smart" | "day" | "week" | "month";

export interface KanbanCardDisplayConfig {
  template?: KanbanCardTemplate;
  doneColumnId?: string;
  visibleFieldIds?: string[];
  showFieldLabels?: boolean;
}

export interface KanbanViewConfig {
  groupColumnId: string;
  columnOrder?: string[];
  cardDisplay?: KanbanCardDisplayConfig;
  /** 日期列分组时的时间分桶模式（默认 smart：已逾期 / 本周内 / 下周及以后 / 无日期） */
  dateBucketMode?: KanbanDateBucketMode;
  /** 可选次级分组（泳道）列 id */
  swimlaneColumnId?: string;
  /** 是否隐藏没有卡片的空列 */
  hideEmptyColumns?: boolean;
}

export type TimelineZoom = "day" | "week" | "month" | "quarter";

export interface TimelineViewConfig {
  startDateColumnId?: string;
  endDateColumnId?: string;
  colorColumnId?: string;
  zoom?: TimelineZoom;
  showSidebar?: boolean;
}

export type ChartViewKind =
  | "bar"
  | "line"
  | "combo"
  | "donut"
  | "scatter"
  | "radar"
  | "funnel"
  | "treemap"
  | "heatmap"
  | "kpi";

export type ChartDateBucket = "day" | "week" | "month" | "quarter" | "year";

export type ChartAggOp = "count" | "sum" | "avg" | "min" | "max" | "median";

export type ChartSortMode = "desc" | "asc" | "label";

export interface ChartViewConfig {
  kind?: ChartViewKind;
  dimensionColumnId?: string;
  scatterXColumnId?: string;
  scatterYColumnId?: string;
  heatmapDateColumnId?: string;
  dateBucket?: ChartDateBucket;
  agg?: ChartAggOp;
  valueColumnId?: string;
  splitColumnId?: string;
  secondaryValueColumnId?: string;
  sizeColumnId?: string;
  sort?: ChartSortMode;
  horizontal?: boolean;
  stacked?: boolean;
  area?: boolean;
  solidPie?: boolean;
  showLabels?: boolean;
  showReferenceLine?: boolean;
  heatmapWeeks?: number;
  kpiTarget?: number;
  configCollapsed?: boolean;
}

export type TableRowHeight = "compact" | "medium" | "tall";

export type TableHighlightColor = "red" | "amber" | "green" | "blue" | "purple" | "muted";

export type TableHighlightScope = "row" | "cell";

export interface TableHighlightRule {
  id: string;
  enabled: boolean;
  scope: TableHighlightScope;
  fieldId: string | null;
  operator: string | null;
  value: CellValue | null;
  color: TableHighlightColor;
}

export interface TableViewOptions {
  /** 已折叠的分组键 */
  collapsedGroups?: string[];
  /** 行高与自动换行档位：compact 40px / medium 60px / tall 96px */
  rowHeight?: TableRowHeight;
  /** 冻结左侧前 N 个可见数据列（0–3；> 0 时序号列同步固定） */
  frozenColumnCount?: number;
  /** 条件高亮规则列表 */
  highlightRules?: TableHighlightRule[];
}

export interface TableViewConfig {
  columnOrder: string[];
  rowOrder: string[];
  columnWidths?: Record<string, number>;
  hiddenColumnIds?: string[];
  groupBy?: GroupRule | null;
  sorts: SortRule[];
  filters?: FilterGroup | null;
  /** 视图专属配置：键为视图 type 字符串，值由该视图自行解释；主进程只校验为 JSON 对象 */
  viewOptions?: Record<string, unknown>;
  /** 表尾汇总：列 id → 汇总方式；未登记的列不显示汇总值 */
  footer?: Record<string, FooterSpec>;
}

// ============ Footer Types ============

export type AggregateOp =
  | "sum"
  | "avg"
  | "median"
  | "min"
  | "max"
  | "countAll"
  | "countNonEmpty"
  | "countEmpty"
  | "unique";

/**
 * 单列汇总，或以各列汇总为叶子的组合表达式。
 * aggregate.op 放宽为 string：内置 9 个见 AggregateOp（公式仍只认这些），
 * 扩展可贡献带命名空间的表尾算子；主进程对该值只校验字符串、原样保留。
 */
export type FooterSpec = { kind: "aggregate"; op: string } | { kind: "expr"; expr: FormulaExpr };

// ============ Relation Types ============

/** 关联列：单元格值为目标表行 id 数组（按用户选择顺序） */
export interface RelationColumnConfig {
  targetTableId: number;
  limit: "one" | "many";
  /** 双向关联时对方表中的反向列；两列互相记录 */
  reverseColumnId?: string;
  /** 新建双向关联时对方列的标题；写路径建好反向列后改为记录 reverseColumnId */
  reverseTitle?: string;
}

/** 引用列的取值方式：show 原样列出目标字段的值，其余与表尾汇总一致 */
export type LookupOp = "show" | AggregateOp;

/** 引用列：经本表的关联列读取目标表某个字段；值不落库，读取时计算 */
export interface LookupColumnConfig {
  relationColumnId: string;
  targetColumnId: string;
  op: LookupOp;
}

// ============ Formula Types ============

/** 公式参与运算的值类型；date 为毫秒时间戳 */
export type FormulaValueType = "number" | "text" | "boolean" | "date";

export type FormulaBinaryOp = "+" | "-" | "*" | "/";
export type FormulaCompareOp = ">" | ">=" | "<" | "<=" | "==" | "!=" | "contains";

export type FormulaFn =
  | "today"
  | "now"
  | "dateDiff"
  | "dateAdd"
  | "formatDate"
  | "year"
  | "month"
  | "day"
  | "round"
  | "floor"
  | "ceil"
  | "abs"
  | "min"
  | "max"
  | "length"
  | "trim"
  | "replace"
  | "lower"
  | "upper"
  | "coalesce"
  | "toNumber"
  | "toText";

/**
 * 受限表达式树：只在存储与校验层使用，不向用户展示。
 * column 只出现在单行公式里，aggregate 只出现在表尾组合表达式里。
 */
export type FormulaExpr =
  | { kind: "literal"; value: number | string | boolean | null }
  | { kind: "column"; columnId: string }
  | { kind: "aggregate"; op: AggregateOp; columnId: string }
  | { kind: "binary"; op: FormulaBinaryOp; left: FormulaExpr; right: FormulaExpr }
  | { kind: "compare"; op: FormulaCompareOp; left: FormulaExpr; right: FormulaExpr }
  | { kind: "logic"; op: "and" | "or"; operands: FormulaExpr[] }
  | { kind: "not"; operand: FormulaExpr }
  | { kind: "if"; test: FormulaExpr; then: FormulaExpr; else: FormulaExpr }
  | { kind: "concat"; parts: FormulaExpr[] }
  | { kind: "empty"; operand: FormulaExpr }
  | { kind: "call"; fn: FormulaFn; args: FormulaExpr[] };

/** 公式列的 ColumnDef.config；output 由校验推导后写入 */
export interface FormulaColumnConfig {
  expr: FormulaExpr;
  output: FormulaValueType;
}

export interface DataTableView {
  id: number;
  tableId: number;
  name: string;
  type: DataTableViewType;
  order: number;
  config: TableViewConfig;
  createTime: number;
  updateTime: number;
}

export type CreateDataTableView = Omit<
  DataTableView,
  "id" | "createTime" | "updateTime" | "config" | "tableId"
> & {
  tableId: DataTableTarget;
  config?: Partial<TableViewConfig>;
};

export type UpdateDataTableView = Omit<DataTableView, "createTime" | "updateTime" | "tableId"> & {
  tableId: DataTableTarget;
};

// ============ Filter Types ============

export type FilterLogicOperator = "and" | "or";

export interface FilterCondition {
  id: string;
  type: "condition";
  fieldId: string | null;
  operator: string | null;
  value: CellValue | null;
}

export interface FilterGroup {
  id: string;
  type: "group";
  logic: FilterLogicOperator;
  children: FilterNode[];
}

export type FilterNode = FilterCondition | FilterGroup;

// ============ Sort and Group Types ============

export interface SortRule {
  id: string;
  fieldId: string;
  direction: "asc" | "desc";
  priority: number;
}

/** 日期分组的聚合粒度（仅日期类字段生效，缺省按月） */
export type GroupGranularity = "day" | "week" | "month";

export interface GroupRule {
  id: string;
  fieldId: string;
  granularity?: GroupGranularity;
}

// ============ Validation Types ============

export interface ValidationRule {
  required?: boolean;
  min?: number;
  max?: number;
  pattern?: RegExp;
  custom?: (value: CellValue) => string | null;
}

// ============ Hook Result Type ============

export interface DatabaseHookResult {
  loading?: boolean;
  issue?: { kind: "read"; cause: unknown };
  table: DataTable | null;
  views: DataTableView[];
  activeViewId: number | null;
  onDataChange?: (
    data: DatabaseData,
    change?: DatabaseDataChange
  ) => Promise<DatabaseData | void> | DatabaseData | void;
  onViewConfigChange?: (config: TableViewConfig) => Promise<void> | void;
  onActiveViewIdChange?: (viewId: number | null) => Promise<void> | void;
  onCreateView?: (view: CreateDataTableView) => Promise<DataTableView | null>;
  onDeleteView?: (viewId: number) => Promise<number | null>;
  onRenameView?: (viewId: number, name: string) => Promise<DataTableView | null>;
  onUpdateView?: (
    viewId: number,
    updates: {
      name?: string;
      type?: DataTableViewType;
      /** 目标视图类型的专属配置对象，宿主写入 viewOptions[type] */
      viewOptions?: unknown;
    }
  ) => Promise<DataTableView | null>;
  onReorderViews?: (orderedIds: number[]) => Promise<void>;
  /** 静默重读表与视图 */
  reload?: () => Promise<void>;
}
