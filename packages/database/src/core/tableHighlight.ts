import type PluginManager from "../PluginManager";
import type {
  CellFilterDefinition,
  ColumnDef,
  RowData,
  TableHighlightColor,
  TableHighlightRule,
  TableRowHeight,
  TableViewConfig,
  TableViewOptions,
} from "../types";
import { isRelativeDateFilterValue } from "./dateFilter";
import { emptyRelated, type RelatedTables } from "./relations";
import { TABLE_ROW_HEIGHT } from "./tableGroups";
import { getViewOptions } from "./viewOptions";

export const TABLE_ROW_HEIGHT_PX: Record<TableRowHeight, number> = {
  compact: TABLE_ROW_HEIGHT,
  medium: 60,
  tall: 96,
};

export const TABLE_ROW_HEIGHTS: readonly TableRowHeight[] = ["compact", "medium", "tall"];

export const MAX_FROZEN_COLUMNS = 3;

export const TABLE_HIGHLIGHT_COLORS: readonly TableHighlightColor[] = [
  "red",
  "amber",
  "green",
  "blue",
  "purple",
  "muted",
];

const ROW_HEIGHT_SET = new Set<string>(TABLE_ROW_HEIGHTS);
const HIGHLIGHT_COLOR_SET = new Set<string>(TABLE_HIGHLIGHT_COLORS);

export interface NormalizedTableViewOptions {
  collapsedGroups: string[];
  rowHeight: TableRowHeight;
  frozenColumnCount: number;
  highlightRules: TableHighlightRule[];
}

export interface RowHighlightResult {
  rowColor: TableHighlightColor | null;
  cellColors: Readonly<Record<string, TableHighlightColor>>;
}

export const EMPTY_CELL_HIGHLIGHTS: Readonly<Record<string, TableHighlightColor>> = Object.freeze(
  {}
);

export const EMPTY_ROW_HIGHLIGHT: RowHighlightResult = Object.freeze({
  rowColor: null,
  cellColors: EMPTY_CELL_HIGHLIGHTS,
});

/** 均使用 @tau/themes 实色不透明语义底色，冻结列水平滚动时不会透底。 */
export const HIGHLIGHT_BG_CLASS: Record<TableHighlightColor, string> = {
  red: "bg-danger-soft",
  amber: "bg-warn-soft",
  green: "bg-tag-1-soft",
  blue: "bg-tag-2-soft",
  purple: "bg-tag-3-soft",
  muted: "bg-surface-hover",
};

/** 整行高亮时左侧 3px 竖条颜色 */
export const HIGHLIGHT_BAR_CLASS: Record<TableHighlightColor, string> = {
  red: "bg-danger",
  amber: "bg-warn",
  green: "bg-tag-1",
  blue: "bg-tag-2",
  purple: "bg-tag-3",
  muted: "bg-line-1",
};

/** 仅单元格高亮时的文字强调色 */
export const HIGHLIGHT_CELL_TEXT_CLASS: Record<TableHighlightColor, string> = {
  red: "text-danger font-medium",
  amber: "text-warn font-medium",
  green: "text-tag-1 font-medium",
  blue: "text-tag-2 font-medium",
  purple: "text-tag-3 font-medium",
  muted: "text-ink-3",
};

/** 规则面板色卡圆点样式（底色 + 描边，使用主题实色 token） */
export const HIGHLIGHT_SWATCH_CLASS: Record<TableHighlightColor, string> = {
  red: "bg-danger-soft border-danger/50",
  amber: "bg-warn-soft border-warn/50",
  green: "bg-tag-1-soft border-tag-1/50",
  blue: "bg-tag-2-soft border-tag-2/50",
  purple: "bg-tag-3-soft border-tag-3/50",
  muted: "bg-surface-hover border-line-1",
};

export function clampFrozenColumnCount(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(MAX_FROZEN_COLUMNS, Math.floor(raw)));
}

export function normalizeTableRowHeight(raw: unknown): TableRowHeight {
  return typeof raw === "string" && ROW_HEIGHT_SET.has(raw) ? (raw as TableRowHeight) : "compact";
}

function normalizeHighlightRule(raw: unknown): TableHighlightRule | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.id !== "string" || !candidate.id) return null;
  const scope = candidate.scope === "cell" ? "cell" : "row";
  const color =
    typeof candidate.color === "string" && HIGHLIGHT_COLOR_SET.has(candidate.color)
      ? (candidate.color as TableHighlightColor)
      : "amber";
  return {
    id: candidate.id,
    enabled: candidate.enabled !== false,
    scope,
    fieldId: typeof candidate.fieldId === "string" ? candidate.fieldId : null,
    operator: typeof candidate.operator === "string" ? candidate.operator : null,
    value: "value" in candidate ? (candidate.value as TableHighlightRule["value"]) : null,
    color,
  };
}

