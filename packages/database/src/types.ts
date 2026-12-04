import type React from "react";
import type { DatabaseMessageKey, DatabaseT } from "./i18n";
import type {
  ColumnDef as SharedColumnDef,
  CellValue as SharedCellValue,
  DataTableViewType,
  TableViewConfig,
  GalleryViewConfig,
  CalendarViewConfig,
  CalendarViewMode,
  KanbanViewConfig,
  KanbanCardTemplate,
  KanbanCardDisplayConfig,
  KanbanDateBucketMode,
  TimelineViewConfig,
  TimelineZoom,
  ChartViewKind,
  ChartDateBucket,
  ChartAggOp,
  ChartSortMode,
  ChartViewConfig,
  TableRowHeight,
  TableHighlightColor,
  TableHighlightScope,
  TableHighlightRule,
  TableViewOptions,
  SortRule,
  GroupRule,
  GroupGranularity,
  FilterGroup,
  FilterNode,
  FilterCondition,
  FilterLogicOperator,
  ValidationRule,
  AggregateOp,
  FooterSpec,
} from "@tau/shared/database-types";
import type { Scalar, ValueType } from "./core/formula/types";
import type { SELECT_COLORS } from "./constants";
import type { DatabaseImage, RowDeleteImpact } from "./DatabaseHostContext";
import type { DatabaseExtension } from "./extensions";
import type { DatabaseFieldModel } from "./model/field-model";
import type { RelatedTables } from "./core/relations";
import type { DatabaseRelationHost } from "./RelationHostContext";
import type { DatabaseDataTransferHost } from "./DataTransferHostContext";
import type PluginManager from "./PluginManager";

// Re-export shared types
export type {
  TableViewConfig,
  GalleryViewConfig,
  CalendarViewConfig,
  CalendarViewMode,
  KanbanViewConfig,
  KanbanCardTemplate,
  KanbanCardDisplayConfig,
  KanbanDateBucketMode,
  TimelineViewConfig,
  TimelineZoom,
  ChartViewKind,
  ChartDateBucket,
  ChartAggOp,
  ChartSortMode,
  ChartViewConfig,
  TableRowHeight,
  TableHighlightColor,
  TableHighlightScope,
  TableHighlightRule,
  TableViewOptions,
  SortRule,
  GroupRule,
  GroupGranularity,
  FilterGroup,
  FilterNode,
  FilterCondition,
  FilterLogicOperator,
  ValidationRule,
  AggregateOp,
  FooterSpec,
};

// Extend shared types with local specifics
export type ColumnDef<T = unknown> = SharedColumnDef<T>;
export type CellValue = SharedCellValue | DatabaseImage[];
export interface RowData {
  id: string;
  [columnId: string]: CellValue;
}

export interface DatabaseData {
  columns: ColumnDef[];
  rows: RowData[];
  /** 宿主返回的撤销凭据，公共包不解析其内容。 */
  undoReceipt?: string;
}

/**
 * 视图类型：与持久化模型共用 @tau/shared 的单一来源（string）。
 * 内置四值为 @tau/shared 的 BUILT_IN_VIEW_TYPES（与包内 builtInViewDefinitions 由测试对账）；
 * 扩展视图要求带命名空间（含 "."）。
 */
export type DatabaseViewType = DataTableViewType;

export interface DatabaseView {
  id: number;
  name: string;
  type: DatabaseViewType;
  order: number;
  config: TableViewConfig;
}

export type CreateDatabaseView = Omit<DatabaseView, "id" | "config"> & {
  config?: Partial<TableViewConfig>;
};

/** 会话查询与持久视图共同组成一次查询，分组策略显式指定。 */
export interface DatabaseQuery {
  text: string;
  filters: FilterGroup | null;
  searchResults: readonly string[] | null;
  grouping: "view" | "none";
}

export interface RowChanges {
  upsert: RowData[];
  remove: string[];
  inserted?: string[];
  expected?: RowData[];
}

export type DatabaseCommand =
  | { type: "rows.apply"; changes: RowChanges }
  | { type: "rows.receive"; rows: RowData[] }
  | { type: "dataset.receive"; columns: ColumnDef[]; rows: RowData[] }
  | {
      type: "dataset.reconcile";
      columns: ColumnDef[];
      rows: RowData[];
      submitted?: DatabaseData;
    }
  | { type: "related.receive"; related: RelatedTables }
  | { type: "projection.refresh" }
  | { type: "column.configure"; id: string; config: unknown }
  | { type: "column.resize"; id: string; width: number }
  | { type: "view.receive"; view: DatabaseView; activate?: boolean }
  | { type: "view.remove"; id: number }
  | { type: "views.reorder"; ids: number[] };

