import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EProjectItemType, type ProjectItem } from "@/types";
import { getProjectItemsByIds } from "@/commands";
import { defaultContentEventBus, defaultProjectItemEventBus } from "@/utils/event-bus";
import { useProjectTreeRowItems } from "../useProjectTreeRowItems";
import { projectTreeItem } from "../projectTreeItem";

vi.mock("@/commands", () => ({ getProjectItemsByIds: vi.fn() }));
const item = (id: number, title = `文档 ${id}`, updateTime = 1): ProjectItem => ({
  id,
  title,
  updateTime,
  createTime: 1,
  contentId: id + 100,
  content: [{ type: "paragraph", children: [{ type: "formatted", text: `正文 ${id}` }] }],
  count: 1,
  children: [],
  parents: [],
  projects: [7],
  refType: "",
  refId: 0,
  whiteboardContentId: 0,
  projectItemType: EProjectItemType.Document,
});
function deferred() {
  let resolve: (items: ProjectItem[]) => void = () => undefined;
  const promise = new Promise<ProjectItem[]>(finish => {
    resolve = finish;
  });
  return { resolve, promise };
}
let root: Root, host: HTMLDivElement, client: QueryClient;
let api: ReturnType<typeof useProjectTreeRowItems>;
function Probe({ ids, database }: { ids: number[]; database: string }) {
  api = useProjectTreeRowItems(
    database,
    7,
    ids.map(id => projectTreeItem(item(id)))
  );
  return null;
}
async function render(ids: number[], database = "a") {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe ids={ids} database={database} />
      </QueryClientProvider>
    )
  );
}
async function advance() {
  await act(async () => vi.advanceTimersByTimeAsync(20));
}
async function loaded(ids: number[]) {
  for (let turn = 0; turn < 100; turn++) {
    await advance();
    if (ids.every(id => api.items.has(id)) && api.items.size === new Set(ids).size) return;
  }
  expect([...api.items.keys()].sort((a, b) => a - b)).toEqual(
    [...new Set(ids)].sort((a, b) => a - b)
  );
}
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  vi.mocked(getProjectItemsByIds).mockImplementation(async ids => ids.map(id => item(id)));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  defaultContentEventBus.clear();
  defaultProjectItemEventBus.clear();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("同一条目的多个挂载点共用一次批量读取", async () => {
  await render([1, 1, 2]);
  await loaded([1, 2]);
  expect(getProjectItemsByIds).toHaveBeenCalledTimes(1);
  expect(vi.mocked(getProjectItemsByIds).mock.calls[0][0]).toEqual([1, 2]);
  expect(api.items.get(1)?.content).toEqual(item(1).content);
});

it("批量读取尚未返回时收到新标题，不会被旧读取覆盖", async () => {
  const pending = deferred();
  vi.mocked(getProjectItemsByIds).mockReturnValueOnce(pending.promise);
  await render([1]);
  await advance();
  await act(async () =>
    defaultProjectItemEventBus
      .createEditor()
      .publishProjectItemEvent("project-item:updated", item(1, "最新标题", 3))
  );
  await act(async () => pending.resolve([item(1, "旧标题", 1)]));
  await loaded([1]);
  expect(api.items.get(1)?.title).toBe("最新标题");
});

it("滚动加载新条目时保留重叠条目在等待期间收到的更新", async () => {
  await render([1, 2]);
  await loaded([1, 2]);
  const pending = deferred();
  vi.mocked(getProjectItemsByIds).mockReturnValueOnce(pending.promise);
  await render([2, 3]);
  await advance();
  await act(async () =>
    defaultProjectItemEventBus
      .createEditor()
      .publishProjectItemEvent("project-item:updated", item(2, "更新中的标题", 3))
  );
  await act(async () => pending.resolve([item(3)]));
  await loaded([2, 3]);
  expect(api.items.get(2)?.title).toBe("更新中的标题");
});

it("正文通知只更新可见正文缓存，不再次发出条目元数据通知", async () => {
  await render([1]);
  await loaded([1]);
  const metadata = vi.fn();
  defaultProjectItemEventBus.subscribe("project-item:updated", metadata);
  const content = [
    {
      type: "paragraph" as const,
      children: [{ type: "formatted" as const, text: "同步后的正文" }],
    },
  ];
  await act(async () =>
    defaultContentEventBus.createEditor().publishContentEvent("content:updated", {
      id: 101,
      createTime: 1,
      updateTime: 3,
      count: 8,
      refCount: 1,
      content,
    })
  );
  await advance();
  expect(api.items.get(1)?.content).toEqual(content);
  expect(metadata).not.toHaveBeenCalled();
});

