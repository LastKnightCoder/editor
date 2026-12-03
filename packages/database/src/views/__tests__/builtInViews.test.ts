import PluginManager from "../../PluginManager";
import { builtInPlugins } from "../../plugins";
import type { CellPlugin } from "../../types";
import { assert, describe, expect, it } from "vitest";
import {
  BarChart3,
  CalendarDays,
  GanttChart,
  LayoutGrid,
  SquareKanban,
  Table2,
} from "lucide-react";
import CalendarView from "../CalendarView";
import ChartView from "../ChartView";
import GalleryView from "../GalleryView";
import KanbanView from "../KanbanView";
import TableView from "../TableView";
import TimelineView from "../TimelineView";
import { builtInViewDefinitions } from "../builtInViews";
import { ViewRegistry } from "../ViewRegistry";

// 与 @tau/shared 的 BUILT_IN_VIEW_TYPES 字面量对账（边界脚本禁止本包运行时导入 shared 值）
const SHARED_BUILT_IN_VIEW_TYPES = [
  "table",
  "gallery",
  "calendar",
  "kanban",
  "timeline",
  "chart",
] as const;

describe("内置视图定义", () => {
  it("顺序与名称与创建弹窗的既有展示一致，并与 shared 的内置清单对账", () => {
    expect(builtInViewDefinitions.map(definition => definition.type)).toEqual([
      ...SHARED_BUILT_IN_VIEW_TYPES,
    ]);
    expect(builtInViewDefinitions.map(definition => definition.name)).toEqual([
      "表格",
      "画廊",
      "日历",
      "看板",
      "时间轴",
      "图表",
    ]);
  });

  it("type 唯一且各视图组件与图标齐备", () => {
    const types = builtInViewDefinitions.map(definition => definition.type);
    expect(new Set(types).size).toBe(types.length);

    const expected = {
      table: { Component: TableView, icon: Table2 },
      gallery: { Component: GalleryView, icon: LayoutGrid },
      calendar: { Component: CalendarView, icon: CalendarDays },
      kanban: { Component: KanbanView, icon: SquareKanban },
      timeline: { Component: TimelineView, icon: GanttChart },
      chart: { Component: ChartView, icon: BarChart3 },
    } as const;
    for (const definition of builtInViewDefinitions) {
      expect(definition.Component).toBe(expected[definition.type as "table"].Component);
      expect(definition.icon).toBe(expected[definition.type as "table"].icon);
    }
  });

  it("calendar 与 timeline 声明日期列必需并按选定列生成配置", () => {
    const calendar = builtInViewDefinitions.find(definition => definition.type === "calendar")!;
    expect(calendar.requiredColumn).toEqual({
      capability: "date",
      unavailableReason: "需要至少一个日期列",
      columnLabel: "日期列",
      columnPlaceholder: "选择用于日历的日期列",
    });
    expect(calendar.createOptions!("col-date")).toStrictEqual({ dateColumnId: "col-date" });

    const timeline = builtInViewDefinitions.find(definition => definition.type === "timeline")!;
    const plugins = new PluginManager();
    plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);
    const formula = { id: "f", title: "公式", type: "formula" };
    const accepts = timeline.requiredColumn?.matchColumn;
    assert(accepts);
    expect(accepts({ ...formula, config: { output: "date" } }, plugins)).toBe(true);
    expect(accepts({ ...formula, config: { output: "number" } }, plugins)).toBe(false);
    expect(timeline.createOptions!("col-date")).toStrictEqual({
      startDateColumnId: "col-date",
      zoom: "day",
      showSidebar: true,
    });
  });

  it("kanban 声明扩展分组列必需并按选定列生成看板配置", () => {
    const kanban = builtInViewDefinitions.find(definition => definition.type === "kanban")!;
    expect(kanban.requiredColumn).toMatchObject({
      capability: "singleOption",
      columnLabel: "分组列",
    });
    expect(typeof kanban.requiredColumn?.matchColumn).toBe("function");
    expect(kanban.createOptions!("col-status")).toStrictEqual({
      groupColumnId: "col-status",
      cardDisplay: { template: "task", showFieldLabels: false },
    });
  });

  it("table 与 gallery 无必需列、无创建配置；gallery/calendar/kanban/timeline/chart 有专属配置面板", () => {
    for (const type of ["table", "gallery"] as const) {
      const definition = builtInViewDefinitions.find(item => item.type === type)!;
      expect(definition.requiredColumn).toBeUndefined();
      expect(definition.createOptions).toBeUndefined();
    }
    const chart = builtInViewDefinitions.find(item => item.type === "chart")!;
    expect(chart.requiredColumn).toBeUndefined();
    expect(chart.createOptions?.()).toStrictEqual({ kind: "bar" });
    const table = builtInViewDefinitions.find(item => item.type === "table")!;
    expect(table.OptionsPanel).toBeUndefined();
    for (const type of ["gallery", "calendar", "kanban", "timeline", "chart"] as const) {
      const definition = builtInViewDefinitions.find(item => item.type === type)!;
      expect(definition.OptionsPanel).toBeDefined();
    }
  });
});

describe("ViewRegistry", () => {
  it("注册后可查询，重复注册报错", () => {
    const registry = new ViewRegistry();
    const definition = builtInViewDefinitions[0];
    registry.register(definition);
    expect(registry.get("table")?.name).toBe("表格");
    expect(registry.has("table")).toBe(true);
    expect(() => registry.register(definition)).toThrowError("table");
    expect(() => registry.register({ ...definition, name: "改名" })).toThrowError("table");
  });

  it("list 保持注册顺序，未注册类型查不到", () => {
    const registry = new ViewRegistry();
    registry.registerAll(builtInViewDefinitions);
    expect(registry.list().map(definition => definition.type)).toEqual([
      "table",
      "gallery",
      "calendar",
      "kanban",
      "timeline",
      "chart",
    ]);
    expect(registry.get("nonexistent")).toBeUndefined();
    expect(registry.has("nonexistent")).toBe(false);
  });
});
