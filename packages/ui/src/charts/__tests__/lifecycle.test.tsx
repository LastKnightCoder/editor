import { act } from "react";
import { expect, it, vi } from "vitest";
import { getInstanceByDom } from "echarts/core";
import { BarChart } from "../BarChart";
import { EChartsCanvas } from "../EChartsCanvas";
import { mountChart } from "./render-helper";

it("异步加载期间卸载不遗留实例，当前画布接收最新选项并释放观察器", async () => {
  let resize: () => void = () => {};
  let disconnected = false;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {
        disconnected = true;
      }
    }
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
  // jsdom 只替换绘制设备；实例注册、异步加载、配置更新与销毁使用真实 ECharts。
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement
  ) {
    const context: CanvasRenderingContext2D = Object.create(null);
    return Object.assign(context, {
      canvas: this,
      clearRect() {},
      setTransform() {},
      save() {},
      restore() {},
      setLineDash() {},
      beginPath() {},
      rect() {},
      clip() {},
      scale() {},
      fillRect() {},
      measureText: (text: string) => ({ width: text.length * 7 }),
    });
  });
  let mounted = mountChart(<EChartsCanvas option={{ series: [] }} />);
  const abandoned = mounted.host.querySelector<HTMLElement>('[role="img"]')!;
  mounted.cleanup();
  mounted = mountChart(<EChartsCanvas option={{ series: [], backgroundColor: "#111111" }} />);
  const active = mounted.host.querySelector<HTMLElement>('[role="img"]')!;
  mounted.render(<EChartsCanvas option={{ series: [], backgroundColor: "#222222" }} />);
  try {
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await vi.waitFor(() => expect(getInstanceByDom(active)).not.toBeUndefined());
    const engine = getInstanceByDom(active)!;
    expect(getInstanceByDom(abandoned)).toBeUndefined();
    expect(engine.getOption().backgroundColor).toBe("#222222");
    const onResize = vi.spyOn(engine, "resize");
    act(() => resize());
    expect(onResize).toHaveBeenCalledOnce();
    // A live series may briefly reference a missing axis while its configuration changes.
    vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () =>
      mounted.render(
        <EChartsCanvas option={{ series: [{ type: "bar", yAxisIndex: 7, data: [1] }] }} />
      )
    );
    expect(getInstanceByDom(active)).toBeUndefined();
    expect(mounted.host.querySelector('[role="img"]')).toBeNull();
    await act(async () =>
      mounted.render(<EChartsCanvas option={{ series: [], backgroundColor: "#abcdef" }} />)
    );
    await vi.waitFor(() =>
      expect(getInstanceByDom(active)?.getOption().backgroundColor).toBe("#abcdef")
    );
    mounted.cleanup();
    expect(engine.isDisposed()).toBe(true);
    expect(getInstanceByDom(active)).toBeUndefined();
    expect(disconnected).toBe(true);
  } finally {
    if (mounted.host.isConnected) mounted.cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("真实画布的图例选择会重新计算百分比并保持选中状态", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement
  ) {
    // jsdom 提供事件与布局，绘图设备仅需实现测量和绘制调用。
    return new Proxy(
      { canvas: this, measureText: (s: string) => ({ width: s.length * 7 }) },
      {
        get(target, key) {
          return Reflect.get(target, key) ?? (() => {});
        },
      }
    ) as unknown as CanvasRenderingContext2D;
  });
  const mounted = mountChart(
    <BarChart
      data={[{ x: "X", a: 1, b: 3 }]}
      xKey="x"
      series={[{ key: "a" }, { key: "b" }]}
      stacked="percent"
      showLegend
    />
  );
  try {
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const engine = getInstanceByDom(mounted.host.querySelector<HTMLElement>('[role="img"]')!)!;
    const share = () => (engine.getOption().series as Array<{ data: number[] }>)[0].data[0];
    expect(share()).toBe(25);
    await act(async () => engine.dispatchAction({ type: "legendToggleSelect", name: "b" }));
    expect(share()).toBe(100);
    expect(
      (engine.getOption().legend as Array<{ selected: Record<string, boolean> }>)[0].selected.b
    ).toBe(false);
  } finally {
    mounted.cleanup();
    vi.restoreAllMocks();
  }
});
