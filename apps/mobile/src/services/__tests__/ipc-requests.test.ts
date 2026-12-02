import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { settleLibraryRequests } from "../ipc-requests";
import { onReminderSourceChanged } from "../../features/reminders/changes";
import {
  collabProjectContent,
  resourceSyncRefresh,
  syncCheckVersions,
  todoCreateGroup,
  prepareOperationPage,
  prepareOperationBackgroundPage,
  prepareContentHistory,
} from "../tauri";
import { setActiveDatabase, databaseReplacementState } from "../database-runtime";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../utils/perf", () => ({ logPerf: vi.fn() }));
vi.mock("../../features/calendar/cache", () => ({ invalidateCalendarAfterMutation: vi.fn() }));

const cleanups: Array<() => void> = [];
function deferred() {
  let resolve!: (value?: unknown) => void;
  const promise = new Promise<unknown>(done => {
    resolve = done;
  });
  cleanups.push(() => resolve());
  return { promise, resolve };
}
async function flush() {
  for (let index = 0; index < 12; index++) await Promise.resolve();
}
afterEach(async () => {
  setActiveDatabase("");
  cleanups.splice(0).forEach(cleanup => cleanup());
  await flush();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.useRealTimers();
});

it.each([prepareOperationPage, prepareOperationBackgroundPage])(
  "活动分页保留 i64 文本游标，换库后的旧响应不交付且旧上下文不再写入：%#",
  async prepare => {
    setActiveDatabase("activity-library");
    const native = deferred(),
      requests: unknown[] = [];
    vi.mocked(invoke).mockImplementation((_command, args) => {
      requests.push(args);
      return native.promise;
    });
    const context = {
      database: "activity-library",
      generation: "generation",
      version: databaseReplacementState().version,
    };
    const pending = prepare(context, { afterId: "9223372036854775800", limit: 8 });
    setActiveDatabase("other-library");
    const failure = expect(pending).rejects.toThrow("DATABASE_REPLACED");
    native.resolve({
      afterId: "9223372036854775801",
      hasMore: false,
      prepared: 1,
      recovered: 0,
      issues: [],
    });
    await failure;
    await expect(prepare(context)).rejects.toThrow("DATABASE_REPLACED");
    expect(requests).toEqual([
      {
        payload: {
          expectedDatabaseName: "activity-library",
          expectedGeneration: "generation",
          afterId: "9223372036854775800",
          limit: 8,
        },
      },
    ]);
    await expect(settleLibraryRequests()).resolves.toBeUndefined();
  }
);

it("协作投影提交了正文变更后才触发提醒重排", async () => {
  let changes = 0;
  const unsubscribe = onReminderSourceChanged(() => changes++);
  const project = () =>
    collabProjectContent({ contentId: 1, documentId: "shared", content: [], count: 0 });
  try {
    for (const result of [{ projected: false }, { projected: true, changed: false }]) {
      vi.mocked(invoke).mockResolvedValueOnce(result);
      await project();
    }
    expect(changes).toBe(0);
    vi.mocked(invoke).mockResolvedValueOnce({ projected: true, changed: true });
    await project();
    expect(changes).toBe(1);
  } finally {
    unsubscribe();
  }
});

it("云端版本检查与资源账本刷新未完成时，不阻止主库替换", async () => {
  const remote = deferred();
  vi.mocked(invoke).mockImplementation(() => remote.promise);
  void syncCheckVersions();
  void resourceSyncRefresh();
  let ready = false;
  const drain = settleLibraryRequests().then(() => {
    ready = true;
  });
  await flush();
  expect(ready).toBe(true);
  await drain;
});

it("真正的本机写入完成后才放行，不继续等待后台网络读取", async () => {
  const remote = deferred();
  const local = deferred();
  vi.mocked(invoke).mockImplementation(command =>
    command === "todo_create_group" ? local.promise : remote.promise
  );
  void resourceSyncRefresh();
  const write = todoCreateGroup({ title: "任务分组" });
  let ready = false;
  const drain = settleLibraryRequests().then(() => {
    ready = true;
  });
  await flush();
  expect(ready).toBe(false);
  local.resolve();
  await write;
  await drain;
  expect(ready).toBe(true);
});

it("本机写入失败后释放等待，不留下永久忙态", async () => {
  vi.mocked(invoke).mockRejectedValue(new Error("写入失败"));
  await expect(todoCreateGroup({ title: "任务分组" })).rejects.toThrow("写入失败");
  await expect(settleLibraryRequests()).resolves.toBeUndefined();
});

it("历史归档后仍等待资源缺口，换库后不把旧资源响应交付为完成", async () => {
  setActiveDatabase("history-library");
  const context = {
    database: "history-library",
    generation: "generation",
    version: databaseReplacementState().version,
  };
  const detail = {
    contentId: 7,
    createTime: 1,
    updateTime: 1,
    content: [],
    count: 0,
    card: null,
    librarySourceId: "source",
    documentId: "document",
    revision: "revision",
    stateHash: "a".repeat(64),
  };
  const late = deferred();
  let waiting = false;
  vi.mocked(invoke).mockImplementation(command => {
    if (command === "collab_cache_read") return Promise.resolve(null);
    if (command === "prepare_content_history")
      return Promise.resolve({ phase: "prepared", prepared: true });
    if (command === "read_content_history_resources") {
      if (waiting) return late.promise;
      return Promise.resolve({ phase: "pending", ready: false, chain: [] });
    }
    throw new Error(`unexpected history boundary ${command}`);
  });
  expect(await prepareContentHistory(context, detail)).toEqual({
    phase: "pending",
    prepared: false,
  });
  waiting = true;
  const task = prepareContentHistory(context, detail);
  await vi.waitFor(() =>
    expect(
      vi.mocked(invoke).mock.calls.filter(call => call[0] === "read_content_history_resources")
        .length
    ).toBe(2)
  );
  setActiveDatabase("another-library");
  const rejected = expect(task).rejects.toThrow("DATABASE_REPLACED");
  late.resolve({ phase: "prepared", ready: true, chain: [] });
  await rejected;
  await expect(settleLibraryRequests()).resolves.toBeUndefined();
});

it("等待真实写入超时时只记录命令与耗时，不记录内容", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const local = deferred();
  vi.mocked(invoke).mockImplementation(() => local.promise);
  void todoCreateGroup({ title: "不应记录的私人内容" });
  const failure = expect(settleLibraryRequests()).rejects.toThrow("DATABASE_BUSY");
  await vi.advanceTimersByTimeAsync(8000);
  await failure;
  expect(warn).toHaveBeenCalledWith("[sync] 等待本机数据请求超时", [
    { command: "todo_create_group", elapsedMs: 8000 },
  ]);
  expect(JSON.stringify(warn.mock.calls)).not.toContain("不应记录的私人内容");
});
