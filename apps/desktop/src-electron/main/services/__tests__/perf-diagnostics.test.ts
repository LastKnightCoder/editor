// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PerfDiagnostics } from "../perf-diagnostics";
import { parsePerfInput, type PerfIncident } from "../../../../shared/perf-diagnostics";

const source = { pid: 10, type: "renderer", webContentsId: 1 };

describe("异常片段状态机", () => {
  it("连续慢输入在故障仍发生时触发现场采样，并保留阶段和输入摘要", () => {
    let now = 1000;
    const recorder = new PerfDiagnostics("input", { now: () => now });
    const context = {
      editorId: "first",
      contentId: 42,
      blockCount: 1000,
      visible: true,
      focused: true,
    };
    for (let i = 0; i < 3; i++) {
      recorder.record(
        {
          t: now,
          kind: "interaction",
          label: "editor.input",
          ms: 120,
          context,
          values: { inputDelayMs: 10, processingMs: 70, presentationDelayMs: 40 },
        },
        source
      );
      now += 300;
    }
    expect(recorder.snapshot().incidents[0].reasons).toContainEqual({
      reason: "ui-blocked",
      pid: 10,
      count: 1,
    });
    recorder.record(
      {
        t: now,
        kind: "stage",
        label: "editor.snapshot",
        ms: 12,
        context,
        values: { sampleCount: 10, meanMs: 4, maxMs: 12 },
      },
      source
    );
    recorder.record(
      {
        t: now,
        kind: "interaction",
        label: "editor.input-summary",
        ms: 120,
        context,
        values: {
          count: 10,
          observedCount: 8,
          p95Ms: 120,
          maxMs: 120,
          inputDelayMaxMs: 10,
          processingMaxMs: 70,
          presentationDelayMaxMs: 40,
        },
      },
      source
    );
    const summary = recorder.snapshot().summary;
    expect(summary.slowStages).toContainEqual(
      expect.objectContaining({ label: "stage:editor.snapshot", count: 10, totalMs: 40, maxMs: 12 })
    );
    expect(summary.inputs).toEqual([
      expect.objectContaining({
        pid: 10,
        count: 10,
        observedCount: 8,
        maxObservedWindowP95Ms: 120,
        processingMaxMs: 70,
      }),
    ]);
    recorder.record(
      {
        t: now,
        kind: "interaction",
        label: "editor.input-summary",
        context: { ...context, editorId: "unobserved" },
        values: { count: 3, observedCount: 0, thresholdMs: 16 },
      },
      source
    );
    const unobserved = recorder
      .snapshot()
      .summary.inputs?.find(row => row.context?.editorId === "unobserved");
    expect(unobserved).toMatchObject({ count: 3, observedCount: 0 });
    expect(unobserved).not.toHaveProperty("maxMs");
    expect(unobserved).not.toHaveProperty("maxObservedWindowP95Ms");
  });

  it("后台与迟到的慢输入不触发新的输入现场采样", () => {
    const recorder = new PerfDiagnostics("input", { now: () => 20_000 });
    for (let i = 0; i < 4; i++) {
      recorder.record(
        {
          t: 10_000 + i,
          kind: "interaction",
          label: "editor.input",
          ms: 120,
          context: { editorId: "old", focused: true, visible: true },
        },
        source
      );
      recorder.record(
        {
          t: 20_000,
          kind: "interaction",
          label: "editor.input",
          ms: 120,
          context: { editorId: "background", focused: false, visible: true },
        },
        source
      );
    }
    expect(recorder.snapshot().incidents).toEqual([]);
  });

  it("触发时先保留前文，后续信号合并，到期后完成并进入冷却", () => {
    let now = 1000;
    const saved: PerfIncident[] = [];
    const recorder = new PerfDiagnostics("test", {
      now: () => now,
      beforeMs: 100,
      afterMs: 100,
      cooldownMs: 300,
      onIncident: incident => saved.push(incident),
    });
    recorder.record({ t: now, kind: "context", context: { pageKey: "projects" } }, source);
    now += 50;
    recorder.record({ t: now - 20, kind: "longtask", ms: 800 }, source);
    expect(saved[0]).toMatchObject({ status: "recording", summary: { events: 2 } });
    now += 50;
    recorder.record({ t: now, kind: "interaction", ms: 900 }, source);
    expect(saved[0].events).toHaveLength(2);
    now += 50;
    recorder.tick();
    expect(saved[1]).toMatchObject({
      status: "complete",
      summary: { events: 3 },
      reasons: [{ reason: "ui-blocked", count: 2 }],
    });
    recorder.record({ t: now, kind: "longtask", ms: 900 }, source);
    expect(recorder.suppressed).toBe(1);
    now += 301;
    recorder.record({ t: now, kind: "longtask", ms: 900 }, source);
    expect(saved.at(-1)?.status).toBe("recording");
  });

  it("时间与字节预算同时生效，截断有计数，异常前文不随普通时间线淘汰", () => {
    let now = 1000;
    const recorder = new PerfDiagnostics("test", {
      now: () => now,
      maxBytes: 1200,
      timelineMs: 100,
      afterMs: 1000,
    });
    recorder.record({ t: now, kind: "longtask", ms: 600 }, source);
    for (let i = 0; i < 20; i++)
      recorder.record({ t: now, kind: "stage", label: `work:${i}`, ms: 1 }, source);
    const before = recorder.snapshot();
    expect(before.collector.bytes).toBeLessThanOrEqual(1200);
    expect(before.collector.dropped).toBeGreaterThan(0);
    expect(before.incidents[0].dropped).toBeGreaterThan(0);
    now += 101;
    const after = recorder.snapshot();
    expect(after.events).toEqual([]);
    expect(after.incidents[0].events[0].kind).toBe("longtask");
  });

  it("采集预算耗尽后出现长时间阻塞，仍立即保存触发事件和最新摘要", () => {
    let now = 1000;
    const saved: PerfIncident[] = [];
    const recorder = new PerfDiagnostics("blocked", {
      now: () => now,
      maxBytes: 1200,
      onIncident: incident => saved.push(incident),
    });
    recorder.record({ t: now, kind: "longtask", ms: 600 }, source);
    for (let i = 0; i < 30; i++)
      recorder.record({ t: now, kind: "stage", label: "work", ms: 1 }, source);
    now += 10_000;
    recorder.record({ t: now, kind: "longtask", ms: 9000 }, source);

    const latest = saved.at(-1);
    expect(latest?.status).toBe("recording");
    expect(latest?.events).toContainEqual(
      expect.objectContaining({ t: now, kind: "longtask", ms: 9000 })
    );
    expect(latest?.summary.to).toBe(now);
    expect(latest?.dropped).toBeGreaterThan(0);
    expect(Buffer.byteLength(JSON.stringify(latest?.events))).toBeLessThanOrEqual(1200);
  });

  it("普通原因占满采集名额时，窗口无响应仍立即留档", () => {
    const saved: PerfIncident[] = [];
    const recorder = new PerfDiagnostics("unresponsive", {
      now: () => 1000,
      onIncident: incident => saved.push(incident),
    });
    for (let pid = 1; pid <= 32; pid++)
      recorder.record({ t: 1000, kind: "longtask", ms: 600 }, { ...source, pid });
    recorder.record({ t: 1000, kind: "unresponsive" }, { ...source, pid: 99 });

    expect(saved.at(-1)?.reasons).toContainEqual({
      reason: "window-unresponsive",
      pid: 99,
      count: 1,
    });
    expect(saved.at(-1)?.events).toContainEqual(
      expect.objectContaining({
        kind: "unresponsive",
        source: expect.objectContaining({ pid: 99 }),
      })
    );
  });

  it.each([
    { kind: "unresponsive", ms: undefined, reason: "window-unresponsive" },
    { kind: "longtask", ms: 9000, reason: "ui-blocked" },
  ] as const)("后续短卡顿不会因回看前文而挤掉真正的严重现场（$reason）", ({ kind, ms, reason }) => {
    let now = 1000;
    const recorder = new PerfDiagnostics("retained", { now: () => now, cooldownMs: 0 });
    recorder.record({ t: now, kind, ms }, source);
    const severeId = recorder.snapshot().incidents[0].id;
    recorder.finish(false);
    for (let i = 0; i < 4; i++) {
      now += 1000;
      recorder.record({ t: now, kind: "frame", ms: 600 }, source);
      recorder.finish(false);
    }

    expect(recorder.snapshot().incidents).toContainEqual(
      expect.objectContaining({
        id: severeId,
        reasons: [{ reason, pid: 10, count: 1 }],
      })
    );
  });

  it("重复严重信号合并写盘，严重程度升级时仍立即保存", () => {
    let now = 1000;
    const saved: PerfIncident[] = [];
    const recorder = new PerfDiagnostics("coalesced", {
      now: () => now,
      onIncident: incident => saved.push(incident),
    });
    recorder.record({ t: now, kind: "longtask", ms: 9000 }, source);
    const initialWrites = saved.length;
    now += 100;
    for (let i = 0; i < 30; i++) recorder.record({ t: now, kind: "longtask", ms: 9000 }, source);
    expect(saved).toHaveLength(initialWrites);

    recorder.record({ t: now, kind: "unresponsive" }, source);
    expect(saved.at(-1)?.reasons).toContainEqual({
      reason: "window-unresponsive",
      pid: source.pid,
      count: 1,
    });
    now += 1000;
    recorder.record({ t: now, kind: "unresponsive" }, source);
    expect(saved.at(-1)?.summary.to).toBe(now);
  });

  it("采样缺口不被当成持续高 CPU，异常期间的新进程独立判定", () => {
    let now = 1000;
    const recorder = new PerfDiagnostics("test", { now: () => now });
    const sample = () =>
      recorder.record({ t: now, kind: "resource", values: { cpuCorePercent: 100 } }, source);
    sample();
    now += 60_000;
    sample();
    expect(recorder.snapshot().incidents).toEqual([]);
    for (let i = 0; i < 3; i++) {
      now += 5000;
      sample();
    }
    expect(recorder.snapshot().incidents[0].reasons[0].reason).toBe("sustained-cpu");
  });

  it("摘要区分同 ID 的不同进程，保留未完成操作及可观察的慢阶段", () => {
    const recorder = new PerfDiagnostics("test");
    const t = Date.now();
    recorder.record({ t, kind: "operation-start", operationId: "same", label: "open" }, source);
    recorder.record(
      { t, kind: "operation-start", operationId: "same", label: "save" },
      { pid: 20, type: "main" }
    );
    recorder.record({ t, kind: "operation-end", operationId: "same", ms: 50 }, source);
    recorder.record({ t, kind: "stage", label: "projection", ms: 250 }, { pid: 20, type: "main" });
    expect(recorder.snapshot().summary).toMatchObject({
      unfinished: [{ operationId: "same", label: "save", pid: 20 }],
      slowStages: expect.arrayContaining([
        expect.objectContaining({ label: "stage:projection", maxMs: 250 }),
      ]),
    });
  });

  it("只有开始而没有完成的操作也能自动保留现场，关闭时注明中断", () => {
    let now = 1000;
    const recorder = new PerfDiagnostics("test", { now: () => now });
    recorder.record(
      { t: now, kind: "operation-start", operationId: "stuck", label: "open" },
      source
    );
    now += 8000;
    recorder.tick();
    expect(recorder.snapshot().incidents[0]).toMatchObject({
      status: "recording",
      reasons: [{ reason: "unfinished-operation" }],
    });
    recorder.finish();
    expect(recorder.snapshot().incidents[0].status).toBe("interrupted");
  });

  it("传输只保留运行元信息，任意正文、查询值和不合法指标不能进入诊断", () => {
    const event = parsePerfInput({
      t: 1000,
      kind: "stage",
      label: "content.prepare",
      content: "private-body",
      context: { contentId: 42, title: "private-title", pageKey: "projects" },
      values: { count: 2, query: "private-query", usedMB: Number.NaN },
    });
    expect(event).toMatchObject({
      context: { contentId: 42, pageKey: "projects" },
      values: { count: 2 },
    });
    expect(JSON.stringify(event)).not.toContain("private-");
    expect(event?.values).not.toHaveProperty("usedMB");
  });

  it("留档回调失败不会阻断后续事件，过期操作不会耗尽追踪名额", () => {
    let now = 1000;
    const recorder = new PerfDiagnostics("test", {
      now: () => now,
      onIncident: () => {
        throw new Error("disk unavailable");
      },
    });
    recorder.record({ t: now, kind: "operation-start", operationId: "old", label: "open" }, source);
    now += 121_000;
    expect(() => recorder.tick()).not.toThrow();
    recorder.record(
      { t: now, kind: "operation-start", operationId: "next", label: "save" },
      source
    );
    const snapshot = recorder.snapshot();
    expect(snapshot.collector.callbackFailures).toBe(1);
    expect(snapshot.collector.expiredOperations).toBe(1);
    expect(snapshot.summary.unfinished).toEqual([
      expect.objectContaining({ operationId: "next", label: "save", pid: 10 }),
    ]);
  });

  it("后台任务超过回看窗口仍保留任务身份，结束后移出进行中列表", () => {
    let now = 1000;
    const recorder = new PerfDiagnostics("test", { now: () => now });
    recorder.record(
      {
        t: now,
        kind: "operation-start",
        operationId: "index",
        label: "vec-index.reconcile",
        context: { task: "vec-index", reason: "startup_reconcile" },
      },
      source
    );
    now += 180_000;
    expect(recorder.snapshot().summary.unfinished).toEqual([
      expect.objectContaining({
        operationId: "index",
        context: { task: "vec-index", reason: "startup_reconcile" },
      }),
    ]);
    recorder.record({ t: now, kind: "operation-end", operationId: "index" }, source);
    expect(recorder.snapshot().summary.unfinished).toEqual([]);
  });

  it("持续显卡负载与进程 CPU 采样分别判断，不互相重置", () => {
    let now = 1000;
    const recorder = new PerfDiagnostics("test", { now: () => now });
    for (let i = 0; i < 4; i++) {
      recorder.record({ t: now, kind: "resource", values: { gpuPercent: 95 } }, source);
      recorder.record({ t: now, kind: "resource", values: { cpuCorePercent: 1 } }, source);
      now += 5000;
    }
    expect(recorder.snapshot().incidents[0].reasons).toContainEqual({
      reason: "sustained-gpu",
      pid: source.pid,
      count: 1,
    });
  });
});

it("一个视频的冷却期不会压掉同进程另一个视频的故障", () => {
  let now = 0;
  const recorder = new PerfDiagnostics("media-session", { now: () => now });
  const source = { pid: 7, type: "renderer" };
  recorder.record(
    { t: now, kind: "media", status: "error", context: { mediaSessionId: "first:1" } },
    source
  );
  recorder.finish(false);
  now = 100;
  recorder.record(
    { t: now, kind: "media", status: "error", context: { mediaSessionId: "second:1" } },
    source
  );
  expect(
    recorder
      .snapshot()
      .incidents.find(incident =>
        incident.reasons.some(reason => reason.mediaSessionId === "second:1")
      )
  ).toMatchObject({ status: "recording" });
});
