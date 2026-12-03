import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CalendarHeatmap,
  ChartFrame,
  GaugeChart,
  MetricCard,
  ProgressRings,
  Sparkline,
  withAlpha,
} from "..";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

function render(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  void act(() => {
    root!.render(node);
  });
  return host;
}

describe("@tau/ui/charts 基础与纯 SVG 组件", () => {
  it("withAlpha 正确调整 rgba 透明度并钳位边界", () => {
    expect(withAlpha("rgba(170, 87, 45, 1)", 0.25)).toBe("rgba(170, 87, 45, 0.25)");
    expect(withAlpha("rgba(170, 87, 45, 1)", 2)).toBe("rgba(170, 87, 45, 1)");
    expect(withAlpha("rgba(170, 87, 45, 1)", -0.5)).toBe("rgba(170, 87, 45, 0)");
  });

  it("ChartFrame 支持图例交互切换与空态/加载态互斥", () => {
    const onToggle = vi.fn();
    render(
      <ChartFrame
        title="月度统计"
        legend={[
          { key: "a", label: "系列 A", color: "#aa572d" },
          { key: "b", label: "系列 B", color: "#5c7d99" },
        ]}
        hiddenSeries={new Set(["b"])}
        onToggleSeries={onToggle}
      >
        <div data-testid="chart-body">body</div>
      </ChartFrame>
    );

    const buttons = Array.from(host.querySelectorAll("button"));
    const btnA = buttons.find(b => b.textContent?.includes("系列 A"))!;
    const btnB = buttons.find(b => b.textContent?.includes("系列 B"))!;
    expect(btnA.getAttribute("aria-pressed")).toBe("true");
    expect(btnB.getAttribute("aria-pressed")).toBe("false");

    act(() => {
      btnA.click();
    });
    expect(onToggle).toHaveBeenCalledWith("a");
    expect(host.querySelector('[data-testid="chart-body"]')).toBeTruthy();

    act(() => {
      root!.render(
        <ChartFrame title="月度统计" empty>
          <div data-testid="chart-body">body</div>
        </ChartFrame>
      );
    });
    expect(host.querySelector('[data-testid="chart-body"]')).toBeNull();
  });

  it("CalendarHeatmap 渲染周网格并响应点击日期下钻", () => {
    const onDayClick = vi.fn();
    const endDate = new Date(2026, 10, 30);
    render(
      <CalendarHeatmap
        weeks={8}
        endDate={endDate}
        data={[{ date: "2026-11-30", value: 42 }]}
        unit="页"
        onDayClick={onDayClick}
      />
    );

    const rects = host.querySelectorAll("svg rect");
    expect(rects.length).toBeGreaterThanOrEqual(56);
    const lastRect = rects[rects.length - 1];
    act(() => {
      lastRect.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onDayClick).toHaveBeenCalledWith({ date: "2026-11-30", value: 42 });
  });

  it("MetricCard、Sparkline、GaugeChart 与 ProgressRings 渲染数值与进度语义", () => {
    render(
      <div>
        <MetricCard
          label="本月阅读"
          value={1280}
          unit="页"
          delta={{ value: "+15%", tone: "positive" }}
          progress={{ value: 78, target: 100, label: "目标" }}
          sparkline={[10, 20, 15, 30]}
        />
        <Sparkline data={[4, 8, 6]} variant="bar" />
        <GaugeChart value={78} max={100} label="年度目标" />
        <ProgressRings
          items={[
            { key: "r", label: "阅读", value: 80, max: 100 },
            { key: "f", label: "专注", value: 60, max: 100 },
          ]}
        />
      </div>
    );

    expect(host.textContent).toContain("1280");
    expect(host.textContent).toContain("+15%");
    expect(host.textContent).toContain("78%");
    expect(host.textContent).toContain("阅读");
  });
});

it("达成比例无需显式设置目标，显式目标仍按值计算", () => {
  render(
    <ProgressRings
      items={[
        { key: "a", label: "A", value: 1 },
        { key: "b", label: "B", value: 1, max: 4 },
      ]}
    />
  );
  expect([...host.querySelectorAll("title")].map(node => node.textContent)).toEqual([
    "A: 100%",
    "B: 25%",
  ]);
});

it("窄柱形趋势的每个采样都在视口内，十六进制自定义色的面积保持半透明", () => {
  render(
    <>
      <Sparkline width={96} variant="bar" data={Array.from({ length: 50 }, (_, i) => i)} />
      <Sparkline data={[1, 2]} color="#f00" />
    </>
  );
  const bars = [...host.querySelectorAll("rect")];
  expect(bars.length).toBeGreaterThan(0);
  for (const bar of bars) {
    expect(Number(bar.getAttribute("width"))).toBeGreaterThan(0);
    expect(Number(bar.getAttribute("x")) + Number(bar.getAttribute("width"))).toBeLessThanOrEqual(
      96.00001
    );
  }
  expect(host.querySelector("path")!.getAttribute("fill")).toMatch(/^rgba\(255, 0, 0, 0\.\d+\)$/);
});
