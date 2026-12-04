import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { executeQuery, parseQuery, type QueryReadPage } from "@tau/shared/query-database";
import { useQueryDatabase } from "../useQueryDatabase";

type QueryInput = Parameters<typeof import("@tau/shared/query-database/client").startQuery>[0];
const runtime = vi.hoisted(() => ({
  listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
  title: "第一次标题",
  reads: 0,
  blocked: undefined as undefined | Promise<QueryReadPage>,
}));
vi.mock("@/hooks/useDatabaseCommands", () => ({ useDatabaseConnectionId: () => undefined }));
vi.mock("@/stores/useSettingStore", () => ({
  default: (select: (state: { setting: { database: { active: string } } }) => unknown) =>
    select({ setting: { database: { active: "test" } } }),
}));
vi.mock("@/electron", () => ({
  on: (name: string, callback: (...args: unknown[]) => void) => {
    const listeners = runtime.listeners.get(name) ?? new Set();
    listeners.add(callback);
    runtime.listeners.set(name, listeners);
  },
  off: (name: string, callback: (...args: unknown[]) => void) =>
    runtime.listeners.get(name)?.delete(callback),
}));
vi.mock("../read", () => ({
  createQueryReader: () => async () => {
    runtime.reads++;
    const blocked = runtime.blocked;
    runtime.blocked = undefined;
    return (
      blocked ?? {
        fields: [{ key: "title", title: "标题", type: "text" }],
        items: [{ id: "a", title: runtime.title }],
      }
    );
  },
}));
vi.mock("@tau/shared/query-database/client", () => ({
  retainQueryRuntime: () => () => undefined,
  startQuery: (input: QueryInput) => ({
    cancel: () => undefined,
    result: executeQuery(
      parseQuery(input.definition.code),
      async request => {
        input.onDependency?.(request.source);
        return input.read(request);
      },
      input.context
    ),
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  runtime.listeners.clear();
  runtime.blocked = undefined;
});

async function mountQuery() {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  runtime.reads = 0;
  runtime.title = "第一次标题";
  const container = document.createElement("div");
  const root = createRoot(container);
  let state: ReturnType<typeof useQueryDatabase> | undefined;
  const Harness = () => {
    state = useQueryDatabase({
      version: 1,
      language: "dsl",
      code: "TABLE title FROM tables",
      params: { tableId: 1 },
    });
    return null;
  };
  await act(async () => root.render(createElement(Harness)));
  return { state: () => state, unmount: () => act(async () => root.unmount()) };
}
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
}
async function notify(channel: string, payload?: unknown) {
  await act(async () => {
    for (const callback of runtime.listeners.get(channel) ?? []) callback({}, payload);
    await vi.advanceTimersByTimeAsync(1000);
  });
}

it("tables 读取的内容标题改名后自动重算，其他资料库事件不触发读取", async () => {
  const query = await mountQuery();
  try {
    await settle();
    expect(query.state()?.result?.rows[0].values.title).toBe("第一次标题");
    runtime.title = "第二次标题";
    await notify("domain-events", {
      databaseName: "other.db",
      events: [{ type: "article.updated", id: 1, at: 0 }],
    });
    expect(runtime.reads).toBe(1);
    await notify("domain-events", {
      databaseName: "test.db",
      events: [{ type: "article.updated", id: 1, at: 0 }],
    });
    expect(query.state()?.result?.rows[0].values.title).toBe("第二次标题");
    runtime.title = "第三次标题";
    await notify("entity-context:changed", { databaseName: "test.db" });
    expect(query.state()?.result?.rows[0].values.title).toBe("第三次标题");
    runtime.title = "日记标题";
    await notify("diary:changed");
    expect(query.state()?.result?.rows[0].values.title).toBe("日记标题");
  } finally {
    await query.unmount();
  }
});

it("读取在途时收到内容变化会丢弃旧结果并再读一轮", async () => {
  let resolve: ((page: QueryReadPage) => void) | undefined;
  runtime.blocked = new Promise<QueryReadPage>(done => {
    resolve = done;
  });
  const query = await mountQuery();
  try {
    await settle();
    runtime.title = "更新后的标题";
    await notify("domain-events", {
      databaseName: "test.db",
      events: [{ type: "article.updated", id: 1, at: 0 }],
    });
    await act(async () => {
      resolve?.({
        fields: [{ key: "title", title: "标题", type: "text" }],
        items: [{ id: "a", title: "过时标题" }],
      });
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(query.state()?.result).toBeUndefined();
    await settle();
    expect(query.state()?.result?.rows[0].values.title).toBe("更新后的标题");
  } finally {
    await query.unmount();
  }
});
