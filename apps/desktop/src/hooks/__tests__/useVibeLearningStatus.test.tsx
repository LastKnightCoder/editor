import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TaskProgress, VLResource } from "@/types/vibe-learning";
import { statusConfig, useResourcesStatus } from "../useVibeLearningStatus";

const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(),
  computeBatch: vi.fn(),
  onResourceUpdate: vi.fn(),
  listeners: new Map<string, (event: unknown, payload: unknown) => void>(),
}));

vi.mock("@/commands", () => ({
  getVLResourceStatuses: mocks.snapshot,
  computeVLResourceStatuses: mocks.computeBatch,
}));
vi.mock("@/electron", () => ({
  on: (channel: string, handler: (event: unknown, payload: unknown) => void) =>
    mocks.listeners.set(channel, handler),
  off: (channel: string) => mocks.listeners.delete(channel),
}));

const resources: VLResource[] = [
  {
    id: 7,
    projectId: 1,
    sortIndex: 0,
    createTime: 0,
    updateTime: 0,
    name: "资料.md",
    originalPath: "source.md",
    markdownPath: "source.md",
    resourceType: "md",
    fileSize: null,
    duration: null,
    sourceType: "local",
    sourceMetaInfo: null,
  },
];
const progress: TaskProgress = { total: 4, completed: 1, failed: 0, inProgress: 3 };
let root: Root;
let host: HTMLDivElement;
let state: ReturnType<typeof useResourcesStatus>;

function View({ list = resources }: { list?: VLResource[] }) {
  state = useResourcesStatus(list, "main", {
    projectId: 1,
    onResourceUpdate: mocks.onResourceUpdate,
  });
  // 事故回归：资料行会直接读取状态配置，原始 embedding / cancelled 曾导致页面崩溃。
  return <button disabled={statusConfig[state.getStatus(7)].spin} />;
}

const mount = async (list?: VLResource[]) => {
  await act(async () => root.render(<View list={list} />));
};
const emit = async (status: unknown, taskProgress?: TaskProgress) => {
  const handler = mocks.listeners.get("vibe-learning-status-change");
  if (!handler) throw new Error("资料状态监听未注册");
  await act(async () => handler(undefined, { resourceId: 7, status, taskProgress }));
};
const isBusy = () => {
  const button = host.querySelector("button");
  if (!button) throw new Error("资料状态未渲染");
  return button.disabled;
};

