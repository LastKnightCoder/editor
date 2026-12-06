import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskProgress } from "@/types/vibe-learning";
import type { VibeLearningIndexQueue } from "../index";
import type { IndexTask, TaskStatus } from "../types";

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock("../../../services/library-storage/host", () => ({
  libraryRegistry: {
    location: () => ({
      root: "/library",
      name: "test.db",
      locationId: "test",
      historicalRoots: [],
    }),
  },
}));
vi.mock("../../database", () => ({
  default: { getDatabase: () => undefined },
}));
vi.mock("../../markitdown", () => ({
  default: { convertFile: vi.fn() },
}));
vi.mock("../../vibe-learning-db", () => ({
  default: { invalidateResourceCard: vi.fn() },
  computeResourceContentHash: (content: string) => content,
}));
vi.mock("../../tables/vibe-learning-resource", () => ({ default: {} }));
vi.mock("../media-download", () => ({
  downloadRemoteFile: vi.fn(),
  buildSourceStableId: vi.fn(),
}));
vi.mock("../markdown-store", () => ({
  saveMarkdown: vi.fn(async () => "converted.md"),
  updateResourceMarkdownPath: vi.fn(async () => undefined),
  getAbsoluteMarkdownPath: vi.fn(),
}));

import markitdownModule from "../../markitdown";
import {
  addTask,
  deleteResourceComplete,
  getResourceStatus,
  getResourceStatuses,
  invalidateTasksForScope,
  isTaskStale,
  processQueue,
  processTask,
  throwIfTaskStale,
} from "../queue";

function createQueue() {
  const queue = Object.assign(new EventEmitter(), {
    queue: [] as IndexTask[],
    activeTaskCount: 0,
    maxConcurrency: 1,
    isProcessing: false,
    queueGeneration: 0,
    processingStatus: new Map<number, TaskStatus>(),
    resourceFailures: new Map(),
    taskProgressMap: new Map<number, { status: TaskStatus; taskProgress: TaskProgress }>(),
    getImageDescriptionConfig: async () => null,
  }) as VibeLearningIndexQueue;
  queue.processQueue = () => processQueue(queue);
  queue.processTask = task => processTask(queue, task);
  queue.getResourceStatus = resourceId => getResourceStatus(queue, resourceId);
  queue.isTaskStale = task => isTaskStale(queue, task);
  queue.throwIfTaskStale = (task, stage) => throwIfTaskStale(queue, task, stage);
  return queue;
}

const task = {
  resourceId: 1,
  projectId: 10,
  mainDbName: "test.db",
  originalPath: "source.pdf",
  resourceName: "source.pdf",
  type: "convert_only",
} as const;

const conversionFailure = {
  success: false,
  textContent: null,
  title: null,
  filePath: "source.pdf",
  error: "文档已加密，无法解析",
};

describe("学习资料队列的失败收尾", () => {
  beforeEach(() => {
    vi.mocked(markitdownModule.convertFile).mockReset();
  });

  // 转换异常曾使任务被移除而状态残留，重试与终态都必须经真实队列推进。
  it("暂时转换失败后仍会重试并完成，清除旧阶段的进度", async () => {
    vi.mocked(markitdownModule.convertFile)
      .mockResolvedValueOnce(conversionFailure)
      .mockResolvedValue({
        success: true,
        textContent: "# 正文",
        title: null,
        filePath: "source.pdf",
        error: null,
      });
    const queue = createQueue();
    const statuses: TaskStatus[] = [];
    const retrySnapshots: ReturnType<typeof getResourceStatuses>[] = [];
    queue.on("status-change", (resourceId: number, status: TaskStatus) => {
      statuses.push(status);
      if (status === "pending") {
        retrySnapshots.push(getResourceStatuses(queue, [resourceId]));
      }
    });
    queue.taskProgressMap.set(task.resourceId, {
      status: "converting",
      taskProgress: { total: 2, completed: 1, failed: 0, inProgress: 1 },
    });

    addTask(queue, task);

    await vi.waitFor(() => {
      expect(statuses).toContain("completed");
      expect(queue.activeTaskCount).toBe(0);
    });
    expect(retrySnapshots).toContainEqual({ [task.resourceId]: { status: "pending" } });
    expect(queue.queue).toEqual([]);
    expect(getResourceStatus(queue, task.resourceId)).toBeNull();
    expect(queue.taskProgressMap.has(task.resourceId)).toBe(false);
    expect(statuses).not.toContain("failed");
  });

  it("持续转换失败后公开失败原因并释放队列，后续资料仍能完成", async () => {
    vi.mocked(markitdownModule.convertFile).mockImplementation(async params =>
      params.filePath === task.originalPath
        ? conversionFailure
        : {
            success: true,
            textContent: "# 下一份资料",
            title: null,
            filePath: "next.pdf",
            error: null,
          }
    );
    const queue = createQueue();
    const failures: Array<{ resourceId: number; error?: string }> = [];
    const completed = new Set<number>();
    queue.on("status-change", (resourceId: number, status: TaskStatus, error?: string) => {
      if (status === "failed") failures.push({ resourceId, error });
      if (status === "completed") completed.add(resourceId);
    });

    addTask(queue, task);
    addTask(queue, { ...task, resourceId: 2, originalPath: "next.pdf" });

    await vi.waitFor(() => {
      expect(getResourceStatus(queue, task.resourceId)).toBe("failed");
      expect(completed.has(2)).toBe(true);
      expect(queue.activeTaskCount).toBe(0);
    });
    expect(failures).toEqual([{ resourceId: task.resourceId, error: conversionFailure.error }]);
    expect(queue.queue).toEqual([]);
    expect(queue.taskProgressMap.has(task.resourceId)).toBe(false);
    expect(getResourceStatuses(queue, [task.resourceId])[task.resourceId]).toMatchObject({
      status: "failed",
      error: conversionFailure.error,
    });

    vi.mocked(markitdownModule.convertFile).mockResolvedValue({
      success: true,
      textContent: "# 已恢复",
      title: null,
      filePath: task.originalPath,
      error: null,
    });
    addTask(queue, task);
    await vi.waitFor(() => expect(getResourceStatus(queue, task.resourceId)).toBeNull());
    expect(getResourceStatuses(queue, [task.resourceId])[task.resourceId].error).toBeUndefined();
  });
});

