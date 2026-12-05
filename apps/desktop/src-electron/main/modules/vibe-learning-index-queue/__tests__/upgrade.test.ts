// @vitest-environment node
import { existsSync, promises as fs } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type PiAiRuntimeModule from "../../pi-ai-runtime";
import type { TaskProgress, VLResource, VLResourceFailure } from "@/types/vibe-learning";
import type { IndexTask, TaskStatus } from "../types";

type IndexExecutionHost = Parameters<typeof processTask>[0];
type ModelResult = Awaited<ReturnType<typeof PiAiRuntimeModule.complete>>;
const boundary = vi.hoisted(() => ({
  dir: "",
  mainDb: { open: true },
  resources: [] as Array<
    Pick<
      VLResource,
      "id" | "projectId" | "name" | "resourceType" | "sourceType" | "originalPath" | "markdownPath"
    >
  >,
  events: [] as Array<[string, unknown]>,
  shots: [] as Array<{ resolve: (result: ModelResult) => void; signal?: AbortSignal }>,
}));
vi.mock("electron", () => ({
  app: { on: vi.fn() },
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock("../../ppt-workspace", () => ({ registerPPTWorkspace: vi.fn() }));
vi.mock("../../../utils/PathUtil", () => ({ default: {} }));
vi.mock("../../../services/library-storage/host", () => ({
  libraryRegistry: { location: () => ({ root: boundary.dir }) },
}));
vi.mock("../../utils/index-db-storage", () => ({
  ensureIndexDbDir: vi.fn(),
  getIndexDbDir: () => boundary.dir,
  normalizeMainDbBase: (name: string) => name.replace(/\.db$/, ""),
}));
vi.mock("../../../utils/sqlite-vec-loader", async () => ({
  loadSqliteVecExtension: (await import("sqlite-vec")).load,
}));
vi.mock("../../database", () => ({
  default: {
    getDatabase: () => boundary.mainDb,
    onDatabaseClosing: vi.fn(),
    commandConnection: () => ({ connectionId: "connection" }),
  },
}));
vi.mock("../../tables/vibe-learning-resource", () => ({
  default: {
    getResourcesByProjectId: (_db: unknown, projectId: number) =>
      boundary.resources.filter(r => r.projectId === projectId),
    getResourceById: (_db: unknown, id: number) => boundary.resources.find(r => r.id === id),
  },
}));
vi.mock("../../markitdown", () => ({ default: {} }));
vi.mock("../../embedding-service", () => ({ default: {} }));
vi.mock("../media-download", () => ({ downloadRemoteFile: vi.fn(), buildSourceStableId: vi.fn() }));
vi.mock("../markdown-store", () => ({
  getAbsoluteMarkdownPath: (name: string) => join(boundary.dir, name),
}));
vi.mock("../../user-setting", () => ({
  default: {
    getSettingSnapshot: async () => ({
      llmProviders: [{ id: "provider", models: [{ id: "light" }] }],
      llmUsageSettings: { contentMetadata: { providerId: "provider", modelId: "light" } },
    }),
  },
}));
vi.mock("../../pi-ai-runtime", () => ({
  default: {
    complete: (_request: unknown, signal?: AbortSignal) =>
      new Promise<ModelResult>(resolve => boundary.shots.push({ resolve, signal })),
  },
}));
vi.mock("../broadcast", async original => ({
  ...(await original<typeof import("../broadcast")>()),
  sendToAllWindows: (channel: string, payload: unknown) => boundary.events.push([channel, payload]),
}));

import indexDb, {
  computeResourceContentHash,
  CURRENT_VL_INDEX_VERSION,
} from "../../vibe-learning-db";
import { extractMarkdownOutline } from "../../../utils/markdown-outline";
import { addTask, isTaskStale, processTask, throwIfTaskStale } from "../queue";
import { createIndex } from "../indexing";
import {
  cancelResourceCardGeneration,
  getProjectCardTaskStates,
  scheduleResourceCardGeneration,
} from "../resource-card";
import { getProjectUpgradeBatch } from "../upgrade-batches";
import { cancelProjectUpgrade, getProjectUpgradeStatus, upgradeProjectResources } from "../upgrade";

function host() {
  return {
    queue: [] as IndexTask[],
    queueGeneration: 1,
    processingStatus: new Map<number, TaskStatus>(),
    taskProgressMap: new Map<number, { status: TaskStatus; taskProgress: TaskProgress }>(),
    resourceFailures: new Map<number, VLResourceFailure>(),
    getEmbeddingConfig: async () => null,
    processQueue: async () => undefined,
    addTask(task: Parameters<typeof addTask>[1]) {
      return addTask(this, task);
    },
  };
}
function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
type ExecutionHost = ReturnType<typeof host> &
  IndexExecutionHost &
  Pick<Parameters<typeof createIndex>[0], "sendStatusWithProgress">;
function executionHost() {
  const unexpectedConversion = async () => {
    throw new Error("索引升级不应重新转换文件");
  };
  const manager = Object.assign(new EventEmitter(), host(), {
    getImageDescriptionConfig: async () => null,
    sendStatusWithProgress: () => undefined,
    processNoteResource: unexpectedConversion,
    processMaterialResource: unexpectedConversion,
    processOnlineVideo: unexpectedConversion,
    processMediaResource: unexpectedConversion,
    createEmbeddingOnly: unexpectedConversion,
    isTaskStale(this: ExecutionHost, task: Parameters<typeof isTaskStale>[1]) {
      return isTaskStale(this, task);
    },
    throwIfTaskStale(
      this: ExecutionHost,
      task: Parameters<typeof throwIfTaskStale>[1],
      stage: string
    ) {
      return throwIfTaskStale(this, task, stage);
    },
    async createIndex(this: ExecutionHost, ...args: Parameters<IndexExecutionHost["createIndex"]>) {
      await createIndex(this, ...args);
    },
  });
  return manager;
}
const request = { mainDbName: "main.db", projectId: 7, indexResourceIds: [], cardResourceIds: [2] };
const content = "# Paxos\n\n两阶段协议。";
function persist(id: number, text = content) {
  return indexDb.createIndex(
    "main",
    7,
    id,
    text,
    [{ text, headingPath: "Paxos" }],
    0,
    extractMarkdownOutline(text)
  );
}
async function finishShots(ok: boolean) {
  for (const shot of boundary.shots)
    shot.resolve({
      ok,
      text: ok ? '{"summary":"协议摘要","keywords":[]}' : "",
      message: null,
      error: ok ? undefined : "unavailable",
    });
  await vi.runAllTimersAsync();
}

beforeEach(async () => {
  boundary.dir = await mkdtemp(join(tmpdir(), "vl-upgrade-"));
  boundary.mainDb = { open: true };
  boundary.events = [];
  boundary.shots = [];
  boundary.resources = [
    {
      id: 1,
      projectId: 7,
      name: "Raft.pdf",
      resourceType: "pdf",
      sourceType: "file",
      originalPath: "/raft.pdf",
      markdownPath: "raft.md",
    },
    {
      id: 2,
      projectId: 7,
      name: "Paxos.pdf",
      resourceType: "pdf",
      sourceType: "file",
      originalPath: "/paxos.pdf",
      markdownPath: "paxos.md",
    },
    {
      id: 3,
      projectId: 7,
      name: "encrypted.pdf",
      resourceType: "pdf",
      sourceType: "file",
      originalPath: "/enc.pdf",
      markdownPath: null,
    },
  ];
  await writeFile(join(boundary.dir, "raft.md"), "# Raft\n\n共识算法正文。");
  await writeFile(join(boundary.dir, "paxos.md"), content);
  vi.useFakeTimers();
});
afterEach(async () => {
  vi.restoreAllMocks();
  cancelResourceCardGeneration();
  await finishShots(false);
  indexDb.closeDatabase("main", 7);
  vi.useRealTimers();
  await rm(boundary.dir, { recursive: true, force: true });
});

describe("Notebook 索引与名片升级编排", () => {
  it("状态汇总准确区分旧版索引、缺失名片与未转换资料，查询不创建索引库", async () => {
    const manager = host();
    expect((await getProjectUpgradeStatus(manager, request)).resources).toEqual([
      expect.objectContaining({ resourceId: 1, ready: true, indexUpToDate: false, hasCard: false }),
      expect.objectContaining({ resourceId: 2, ready: true, indexUpToDate: false, hasCard: false }),
      expect.objectContaining({
        resourceId: 3,
        ready: false,
        indexUpToDate: false,
        hasCard: false,
      }),
    ]);
    expect(existsSync(join(boundary.dir, "main-project-7.db"))).toBe(false);
    expect(persist(2)).toBe(true);
    const status = await getProjectUpgradeStatus(manager, request);
    expect(status.resources.find(r => r.resourceId === 2)?.indexUpToDate).toBe(true);
    expect(status.cardModel).toEqual({ modelId: "light", slot: "contentMetadata" });
  });

  it("按勾选调度真实名片队列，首次没有索引库也能完成名片", async () => {
    const manager = host();
    const result = await upgradeProjectResources(manager, {
      ...request,
      indexResourceIds: [1, 3, 999],
    });
    expect(result).toMatchObject({
      queuedIndexIds: [1],
      queuedCardOnlyIds: [2],
      skippedIds: [3, 999],
    });
    expect(manager.queue[0]).toMatchObject({
      resourceId: 1,
      type: "index_only",
      skipCardGeneration: true,
      upgradeBatchId: result.batch?.id,
    });
    await vi.runAllTimersAsync();
    await finishShots(true);
    expect(indexDb.getResourceCards("main", 7).get(2)?.summary).toBe("协议摘要");
    expect(getProjectUpgradeBatch("main", 7)?.resources.find(r => r.resourceId === 2)?.phase).toBe(
      "completed"
    );
  });

  it("名片失败后广播终态，批次不再保留运行状态", async () => {
    const result = await upgradeProjectResources(host(), request);
    await vi.runAllTimersAsync();
    boundary.events = [];
    await finishShots(false);
    expect(getProjectUpgradeBatch("main", 7)?.resources).toEqual([
      { resourceId: 2, name: "Paxos.pdf", phase: "failed" },
    ]);
    expect(getProjectCardTaskStates("main", 7)).toEqual({ activeIds: [], queuedIds: [] });
    expect(boundary.events).toContainEqual([
      "vibe-learning-upgrade-status-change",
      { mainDbName: "main", projectId: 7 },
    ]);
    expect(result.batch?.resources[0].phase).toBe("queued");
  });

  it("真实索引完成后继续追踪名片，模型成功才完成整个资料升级", async () => {
    const manager = executionHost();
    await upgradeProjectResources(manager, { ...request, indexResourceIds: [2] });
    await processTask(manager, manager.queue[0]);
    expect(getProjectUpgradeBatch("main", 7)?.resources[0].phase).toBe("queued");
    await vi.runAllTimersAsync();
    expect(getProjectUpgradeBatch("main", 7)?.resources[0].phase).toBe("card");
    await finishShots(true);
    expect(getProjectUpgradeBatch("main", 7)?.resources[0].phase).toBe("completed");
    expect(indexDb.getResourceCards("main", 7).get(2)?.summary).toBe("协议摘要");
  });

  it("停止时保留运行中的索引，取消尚未开始的后续名片", async () => {
    const manager = executionHost();
    const gate = deferred();
    const started = deferred();
    const create = manager.createIndex.bind(manager);
    manager.createIndex = async (...args) => {
      started.resolve();
      await gate.promise;
      await create(...args);
    };
    const result = await upgradeProjectResources(manager, { ...request, indexResourceIds: [2] });
    const running = manager.queue[0];
    running.status = "indexing";
    const work = processTask(manager, running);
    await started.promise;
    if (!result.batch) throw new Error("未创建升级批次");
    cancelProjectUpgrade(manager, { ...request, batchId: result.batch.id });
    expect(getProjectUpgradeBatch("main", 7)?.resources[0].phase).toBe("indexing");
    gate.resolve();
    await work;
    await vi.runAllTimersAsync();
    expect(indexDb.getResourceIndexVersions("main", 7).get(2)).toBe(CURRENT_VL_INDEX_VERSION);
    expect(boundary.shots).toEqual([]);
    expect(getProjectUpgradeBatch("main", 7)?.resources[0].phase).toBe("cancelled");
  });

  it("读取期间文件和索引更新时不把旧大纲覆盖到新索引", async () => {
    const gate = deferred();
    const read = vi.spyOn(fs, "readFile").mockImplementationOnce(async () => {
      await gate.promise;
      return content;
    });
    const pending = upgradeProjectResources(host(), request);
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    const fresh = "# 新协议\n\n增加了新的协议内容。";
    await writeFile(join(boundary.dir, "paxos.md"), fresh);
    expect(persist(2, fresh)).toBe(true);
    gate.resolve();
    expect((await pending).queuedCardOnlyIds).toEqual([]);
    expect(indexDb.getResourceOutlines("main", 7, [2]).get(2)?.outline?.contentHash).toBe(
      computeResourceContentHash(fresh)
    );
    expect(getProjectCardTaskStates("main", 7)).toEqual({ activeIds: [], queuedIds: [] });
  });

  it("CAS 冲突只有在同一内容已持久化时才继续生成名片", async () => {
    const gate = deferred();
    const read = vi.spyOn(fs, "readFile").mockImplementationOnce(async () => {
      await gate.promise;
      return content;
    });
    const pending = upgradeProjectResources(host(), request);
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    expect(persist(2)).toBe(true);
    gate.resolve();
    expect((await pending).queuedCardOnlyIds).toEqual([2]);
    await vi.runAllTimersAsync();
    await finishShots(true);
    expect(indexDb.getResourceCards("main", 7).get(2)?.contentHash).toBe(
      computeResourceContentHash(content)
    );
  });

  it("CAS 冲突遇到不同内容时保留新大纲并报告跳过", async () => {
    const gate = deferred();
    const read = vi.spyOn(fs, "readFile").mockImplementationOnce(async () => {
      await gate.promise;
      return content;
    });
    const pending = upgradeProjectResources(host(), request);
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    const newer = content.replace("Paxos", "RAFT!");
    expect(persist(2, newer)).toBe(true);
    gate.resolve();
    const result = await pending;
    expect(result.queuedCardOnlyIds).toEqual([]);
    expect(result.skippedIds).toEqual([2]);
    expect(indexDb.getResourceOutlines("main", 7, [2]).get(2)?.outline?.contentHash).toBe(
      computeResourceContentHash(newer)
    );
  });

  it("大纲库只读时不把写入失败伪装成已入队", async () => {
    indexDb.getDatabase("main", 7).pragma("query_only = ON");
    const result = await upgradeProjectResources(host(), request);
    expect(result.queuedCardOnlyIds).toEqual([]);
    expect(result.skippedIds).toEqual([2]);
    expect(result.batch?.resources[0].phase).toBe("failed");
    expect(getProjectCardTaskStates("main", 7)).toEqual({ activeIds: [], queuedIds: [] });
  });

  it.each(["resource", "project", "connection", "generation", "index"] as const)(
    "读取期间 %s 失效时不创建索引库或调度名片",
    async kind => {
      const gate = deferred();
      const manager = host();
      const read = vi.spyOn(fs, "readFile").mockImplementationOnce(async () => {
        await gate.promise;
        return content;
      });
      const pending = upgradeProjectResources(manager, request);
      await vi.waitFor(() => expect(read).toHaveBeenCalled());
      if (kind === "resource" || kind === "project") boundary.resources = [];
      if (kind === "project") indexDb.deleteDatabase("main", 7);
      if (kind === "connection") {
        boundary.mainDb.open = false;
        boundary.mainDb = { open: true };
      }
      if (kind === "generation") manager.queueGeneration += 1;
      if (kind === "index") indexDb.closeDatabase("main", 7);
      gate.resolve();
      expect((await pending).queuedCardOnlyIds).toEqual([]);
      expect(existsSync(join(boundary.dir, "main-project-7.db"))).toBe(false);
      expect(getProjectCardTaskStates("main", 7)).toEqual({ activeIds: [], queuedIds: [] });
    }
  );

  it("停止只取消本批次待执行索引并清理排队状态，保留运行阶段和普通导入", async () => {
    const manager = host();
    const result = await upgradeProjectResources(manager, {
      ...request,
      indexResourceIds: [1, 2],
      cardResourceIds: [],
    });
    const first = manager.queue[0];
    first.status = "indexing";
    manager.processingStatus.set(2, "pending");
    manager.taskProgressMap.set(2, {
      status: "pending",
      taskProgress: { completed: 1, total: 2, failed: 0, inProgress: 1 },
    });
    manager.addTask({
      resourceId: 3,
      projectId: 7,
      mainDbName: "main.db",
      originalPath: "new.pdf",
      resourceName: "new.pdf",
      type: "full",
    });
    if (!result.batch) throw new Error("未创建升级批次");
    expect(cancelProjectUpgrade(manager, { ...request, batchId: "obsolete-batch" })).toEqual({
      cancelledIndexCount: 0,
      cancelledCardCount: 0,
    });
    expect(manager.queue.map(task => task.resourceId)).toEqual([1, 2, 3]);
    const cancelled = cancelProjectUpgrade(manager, { ...request, batchId: result.batch.id });
    expect(cancelled.cancelledIndexCount).toBe(1);
    expect(manager.queue.map(task => task.resourceId)).toEqual([1, 3]);
    expect(manager.processingStatus.has(2)).toBe(false);
    expect(manager.taskProgressMap.has(2)).toBe(false);
    expect(boundary.events).toContainEqual([
      "vibe-learning-status-change",
      expect.objectContaining({
        resourceId: 2,
        status: "cancelled",
        projectId: 7,
        mainDbName: "main.db",
      }),
    ]);
  });

  it("停止不会取消同项目的普通名片，也不会终止已运行的升级名片", async () => {
    const manager = host();
    const result = await upgradeProjectResources(manager, request);
    await vi.runAllTimersAsync();
    expect(persist(1)).toBe(true);
    scheduleResourceCardGeneration({
      mainDbName: "main",
      projectId: 7,
      resourceId: 1,
      resourceName: "Raft",
      content,
      isCurrent: () => true,
    });
    if (!result.batch) throw new Error("未创建升级批次");
    cancelProjectUpgrade(manager, { ...request, batchId: result.batch.id });
    expect(boundary.shots[0].signal?.aborted).toBe(false);
    expect(getProjectCardTaskStates("main", 7).queuedIds).toContain(1);
    await vi.runAllTimersAsync();
    await finishShots(true);
    expect(indexDb.getResourceCards("main", 7).has(1)).toBe(true);
    expect(getProjectUpgradeBatch("main", 7)?.resources[0].phase).toBe("completed");
  });

  it("补齐取消尚未读取的名片阶段，防止停止后继续向队列提交", async () => {
    const gate = deferred();
    const manager = host();
    const read = vi.spyOn(fs, "readFile").mockImplementationOnce(async () => {
      await gate.promise;
      return content;
    });
    const pending = upgradeProjectResources(manager, request);
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    const batch = getProjectUpgradeBatch("main", 7);
    if (!batch) throw new Error("未创建升级批次");
    cancelProjectUpgrade(manager, { ...request, batchId: batch.id });
    gate.resolve();
    expect((await pending).queuedCardOnlyIds).toEqual([]);
    expect(existsSync(join(boundary.dir, "main-project-7.db"))).toBe(false);
  });

  it("名片并发已满时只移除本批次排队任务，并广播取消状态", async () => {
    boundary.resources.push({ ...boundary.resources[0], id: 4, markdownPath: "four.md" });
    await writeFile(join(boundary.dir, "four.md"), content);
    const manager = host();
    const result = await upgradeProjectResources(manager, {
      ...request,
      cardResourceIds: [1, 2, 4],
    });
    await vi.runAllTimersAsync();
    expect(getProjectCardTaskStates("main", 7).queuedIds).toEqual([4]);
    boundary.resources.push({ ...boundary.resources[0], id: 5 });
    expect(persist(5)).toBe(true);
    scheduleResourceCardGeneration({
      mainDbName: "main",
      projectId: 7,
      resourceId: 5,
      resourceName: "ordinary",
      content,
      isCurrent: () => true,
    });
    if (!result.batch) throw new Error("未创建升级批次");
    boundary.events = [];
    expect(
      cancelProjectUpgrade(manager, { ...request, batchId: result.batch.id }).cancelledCardCount
    ).toBe(1);
    expect(getProjectCardTaskStates("main", 7).queuedIds).toEqual([5]);
    expect(boundary.shots.every(shot => !shot.signal?.aborted)).toBe(true);
    expect(
      getProjectUpgradeBatch("main", 7)?.resources.find(item => item.resourceId === 4)?.phase
    ).toBe("cancelled");
    expect(boundary.events).toContainEqual([
      "vibe-learning-upgrade-status-change",
      { mainDbName: "main", projectId: 7 },
    ]);
  });

  it("存量章节路径索引重开后补齐版本，旧分块仍待升级，删除索引清除版本", () => {
    expect(persist(2)).toBe(true);
    const db = indexDb.getDatabase("main", 7);
    db.prepare("DELETE FROM vl_resource_index_meta WHERE resource_id = ?").run(2);
    indexDb.createIndex("main", 7, 1, "old", [{ text: "old" }]);
    db.prepare("DELETE FROM vl_resource_index_meta WHERE resource_id = ?").run(1);
    indexDb.createIndex("main", 7, 4, "# Broken", [{ text: "broken", headingPath: "Broken" }]);
    db.prepare("INSERT INTO vl_resource_outline VALUES (?, ?, ?, ?, ?)").run(
      4,
      1,
      8,
      JSON.stringify({ sections: ["not-json", 123] }),
      1
    );
    db.prepare("DELETE FROM vl_resource_index_meta WHERE resource_id = ?").run(4);
    indexDb.closeDatabase("main", 7);
    const versions = indexDb.getResourceIndexVersions("main", 7);
    expect(versions.get(2)).toBe(CURRENT_VL_INDEX_VERSION);
    expect(versions.has(1)).toBe(false);
    expect(versions.has(4)).toBe(false);
    expect(indexDb.removeIndex("main", 7, 2)).toBe(true);
    expect(indexDb.getResourceIndexVersions("main", 7).has(2)).toBe(false);
  });
});
