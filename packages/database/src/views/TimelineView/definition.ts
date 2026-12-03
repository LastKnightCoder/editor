import { GanttChart } from "lucide-react";
import TimelineView from ".";
import OptionsPanel from "./OptionsPanel";
import type { DatabaseViewDefinition } from "../types";
import type { TimelineViewConfig } from "../../types";

import { isTimelineDateColumn } from "./model";

/** 时间轴视图：创建需选定日期列；缺省 grouping 继承通用 groupBy 泳道分组 */
export const timelineViewDefinition: DatabaseViewDefinition<TimelineViewConfig> = {
  type: "timeline",
  name: "时间轴",
  icon: GanttChart,
  Component: TimelineView,
  requiredColumn: {
    capability: "date",
    matchColumn: isTimelineDateColumn,
    unavailableReason: "需要日期列或返回日期的公式列",
    columnLabel: "开始日期列",
    columnPlaceholder: "选择用于时间轴的日期列",
  },
  createOptions: columnId =>
    columnId ? { startDateColumnId: columnId, zoom: "day", showSidebar: true } : undefined,
  OptionsPanel,
};