it("同一资料索引中多次更新只处理最新版，旧任务不能提交结果", async () => {
  const queue = createQueue();
  let release!: () => void;
  const waiting = new Promise<void>(resolve => {
    release = resolve;
  });
  const processed: string[] = [],
    committed: string[] = [];
  queue.processTask = async item => {
    processed.push(item.originalPath);
    if (item.originalPath === "old.md") await waiting;
    if (!queue.isTaskStale(item)) committed.push(item.originalPath);
    item.status = "completed";
  };
  addTask(queue, { ...task, originalPath: "old.md" });
  const old = queue.queue[0];
  addTask(queue, { ...task, originalPath: "middle.md", replaceRunning: true });
  addTask(queue, { ...task, originalPath: "latest.md", replaceRunning: true });
  expect(queue.isTaskStale(old)).toBe(true);
  expect(processed).toEqual(["old.md"]);
  release();
  await vi.waitFor(() => expect(queue.activeTaskCount).toBe(0));
  expect(committed).toEqual(["latest.md"]);
  expect(processed).toEqual(["old.md", "latest.md"]);
});

// 回归：删除运行中资源必须标记任务 superseded，防止完成后把孤儿文件与索引写回。
it("删除正在处理的资源会使运行中任务失效并清理进度缓存", async () => {
  const queue = createQueue();
  let release!: () => void;
  const waiting = new Promise<void>(resolve => {
    release = resolve;
  });
  let committed = false;
  queue.processTask = async item => {
    queue.taskProgressMap.set(item.resourceId, {
      status: "converting",
      taskProgress: { total: 4, completed: 1, failed: 0, inProgress: 3 },
    });
    await waiting;
    if (!queue.isTaskStale(item)) committed = true;
    item.status = "completed";
  };

  addTask(queue, task);
  const running = queue.queue[0];

  await deleteResourceComplete(queue, {
    resourceId: task.resourceId,
    projectId: task.projectId,
    mainDbName: task.mainDbName,
  });

  expect(queue.isTaskStale(running)).toBe(true);
  expect(queue.taskProgressMap.has(task.resourceId)).toBe(false);
  release();
  await vi.waitFor(() => expect(queue.activeTaskCount).toBe(0));
  expect(committed).toBe(false);
});

it("合并排队任务时保留显式名片选择，后续显式选择可以覆盖", () => {
  const queue = createQueue();
  queue.maxConcurrency = 0;
  addTask(queue, { ...task, skipCardGeneration: true, forceCardRefresh: true });
  addTask(queue, { ...task, originalPath: "updated.pdf" });
  expect(queue.queue[0]).toMatchObject({ skipCardGeneration: true, forceCardRefresh: true });
  addTask(queue, { ...task, skipCardGeneration: false, forceCardRefresh: false });
  expect(queue.queue[0]).toMatchObject({ skipCardGeneration: false, forceCardRefresh: false });
});

// 回归：删除项目或关库时应跨 .db 别名作废该项目的排队与运行中任务，不影响其他项目。
it("按项目作用域失效任务时会取消排队与在途任务并保留其他项目", () => {
  const queue = createQueue();
  queue.maxConcurrency = 0;
  addTask(queue, { ...task, resourceId: 1, projectId: 10, mainDbName: "test.db" });
  addTask(queue, { ...task, resourceId: 2, projectId: 10, mainDbName: "test" });
  addTask(queue, { ...task, resourceId: 3, projectId: 20, mainDbName: "test.db" });
  queue.queue[0].status = "converting";
  const running = queue.queue[0];

  const invalidated = invalidateTasksForScope(queue, { mainDbName: "test", projectId: 10 });

  expect(invalidated).toBe(2);
  expect(running.superseded).toBe(true);
  expect(queue.queue.map(item => item.resourceId)).toEqual([1, 3]);
  expect(queue.queue[1]).toMatchObject({ resourceId: 3, projectId: 20 });
  expect(queue.queue[1].superseded).toBeFalsy();
});
