import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EProjectItemType, type Project, type ProjectItem } from "@/types";
import { defaultProjectItemEventBus } from "@/utils/event-bus";
import { getProjectTree } from "@/commands";

vi.mock("@/commands", () => ({ getProjectTree: vi.fn() }));

import { useProjectTreeData } from "../useProjectTreeData";

/* 结构：project(7) ─ 1 ─ 11 */
const project: Project = {
  id: 7,
  title: "项目",
  children: [1],
  createTime: 1,
  updateTime: 1,
  desc: [],
  archived: false,
  pinned: false,
};

const makeItem = (id: number, children: number[] = [], title = `条目 ${id}`): ProjectItem => ({
  id,
  title,
  children,
  createTime: 1,
  updateTime: 1,
  content: [],
  parents: [],
  projects: [7],
  refType: "",
  refId: 0,
  projectItemType: EProjectItemType.Document,
  count: 0,
  contentId: id,
  whiteboardContentId: 0,
});

type TreeDataHook = ReturnType<typeof useProjectTreeData>;

const setup = () => {
  let latest: TreeDataHook | undefined;
  let queryClient: QueryClient | undefined;
  const Harness = ({ project }: { project: Project | null }) => {
    latest = useProjectTreeData(project);
    return null;
  };
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const render = (project: Project | null) => {
    act(() => {
      if (!queryClient)
        queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      root.render(
        <QueryClientProvider client={queryClient}>
          <Harness project={project} />
        </QueryClientProvider>
      );
    });
  };
  const teardown = () => {
    act(() => root.unmount());
    container.remove();
    queryClient?.clear();
  };
  return { render, read: () => latest as TreeDataHook, teardown };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(getProjectTree).mockImplementation(async () => [makeItem(1, [11]), makeItem(11)]);
});