it("切换资料库后丢弃旧库读取，不混入相同编号的笔记", async () => {
  const first = deferred(),
    second = deferred();
  vi.mocked(getProjectItemsByIds)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  await render([1]);
  await advance();
  await render([1], "b");
  await advance();
  await act(async () => first.resolve([item(1, "旧资料库")]));
  expect(api.items.size).toBe(0);
  await act(async () => second.resolve([item(1, "新资料库")]));
  await loaded([1]);
  expect(api.items.get(1)?.title).toBe("新资料库");
});

it("标题和正文按各自时间合并，改名不带回旧正文也不屏蔽后续正文更新", async () => {
  vi.mocked(getProjectItemsByIds).mockResolvedValueOnce([
    { ...item(1), metadataUpdateTime: 2, contentUpdateTime: 1, updateTime: 2 },
  ]);
  await render([1]);
  await loaded([1]);
  const body = (text: string) => [
    { type: "paragraph" as const, children: [{ type: "formatted" as const, text }] },
  ];
  const publishBody = (text: string, updateTime: number) =>
    defaultContentEventBus.createEditor().publishContentEvent("content:updated", {
      id: 101,
      createTime: 1,
      updateTime,
      content: body(text),
      count: text.length,
      refCount: 1,
    });
  await act(async () => publishBody("新正文", 5));
  await act(async () =>
    defaultProjectItemEventBus.createEditor().publishProjectItemEvent("project-item:updated", {
      ...item(1, "新标题", 10),
      metadataUpdateTime: 10,
      contentUpdateTime: 1,
    })
  );
  await advance();
  expect(api.items.get(1)?.content).toEqual(body("新正文"));
  expect(api.items.get(1)?.title).toBe("新标题");
  await act(async () => publishBody("继续输入的正文", 6));
  await advance();
  expect(api.items.get(1)?.content).toEqual(body("继续输入的正文"));
  await act(async () =>
    defaultProjectItemEventBus.createEditor().publishProjectItemEvent("project-item:updated", {
      ...item(1, "迟到标题", 100),
      metadataUpdateTime: 9,
      contentUpdateTime: 100,
    })
  );
  await advance();
  expect(api.items.get(1)?.title).toBe("新标题");
  expect(api.items.get(1)?.content).toEqual(body("继续输入的正文"));
  expect(getProjectItemsByIds).toHaveBeenCalledTimes(1);
});

it("读取失败保留已加载条目并允许重试，不伪造空正文", async () => {
  await render([1]);
  await loaded([1]);
  const error = new Error("读取失败");
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(getProjectItemsByIds).mockRejectedValueOnce(error);
  await render([1, 2]);
  await advance();
  expect(api.items.get(1)?.content).toEqual(item(1).content);
  expect(api.items.has(2)).toBe(false);
  expect(api.error).toBe(error);
  expect(logged).toHaveBeenCalledWith("读取可见项目条目失败:", error);
  await act(async () => api.retry());
  await loaded([1, 2]);
  expect(api.error).toBeUndefined();
});

it.runIf(process.env.TAU_PROJECT_TREE_STRESS === "1")(
  "同一帧二百次滚动只读取最后窗口，旧响应不会扩张可见正文缓存",
  async () => {
    const requests: { ids: number[]; response: ReturnType<typeof deferred> }[] = [];
    vi.mocked(getProjectItemsByIds).mockImplementation(ids => {
      const response = deferred();
      requests.push({ ids, response });
      return response.promise;
    });
    await render([1]);
    await advance();
    for (let turn = 0; turn < 200; turn++)
      await render(Array.from({ length: 40 }, (_, index) => turn * 40 + index + 1));
    await advance();
    expect(requests).toHaveLength(2);
    const lastIds = Array.from({ length: 40 }, (_, index) => 7961 + index);
    expect(requests[1].ids).toEqual(lastIds);
    await act(async () => {
      for (const request of [...requests].reverse())
        request.response.resolve(request.ids.map(id => item(id)));
    });
    await loaded(lastIds);
    expect([...api.items.keys()]).toEqual(lastIds);
  }
);
