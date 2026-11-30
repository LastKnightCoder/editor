import { describe, expect, it } from "vitest";
import type { ImportPlan } from "@tau/content-import";
import { canClose, importFlow, initialFlow, type FlowState, type ReviewDraft } from "../importFlow";

const plan = (docs = 1): ImportPlan =>
  ({
    source: { name: "vault", files: [] },
    dialect: "tau:generic",
    docs: Array.from({ length: docs }, (_, key) => ({ key })),
    tables: [],
    tree: [],
    assets: new Map(),
    otherFileCount: 0,
  }) as unknown as ImportPlan;
const draft: ReviewDraft = {
  destination: { kind: "card" },
  selected: new Set([0]),
  tables: new Set(),
  useSourceTags: true,
  dirty: false,
};
const local = { kind: "local", input: "/notes" } as const;
const run = (events: Parameters<typeof importFlow>[1][], from: FlowState = initialFlow) =>
  events.reduce(importFlow, from);

describe("importFlow", () => {
  it("换来源后旧扫描的结果被丢弃", () => {
    const state = run([
      { type: "scan-start", scanId: 1, source: local },
      {
        type: "scan-start",
        scanId: 2,
        source: { kind: "local", input: "/other" },
      },
      { type: "scan-done", scanId: 1, plan: plan(), draft },
    ]);
    expect(state).toMatchObject({ stage: "scan", scanId: 2 });
  });

  it("只有当前检查的计划能开始导入", () => {
    const current = plan();
    const review = run([
      { type: "scan-start", scanId: 1, source: local },
      { type: "scan-done", scanId: 1, plan: current, draft },
    ]);
    expect(importFlow(review, { type: "start", plan: plan() }).stage).toBe("review");
    expect(importFlow(review, { type: "start", plan: current }).stage).toBe("run");
  });

  it("导入进行中忽略换来源与重扫，且不能关闭", () => {
    const current = plan();
    const running = run([
      { type: "scan-start", scanId: 1, source: local },
      { type: "scan-done", scanId: 1, plan: current, draft },
      { type: "start", plan: current },
    ]);
    expect(canClose(running)).toBe(false);
    expect(run([{ type: "pick" }, { type: "scan-start", scanId: 3, source: local }], running)).toBe(
      running
    );
  });

  it("在线来源读取失败回到连接页并带上原因", () => {
    const state = run([
      {
        type: "scan-start",
        scanId: 1,
        source: { kind: "online", provider: "notion", source: "x" },
      },
      { type: "scan-failed", scanId: 1, message: "ONLINE_AUTH: 令牌无效" },
    ]);
    expect(state).toEqual({
      stage: "connect",
      provider: "notion",
      error: "ONLINE_AUTH: 令牌无效",
    });
  });

  it("没有笔记也没有表格的计划进入空来源说明，不进入检查", () => {
    const state = run([
      { type: "scan-start", scanId: 1, source: local },
      { type: "scan-done", scanId: 1, plan: plan(0), draft },
    ]);
    expect(state).toMatchObject({
      stage: "failed",
      failure: { kind: "empty" },
    });
  });
});
