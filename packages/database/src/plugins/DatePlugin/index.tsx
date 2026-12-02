import { CellFilterDefinition, CellPlugin, GroupGranularity } from "../../types";
import Renderer from "./components/Renderer";
import Editor from "./components/Editor";
import DateFilterValueEditor from "./components/DateFilterValueEditor";
import DateConfigPanel from "./ConfigPanel";
import { CalendarDays } from "lucide-react";
import { startOfWeek } from "@tau/shared/calendar-utils";
import { dateFieldModel } from "./model";
import {
  DEFAULT_RELATIVE_DATE_VALUE,
  matchDateRange,
  matchDateTimestamp,
  type DateCompareOp,
} from "../../core/dateFilter";

// 日期插件配置类型
export interface DatePluginConfig {
  format?: string;
  showTime?: boolean; // 包含时间
  isRange?: boolean; // 结束日期
  sortField?: "start" | "end"; // 排序字段
  groupField?: "start" | "end"; // 分组字段
}

// 日期值类型（统一格式）
export interface DateValue {
  start: number | null;
  end: number | null;
}

const padDate = (value: number) => String(value).padStart(2, "0");

/** 本地时区自然日键：YYYY-MM-DD */
const dayKey = (date: Date) =>
  `${date.getFullYear()}-${padDate(date.getMonth() + 1)}-${padDate(date.getDate())}`;

/** 本地时区自然月键：YYYY-MM */
const monthKey = (date: Date) => `${date.getFullYear()}-${padDate(date.getMonth() + 1)}`;

/** 本地时区自然周键（周一起始）：周一日期 ~ 周日日期 */
const weekKey = (date: Date) => {
  const monday = startOfWeek(date);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return `${dayKey(monday)} ~ ${dayKey(sunday)}`;
};