export interface DatabaseHistoryChange {
  entry: object;
  direction: "forward" | "backward";
  replace?: boolean;
}

export interface DatabaseChange {
  history?: DatabaseHistoryChange;
  before?: DatabaseData;
  restore?: string;
  source: "user" | "external";
  rows: RowChanges;
  dataChanged: boolean;
  columnsChanged?: boolean;
  expectedColumns?: ColumnDef[];
  viewChanged: boolean;
}

// Database-specific configuration
export interface DatabaseConfig {
  allowAddColumn?: boolean;
  allowDeleteColumn?: boolean;
  allowAddRow?: boolean;
  /** 宿主新增入口无法接收分组默认值时关闭组内新增，普通新增不受影响。 */
  allowAddRowInGroup?: boolean;
  allowDeleteRow?: boolean;
  /** 数据只读时仍允许列宽、列序与表尾等展示配置。 */
  allowViewEditing?: boolean;
}

export interface DatabaseProps {
  /** 初始数据；挂载后的外部变更通过 DatabaseRef 显式操作。 */
  data: RowData[];
  columns: ColumnDef[];
  views: DatabaseView[];
  activeViewId: number;
  viewConfig: TableViewConfig;
  config?: DatabaseConfig;
  /** 声明式扩展集合；引用在实例生命周期内必须稳定，变更会抛错 */
  extensions?: readonly DatabaseExtension[];
  /** 关联字段的宿主能力；缺省时关联列只显示已读到的数据，不提供跨表动作 */
  relations?: DatabaseRelationHost;
  /** 导入导出的宿主能力：选择、读取与保存文件；缺省时只能复制视图 */
  dataTransfer?: DatabaseDataTransferHost;
  /** 复制行时由宿主克隆私有持久化字段（如正文）；返回 null 表示失败并中止本次复制 */
  prepareDuplicateRow?: (
    sourceRow: RowData,
    columns: readonly ColumnDef[]
  ) => Promise<Partial<RowData> | null>;
  /** 判定该行是否附带宿主正文，用于批量删除影响提示 */
  hasRowBody?: (row: RowData) => boolean;
  getRowDeleteImpact?: (rowIds: readonly string[]) => Promise<RowDeleteImpact>;
  onRowCleanup?: (row: RowData) => void | Promise<void>;
  onDetachedRowPatch?: (
    rowId: string,
    patch: Partial<RowData>,
    previousRow: RowData
  ) => Promise<boolean>;
  onDataChange?: (
    data: DatabaseData,
    change: DatabaseChange
  ) => DatabaseData | void | Promise<DatabaseData | void>;
  onViewConfigChange?: (config: TableViewConfig) => void;
  onActiveViewIdChange?: (viewId: number | null) => Promise<void>;
  onCreateView?: (view: CreateDatabaseView) => Promise<DatabaseView | null>;
  onDeleteView?: (viewId: number) => Promise<number | null>;
  onRenameView?: (viewId: number, name: string) => Promise<DatabaseView | null>;
  onUpdateView?: (
    viewId: number,
    updates: {
      name?: string;
      type?: DatabaseViewType;
      /** 目标视图类型的专属配置对象，宿主写入 viewOptions[type] */
      viewOptions?: unknown;
    }
  ) => Promise<DatabaseView | null>;
  onReorderViews?: (orderedIds: number[]) => Promise<void>;
  onRowDetailOpen?: (row: RowData) => void;
  onRowAdd?: (defaultData?: Partial<RowData>) => void;
  onRowDelete?: (rowId: string) => Promise<void>;
  theme?: "light" | "dark";
  readonly?: boolean;
  /** 嵌在页面那张纸内：去掉自身卡片外壳（底色 / 描边 / 阴影 / 圆角），页签条与表格直接铺在纸上 */
  bare?: boolean;
  /** 宿主对视图栏的补充：左侧前缀、右侧追加控件与去掉左右内距 */
  toolbar?: DatabaseToolbarOptions;
  className?: string;
}

