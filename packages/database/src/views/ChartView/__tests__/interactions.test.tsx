import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { EChartsCanvasProps } from "@tau/ui/charts";
import { DatabaseContext } from "../../../DatabaseContext";
import { createDatabaseStore } from "../../../DatabaseStore";
import PluginManager from "../../../PluginManager";
import { builtInPlugins } from "../../../plugins";
import { builtInViewRegistry } from "../../builtInViewRegistry";
import type { ChartViewConfig, ColumnDef, RowData, TableViewConfig } from "../../../types";
import ChartOptionsPanel from "../OptionsPanel";
import ChartView from "..";
import messages from "../../../locales/zh-CN.json";

const canvas = vi.hoisted(() => ({ current: null as EChartsCanvasProps | null }));
vi.mock("../../../../../ui/src/charts/EChartsCanvas", () => ({
  EChartsCanvas: (props: EChartsCanvasProps) => {
    canvas.current = props;
    return null;
  },
}));
let root: Root | undefined;
let host: HTMLDivElement;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  canvas.current = null;
});

const columns: ColumnDef[] = [
  { id: "title", title: "名称", type: "text", isPrimary: true },
  { id: "category", title: "分类", type: "text" },
  { id: "amount", title: "金额", type: "number", config: { format: "currency" } },
  { id: "rate", title: "比例", type: "number", config: { format: "percent" } },
];
function setup(options: ChartViewConfig, rows: RowData[]) {
  const plugins = new PluginManager();
  plugins.registerPlugins(builtInPlugins as never);
  const config: TableViewConfig = {
    columnOrder: columns.map(c => c.id),
    rowOrder: rows.map(r => r.id),
    filters: null,
    sorts: [],
    groupBy: null,
    viewOptions: { chart: { configCollapsed: true, ...options } },
  };
  const store = createDatabaseStore(
    columns,
    rows,
    config,
    [{ id: 1, name: "图表", type: "chart", order: 0, config }],
    1,
    plugins,
    builtInViewRegistry
  );
  const opened: string[] = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <DatabaseContext.Provider value={store}>
        <ChartView
          pluginManager={plugins}
          theme="light"
          readonly={false}
          onRowDetailOpen={row => opened.push(row.id)}
        />
      </DatabaseContext.Provider>
    )
  );
  return { store, opened };
}
const rowButton = (title: string) =>
  Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes(title));

it("点击合并扇区打开全部成员，且不会误认同名真实类别", () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    id: String(i),
    title: "记录" + i,
    category: i === 0 ? "其他" : "类别" + i,
    amount: 10 - i,
  }));
  const fixture = setup(
    { kind: "donut", dimensionColumnId: "category", valueColumnId: "amount", agg: "sum" },
    rows
  );
  const option = canvas.current!.option as {
    series: Array<{ data: Array<{ name: string; value: number }> }>;
  };
  const item = option.series[0].data.at(-1)!;
  act(() =>
    canvas.current!.onClick?.({
      dataIndex: option.series[0].data.length - 1,
      name: item.name,
      value: item.value,
    })
  );
  for (const title of ["记录6", "记录7", "记录8"]) {
    const button = rowButton(title);
    expect(button).not.toBeUndefined();
    act(() => button!.click());
  }
  expect(fixture.opened).toEqual(["6", "7", "8"]);
  expect(rowButton("记录0")).toBeUndefined();
});

it("漏斗过滤负值后点击仍打开可见图形的原始记录", () => {
  const fixture = setup(
    {
      kind: "funnel",
      dimensionColumnId: "category",
      valueColumnId: "amount",
      agg: "sum",
      sort: "asc",
    },
    [
      { id: "negative", title: "负值记录", category: "N", amount: -5 },
      { id: "positive", title: "正值记录", category: "P", amount: 2 },
    ]
  );
  act(() => canvas.current!.onClick?.({ dataIndex: 0, name: "P", value: 2 }));
  const button = rowButton("正值记录");
  expect(button).not.toBeUndefined();
  act(() => button!.click());
  expect(fixture.opened).toEqual(["positive"]);
});

it("投影变化后明细不继续显示已移出当前视图的旧记录", () => {
  const fixture = setup({ kind: "bar", dimensionColumnId: "category", agg: "count" }, [
    { id: "old", title: "旧记录", category: "A" },
  ]);
  act(() => canvas.current!.onClick?.({ dataIndex: 0, seriesIndex: 0, name: "A", value: 1 }));
  expect(rowButton("旧记录")).not.toBeUndefined();
  act(() => fixture.store.getState().setQuery({ text: "不匹配" }));
  expect(rowButton("旧记录")).toBeUndefined();
});

