import type {
  CellFilterDefinition,
  ColumnDef,
  RowData,
  FilterGroup,
  TableViewConfig,
  DatabaseQuery,
} from "../types";
import type PluginManager from "../PluginManager";
import { deriveFormulaRows } from "./formula/derive";
import { deriveRelatedRows, emptyRelated, type RelatedTables } from "./relations";
import { getViewOptions } from "./viewOptions";
import type { DatabaseViewDefinition, RowGroup } from "../views/types";
import { collapsedTableGroups, rowGroupIdentity } from "./grouping";

export type { RowGroup };

export interface DatabaseProjection {
  /** 按记录 ID 去重的全部行，包含折叠组；供汇总与导出使用。 */
  allRows: RowData[];
  rows: RowData[];
  rowIds: string[];
  columnIds: string[];
  groups: RowGroup[];
  grouped: boolean;
  canReorder: boolean;
  groupKeys: ReadonlySet<string>;
  collapsedGroups: ReadonlySet<string>;
}

export const emptyQuery: DatabaseQuery = {
  text: "",
  filters: null,
  searchResults: null,
  grouping: "view",
};

function uniqueGroupRows(groups: RowGroup[]): RowData[] {
  const rows = new Map<string, RowData>();
  for (const group of groups) {
    for (const row of group.rows) rows.set(row.id, row);
  }
  return [...rows.values()];
}

/** 展示与交互共用这一份投影；关联标题、引用列与公式列先派生再参与筛选 / 搜索 / 排序 / 分组。不读取组件、数据库或宿主业务状态。 */
export function projectDatabase(
  sourceRows: RowData[],
  columns: ColumnDef[],
  view: TableViewConfig,
  query: DatabaseQuery,
  plugins: PluginManager,
  viewDefinition?: DatabaseViewDefinition,
  related: RelatedTables = emptyRelated
): DatabaseProjection {
  const rows = deriveFormulaRows(
    deriveRelatedRows(sourceRows, columns, related, plugins),
    columns,
    plugins
  );
  const columnMap = new Map(columns.map(column => [column.id, column]));
  const filterDefinitions = new Map<string, CellFilterDefinition<unknown>[]>();
  const matches = (group: FilterGroup | null | undefined, row: RowData): boolean => {
    if (!group?.children?.length) return true;
    const checks = group.children.map(condition => {
      if (condition.type === "group") return matches(condition, row);
      const column = condition.fieldId ? columnMap.get(condition.fieldId) : undefined;
      if (!column || !condition.operator) return true;
      let definitions = filterDefinitions.get(column.id);
      if (!definitions) {
        definitions = plugins.getFilterDefinitions(column, { columns, related });
        filterDefinitions.set(column.id, definitions);
      }
      const rule = definitions.find(rule => rule.operator === condition.operator);
      if (!rule) return true;
      try {
        return rule.filter(condition.value ?? null, row, column);
      } catch {
        return true;
      }
    });
    return group.logic === "or" ? checks.some(Boolean) : checks.every(Boolean);
  };
  const results = query.searchResults === null ? null : new Set(query.searchResults);
  const text = query.text.trim();
  const filtered = rows.filter(
    row =>
      (!results || results.has(row.id)) &&
      matches(view.filters, row) &&
      matches(query.filters, row) &&
      (!text ||
        columns.some(column =>
          plugins.executeSearch(column.type, text, row[column.id], column, row)
        ))
  );
  // 与插入、拖动时的行序一致，重复 ID 以首次出现的位置为准。
  const ranks = new Map(
    [...new Set(query.searchResults ?? view.rowOrder)].map((id, index) => [id, index])
  );
  const rules =
    query.searchResults === null
      ? [...(view.sorts ?? [])].sort((a, b) => a.priority - b.priority)
      : [];
  const ordered = [...filtered].sort((a, b) => {
    for (const rule of rules) {
      const column = columnMap.get(rule.fieldId);
      if (!column) continue;
      const compared =
        plugins.getPlugin(column.type)?.sort?.({
          a: a[column.id],
          b: b[column.id],
          column,
          direction: rule.direction,
          columnConfig: column.config,
          rowA: a,
          rowB: b,
        }) ?? 0;
      if (compared) return compared;
    }
    return (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity) || 0;
  });
  const grouping = viewDefinition?.grouping;
  const groupColumn =
    grouping === undefined && query.grouping === "view"
      ? columnMap.get(view.groupBy?.fieldId ?? "")
      : undefined;
  let groups: RowGroup[] = [{ key: "__all__", label: "全部", rows: ordered, column: null }];
  if (viewDefinition && typeof viewDefinition.grouping === "function") {
    groups = viewDefinition.grouping({
      rows: ordered,
      sourceRows: rows,
      columns,
      columnMap,
      options: getViewOptions(view, viewDefinition.type),
      plugins,
      related,
    });
  } else if (groupColumn) {
    const granularity = view.groupBy?.granularity;
    const buckets = new Map<string, RowGroup>();
    for (const row of ordered) {
      const identity = rowGroupIdentity(row, groupColumn, plugins, granularity);
      const bucket = buckets.get(identity.key);
      if (bucket) bucket.rows.push(row);
      else buckets.set(identity.key, { ...identity, rows: [row], column: groupColumn });
    }
    groups = [...buckets.values()].sort((a, b) =>
      a.empty !== b.empty ? (a.empty ? 1 : -1) : a.label.localeCompare(b.label, "zh-CN")
    );
  }
  const table = !viewDefinition || viewDefinition.type === "table";
  const configuredGroupColumn = columnMap.get(view.groupBy?.fieldId ?? "");
  const groupKeys = new Set(
    table && configuredGroupColumn
      ? rows.map(
          row =>
            rowGroupIdentity(row, configuredGroupColumn, plugins, view.groupBy?.granularity).key
        )
      : []
  );
  const collapsedGroups = new Set(
    table ? collapsedTableGroups(view).filter(key => groupKeys.has(key)) : []
  );
  const allRows = uniqueGroupRows(groups);
  const projectedRows = collapsedGroups.size
    ? uniqueGroupRows(groups.filter(group => !collapsedGroups.has(group.key)))
    : allRows;
  const columnIds = [...new Set([...view.columnOrder, ...columns.map(column => column.id)])].filter(
    id => {
      const column = columnMap.get(id);
      return (
        column !== undefined &&
        !column.hidden &&
        (Boolean(column.isPrimary) || !view.hiddenColumnIds?.includes(id))
      );
    }
  );
  return {
    allRows,
    rows: projectedRows,
    rowIds: projectedRows.map(row => row.id),
    columnIds,
    groups,
    grouped: typeof grouping === "function" || grouping === "view" || Boolean(groupColumn),
    canReorder: query.searchResults === null && !text && rules.length === 0,
    groupKeys,
    collapsedGroups,
  };
}
