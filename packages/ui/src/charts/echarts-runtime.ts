import * as echarts from "echarts/core";
import {
  BarChart,
  FunnelChart,
  LineChart,
  PieChart,
  RadarChart,
  ScatterChart,
  TreemapChart,
} from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  RadarComponent,
  TitleComponent,
  TooltipComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

export function createChart(container: HTMLElement) {
  echarts.use([
    BarChart,
    LineChart,
    PieChart,
    ScatterChart,
    RadarChart,
    FunnelChart,
    TreemapChart,
    GridComponent,
    LegendComponent,
    TooltipComponent,
    MarkLineComponent,
    RadarComponent,
    TitleComponent,
    CanvasRenderer,
  ]);
  return echarts.init(container, undefined, { renderer: "canvas" });
}
