import type PluginManager from "../PluginManager";
import type { ColumnDef, GroupGranularity, RowData, TableViewConfig } from "../types";
import type { RowGroup } from "../views/types";
import type { DatePluginConfig, DateValue } from "../plugins/DatePlugin";
import { getViewOptions, setViewOptions } from "./viewOptions";
import { isDerivedFieldType } from "./relations";

const emptyKeys: readonly string[] = [];

export function collapsedTableGroups(view: TableViewConfig): readonly string[] {
  const keys = getViewOptions<{ collapsedGroups?: unknown }>(view, "table")?.collapsedGroups;
  return Array.isArray(keys)
    ? keys.filter((key): key is string => typeof key === "string")
    : emptyKeys;
}

export function pruneCollapsedTableGroups(
  view: TableViewConfig,
  validKeys: ReadonlySet<string>
): TableViewConfig {
  const previous = collapsedTableGroups(view);
  const next = [...new Set(previous)].filter(key => validKeys.has(key));
  if (next.length === previous.length && next.every((key, index) => key === previous[index]))
    return view;
  return setViewOptions(view, "table", {
    ...getViewOptions<Record<string, unknown>>(view, "table"),
    collapsedGroups: next,
  });
}

/** 分组身份包含字段与日期口径，空值不与用户文本共用键。 */
export function rowGroupIdentity(
  row: RowData,
  column: ColumnDef,
  plugins: PluginManager,
  granularity: GroupGranularity = "month"
): Pick<RowGroup, "key" | "label" | "empty"> {
  const value = row[column.id];
  const plugin = plugins.getPlugin(column.type);
  const rawKey = plugin?.getGroupKey?.(row, column, granularity) ?? "";
  const dateField =
    column.type === "date"
      ? ((column.config as DatePluginConfig | undefined)?.groupField ?? "start")
      : null;
  const empty =
    value === null ||
    value === undefined ||
    value === "" ||
    !rawKey ||
    (Array.isArray(value) && value.length === 0) ||
    (isDerivedFieldType(column.type) && plugin?.toScalar?.(value, column) === null) ||
    (dateField !== null && typeof value === "object" && (value as DateValue)[dateField] == null);
  return {
    key: JSON.stringify([
      column.id,
      column.type,
      dateField,
      dateField ? granularity : null,
      empty ? null : rawKey,
    ]),
    label: empty ? "" : rawKey,
    empty,
  };
}
