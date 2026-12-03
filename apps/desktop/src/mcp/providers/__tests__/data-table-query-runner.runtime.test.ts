import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QUERY_LIMITS } from "@tau/shared/query-database";
import { runQueryInSandbox } from "../data-table-query-runner";

// 传输边界受控，以确定性验证真实队列和清理逻辑如何等待 Worker 停止确认。
class Port {
  peer?: Port;
  onmessage: ((event: MessageEvent) => void) | null = null;
  closed = false;
  started = false;
  start() {
    this.started = true;
  }
  close() {
    this.closed = true;
    this.onmessage = null;
  }
  postMessage(data: unknown) {
    const peer = this.peer;
    queueMicrotask(() => {
      if (peer && !peer.closed) peer.onmessage?.(new MessageEvent("message", { data }));
    });
  }
}

const channels: Array<{ port1: Port; port2: Port }> = [];
const controllers: AbortController[] = [];
const runs: Array<ReturnType<typeof runQueryInSandbox>> = [];
const definition = { version: 1, language: "dsl", code: "TABLE title FROM cards" } as const;
const data = {
  columns: [{ key: "title", title: "名称", type: "text" }],
  rows: [{ id: "r", values: { title: "result" } }],
};

beforeEach(() => {
  vi.useFakeTimers();
  channels.length = 0;
  controllers.length = 0;
  runs.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, text: async () => "worker source" }))
  );
  vi.stubGlobal(
    "MessageChannel",
    class {
      port1 = new Port();
      port2 = new Port();
      constructor() {
        this.port1.peer = this.port2;
        this.port2.peer = this.port1;
        channels.push(this);
      }
    }
  );
});

afterEach(async () => {
  for (const controller of controllers) controller.abort();
  await Promise.allSettled(runs);
  await vi.advanceTimersByTimeAsync(1000);
  expect(document.querySelector("iframe")).toBeNull();
  expect(channels.every(channel => channel.port1.closed && channel.port2.closed)).toBe(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function start() {
  const controller = new AbortController();
  controllers.push(controller);
  const running = runQueryInSandbox(definition, {
    databaseName: "runtime.db",
    toolCallId: "call",
    toolName: "run_query_database",
    source: "test",
    signal: controller.signal,
  });
  runs.push(running);
  void running.catch(() => undefined);
  return { controller, running };
}

async function launch() {
  const execution = start();
  const frame = document.querySelector("iframe");
  if (!frame?.contentWindow) throw new Error("未建立查询宿主");
  let worker: Port | undefined;
  const messages: string[] = [];
  vi.spyOn(frame.contentWindow, "postMessage").mockImplementation(
    (_message: unknown, target?: string | WindowPostMessageOptions, transfer?: Transferable[]) => {
      const transferred: unknown = (typeof target === "object" ? target.transfer : transfer)?.[0];
      const channel = channels.find(channel => channel.port2 === transferred);
      if (!channel) throw new Error("未传递执行端口");
      worker = channel.port2;
      worker.onmessage = event => {
        messages.push(event.data.type);
      };
    }
  );
  frame.dispatchEvent(new Event("load"));
  await vi.advanceTimersByTimeAsync(0);
  if (!worker) throw new Error("未启动查询 Worker");
  return { ...execution, worker, messages };
}

it("成功结果等待 Worker 停止确认后才完成，并关闭端口与宿主", async () => {
  const { running, worker, messages } = await launch();
  let settled = false;
  void running.then(() => {
    settled = true;
  });
  worker.postMessage({ type: "result", result: data });
  await vi.advanceTimersByTimeAsync(0);
  expect(messages).toContain("stop");
  expect(settled).toBe(false);
  worker.postMessage({ type: "stopped" });
  expect(await running).toMatchObject({ ok: true, totalRows: 1 });
  await vi.advanceTimersByTimeAsync(0);
  expect(document.querySelector("iframe")).toBeNull();
});

it("Worker 报错后同样等待停止确认并释放所有资源", async () => {
  const { running, worker, messages } = await launch();
  worker.postMessage({ type: "error", error: "invalid query" });
  await vi.advanceTimersByTimeAsync(0);
  expect(messages).toContain("stop");
  worker.postMessage({ type: "stopped" });
  expect(await running).toMatchObject({ ok: false, error: "invalid query" });
  await vi.advanceTimersByTimeAsync(0);
  expect(document.querySelector("iframe")).toBeNull();
});

it("同步启动校验失败后不遗留持有，后续查询仍可完整回收", async () => {
  expect(
    await runQueryInSandbox(
      { ...definition, code: "x".repeat(QUERY_LIMITS.codeLength + 1) },
      {
        databaseName: "runtime.db",
        toolCallId: "invalid",
        toolName: "run_query_database",
        source: "test",
      }
    )
  ).toMatchObject({ ok: false });
  const { running, worker } = await launch();
  worker.postMessage({ type: "result", result: data });
  await vi.advanceTimersByTimeAsync(0);
  worker.postMessage({ type: "stopped" });
  expect(await running).toMatchObject({ ok: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(document.querySelector("iframe")).toBeNull();
});

it("Worker 未启动前取消也释放端口与 iframe，不等待加载结束", async () => {
  const { controller, running } = start();
  controller.abort();
  await expect(running).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(0);
  expect(document.querySelector("iframe")).toBeNull();
});

it("运行中取消收到停止确认后释放宿主", async () => {
  const { controller, running, worker } = await launch();
  controller.abort();
  await expect(running).rejects.toMatchObject({ name: "AbortError" });
  worker.postMessage({ type: "stopped" });
  await vi.advanceTimersByTimeAsync(0);
  expect(document.querySelector("iframe")).toBeNull();
});

it("缺少停止确认时退役隔离环境，避免取消后的 Worker 悬挂", async () => {
  const { controller, running } = await launch();
  controller.abort();
  await expect(running).rejects.toMatchObject({ name: "AbortError" });
  expect(document.querySelector("iframe")).not.toBeNull();
  await vi.advanceTimersByTimeAsync(1000);
  expect(document.querySelector("iframe")).toBeNull();
});

it("真实执行期限耗尽时退役宿主并返回失败", async () => {
  const { running } = await launch();
  await vi.advanceTimersByTimeAsync(QUERY_LIMITS.timeoutMs);
  expect(await running).toMatchObject({ ok: false });
  expect(document.querySelector("iframe")).toBeNull();
});

it("并发槽占满时取消排队项不会为它创建 Worker 或遗留宿主持有", async () => {
  for (let index = 0; index < QUERY_LIMITS.concurrency; index++) start();
  const { controller, running } = start();
  const allocated = channels.length;
  controller.abort();
  await expect(running).rejects.toMatchObject({ name: "AbortError" });
  expect(channels.length).toBe(allocated);
  expect(allocated).toBe(QUERY_LIMITS.concurrency);
});
