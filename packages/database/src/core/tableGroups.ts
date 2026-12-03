import type PluginManager from "../PluginManager";
import type { CellValue, ColumnDef, GroupGranularity, RowData } from "../types";
import type { RowGroup } from "../views/types";
import { acceptsCellText } from "./cells";
import { cloneCellValue } from "./fill";
import { isDerivedFieldType } from "./relations";
import { startOfWeek } from "@tau/shared/calendar-utils";
import type { DatePluginConfig, DateValue } from "../plugins/DatePlugin";

/** 表格普通行高度（px） */
export const TABLE_ROW_HEIGHT = 40;
/** 分组表头内容区高度（px） */
export const TABLE_GROUP_HEADER_HEIGHT = 40;
/** 展开组后下一组表头上方的呼吸留白（px） */
export const TABLE_GROUP_SPACER_HEIGHT = 16;

export type TableVirtualItem =
  | {
      type: "group-header";
      key: string;
      group: RowGroup;
      column: ColumnDef;
      columnValue: CellValue;
      collapsed: boolean;
      /** 紧接在展开组之后时上方加呼吸留白，不铺条带底色 */
      spaced: boolean;
      height: number;
    }
  | {
      type: "row";
      key: string;
      row: RowData;
      rowIndex: number;
      height: number;
    };

/**
 * 构建表格虚拟列表的异构项：
 * - 非分组视图只包含 row 项（默认 40px，可随行高档位调整）
 * - 分组视图按组输出 group-header（首组或紧邻折叠组 40px；展开组后 56px 含 16px 上留白），
 *   折叠态直接省略该组全部行，避免大组折叠时仍占虚拟项与布局计算
 */
export function buildTableVirtualItems(
  groups: readonly RowGroup[],
  isGrouped: boolean,
  collapsedKeys: ReadonlySet<string>,
  rowHeightPx: number = TABLE_ROW_HEIGHT
): TableVirtualItem[] {
  const items: TableVirtualItem[] = [];
  let rowIndex = 0;
  let prevExpanded = false;

  groups.forEach((group, groupIndex) => {
    const hasHeader = isGrouped && group.key !== "__all__" && Boolean(group.column);
    const collapsed = hasHeader && collapsedKeys.has(group.key);
    if (hasHeader && group.column) {
      const spaced = groupIndex > 0 && prevExpanded;
      items.push({
        type: "group-header",
        key: JSON.stringify(["group-header", group.key]),
        group,
        column: group.column,
        columnValue: group.rows[0]?.[group.column.id] ?? null,
        collapsed,
        spaced,
        height: TABLE_GROUP_HEADER_HEIGHT + (spaced ? TABLE_GROUP_SPACER_HEIGHT : 0),
      });
      prevExpanded = !collapsed;
    }
    if (collapsed) return;
    for (const row of group.rows) {
      items.push({
        type: "row",
        key: JSON.stringify(["row", row.id]),
        row,
        rowIndex: ++rowIndex,
        height: rowHeightPx,
      });
    }
  });

  return items;
}

/** 该分组列是否允许「组内添加行」并反写分组字段值 */
export function canAddRowInGroup(column: ColumnDef, plugins: PluginManager): boolean {
  if (column.readonly || isDerivedFieldType(column.type)) return false;
  return acceptsCellText(column, plugins);
}

/**
 * 推导「在分组内添加行」时应自动预填的分组字段值：
 * - 未分组/空组返回 null
 * - 日期列按粒度归一化到当天零点 / 该周周一 / 该月 1 日
 * - 其余可写列深拷贝组首行的原值
 */
export function groupInitialCellValue(
  column: ColumnDef,
  group: RowGroup,
  granularity: GroupGranularity = "month",
  plugins?: PluginManager
): CellValue | undefined {
  if (
    column.readonly ||
    isDerivedFieldType(column.type) ||
    (plugins && !canAddRowInGroup(column, plugins))
  )
    return undefined;
  if (group.empty) return null;
  const sample = group.rows[0]?.[column.id];
  if (sample === null || sample === undefined) return null;

  if (column.type === "date") {
    const cfg = column.config as DatePluginConfig | undefined;
    const field = cfg?.groupField || "start";
    const rawTs =
      typeof sample === "number"
        ? sample
        : typeof sample === "object" && sample !== null && field in sample
          ? (sample as DateValue)[field]
          : null;
    if (typeof rawTs !== "number" || !Number.isFinite(rawTs)) return null;
    const d = new Date(rawTs);
    let normalized: Date;
    if (granularity === "day") {
      normalized = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    } else if (granularity === "week") {
      const monday = startOfWeek(d);
      normalized = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate());
    } else {
      normalized = new Date(d.getFullYear(), d.getMonth(), 1);
    }
    const ts = normalized.getTime();
    return { start: ts, end: cfg?.isRange && field === "start" ? null : ts };
  }

  return cloneCellValue(sample);
}

/** 为内联快速建列生成不重名的默认列标题（如「数字」→「数字 2」） */
export function nextUniqueColumnTitle(
  baseTitle: string,
  existingColumns: readonly Pick<ColumnDef, "title">[]
): string {
  const base = baseTitle.trim() || "列";
  const taken = new Set(existingColumns.map(col => col.title.trim()));
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base} ${suffix}`)) suffix++;
  return `${base} ${suffix}`;
}
