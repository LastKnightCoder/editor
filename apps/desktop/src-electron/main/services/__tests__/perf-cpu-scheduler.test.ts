// @vitest-environment node
import { expect, it, vi } from "vitest";
import { PerfDiagnostics } from "../perf-diagnostics";
import { PerfCpuScheduler } from "../perf-cpu-scheduler";

it("CPU 更新不重复启动采样，进程间共享冷却且故障不阻塞异常留档", async () => {
  let now = 1000;
  let release: (() => void) | undefined;
  const capture = vi.fn(
    () =>
      new Promise<{ actualDurationMs: number }>(resolve => {
        release = () => resolve({ actualDurationMs: 1 });
      })
  );
  const recorder = new PerfDiagnostics("test", {
    now: () => now,
    afterMs: 100,
    cooldownMs: 0,
    onIncident: incident => scheduler.consider(incident),
  });
  const scheduler = new PerfCpuScheduler({
    buildId: "test-build",
    now: () => now,
    capture,
    update: (id, value) => recorder.updateCpu(id, value),
  });
  recorder.record(
    { t: now, kind: "longtask", ms: 600 },
    { pid: 1, type: "renderer", webContentsId: 1 }
  );
  await Promise.resolve();
  expect(capture).toHaveBeenCalledTimes(1);
  expect(recorder.snapshot().incidents[0].cpu?.status).toBe("recording");
  release?.();
  await vi.waitFor(() => expect(recorder.snapshot().incidents[0].cpu?.status).toBe("complete"));
  now += 101;
  recorder.record({ t: now, kind: "longtask", ms: 600 }, { pid: 2, type: "main" });
  expect(recorder.snapshot().incidents.at(-1)?.cpu).toMatchObject({
    status: "skipped",
    reason: "cooldown",
  });
  now += 300_001;
  capture.mockImplementationOnce(() =>
    Promise.reject(new Error("native adapter failure with private path"))
  );
  recorder.record({ t: now, kind: "longtask", ms: 600 }, { pid: 3, type: "main" });
  await vi.waitFor(() =>
    expect(recorder.snapshot().incidents.at(-1)?.cpu).toMatchObject({
      status: "failed",
      reason: "capture-failed",
    })
  );
  expect(recorder.snapshot().incidents.at(-1)?.status).toBe("recording");
});

it("关闭时取消当前采样，不再为新片段创建任务", async () => {
  let signal: AbortSignal | undefined;
  const recorder = new PerfDiagnostics("test", {
    onIncident: incident => scheduler.consider(incident),
  });
  const scheduler = new PerfCpuScheduler({
    buildId: "test",
    update: (id, value) => recorder.updateCpu(id, value),
    capture: (_source, current) => {
      signal = current;
      return new Promise((_, reject) =>
        current.addEventListener("abort", () => reject(new Error("cancelled")))
      );
    },
  });
  recorder.record({ t: Date.now(), kind: "exception" }, { pid: 1, type: "main" });
  await Promise.resolve();
  scheduler.close();
  expect(signal?.aborted).toBe(true);
  await vi.waitFor(() => expect(recorder.snapshot().incidents[0].cpu?.status).toBe("interrupted"));
});

it("后台进程先触发异常时，随后阻塞的窗口仍能取得调用栈", async () => {
  let now = 1000;
  const recorder = new PerfDiagnostics("test", {
    now: () => now,
    onIncident: incident => scheduler.consider(incident),
  });
  const scheduler = new PerfCpuScheduler({
    buildId: "test",
    now: () => now,
    capture: async () => ({ actualDurationMs: 5000 }),
    update: (id, value) => recorder.updateCpu(id, value),
  });
  for (let i = 0; i < 4; i++) {
    recorder.record(
      { t: now, kind: "resource", values: { cpuCorePercent: 100 } },
      { pid: 1, type: "utility" }
    );
    now += 5000;
  }
  expect(recorder.snapshot().incidents[0].cpu).toMatchObject({ reason: "unsupported-process" });
  recorder.record(
    { t: now, kind: "longtask", ms: 700 },
    { pid: 2, type: "renderer", webContentsId: 3 }
  );
  await vi.waitFor(() =>
    expect(recorder.snapshot().incidents[0].cpu).toMatchObject({ pid: 2, status: "complete" })
  );
  expect(recorder.snapshot().incidents[0].cpuHistory).toEqual([
    expect.objectContaining({ pid: 1, reason: "unsupported-process" }),
  ]);
});