beforeEach(() => {
  mocks.snapshot.mockReset().mockResolvedValue({});
  mocks.computeBatch.mockReset().mockResolvedValue({ 7: "completed", 8: "need_download" });
  mocks.onResourceUpdate.mockReset();
  mocks.listeners.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

it.each(["snapshot", "event"] as const)(
  "%s 返回向量处理状态时资料保持忙碌且保留进度",
  async source => {
    if (source === "snapshot")
      mocks.snapshot.mockResolvedValue({ 7: { status: "embedding", taskProgress: progress } });
    await mount();
    if (source === "event") await emit("embedding", progress);

    expect(state.getStatus(7)).toBe("indexing");
    expect(isBusy()).toBe(true);
    expect(state.getProgress(7)).toEqual({ total: 4, completed: 1, failed: 0, inProgress: 3 });
  }
);

it.each(["cancelled", "completed"])(
  "%s 后清除处理进度并根据资料实际索引重新计算状态",
  async status => {
    await mount();
    await emit("converting", progress);
    expect(isBusy()).toBe(true);

    mocks.computeBatch.mockResolvedValue({ 7: "need_index" });
    await emit(status, progress);

    expect(state.getStatus(7)).toBe("need_index");
    expect(isBusy()).toBe(false);
    expect(state.getProgress(7)).toBeUndefined();
  }
);

it("处理失败时保留失败状态并清除旧阶段进度", async () => {
  await mount();
  await emit("converting", progress);
  await emit("failed", progress);

  expect(state.getStatus(7)).toBe("failed");
  expect(isBusy()).toBe(false);
  expect(state.getProgress(7)).toBeUndefined();
});

it.each(["snapshot", "event"] as const)("%s 中的失败原因保留到重试开始", async source => {
  const failure = { status: "failed", error: "文档已加密，无法解析", needsAssets: false };
  if (source === "snapshot") mocks.snapshot.mockResolvedValue({ 7: failure });
  await mount();
  if (source === "event")
    await act(async () =>
      mocks.listeners.get("vibe-learning-status-change")?.(null, { resourceId: 7, ...failure })
    );
  expect(state.getFailure(7)?.error).toBe("文档已加密，无法解析");
  await emit("converting");
  expect(state.getFailure(7)).toBeUndefined();
});

it.each(["cancelled", "failed"])("快照中的 %s 不保留处理进度", async status => {
  mocks.snapshot.mockResolvedValue({ 7: { status, taskProgress: progress } });
  await mount();

  expect(state.getStatus(7)).toBe(status === "failed" ? "failed" : "completed");
  expect(isBusy()).toBe(false);
  expect(state.getProgress(7)).toBeUndefined();
});

it.each(["cancelled", "completed", "embedding"])(
  "查询快照期间收到 %s 时旧快照不得覆盖新状态与进度",
  async status => {
    let resolveSnapshot!: (value: unknown) => void;
    mocks.snapshot.mockImplementation(
      () =>
        new Promise(resolve => {
          resolveSnapshot = resolve;
        })
    );
    await mount();
    await emit(status, progress);
    await act(async () =>
      resolveSnapshot({
        7: {
          status: "converting",
          taskProgress: { total: 8, completed: 0, failed: 0, inProgress: 8 },
        },
      })
    );

    expect(state.getStatus(7)).toBe(status === "embedding" ? "indexing" : "completed");
    expect(isBusy()).toBe(status === "embedding");
    expect(state.getProgress(7)).toEqual(status === "embedding" ? progress : undefined);
  }
);

it.each(["snapshot", "event"] as const)(
  "%s 返回未知状态时记录诊断并恢复资料实际状态",
  async source => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    if (source === "snapshot")
      mocks.snapshot.mockResolvedValue({ 7: { status: "unknown_phase", taskProgress: progress } });
    await mount();
    if (source === "event") {
      await emit("converting", progress);
      await emit("unknown_phase", progress);
    }

    expect(state.getStatus(7)).toBe("completed");
    expect(isBusy()).toBe(false);
    expect(state.getProgress(7)).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.any(String), { status: "unknown_phase" });
  }
);

// 回归：同阶段内的高频进度更新不得反复触发全量状态 IPC 检查。
it("同阶段连续进度推送只更新进度，不重复触发批量状态 IPC 检查", async () => {
  await mount();
  await emit("converting", { total: 10, completed: 1, failed: 0, inProgress: 9 });
  mocks.computeBatch.mockClear();

  await emit("converting", { total: 10, completed: 2, failed: 0, inProgress: 8 });
  await emit("converting", { total: 10, completed: 3, failed: 0, inProgress: 7 });

  expect(state.getProgress(7)?.completed).toBe(3);
  expect(mocks.computeBatch).not.toHaveBeenCalled();
});

// 回归：多份资料应合并为单次批量状态 IPC，且跨库更新事件必须被隔离。
it("多份资料只发一次批量状态 IPC 并隔离其他资料库的更新事件", async () => {
  const twoResources: VLResource[] = [
    ...resources,
    {
      ...resources[0],
      id: 8,
      name: "视频.mp4",
      markdownPath: null,
      sourceType: "tau.bilibili",
    },
  ];
  await mount(twoResources);

  expect(mocks.computeBatch).toHaveBeenCalledTimes(1);
  expect(state.getStatus(7)).toBe("completed");
  expect(state.getStatus(8)).toBe("need_download");

  const updatedHandler = mocks.listeners.get("vibe-learning-resource-updated");
  await act(async () => {
    updatedHandler?.(undefined, { resourceId: 7, projectId: 1, mainDbName: "other.db" });
    updatedHandler?.(undefined, { resourceId: 7, projectId: 1, mainDbName: "main.db" });
  });
  expect(mocks.onResourceUpdate).toHaveBeenCalledTimes(1);
  expect(mocks.onResourceUpdate).toHaveBeenCalledWith({
    resourceId: 7,
    projectId: 1,
    mainDbName: "main.db",
  });
});
