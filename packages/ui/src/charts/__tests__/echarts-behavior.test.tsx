import { act, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as echarts from "echarts/core";
import { BarChart as EBar, LineChart as ELine, PieChart as EPie } from "echarts/charts";
import {
  GridComponent,
  GraphicComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { EChartsCanvasProps } from "../EChartsCanvas";
import { BarChart } from "../BarChart";
import { LineChart } from "../LineChart";
import { ComboChart } from "../ComboChart";
import { DonutChart, type DonutDatum } from "../DonutChart";
import { ScatterChart } from "../ScatterChart";
import { RadarChart } from "../RadarChart";
import { FunnelChart } from "../FunnelChart";
import { TreemapChart } from "../TreemapChart";
import { WaterfallChart } from "../WaterfallChart";
import { mountChart } from "./render-helper";
import { createI18nRuntime, createLocaleStore } from "@tau/i18n";
import { I18nRuntimeProvider } from "@tau/i18n/react";

const canvas = vi.hoisted(() => ({ current: null as EChartsCanvasProps | null }));
// 只替换 DOM/Canvas 边界，选项计算与 ECharts 布局仍执行真实实现。
vi.mock("../EChartsCanvas", () => ({
  EChartsCanvas: (props: EChartsCanvasProps) => {
    canvas.current = props;
    return null;
  },
}));

echarts.use([
  EBar,
  ELine,
  EPie,
  GridComponent,
  GraphicComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  SVGRenderer,
]);
echarts.setPlatformAPI({ measureText: text => ({ width: text.length * 7 }) });
let mounted: ReturnType<typeof mountChart> | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
  canvas.current = null;
});

function render(node: ReactNode) {
  if (mounted) mounted.render(node);
  else mounted = mountChart(node);
  if (!canvas.current) throw new Error("图表未交付绘制选项");
  return canvas.current;
}

function model(node: ReactNode) {
  const props = render(node);
  const chart = echarts.init(null, undefined, {
    renderer: "svg",
    ssr: true,
    width: 600,
    height: 360,
  });
  try {
    chart.setOption(props.option);
  } catch (error) {
    chart.dispose();
    throw error;
  }
  return chart;
}

interface StackData {
  getCalculationInfo(key: string): string;
  get(dimension: string, index: number): unknown;
}

function stackedData(chart: echarts.ECharts): StackData {
  // 读取真实引擎计算的堆叠区间，避免测试复制生产计算公式。
  const readModel = Reflect.get(chart, "getModel") as () => {
    getSeries(): Array<{ getData(): StackData }>;
  };
  return readModel.call(chart).getSeries()[1].getData();
}

function tooltip(props: EChartsCanvasProps, params: unknown): string {
  const option = props.option as { tooltip: { formatter: (value: unknown) => string } };
  return option.tooltip.formatter(params);
}

