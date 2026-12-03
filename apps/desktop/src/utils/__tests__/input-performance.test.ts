import { expect, it } from "vitest";
import { InputPerformance } from "../input-performance";
import type { PerfContext, PerfInput } from "../../../shared/perf-diagnostics";

const context: PerfContext = {
  editorId: "editor-first",
  contentId: 42,
  blockCount: 100,
  pageId: "first",
  visible: true,
  focused: true,
};

it("同次输入的多个事件合并，晚到观测仍归发起编辑器且不带输入内容", () => {
  const events: PerfInput[] = [];
  const inputs = new InputPerformance(event => events.push(event), 1000);
  const page = { ...context };
  const sample = inputs.capture(100, page, "keyboard");
  inputs.alias(sample, 102);
  page.pageId = "second";
  inputs.observe({
    name: "keydown",
    startTime: 100,
    duration: 160,
    processingStart: 105,
    processingEnd: 110,
  });
  const native = {
    name: "input",
    startTime: 102,
    duration: 160,
    processingStart: 115,
    processingEnd: 180,
    data: "PRIVATE_INPUT",
    target: { textContent: "PRIVATE_BODY" },
  };
  inputs.observe(native);
  inputs.flush(500);
  inputs.flush(600);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    t: 1100,
    label: "editor.input",
    ms: 160,
    context: { pageId: "first", contentId: 42, blockCount: 100 },
    values: { inputDelayMs: 5, processingMs: 75, presentationDelayMs: 80 },
  });
  expect(JSON.stringify(events)).not.toMatch(/PRIVATE_INPUT|PRIVATE_BODY/);
  inputs.flush(1000, true);
  expect(events.at(-1)).toMatchObject({
    label: "editor.input-summary",
    values: { count: 1, observedCount: 1, p95Ms: 160 },
  });
});

it("跨任务投递的按键与字符仍按浏览器交互身份合并", () => {
  const events: PerfInput[] = [];
  const inputs = new InputPerformance(event => events.push(event), 1000);
  inputs.capture(100, context, "keyboard");
  inputs.capture(102, context, "input");
  inputs.observe({
    name: "keydown",
    startTime: 100,
    duration: 80,
    processingStart: 101,
    processingEnd: 105,
    interactionId: 7,
  });
  inputs.observe({
    name: "keypress",
    startTime: 102,
    duration: 80,
    processingStart: 106,
    processingEnd: 150,
    interactionId: 7,
  });
  inputs.flush(1000, true);
  expect(events.filter(event => event.label === "editor.input")).toHaveLength(1);
  expect(events.find(event => event.label === "editor.input-summary")).toMatchObject({
    ms: 80,
    values: {
      count: 1,
      observedCount: 1,
      inputDelayMaxMs: 1,
      processingMaxMs: 49,
      presentationDelayMaxMs: 30,
    },
  });
});

it("缺少浏览器观测时只记数量，后台输入不混入前台结果", () => {
  const events: PerfInput[] = [];
  const inputs = new InputPerformance(event => events.push(event), 1000);
  inputs.capture(100, context, "keyboard");
  inputs.capture(110, { ...context, focused: false }, "keyboard");
  inputs.flush(1000, true);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    label: "editor.input-summary",
    values: { count: 1, observedCount: 0, thresholdMs: 16 },
  });
  expect(events[0].values).not.toHaveProperty("processingMs");
  expect(events[0].values).not.toHaveProperty("p95Ms");
  expect(events[0].ms).toBeUndefined();
});

it("观测积压超过预算时仍能对账保留与丢弃的输入数量", () => {
  const events: PerfInput[] = [];
  const inputs = new InputPerformance(event => events.push(event), 1000);
  for (let i = 0; i < 700; i++) inputs.capture(i, context, "keyboard");
  inputs.flush(2000, true);
  const count = events.find(event => event.label === "editor.input-summary")?.values?.count ?? 0;
  const dropped = events.find(event => event.kind === "collector")?.values?.dropped ?? 0;
  expect(count).toBeLessThan(700);
  expect(count + dropped).toBe(700);
});