export interface DatabaseToolbarOptions {
  lead?: React.ReactNode;
  extra?: React.ReactNode;
  flush?: boolean;
}

export interface FieldCapabilities {
  /** 值为内置日期格式且可写回：可作日历日期列、按日期粒度分组、排序面板的日期快捷项 */
  date?: boolean;
  /** 列 config 带选项列表且值为单个选项 id：可作看板分组列、公式中按选项比较 */
  singleOption?: boolean;
  /** 列 config 带选项列表且值为选项 id 数组：可作看板多列分组与泳道 */
  multiOption?: boolean;
  /** 值为布尔：可作看板「完成」列 */
  boolean?: boolean;
  /** 值为图片列表（DatabaseImage[]）：可作画廊/行详情封面来源 */
  images?: boolean;
}

/** 列配置编辑面板的受控 props：ColumnEditModal 在类型区下方渲染，draftConfig 由面板经 onChange 写回 */
export interface FieldConfigPanelProps<T> {
  config: T | undefined;
  onChange(config: T): void;
  onSubmit?(): void;
  /** 正在编辑的列；新建时为 null */
  column: ColumnDef<T> | null;
  columns: ColumnDef[];
  rows: RowData[];
  pluginManager: PluginManager;
  /** 弹窗当前列标题草稿（如公式预览表头的名字） */
  title: string;
  /** 保存校验失败的错误文本，与 setError 配对；面板决定展示位置 */
  error: string | null;
  setError(message: string | null): void;
  /** 按当前选择建议列名；弹窗只在新建且用户没改过列名时采用 */
  onSuggestTitle?(title: string): void;
}

/** validateConfig 的上下文：与列配置校验所需的环境一致（正在编辑的列、全表与插件管理器） */
export interface FieldConfigValidationContext {
  column: ColumnDef | null;
  columns: ColumnDef[];
  rows: RowData[];
  pluginManager: PluginManager;
  /** 包内词典翻译函数；内置面板用它本地化校验文案，缺省时返回中文兜底 */
  t?: DatabaseT;
}

/** 列配置编辑面板组件：可带 dialogWidth 静态属性声明弹窗宽度 */
export type FieldConfigPanelComponent<T> = React.ComponentType<FieldConfigPanelProps<T>> & {
  /** 配置面板需要更宽弹窗时声明（如公式构造器 880）；缺省 400 */
  dialogWidth?: number;
};

/** 字段参与批量改值的可选声明：供宿主自定义复杂多值字段复用批量操作条 */
export interface CellBatchEditSpec<T> {
  defaultValue: () => CellValue;
  canSubmit?: (draft: CellValue) => boolean;
  supportsAppendRemove?: (config: T | undefined) => boolean;
  merge?: (
    current: CellValue,
    incoming: CellValue,
    mode: "append" | "remove",
    config: T | undefined
  ) => CellValue;
  Editor: React.ComponentType<{
    column: ColumnDef<T>;
    value: CellValue;
    onChange: (value: CellValue) => void;
    onEscape: () => void;
  }>;
}