afterEach(() => {
  defaultProjectItemEventBus.clear();
  vi.clearAllMocks();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("useProjectTreeData（react-query 收编）", () => {
  it("首次目录读取未完成时，标签候选等待相同请求而不返回空列表", async () => {
    let finish: (items: ProjectItem[]) => void = () => undefined;
    vi.mocked(getProjectTree).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const { render, read, teardown } = setup();
    render(project);
    let suggestions: ReturnType<TreeDataHook["loadTagSuggestions"]>;
    act(() => {
      suggestions = read().loadTagSuggestions();
    });
    await act(async () => {
      finish([makeItem(1, [11]), { ...makeItem(11), tags: ["图画书"] }]);
      expect(await suggestions).toEqual([{ tag: "图画书", count: 1, lastUsedAt: 1 }]);
    });
    expect(getProjectTree).toHaveBeenCalledTimes(1);
    teardown();
  });

  it("已保存的新标签立即进入候选，清空后从候选移除且无需重新查询", async () => {
    // 项目曾漏接候选数据源；候选必须读取写入通知后的缓存，而非打开页面时的旧快照。
    const { render, read, teardown } = setup();
    render(project);
    await waitForCondition(() => read().treeData.itemMap.size === 2);
    const publisher = defaultProjectItemEventBus.createEditor();
    await act(async () => {
      publisher.publishProjectItemEvent("project-item:updated", {
        ...makeItem(11),
        tags: ["图画书"],
        updateTime: 2,
      });
      expect(await read().loadTagSuggestions()).toEqual([
        { tag: "图画书", count: 1, lastUsedAt: 2 },
      ]);
    });
    await waitForCondition(() => read().tagCounts.some(item => item.tag === "图画书"));
    await act(async () => {
      publisher.publishProjectItemEvent("project-item:updated", {
        ...makeItem(11),
        tags: [],
        updateTime: 3,
      });
      expect(await read().loadTagSuggestions()).toEqual([]);
    });
    expect(getProjectTree).toHaveBeenCalledTimes(1);
    teardown();
  });

  it("切换项目后候选只来自新项目，不复用旧项目的标签", async () => {
    const { render, read, teardown } = setup();
    vi.mocked(getProjectTree).mockResolvedValueOnce([
      { ...makeItem(1, [11]), tags: ["旧项目"] },
      makeItem(11),
    ]);
    render(project);
    await waitForCondition(() => read().tagCounts.some(item => item.tag === "旧项目"));
    vi.mocked(getProjectTree).mockResolvedValueOnce([
      { ...makeItem(20), projects: [8], tags: ["新项目"] },
    ]);
    render({ ...project, id: 8, children: [20] });
    await act(async () => {
      expect(await read().loadTagSuggestions()).toEqual([
        { tag: "新项目", count: 1, lastUsedAt: 1 },
      ]);
    });
    teardown();
  });

  it("初次加载按 children 构建 itemMap 与节点树", async () => {
    const { render, read, teardown } = setup();
    render(project);
    await waitForCondition(() => read().treeData.itemMap.size === 2);
    expect(read().treeData.itemNodeMap.get(11)?.[0].item.title).toBe("条目 11");
    teardown();
  });

  it("其他编辑器发布条目更新时就地并入缓存，未知条目忽略", async () => {
    const { render, read, teardown } = setup();
    render(project);
    await waitForCondition(() => read().treeData.itemMap.size === 2);

    act(() => {
      defaultProjectItemEventBus
        .createEditor()
        .publishProjectItemEvent("project-item:updated", makeItem(11, [], "新标题"));
      defaultProjectItemEventBus
        .createEditor()
        .publishProjectItemEvent("project-item:updated", makeItem(999, [], "未知条目"));
    });
    await waitForCondition(() => read().treeData.itemMap.get(11)?.title === "新标题");
    expect(read().treeData.itemMap.has(999)).toBe(false);
    teardown();
  });

  it("children 指纹变化（增删子项后 detail 刷新）自动重拉树，内容不变不重拉", async () => {
    const { render, read, teardown } = setup();
    render(project);
    await waitForCondition(() => read().treeData.itemMap.size === 2);

    vi.mocked(getProjectTree).mockImplementation(async () => [
      makeItem(1, [11, 12]),
      makeItem(11),
      makeItem(12),
    ]);
    render({ ...project });
    await act(async () => vi.advanceTimersByTimeAsync(20));
    expect(read().treeData.itemMap.has(12)).toBe(false);

    render({ ...project, children: [1, 12] });
    await waitForCondition(() => read().treeData.itemMap.has(12));
    teardown();
  });

  it("已知父节点新增子项后加载新子项，旧通知不会覆盖新标题", async () => {
    const { render, read, teardown } = setup();
    render(project);
    await waitForCondition(() => read().treeData.itemMap.size === 2);
    vi.mocked(getProjectTree).mockImplementation(async () => [
      makeItem(1, [11, 12]),
      makeItem(11),
      makeItem(12),
    ]);
    const publisher = defaultProjectItemEventBus.createEditor();
    await act(async () =>
      publisher.publishProjectItemEvent("project-item:updated", {
        ...makeItem(1, [11, 12]),
        updateTime: 2,
      })
    );
    await waitForCondition(() => read().treeData.itemMap.has(12));
    await act(async () => {
      publisher.publishProjectItemEvent("project-item:updated", {
        ...makeItem(11, [], "新标题"),
        updateTime: 3,
      });
      publisher.publishProjectItemEvent("project-item:updated", {
        ...makeItem(11, [], "旧标题"),
        updateTime: 2,
      });
    });
    await waitForCondition(() => read().treeData.itemMap.get(11)?.title === "新标题");
    teardown();
  });

  it("正文和时间戳通知不会重建目录或携带正文进入缓存", async () => {
    const { render, read, teardown } = setup();
    render(project);
    await waitForCondition(() => read().treeData.itemMap.size === 2);
    const previous = read().treeData;
    const fetches = vi.mocked(getProjectTree).mock.calls.length;
    const publisher = defaultProjectItemEventBus.createEditor();
    await act(async () =>
      publisher.publishProjectItemEvent("project-item:updated", {
        ...makeItem(11),
        updateTime: 9,
        count: 20,
        content: [{ type: "paragraph", children: [{ type: "formatted", text: "新正文" }] }],
      })
    );
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(read().treeData).toBe(previous);
    expect("content" in read().treeData.itemMap.get(11)!).toBe(false);
    expect(getProjectTree).toHaveBeenCalledTimes(fetches);
    teardown();
  });

  it("目录初次读取迟到时保留先收到的新标题", async () => {
    let finish: (items: ProjectItem[]) => void = () => undefined;
    vi.mocked(getProjectTree).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const { render, read, teardown } = setup();
    render(project);
    await act(async () =>
      defaultProjectItemEventBus.createEditor().publishProjectItemEvent("project-item:updated", {
        ...makeItem(11, [], "最新标题"),
        updateTime: 3,
      })
    );
    await act(async () => finish([makeItem(1, [11]), makeItem(11)]));
    await waitForCondition(() => read().treeData.itemMap.get(11)?.title === "最新标题");
    teardown();
  });

  it("新增子项尚不可读时只刷新一次，不因悬空关系循环通知或查询", async () => {
    const { render, read, teardown } = setup();
    render(project);
    await waitForCondition(() => read().treeData.itemMap.size === 2);
    const calls = vi.mocked(getProjectTree).mock.calls.length;
    await act(async () =>
      defaultProjectItemEventBus.createEditor().publishProjectItemEvent("project-item:updated", {
        ...makeItem(1, [11, 999]),
        updateTime: 2,
      })
    );
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(getProjectTree).toHaveBeenCalledTimes(calls + 1);
    expect(read().treeData.itemMap.has(999)).toBe(false);
    teardown();
  });

  it("重新读取时不沿用上次通知缓冲，正文时间戳不会把旧标题重新盖回去", async () => {
    const { render, read, teardown } = setup();
    render(project);
    await waitForCondition(() => read().treeData.itemMap.size === 2);
    await act(async () =>
      defaultProjectItemEventBus.createEditor().publishProjectItemEvent("project-item:updated", {
        ...makeItem(11, [], "先前标题"),
        updateTime: 100,
        metadataUpdateTime: 2,
      })
    );
    await waitForCondition(() => read().treeData.itemMap.get(11)?.title === "先前标题");
    vi.mocked(getProjectTree).mockResolvedValueOnce([
      makeItem(1, [11]),
      { ...makeItem(11, [], "服务器新标题"), updateTime: 3 },
    ]);
    await act(async () => {
      await read().reload();
    });
    await waitForCondition(() => read().treeData.itemMap.get(11)?.title === "服务器新标题");
    expect(read().treeData.itemMap.get(11)?.updateTime).toBe(3);
    teardown();
  });

  it("目录重读失败保留最近数据并允许用户重试", async () => {
    const { render, read, teardown } = setup();
    render(project);
    await waitForCondition(() => read().treeData.itemMap.size === 2);
    const error = new Error("目录暂不可读取");
    vi.mocked(getProjectTree).mockRejectedValueOnce(error);
    render({ ...project, children: [1, 12] });
    await waitForCondition(() => read().error === error);
    expect(read().treeData.itemMap.get(11)?.title).toBe("条目 11");
    vi.mocked(getProjectTree).mockResolvedValueOnce([
      makeItem(1, [11]),
      makeItem(11),
      makeItem(12),
    ]);
    await act(async () => {
      await read().reload();
    });
    await waitForCondition(() => read().treeData.itemMap.has(12));
    expect(read().error).toBeNull();
    teardown();
  });

  it.runIf(process.env.TAU_PROJECT_TREE_STRESS === "1")(
    "大量条目连续接收更新后没有通知回声或整树重读",
    async () => {
      const results = [];
      for (const size of [500, 5000, 10000]) {
        const all = new Map(
          Array.from({ length: size }, (_, index) => {
            const id = index + 1;
            return [
              id,
              makeItem(
                id,
                id === 1 ? Array.from({ length: size - 1 }, (_, child) => child + 2) : []
              ),
            ] as const;
          })
        );
        vi.mocked(getProjectTree).mockImplementation(async () => [...all.values()]);
        const { render, read, teardown } = setup();
        const started = performance.now();
        render(project);
        await waitForCondition(() => read().treeData.itemMap.size === size, 30000);
        const loadedMs = performance.now() - started;
        const fetches = vi.mocked(getProjectTree).mock.calls.length;
        let notifications = 0;
        const unsubscribe = defaultProjectItemEventBus.subscribe(
          "project-item:updated",
          () => notifications++
        );
        const publisher = defaultProjectItemEventBus.createEditor();
        const updating = performance.now();
        for (let round = 0; round < 1000; round++) {
          await act(async () =>
            publisher.publishProjectItemEvent("project-item:updated", {
              ...makeItem(size, [], `更新 ${round}`),
              updateTime: round + 2,
            })
          );
        }
        await waitForCondition(
          () => read().treeData.itemMap.get(size)?.title === "更新 999",
          30000
        );
        expect(notifications).toBe(1000);
        expect(getProjectTree).toHaveBeenCalledTimes(fetches);
        results.push({ size, loadedMs, updatesMs: performance.now() - updating, notifications });
        unsubscribe();
        teardown();
      }
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        "output/project-tree-performance/tree-cache-stress.json",
        JSON.stringify({ runtime: process.version, results }, null, 2)
      );
    },
    120000
  );
});

async function waitForCondition(predicate: () => boolean, timeoutMs = 2000) {
  for (let turn = 0; turn < timeoutMs / 10; turn++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    if (predicate()) return;
  }
  expect(predicate()).toBe(true);
}
