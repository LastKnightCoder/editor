import { act, startTransition, Suspense, useRef, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ChartFrame, useRegisterChartExporter } from "../ChartFrame";
import { MetricCard } from "../MetricCard";
import { mountChart } from "./render-helper";

const capture = vi.hoisted(() => ({ texts: [] as string[] }));
vi.mock("@zumer/snapdom", () => ({
  snapdom: {
    toPng: async (element: HTMLElement) => {
      capture.texts.push(element.textContent ?? "");
      return { src: "data:image/png;base64,Qw==" };
    },
  },
}));

let mounted: ReturnType<typeof mountChart> | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
  capture.texts = [];
  vi.restoreAllMocks();
});

const A = "data:image/png;base64,QQ==";
const B = "data:image/png;base64,Qg==";
function Registered({ value }: { value: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useRegisterChartExporter(() => value, ref);
  return <span ref={ref}>{value}</span>;
}

it("挂起的新图表不能覆盖当前已提交图表的导出器", async () => {
  const blocked = new Promise<never>(() => {});
  let change: (value: boolean) => void = () => {};
  function Pending(): never {
    useRegisterChartExporter(() => B);
    throw blocked;
  }
  function App() {
    const [pending, setPending] = useState(false);
    change = setPending;
    return (
      <ChartFrame exportable>
        <Suspense fallback="loading">{pending ? <Pending /> : <Registered value={A} />}</Suspense>
      </ChartFrame>
    );
  }
  const downloads: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    downloads.push(this.href);
  });
  mounted = mountChart(<App />);
  await act(async () => {
    startTransition(() => change(true));
  });
  expect(mounted.host.textContent).toContain(A);
  await act(async () => mounted!.host.querySelector("button")!.click());
  expect(downloads).toEqual([A]);
});

it("子图表卸载后导出当前内容，不再调用旧导出器", async () => {
  const downloads: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    downloads.push(this.href);
  });
  mounted = mountChart(
    <ChartFrame exportable>
      <Registered value={A} />
    </ChartFrame>
  );
  mounted.render(
    <ChartFrame exportable>
      <MetricCard label="阅读" value={1280} />
    </ChartFrame>
  );
  await act(async () => mounted!.host.querySelector("button")!.click());
  expect(capture.texts.join("")).toContain("1280");
  expect(downloads).not.toContain(A);
});

it("没有 SVG 的指标卡也将主数值与目标交付给 PNG 栅格化器", async () => {
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  mounted = mountChart(
    <ChartFrame exportable>
      <MetricCard
        label="阅读"
        value={1280}
        progress={{ value: 50, target: 100, label: "年度目标" }}
      />
    </ChartFrame>
  );
  await act(async () => mounted!.host.querySelector("button")!.click());
  expect(capture.texts.join("")).toContain("1280");
  expect(capture.texts.join("")).toContain("年度目标");
});

it("两个子图表复用导出函数时，卸载其中一个不撤销仍挂载图表的注册", async () => {
  const exporter = () => A;
  function Shared({ label }: { label: string }) {
    const ref = useRef<HTMLSpanElement>(null);
    useRegisterChartExporter(exporter, ref);
    return <span ref={ref}>{label}</span>;
  }
  const downloads: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    downloads.push(this.href);
  });
  mounted = mountChart(
    <ChartFrame exportable>
      <Shared key="a" label="A" />
      <Shared key="b" label="B" />
    </ChartFrame>
  );
  mounted.render(
    <ChartFrame exportable>
      <Shared key="b" label="B" />
    </ChartFrame>
  );
  await act(async () => mounted!.host.querySelector("button")!.click());
  expect(downloads).toEqual([A]);
});

it("同一容器包含多个图表时导出完整正文而非最后一个子图表", async () => {
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  mounted = mountChart(
    <ChartFrame exportable>
      <Registered value={A} />
      <Registered value={B} />
    </ChartFrame>
  );
  await act(async () => mounted!.host.querySelector("button")!.click());
  expect(capture.texts.join("")).toContain(A);
  expect(capture.texts.join("")).toContain(B);
});

it("一个注册表面与指标卡并列时 PNG 捕获二者", async () => {
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  mounted = mountChart(
    <ChartFrame exportable>
      <Registered value={A} />
      <MetricCard label="Sales" value={314} />
    </ChartFrame>
  );
  await act(async () => mounted!.host.querySelector("button")!.click());
  expect(capture.texts).toHaveLength(1);
  expect(capture.texts[0]).toContain(A);
  expect(capture.texts[0]).toContain("314");
});

it("导出失败后显示错误，并可直接重试", async () => {
  let fail = true;
  function Surface() {
    const ref = useRef<HTMLDivElement>(null);
    useRegisterChartExporter(() => {
      if (fail) throw new Error("unavailable");
      return A;
    }, ref);
    return <div ref={ref} />;
  }
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  mounted = mountChart(
    <ChartFrame exportable>
      <Surface />
    </ChartFrame>
  );
  const button = mounted.host.querySelector("button")!;
  await act(async () => button.click());
  expect(mounted.host.querySelector('[role="alert"]')?.textContent).toBeTruthy();
  fail = false;
  await act(async () => button.click());
  expect(download).toHaveBeenCalledOnce();
  expect(mounted.host.querySelector('[role="alert"]')).toBeNull();
});