export interface CellPlugin<T> {
  type: string;
  name: string;
  /** 表头内联建列面板的分组归属；缺省时按内置分类落位 */
  category?: "common" | "media" | "computed";
  /** 可选：声明该字段支持在批量改值面板中编辑及追加/移除 */
  batchEdit?: CellBatchEditSpec<T>;
  /** 字段能力：声明该字段的值与内置同名格式兼容，视图与面板据此决定是否可用；静态声明，不从 valueType 推断 */
  capabilities?: FieldCapabilities;
  /** 字段的纯数据 model（值口径与配置版本迁移）；PluginManager 经 getModel 读取 */
  model?: DatabaseFieldModel<T>;
  // 列头显示的图标
  Icon?: React.ComponentType<{ className?: string }>;
  Renderer: React.ComponentType<{
    value: CellValue;
    column: ColumnDef;
    theme: "light" | "dark";
    readonly: boolean;
    onCellValueChange: (newValue: CellValue) => void;
  }>;
  // 单元格编辑器组件
  Editor?: React.ComponentType<{
    value: CellValue;
    column: ColumnDef;
    onCellValueChange: (newValue: CellValue) => void;
    onFinishEdit: (restoreFocus?: boolean) => void;
    onColumnChange: (column: ColumnDef) => void;
    theme: "light" | "dark";
    readonly: boolean;
    autoOpen?: boolean;
  }>;
  /** 行详情里的展示与编辑；声明后替代详情中的单元格渲染与点击进入编辑 */
  DetailRenderer?: React.ComponentType<{
    value: CellValue;
    column: ColumnDef;
    theme: "light" | "dark";
    readonly: boolean;
    onCellValueChange: (newValue: CellValue) => void;
  }>;
  getGroupKey?: (row: RowData, column: ColumnDef, granularity?: GroupGranularity) => string;
  sort?: (params: {
    a: CellValue;
    b: CellValue;
    column: ColumnDef;
    direction: "asc" | "desc";
    columnConfig: T | undefined;
    rowA: RowData;
    rowB: RowData;
  }) => number;
  editable?: boolean;
  beforeSave?: (value: CellValue, config: T) => CellValue;
  afterLoad?: (value: CellValue, config: T) => CellValue;
  /** 可按列决定（如公式列按结果类型给出不同操作符）；读取经 PluginManager.getFilterDefinitions */
  filters?:
    | CellFilterDefinition<T>[]
    | ((column: ColumnDef<T>, context?: CellFilterContext) => CellFilterDefinition<T>[]);
  search?: (searchValue: string, cellValue: CellValue, column: ColumnDef, row: RowData) => boolean;
  /** 参与汇总与公式时的值类型（可按列决定，如公式列取其结果类型）；不声明则该字段只能计数 */
  valueType?: ValueType | ((column: ColumnDef<T>) => ValueType | undefined);
  /** afterLoad 后的值 → 参与运算的标量；缺省按 valueType 取原值，取不到为 null（空） */
  toScalar?: (value: CellValue, column: ColumnDef<T>) => Scalar;
  /** 数值汇总结果的展示文本（如沿用数字列的小数位 / 前后缀、进度显示百分比） */
  formatScalar?: (value: number, column: ColumnDef<T>) => string;
  /** 列配置编辑面板：受控组件，ColumnEditModal 在类型区下方渲染；未声明的字段保存时不改动 config */
  ConfigPanel?: FieldConfigPanelComponent<T>;
  /** 保存前的最终校验（如公式的完整性检查）；失败时 ColumnEditModal 显示错误并中止保存 */
  validateConfig?(
    config: T | undefined,
    ctx: FieldConfigValidationContext
  ):
    | {
        ok: true;
        config: T;
        /** 随配置一起写入的本列单元格新值（如改成百分比时把 80 换成 0.8），与配置同一步撤销 */
        cellValues?: ColumnCellValue[];
      }
    | { ok: false; message: string };
}

// ValidationRule is imported from @tau/shared

/** 撤销快照只覆盖数据（行与列）；视图配置不进撤销。 */
export interface TableSnapshot {
  operation?: object;
  columns: ColumnDef[];
  rows: RowData[];
  /** 仅用于把恢复的行列放回原位，不回滚视图顺序 */
  columnOrder: string[];
  rowOrder: string[];
}

export interface CellCoord {
  rowId: string;
  columnId: string;
}

export interface SelectedRegion {
  start: CellCoord;
  end: CellCoord;
}

export interface SelectOption {
  id: string;
  name: string;
  color: (typeof SELECT_COLORS)[number];
}

/** 某一行在当前列的新值 */
export interface ColumnCellValue {
  rowId: string;
  value: CellValue;
}

export interface CellFilterValueEditorProps<TColumnConfig = unknown> {
  column: ColumnDef<TColumnConfig>;
  operator: string | null;
  value: CellValue | null;
  onChange: (value: CellValue | null) => void;
  theme: "light" | "dark";
}

export interface CellFilterContext {
  columns: readonly ColumnDef[];
  related: RelatedTables;
  plugins: PluginManager;
}

export interface CellFilterDefinition<TColumnConfig> {
  operator: string;
  label?: string;
  labelKey?: DatabaseMessageKey;
  /** 历史条件仍可展示与求值，但不再出现在新增操作符菜单中。 */
  hidden?: boolean;
  requiresValue?: boolean;
  getInitialValue?: (column: ColumnDef<TColumnConfig>) => CellValue | null;
  ValueEditor?: React.FC<CellFilterValueEditorProps<TColumnConfig>>;
  filter: (
    filterValue: CellValue | null,
    row: RowData,
    column: ColumnDef<TColumnConfig>
  ) => boolean;
}