/** 读取并归一化表格视图专属选项（兼容历史只含 collapsedGroups 或未配置的情况） */
export function readTableViewOptions(
  viewConfig: Pick<TableViewConfig, "viewOptions"> | undefined
): NormalizedTableViewOptions {
  const raw = getViewOptions<TableViewOptions>(viewConfig, "table");
  const collapsedGroups = Array.isArray(raw?.collapsedGroups)
    ? raw.collapsedGroups.filter((key): key is string => typeof key === "string")
    : [];
  const highlightRules = Array.isArray(raw?.highlightRules)
    ? raw.highlightRules
        .map(normalizeHighlightRule)
        .filter((rule): rule is TableHighlightRule => rule !== null)
    : [];

  return {
    collapsedGroups,
    rowHeight: normalizeTableRowHeight(raw?.rowHeight),
    frozenColumnCount: clampFrozenColumnCount(raw?.frozenColumnCount),
    highlightRules,
  };
}

/** 检测高亮规则中是否包含已启用的动态相对日期条件（供跨午夜自动刷新使用） */
export function hasRelativeDateHighlight(
  rules: readonly TableHighlightRule[] | undefined | null
): boolean {
  if (!rules?.length) return false;
  return rules.some(rule => rule.enabled && isRelativeDateFilterValue(rule.value));
}

function hasEffectiveValue(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

interface CompiledHighlightRule {
  scope: "row" | "cell";
  fieldId: string;
  color: TableHighlightColor;
  column: ColumnDef;
  definition: CellFilterDefinition<unknown>;
  value: TableHighlightRule["value"];
}

/**
 * 编译表格条件高亮求值器：
 * - 复用 PluginManager.getFilterDefinitions，天然支持公式列与动态相对日期
 * - 规则未配置完整或被禁用时直接跳过，避免空规则误刷全表
 * - 整行规则按顺序取首条命中；单元格规则按顺序每列取首条命中，渲染时覆盖整行底色
 */
export function createHighlightEvaluator(
  rules: readonly TableHighlightRule[],
  columns: readonly ColumnDef[],
  plugins: PluginManager,
  related: RelatedTables = emptyRelated
): (row: RowData) => RowHighlightResult {
  if (!rules.length) return () => EMPTY_ROW_HIGHLIGHT;

  const columnMap = new Map(columns.map(col => [col.id, col]));
  const definitionsCache = new Map<string, CellFilterDefinition<unknown>[]>();
  const compiled: CompiledHighlightRule[] = [];

  for (const rule of rules) {
    if (!rule.enabled || !rule.fieldId || !rule.operator) continue;
    const column = columnMap.get(rule.fieldId);
    if (!column) continue;
    let definitions = definitionsCache.get(column.id);
    if (!definitions) {
      definitions = plugins.getFilterDefinitions(column, { columns, related });
      definitionsCache.set(column.id, definitions);
    }
    const definition = definitions.find(item => item.operator === rule.operator);
    if (!definition) continue;
    if (definition.requiresValue === true && !hasEffectiveValue(rule.value)) continue;
    compiled.push({
      scope: rule.scope === "cell" ? "cell" : "row",
      fieldId: column.id,
      color: HIGHLIGHT_COLOR_SET.has(rule.color) ? rule.color : "amber",
      column,
      definition,
      value: rule.value ?? null,
    });
  }

  if (!compiled.length) return () => EMPTY_ROW_HIGHLIGHT;

  return (row: RowData): RowHighlightResult => {
    let rowColor: TableHighlightColor | null = null;
    let cellColors: Record<string, TableHighlightColor> | null = null;

    for (const rule of compiled) {
      if (rule.scope === "row" && rowColor !== null) continue;
      if (rule.scope === "cell" && cellColors && rule.fieldId in cellColors) continue;

      let matched = false;
      try {
        matched = rule.definition.filter(rule.value, row, rule.column);
      } catch {
        matched = false;
      }
      if (!matched) continue;

      if (rule.scope === "row") {
        rowColor = rule.color;
      } else {
        if (!cellColors) cellColors = {};
        cellColors[rule.fieldId] = rule.color;
      }
    }

    if (rowColor === null && cellColors === null) return EMPTY_ROW_HIGHLIGHT;
    return {
      rowColor,
      cellColors: cellColors ?? EMPTY_CELL_HIGHLIGHTS,
    };
  };
}
