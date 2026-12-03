import { beforeEach, expect, it, vi } from "vitest";
import { QUERY_LIMITS, type QueryResult } from "@tau/shared/query-database";

const sandbox = vi.hoisted(() => ({
  startQuery: vi.fn(),
  retainQueryRuntime: vi.fn(),
  release: vi.fn(),
}));
vi.mock("@tau/shared/query-database/client", () => ({
  startQuery: sandbox.startQuery,
  retainQueryRuntime: sandbox.retainQueryRuntime,
}));
import { normalizeQueryDefinitionInput, runQueryInSandbox } from "../data-table-query-runner";

const context = {
  databaseName: "review.db",
  toolCallId: "call",
  toolName: "run_query_database",
  source: "test",
};
const definition = { version: 1, language: "dsl", code: "TABLE title FROM cards" } as const;
const result: QueryResult = { columns: [{ key: "title", title: "标题", type: "text" }], rows: [] };

beforeEach(() => {
  sandbox.startQuery.mockReset();
  sandbox.release.mockReset();
  sandbox.retainQueryRuntime.mockReset().mockReturnValue(sandbox.release);
});

it("调用前已取消时不创建运行时或排队执行", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    runQueryInSandbox(definition, { ...context, signal: controller.signal })
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(sandbox.retainQueryRuntime).not.toHaveBeenCalled();
  expect(sandbox.startQuery).not.toHaveBeenCalled();
});

it("父级取消会取消执行并释放持有，取消不会被包装成普通试跑失败", async () => {
  const controller = new AbortController();
  let reject: (error: Error) => void = () => {
    throw new Error("尚未启动执行");
  };
  const cancel = vi.fn(() => reject(new DOMException("cancelled", "AbortError")));
  sandbox.startQuery.mockReturnValue({
    result: new Promise<QueryResult>((_, fail) => {
      reject = fail;
    }),
    cancel,
  });
  const running = runQueryInSandbox(definition, { ...context, signal: controller.signal });
  controller.abort();
  await expect(running).rejects.toMatchObject({ name: "AbortError" });
  expect(cancel).toHaveBeenCalledOnce();
  expect(sandbox.release).toHaveBeenCalledOnce();
});

it.each(["start", "runtime", "timeout", "success"])("%s 路径都成对释放运行时持有", async path => {
  if (path === "start")
    sandbox.startQuery.mockImplementation(() => {
      throw new Error("start failed");
    });
  else
    sandbox.startQuery.mockReturnValue({
      result: path === "success" ? Promise.resolve(result) : Promise.reject(new Error(path)),
      cancel: vi.fn(),
    });
  expect((await runQueryInSandbox(definition, context)).ok).toBe(path === "success");
  expect(sandbox.release).toHaveBeenCalledOnce();
});

it("预览按唯一 key 保存值，同名列不互相覆盖", async () => {
  sandbox.startQuery.mockReturnValue({
    result: Promise.resolve({
      columns: [
        { key: "a", title: "同名", type: "number" },
        { key: "b", title: "同名", type: "number" },
      ],
      rows: [{ id: "r", values: { a: 1, b: 2 } }],
    }),
    cancel: vi.fn(),
  });
  const run = await runQueryInSandbox(definition, context);
  expect(run).toMatchObject({ ok: true, previewRows: [{ a: "1", b: "2" }] });
});

it("查询参数保留嵌套 JSON 语义，并拒绝超长代码和循环对象", () => {
  const params = { filter: { ids: [1, 2], enabled: true } };
  expect(normalizeQueryDefinitionInput({ ...definition, params }).params).toEqual(params);
  expect(() =>
    normalizeQueryDefinitionInput({ ...definition, code: "x".repeat(QUERY_LIMITS.codeLength + 1) })
  ).toThrow();
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  expect(() => normalizeQueryDefinitionInput({ ...definition, params: circular })).toThrow();
});