const DatePlugin: CellPlugin<DatePluginConfig> = {
  type: dateFieldModel.type,
  name: "日期",
  editable: true,
  capabilities: { date: true },
  model: dateFieldModel,
  valueType: dateFieldModel.valueType,
  toScalar: dateFieldModel.toScalar,
  Renderer,
  Editor,
  ConfigPanel: DateConfigPanel,
  Icon: ({ className }) => <CalendarDays className={className} />,

  beforeSave: (value, config) => {
    if (value === null || value === undefined) {
      return { start: null, end: null };
    }

    // 如果已经是目标格式
    if (typeof value === "object" && value !== null && "start" in value && "end" in value) {
      const dateValue = value as DateValue;
      const start = dateValue.start;
      const end = dateValue.end;

      // 当不是范围模式时，确保 end = start
      if (!config?.isRange && start !== null) {
        return { start, end: start };
      }

      return { start, end };
    }

    // 时间戳输入统一为日期范围。
    if (typeof value === "number") {
      return { start: value, end: value };
    }

    if (value instanceof Date) {
      const ts = value.getTime();
      return { start: ts, end: ts };
    }

    return { start: null, end: null };
  },

  // 读取日期范围，非法字段按空值处理。
  afterLoad: value => {
    if (value === null || value === undefined) {
      return { start: null, end: null };
    }

    // 早期版本把单个时间戳直接存进单元格，读取时视作同一天的范围。
    if (typeof value === "number") {
      return { start: value, end: value };
    }

    if (typeof value === "object" && value !== null && "start" in value && "end" in value) {
      const dateValue = value as DateValue;
      return {
        start: typeof dateValue.start === "number" ? dateValue.start : null,
        end: typeof dateValue.end === "number" ? dateValue.end : null,
      };
    }

    return { start: null, end: null };
  },

  getGroupKey: (row, column, granularity: GroupGranularity = "month") => {
    const value = row[column.id];
    if (!value || typeof value !== "object") return "null";

    const dateValue = value as DateValue;
    const config = column.config as DatePluginConfig | undefined;
    const field = config?.groupField || "start";

    const timestamp = dateValue[field];
    if (timestamp === null) return "null";

    const date = new Date(timestamp);
    if (granularity === "day") return dayKey(date);
    if (granularity === "week") return weekKey(date);
    return monthKey(date);
  },

  sort: params => {
    const { a, b, direction, columnConfig } = params;
    const config = columnConfig as DatePluginConfig | undefined;
    const field = config?.sortField || "start";

    // 提取要比较的字段
    let aValue: number | null = null;
    let bValue: number | null = null;

    if (a && typeof a === "object" && "start" in a && "end" in a) {
      const dateA = a as DateValue;
      aValue = dateA[field];
    }

    if (b && typeof b === "object" && "start" in b && "end" in b) {
      const dateB = b as DateValue;
      bValue = dateB[field];
    }

    // 处理 null 值：null 排在最后
    if (aValue === null && bValue === null) return 0;
    if (aValue === null) return 1;
    if (bValue === null) return -1;

    return direction === "asc" ? aValue - bValue : bValue - aValue;
  },
  search: (searchValue, cellValue) => {
    if (!cellValue || typeof cellValue !== "object" || !searchValue) return false;
    const dateValue = cellValue as DateValue;
    const searchLower = searchValue.toLowerCase();

    const formatDate = (ts: number | null) => {
      if (ts === null) return "";
      const date = new Date(ts);
      return date.toLocaleDateString("zh-CN");
    };

    const startStr = formatDate(dateValue.start);
    const endStr = formatDate(dateValue.end);

    return (
      startStr.includes(searchLower) ||
      endStr.includes(searchLower) ||
      String(dateValue.start ?? "").includes(searchValue) ||
      String(dateValue.end ?? "").includes(searchValue)
    );
  },
  filters: column => {
    const isRange = Boolean(column.config?.isRange);

    const makeRule = (
      operator: string,
      op: DateCompareOp,
      target: "whole" | "start" | "end"
    ): CellFilterDefinition<DatePluginConfig> => ({
      operator,
      label: operator,
      labelKey:
        target === "whole" ? `filter.date.operator.${op}` : `filter.date.operator.${target}.${op}`,
      hidden: target !== "whole" && !isRange,
      requiresValue: true,
      getInitialValue: () => DEFAULT_RELATIVE_DATE_VALUE,
      ValueEditor: DateFilterValueEditor,
      filter: (filterValue, row, col) => {
        const cellValue = row[col.id] as DateValue | null | undefined;
        if (!cellValue || typeof cellValue !== "object") return false;
        if (target === "start") return matchDateTimestamp(cellValue.start, op, filterValue);
        if (target === "end") return matchDateTimestamp(cellValue.end, op, filterValue);
        return isRange
          ? matchDateRange(cellValue.start, cellValue.end, op, filterValue)
          : matchDateTimestamp(cellValue.start, op, filterValue);
      },
    });

    const base: CellFilterDefinition<DatePluginConfig>[] = [
      makeRule("是", "is", "whole"),
      makeRule("早于", "before", "whole"),
      makeRule("晚于", "after", "whole"),
      makeRule("不早于", "onOrAfter", "whole"),
      makeRule("不晚于", "onOrBefore", "whole"),
    ];

    const rangeRules: CellFilterDefinition<DatePluginConfig>[] = [
      makeRule("开始日期是", "is", "start"),
      makeRule("开始日期早于", "before", "start"),
      makeRule("开始日期晚于", "after", "start"),
      makeRule("开始日期不早于", "onOrAfter", "start"),
      makeRule("开始日期不晚于", "onOrBefore", "start"),
      makeRule("结束日期是", "is", "end"),
      makeRule("结束日期早于", "before", "end"),
      makeRule("结束日期晚于", "after", "end"),
      makeRule("结束日期不早于", "onOrAfter", "end"),
      makeRule("结束日期不晚于", "onOrBefore", "end"),
    ];

    const emptyRules: CellFilterDefinition<DatePluginConfig>[] = [
      {
        operator: "为空",
        label: "为空",
        labelKey: "filter.date.operator.empty",
        requiresValue: false,
        filter: (_filterValue, row, col) => {
          const cellValue = row[col.id] as DateValue | null | undefined;
          if (!cellValue || typeof cellValue !== "object") return true;
          return cellValue.start === null && cellValue.end === null;
        },
      },
      {
        operator: "不为空",
        label: "不为空",
        labelKey: "filter.date.operator.notEmpty",
        requiresValue: false,
        filter: (_filterValue, row, col) => {
          const cellValue = row[col.id] as DateValue | null | undefined;
          if (!cellValue || typeof cellValue !== "object") return false;
          return cellValue.start !== null || cellValue.end !== null;
        },
      },
    ];

    return [...base, ...rangeRules, ...emptyRules];
  },
};

export default DatePlugin;
