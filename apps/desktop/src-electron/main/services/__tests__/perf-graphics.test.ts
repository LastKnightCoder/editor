// @vitest-environment node
import { expect, it, vi } from "vitest";
import { graphicsEnvironment, summarizeGraphicsTrace } from "../perf-graphics";
import { parseGpuCounters } from "../perf-gpu";

vi.mock("electron", () => ({ app: {}, contentTracing: {} }));

it("显卡计数按物理引擎合并，只保留请求的进程并区分不同显卡", () => {
  const row = (pid: number, adapter: string, engine: number, percent: number) => ({
    Name: `pid_${pid}_luid_0x00000000_0x${adapter}_phys_0_eng_${engine}_engtype_3D`,
    UtilizationPercentage: percent,
  });
  expect(
    parseGpuCounters(
      {
        rows: [
          row(10, "abcd", 0, 40),
          row(10, "abcd", 0, 35),
          row(10, "abcd", 1, 60),
          row(10, "1234", 0, 50),
          row(99, "abcd", 0, 90),
          { Name: "private-process", UtilizationPercentage: 90 },
        ],
      },
      new Set([10])
    )
  ).toEqual([{ pid: 10, engine: "3D", gpuPercent: 75 }]);
  expect(() => parseGpuCounters({ failed: true }, new Set([10]))).toThrow();
});

it("渲染轨迹只聚合固定事件，用户参数、路径及动态事件名不能进入反馈", () => {
  const events = [
    { name: "Paint", ph: "X", pid: 1, tid: 2, dur: 1000, args: { text: "private-body" } },
    { name: "Paint", ph: "X", pid: 1, tid: 2, dur: 2000 },
    { name: "RasterTask", ph: "X", pid: 3, tid: 4, dur: 4000 },
    { name: "private-title", ph: "X", pid: 1, tid: 2, dur: 100000 },
  ];
  const result = summarizeGraphicsTrace({ traceEvents: events });
  expect(result).toEqual([
    { name: "RasterTask", pid: 3, threadId: 4, count: 1, totalMs: 4, maxMs: 4 },
    { name: "Paint", pid: 1, threadId: 2, count: 2, totalMs: 3, maxMs: 2 },
  ]);
  const environment = graphicsEnvironment({
    gpuDevice: [{ vendorId: 10, deviceString: "GPU", privatePath: "/private/device" }],
    privatePath: "/private",
  });
  expect(JSON.stringify({ result, environment })).not.toContain("private");
});