it("长会话不会永久耗尽采样预算", async () => {
  let now = 1000;
  const recorder = new PerfDiagnostics("test", {
    now: () => now,
    cooldownMs: 0,
    onIncident: incident => scheduler.consider(incident),
  });
  const scheduler = new PerfCpuScheduler({
    buildId: "test",
    now: () => now,
    capture: async () => ({ actualDurationMs: 5000 }),
    update: (id, value) => recorder.updateCpu(id, value),
  });
  for (let i = 0; i < 7; i++) {
    recorder.record({ t: now, kind: "longtask", ms: 700 }, { pid: i + 1, type: "main" });
    await vi.waitFor(() =>
      expect(recorder.snapshot().incidents.at(-1)?.cpu?.status).toBe("complete")
    );
    now += 300_001;
  }
});

it("采样忙碌时保留候选，后续 tick 在冷却结束后恢复录制", async () => {
  let now = 1000;
  let release: (() => void) | undefined;
  const recorder = new PerfDiagnostics("test", {
    now: () => now,
    cooldownMs: 0,
    onIncident: incident => scheduler.consider(incident),
  });
  const scheduler = new PerfCpuScheduler({
    buildId: "test",
    now: () => now,
    capture: async () => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return { actualDurationMs: 5000 };
    },
    update: (id, value) => recorder.updateCpu(id, value),
  });
  recorder.record({ t: now, kind: "longtask", ms: 700 }, { pid: 1, type: "main" });
  await Promise.resolve();
  recorder.finish(false);
  now += 101;
  recorder.record({ t: now, kind: "longtask", ms: 700 }, { pid: 2, type: "main" });
  expect(recorder.snapshot().incidents.at(-1)?.cpu?.reason).toBe("busy");
  release?.();
  await vi.waitFor(() => expect(recorder.snapshot().incidents[0].cpu?.status).toBe("complete"));
  const candidate = recorder.snapshot().incidents.at(-1);
  if (!candidate) throw new Error("缺少第二个异常片段");
  now += 10_000;
  scheduler.tick([candidate]);
  expect(recorder.snapshot().incidents.at(-1)?.cpu?.status).toBe("recording");
  await Promise.resolve();
  release?.();
});

it("外部调试会话占用期间不耗尽录制预算，释放后可取得调用栈", async () => {
  let now = 1000;
  let busy = true;
  const recorder = new PerfDiagnostics("test", {
    now: () => now,
    afterMs: 100,
    cooldownMs: 0,
    onIncident: incident => scheduler.consider(incident),
  });
  const scheduler = new PerfCpuScheduler({
    buildId: "test",
    now: () => now,
    capture: async () => {
      if (busy) throw new Error("debugger-busy");
      return { actualDurationMs: 5000 };
    },
    update: (id, value) => recorder.updateCpu(id, value),
  });
  for (let i = 0; i < 6; i++) {
    recorder.record(
      { t: now, kind: "longtask", ms: 700 },
      { pid: 1, type: "renderer", webContentsId: 1 }
    );
    await vi.waitFor(() =>
      expect(recorder.snapshot().incidents.at(-1)?.cpuHistory).toEqual(
        expect.arrayContaining([expect.objectContaining({ reason: "debugger-busy" })])
      )
    );
    now += 10_001;
  }
  busy = false;
  recorder.record(
    { t: now, kind: "longtask", ms: 700 },
    { pid: 1, type: "renderer", webContentsId: 1 }
  );
  await vi.waitFor(() =>
    expect(recorder.snapshot().incidents.at(-1)?.cpu?.status).toBe("complete")
  );
});
