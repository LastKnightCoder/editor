import { BarChart3 } from "lucide-react";
import ChartView from ".";
import OptionsPanel from "./OptionsPanel";
import type { DatabaseViewDefinition } from "../types";
import type { ChartViewConfig } from "../../types";

/** 图表视图：支持 10 种统计形态与点击下钻；视图内自带维度/系列聚合，禁用通用分组 */
export const chartViewDefinition: DatabaseViewDefinition<ChartViewConfig> = {
  type: "chart",
  name: "图表",
  icon: BarChart3,
  Component: ChartView,
  createOptions: () => ({ kind: "bar" }),
  OptionsPanel,
  grouping: "none",
};