describe("图表转换与 ECharts 布局契约", () => {
  const unsafe = '<img src=x onerror="globalThis.chartInjected=1">';
  it.each(["donut", "funnel", "treemap", "scatter", "waterfall"])(
    "%s 的提示文本保持原文且不能生成可执行 DOM",
    kind => {
      const formatter = () => unsafe;
      let node: ReactNode;
      let params: unknown = { name: unsafe, value: 1, dataIndex: 0, percent: 100 };
      if (kind === "donut")
        node = (
          <DonutChart
            data={[{ name: unsafe, value: 1 }]}
            unit={unsafe}
            valueFormatter={formatter}
          />
        );
      else if (kind === "funnel")
        node = (
          <FunnelChart
            data={[{ name: unsafe, value: 1 }]}
            unit={unsafe}
            valueFormatter={formatter}
          />
        );
      else if (kind === "treemap")
        node = (
          <TreemapChart
            data={[{ name: unsafe, value: 1 }]}
            unit={unsafe}
            valueFormatter={formatter}
          />
        );
      else if (kind === "scatter") {
        node = (
          <ScatterChart
            data={[{ label: unsafe, x: 1, y: 2, size: 3 }]}
            xLabel={unsafe}
            sizeLabel={unsafe}
            valueFormatter={formatter}
          />
        );
        params = { data: { raw: { label: unsafe, x: 1, y: 2, size: 3 } } };
      } else {
        node = (
          <WaterfallChart
            data={[{ label: unsafe, value: 1 }]}
            unit={unsafe}
            valueFormatter={formatter}
          />
        );
        params = [{ dataIndex: 0 }];
      }
      const content = document.createElement("div");
      content.innerHTML = tooltip(render(node), params);
      expect(content.querySelector("img")).toBeNull();
      expect(content.textContent).toContain(unsafe);
    }
  );

  it("负总计、负余额和穿越零点的瀑布柱覆盖真实数值区间", () => {
    const chart = model(
      <WaterfallChart
        data={[
          { label: "期初", value: -50, kind: "total" },
          { label: "支出", value: -10 },
          { label: "收入", value: 80 },
          { label: "结余", value: 20, kind: "total" },
        ]}
      />
    );
    try {
      const data = stackedData(chart);
      const over = data.getCalculationInfo("stackedOverDimension");
      const end = data.getCalculationInfo("stackResultDimension");
      expect([0, 1, 2, 3].map(i => [data.get(over, i), data.get(end, i)])).toEqual([
        [-50, 0],
        [-60, -50],
        [-60, 20],
        [0, 20],
      ]);
    } finally {
      chart.dispose();
    }
  });

  it("右轴柱不会因右轴折线被隐藏而丢失坐标轴", () => {
    const chart = model(
      <ComboChart
        data={[{ category: "A", amount: 2, rate: 0.2 }]}
        xKey="category"
        barSeries={[{ key: "amount", yAxis: "right" }]}
        lineSeries={[{ key: "rate", yAxis: "right" }]}
        hiddenSeries={new Set(["rate"])}
      />
    );
    try {
      expect(Number.isFinite(chart.convertToPixel({ yAxisIndex: 1 }, 2))).toBe(true);
    } finally {
      chart.dispose();
    }
  });

  it("组合图左右轴及提示分别使用各自的数值格式", () => {
    const props = render(
      <ComboChart
        data={[{ category: "A", amount: 2, rate: 0.2 }]}
        xKey="category"
        barSeries={[{ key: "amount" }]}
        lineSeries={[{ key: "rate", yAxis: "right" }]}
        {...{
          leftValueFormatter: (n: number) => "¥" + n,
          rightValueFormatter: (n: number) => n * 100 + "%",
        }}
      />
    );
    const option = props.option as {
      yAxis: Array<{ axisLabel: { formatter: (n: number) => string } }>;
      series: Array<{ tooltip?: { valueFormatter: (n: number) => string } }>;
    };
    expect(option.yAxis[0].axisLabel.formatter(2)).toBe("¥2");
    expect(option.yAxis[1].axisLabel.formatter(0.2)).toBe("20%");
    expect(option.series[1].tooltip?.valueFormatter(0.2)).toBe("20%");
  });

  it.each(["bar", "line", "radar", "scatter", "combo"])(
    "%s 隐藏前一系列不改变剩余系列身份颜色",
    kind => {
      const node = (hidden?: ReadonlySet<string>) => {
        if (kind === "scatter")
          return (
            <ScatterChart
              data={[
                { x: 1, y: 2, group: "a" },
                { x: 3, y: 4, group: "b" },
              ]}
              hiddenSeries={hidden}
            />
          );
        if (kind === "radar")
          return (
            <RadarChart
              indicators={[{ name: "X" }, { name: "Y" }, { name: "Z" }]}
              series={[
                { key: "a", label: "A", values: [1, 2, 3] },
                { key: "b", label: "B", values: [3, 2, 1] },
              ]}
              hiddenSeries={hidden}
            />
          );
        const common = { data: [{ x: "X", a: 1, b: 2 }], xKey: "x" as const, hiddenSeries: hidden };
        if (kind === "combo")
          return (
            <ComboChart {...common} barSeries={[{ key: "a" }, { key: "b" }]} lineSeries={[]} />
          );
        const C = kind === "bar" ? BarChart : LineChart;
        return <C {...common} series={[{ key: "a" }, { key: "b" }]} />;
      };
      const colors = (props: EChartsCanvasProps) => {
        const series = props.option.series as Array<{
          itemStyle: { color: string };
          data: Array<{ itemStyle: { color: string } }>;
        }>;
        return kind === "radar"
          ? series[0].data.map(d => d.itemStyle.color)
          : series.map(s => s.itemStyle.color);
      };
      const before = colors(render(node()));
      const after = colors(render(node(new Set(["a"]))));
      expect(after[0]).toBe(before[1]);
    }
  );

  it("百分比按堆叠组和正负方向分别归一，零值保持零", () => {
    const props = render(
      <BarChart
        data={[{ x: "X", a: 10, b: 30, c: -5, d: -15, e: 7, z: 0 }]}
        xKey="x"
        stacked="percent"
        series={[
          { key: "a" },
          { key: "b" },
          { key: "c" },
          { key: "d" },
          { key: "e", stack: "other" },
          { key: "z" },
        ]}
      />
    );
    const series = props.option.series as Array<{ data: number[] }>;
    expect(series.map(s => s.data[0])).toEqual([25, 75, -25, -75, 100, 0]);
  });

  it("合并扇区保留全部原始成员，和同名真实类别可以区分", () => {
    const data: DonutDatum[] = [
      { name: "其他", value: 100 },
      { name: "A", value: 50 },
      { name: "B", value: 3 },
      { name: "C", value: 2 },
    ];
    const selected: unknown[] = [];
    const props = render(
      <DonutChart data={data} maxSlices={3} onDatumClick={p => selected.push(p)} />
    );
    act(() => props.onClick?.({ dataIndex: 2 }));
    expect(selected[0]).toMatchObject({ value: 5, datums: [data[2], data[3]] });
    act(() => props.onClick?.({ dataIndex: 0 }));
    expect(selected[1]).toMatchObject({ datums: [data[0]] });
  });

  it("环形图导出的绘制表面包含中心指标", () => {
    const chart = model(
      <DonutChart data={[{ name: "A", value: 12 }]} centerValue="1280" centerLabel="年度阅读" />
    );
    try {
      const svg = chart.renderToSVGString();
      expect(svg).toContain("1280");
      expect(svg).toContain("年度阅读");
    } finally {
      chart.dispose();
    }
  });

  it("切换语言后内部提示使用当前语言而非固定中文", () => {
    const source = createLocaleStore("zh-CN");
    const runtime = createI18nRuntime({ localeSource: source });
    const capture = (node: ReactNode, params: unknown) =>
      tooltip(render(<I18nRuntimeProvider runtime={runtime}>{node}</I18nRuntimeProvider>), params);
    const node = <FunnelChart data={[{ name: "A", value: 1 }]} />;
    const before = capture(node, { name: "A", value: 1, dataIndex: 0 });
    act(() => source.setLocale("en-US"));
    const after = capture(node, { name: "A", value: 1, dataIndex: 0 });
    expect(after).not.toBe(before);
    expect(after).not.toMatch(/[\u3400-\u9fff]/);
    const waterfall = capture(<WaterfallChart data={[{ label: "A", value: 1 }]} />, [
      { dataIndex: 0 },
    ]);
    expect(waterfall).not.toMatch(/[\u3400-\u9fff]/);
    const scatter = capture(<ScatterChart data={[{ x: 1, y: 2, size: 3 }]} />, {
      data: { raw: { x: 1, y: 2, size: 3 } },
    });
    expect(scatter).not.toMatch(/[\u3400-\u9fff]/);
  });
});

it("原生图例切换后，剩余系列占满所属百分比堆叠", () => {
  const props = render(
    <BarChart
      stacked="percent"
      showLegend
      data={[{ x: "X", a: 1, b: 3 }]}
      xKey="x"
      series={[{ key: "a" }, { key: "b" }]}
    />
  );
  act(() => props.onLegendChange!({ a: true, b: false }));
  expect((canvas.current!.option.series as { data: number[] }[])[0].data).toEqual([100]);
  act(() => canvas.current!.onLegendChange!({ a: true, b: true }));
  expect((canvas.current!.option.series as { data: number[] }[])[0].data).toEqual([25]);
});

it("雷达提示使用各数值轴的单位", () => {
  const props = render(
    <RadarChart
      indicators={[
        { name: "Money", valueFormatter: n => "$" + n },
        { name: "Rate", valueFormatter: n => 100 * n + "%" },
        { name: "Qty" },
      ]}
      series={[{ key: "s", label: "S", values: [2, 0.5, 3] }]}
    />
  );
  const text = tooltip(props, { name: "S", value: [2, 0.5, 3] });
  expect(text).toContain("Money: $2");
  expect(text).toContain("Rate: 50%");
  expect(text).toContain("Qty: 3");
});