it("组合图把左右列的独立格式传到各自坐标轴", () => {
  setup(
    {
      kind: "combo",
      dimensionColumnId: "category",
      valueColumnId: "amount",
      secondaryValueColumnId: "rate",
      agg: "avg",
    },
    [{ id: "row", title: "记录", category: "A", amount: 2, rate: 0.2 }]
  );
  const option = canvas.current!.option as {
    yAxis: Array<{ axisLabel: { formatter: (n: number) => string } }>;
  };
  expect(option.yAxis[0].axisLabel.formatter(2)).toContain("¥");
  expect(option.yAxis[1].axisLabel.formatter(0.2)).toBe("20%");
});

it("切换到散点并修改 X 轴后切回柱图，仍使用原分组维度", () => {
  setup({ kind: "bar", dimensionColumnId: "category", agg: "count", configCollapsed: false }, [
    { id: "row", title: "记录", category: "A", amount: 2, rate: 0.2 },
  ]);
  const kind = (key: "bar" | "scatter") => {
    const button = Array.from(host.querySelectorAll("button")).find(
      button =>
        button.textContent?.trim() === messages[("chart.kind." + key) as keyof typeof messages]
    );
    if (!button) throw new Error("未找到图表形态入口");
    act(() => button.click());
  };
  kind("scatter");
  act(() => host.querySelector<HTMLButtonElement>('button[role="combobox"]')!.click());
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
    option => option.textContent?.trim() === "比例"
  );
  if (!option) throw new Error("未找到散点 X 轴字段");
  act(() => option.click());
  kind("bar");
  const result = canvas.current!.option as { xAxis: { data: string[] } };
  expect(result.xAxis.data).toEqual(["A"]);
});

it("超过系列展示预算时不创建大量图例开关", () => {
  const rows = Array.from({ length: 128 }, (_, i) => ({
    id: String(i),
    title: "组" + i,
    category: "A",
    amount: i,
  }));
  setup({ kind: "bar", dimensionColumnId: "category", splitColumnId: "title", agg: "count" }, rows);
  expect(canvas.current).toBeNull();
  expect(rowButton("组0")).toBeUndefined();
});

it("累计点包含此前各桶成员，同类柱仅包含当前桶", () => {
  setup({ kind: "combo", agg: "count", dimensionColumnId: "category", sort: "label" }, [
    { id: "jan", title: "一月记录", category: "01" },
    { id: "feb", title: "二月记录", category: "02" },
  ]);
  act(() => canvas.current!.onClick?.({ dataIndex: 1, seriesIndex: 1, value: 2 }));
  expect(rowButton("一月记录")).toBeDefined();
  expect(rowButton("二月记录")).toBeDefined();
  act(() => canvas.current!.onClick?.({ dataIndex: 1, seriesIndex: 0, value: 1 }));
  expect(rowButton("一月记录")).toBeUndefined();
  expect(rowButton("二月记录")).toBeDefined();
});

it("大桶明细逐页挂载，最后一条仍可打开", () => {
  const rows = Array.from({ length: 121 }, (_, i) => ({
    id: String(i),
    title: "record-" + i,
    category: "A",
  }));
  const fixture = setup({ kind: "bar", agg: "count", dimensionColumnId: "category" }, rows);
  act(() => canvas.current!.onClick?.({ dataIndex: 0, seriesIndex: 0, value: 121 }));
  expect(rowButton("record-120")).toBeUndefined();
  const next = () =>
    Array.from(host.querySelectorAll("button")).find(b => b.textContent === messages["row.next"]);
  while (next() && !next()!.disabled) act(() => next()!.click());
  expect(rowButton("record-0")).toBeUndefined();
  act(() => rowButton("record-120")!.click());
  expect(fixture.opened).toEqual(["120"]);
});

it("视图编辑面板把散点 Y 存入专属字段，保留柱图指标", () => {
  const plugins = new PluginManager();
  plugins.registerPlugins(builtInPlugins as never);
  let saved: ChartViewConfig = {
    kind: "scatter",
    scatterXColumnId: "amount",
    scatterYColumnId: "rate",
    valueColumnId: "rate",
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <ChartOptionsPanel
        columns={columns}
        pluginManager={plugins}
        options={saved}
        onChange={value => {
          saved = value!;
        }}
        setCanSave={() => {}}
      />
    )
  );
  const yAxis = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="combobox"]')).at(-1)!;
  act(() => yAxis.click());
  const menu = document.getElementById(yAxis.getAttribute("aria-controls")!)!;
  const target = Array.from(menu.querySelectorAll<HTMLElement>('[role="option"]')).find(
    el => el.textContent?.trim() === "金额"
  );
  act(() => target!.click());
  expect(saved).toMatchObject({ scatterYColumnId: "amount", valueColumnId: "rate" });
});
