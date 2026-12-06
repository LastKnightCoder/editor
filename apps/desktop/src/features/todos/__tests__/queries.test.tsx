import * as commandContext from "@/services/command-context";
import { toast } from "@tau/ui";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTodoMutations, toggleTodoWithUndo, type TodoMutations } from "../queries";
import type { TodoEntry, TodoSnapshot } from "../types";

const transport = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/electron", () => ({
  invoke: transport.invoke,
  on: vi.fn(),
  off: vi.fn(),
  platform: "web",
}));

const KEY = ["todos", "snapshot"];
const entry = (id: number, patch: Partial<TodoEntry> = {}): TodoEntry => ({
  id,
  groupId: 1,
  parentId: null,
  title: "任务",
  type: "normal",
  isCompleted: false,
  isArchived: false,
  sortIndex: id,
  createTime: 1,
  updateTime: 1,
  recurrence: null,
  occurrences: new Map(),
  childIds: [],
  noteLinks: [],
  ...patch,
});
let root: Root, host: HTMLDivElement, client: QueryClient, mutations: TodoMutations;
const read = () => {
  const value = client.getQueryData<TodoSnapshot>(KEY);
  if (!value) throw new Error("待办快照丢失");
  return value;
};
const seed = (entries: TodoEntry[]) =>
  client.setQueryData<TodoSnapshot>(KEY, {
    entries,
    byId: new Map(entries.map(e => [e.id, e])),
    groups: [],
    archivedGroups: [],
  });
beforeEach(async () => {
  transport.invoke.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  function Probe() {
    mutations = useTodoMutations();
    return null;
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>
    )
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  vi.restoreAllMocks();
});

it("级联完成写入失败时恢复各子任务原状态，并保留等待期间的新编辑", async () => {
  const parent = entry(1, { childIds: [2, 3] });
  const open = entry(2, { parentId: 1 });
  const done = entry(3, { parentId: 1, isCompleted: true, completedAt: 123 });
  seed([parent, open, done]);
  let reject: (error: Error) => void = () => {
    throw new Error("写入尚未开始");
  };
  transport.invoke.mockImplementation(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      })
  );
  let attempt: Promise<unknown>;
  await act(async () => {
    attempt = mutations.setCompleted(parent, true).catch(error => error);
  });
  expect(read().byId.get(2)?.isCompleted).toBe(true);
  const changed = { ...read().byId.get(2), ...open, title: "并发编辑保留" };
  seed([read().byId.get(1) ?? parent, changed, read().byId.get(3) ?? done]);
  await act(async () => {
    reject(new Error("disk full"));
    await attempt;
  });
  expect(read().byId.get(1)).toEqual(parent);
  expect(read().byId.get(3)).toEqual(done);
  expect(read().byId.get(2)?.title).toBe("并发编辑保留");
  expect(client.getQueryState(KEY)?.isInvalidated).toBe(true);
});

it("打卡写入失败会恢复此前的跳过状态", async () => {
  const day = new Date(2026, 5, 2).getTime();
  const habit = entry(1, {
    type: "recurring",
    recurrence: {
      id: 4,
      todoItemId: 1,
      type: "daily",
      interval: 1,
      startDate: day,
      excludeHolidays: false,
      createTime: 1,
      updateTime: 1,
    },
    occurrences: new Map([[day, "skip"]]),
  });
  seed([habit]);
  transport.invoke.mockRejectedValue(new Error("write failed"));
  await expect(mutations.setOccurrence(habit, day, "done")).rejects.toThrow("write failed");
  expect(read().byId.get(1)?.occurrences.get(day)).toBe("skip");
});

it("后端判定今日没有可完成实例时移除乐观勾选", async () => {
  const item = entry(1);
  seed([item]);
  transport.invoke.mockImplementation(async (name: string) =>
    name === "todo:batch-update" ? { updatedIds: [], undoSnapshot: [] } : undefined
  );
  const result = await mutations.completeWithUndo(item);
  expect(result.updatedIds).toEqual([]);
  expect(read().byId.get(item.id)?.isCompleted).toBe(false);
});

// 两次落库都失败时，第二次回滚不能以第一次的乐观状态为基线。
it("连续完成和取消均失败时回到已提交状态，即使重读不可用", async () => {
  const item = entry(1);
  seed([item]);
  const reject: Array<(error: Error) => void> = [];
  transport.invoke.mockImplementation(() => new Promise((_resolve, fail) => reject.push(fail)));
  const first = mutations.setCompleted(item, true).catch(error => error);
  await vi.waitFor(() => expect(reject).toHaveLength(1));
  let second!: Promise<unknown>;
  await act(async () => {
    second = mutations.setCompleted(item, false).catch(error => error);
  });
  expect(reject).toHaveLength(1);
  reject[0](new Error("first failed"));
  await first;
  await vi.waitFor(() => expect(reject).toHaveLength(2));
  reject[1](new Error("second failed"));
  await second;
  expect(read().byId.get(1)).toEqual(item);
});

it.each(["normal", "recurring"] as const)(
  "%s 完成确认落库后才提示，撤销发送原始快照",
  async type => {
    const item = entry(1, { type });
    seed([item]);
    const success = vi.spyOn(toast, "success").mockReturnValue(0);
    const undoSnapshot = [
      {
        id: 1,
        action: "complete" as const,
        expectedFingerprint: "committed-state",
        dueAt: null,
        type,
        priority: "none" as const,
        groupId: 1,
        tags: [],
        parentId: null,
        sortIndex: 1,
        reminders: [],
        isCompleted: false,
      },
    ];
    let commit!: (value: unknown) => void;
    transport.invoke.mockImplementation((name: string, payload: { action?: string }) => {
      if (name === "todo:batch-update" && payload.action === "complete")
        return new Promise(resolve => {
          commit = resolve;
        });
      if (name === "todo:batch-update")
        return Promise.resolve({ updatedIds: [1], undoSnapshot: [] });
      return Promise.resolve();
    });
    const pending = toggleTodoWithUndo(item, mutations, Date.now());
    await vi.waitFor(() => expect(typeof commit).toBe("function"));
    expect(success).not.toHaveBeenCalled();
    commit({ updatedIds: [1], undoSnapshot });
    await pending;
    expect(success).toHaveBeenCalledTimes(1);
    const options = success.mock.calls[0][1];
    if (!options?.action) throw new Error("成功提交未提供撤销");
    options.action.onClick();
    await vi.waitFor(() =>
      expect(transport.invoke).toHaveBeenCalledWith("todo:batch-update", {
        action: "restoreSnapshot",
        snapshot: undoSnapshot,
      })
    );
    expect(
      transport.invoke.mock.calls.some(([name]) => name === "todo:toggle-complete-cascade")
    ).toBe(false);
  }
);

it("完成提交失败只提示失败，不提供虚假的成功撤销", async () => {
  const item = entry(1);
  seed([item]);
  const success = vi.spyOn(toast, "success").mockReturnValue(0);
  const failure = vi.spyOn(toast, "error").mockReturnValue(0);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  transport.invoke.mockRejectedValue(new Error("disk full"));
  await toggleTodoWithUndo(item, mutations, Date.now());
  expect(success).not.toHaveBeenCalled();
  expect(failure).toHaveBeenCalledTimes(1);
  expect(read().byId.get(1)).toEqual(item);
});

it("队列等待时切换资料库，旧操作不能给新库同编号任务打补丁或落库", async () => {
  const a = { databaseName: "A", connectionId: "a" };
  const scope = vi.spyOn(commandContext, "currentCommandScope").mockReturnValue(a);
  function ScopedProbe() {
    mutations = useTodoMutations();
    return null;
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <ScopedProbe />
      </QueryClientProvider>
    )
  );
  const old = entry(1);
  seed([old]);
  let reject!: (error: Error) => void;
  transport.invoke.mockImplementation(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      })
  );
  const first = mutations.setCompleted(old, true).catch(error => error);
  await vi.waitFor(() => expect(typeof reject).toBe("function"));
  const queued = mutations.updateItem(old, { title: "旧库编辑" }).catch(error => error);
  scope.mockReturnValue({ databaseName: "B", connectionId: "b" });
  const fresh = entry(1, { title: "新库任务" });
  seed([fresh]);
  reject(new Error("first failed"));
  await first;
  const failure = await queued;
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toContain("DATABASE_REPLACED");
  expect(read().byId.get(1)).toEqual(fresh);
  expect(transport.invoke).toHaveBeenCalledTimes(1);
});

it("前次完成已提交、后次取消失败时保留已提交的完成状态", async () => {
  const item = entry(1);
  seed([item]);
  transport.invoke.mockImplementation(async (name: string) => {
    if (name === "todo:batch-update") return { updatedIds: [1], undoSnapshot: [] };
    if (name === "todo:toggle-complete-cascade") throw new Error("cancel failed");
  });
  await mutations.setCompleted(item, true);
  await expect(mutations.setCompleted(item, false)).rejects.toThrow("cancel failed");
  expect(read().byId.get(1)?.isCompleted).toBe(true);
});

it("父子条目互斥写入，无关任务不被在途完成阻塞", async () => {
  const parent = entry(1, { childIds: [2] }),
    child = entry(2, { parentId: 1 }),
    other = entry(3);
  seed([parent, child, other]);
  let reject!: (error: Error) => void;
  transport.invoke.mockImplementation((name: string) => {
    if (name === "todo:prepare-completion")
      return new Promise((_resolve, fail) => {
        reject = fail;
      });
    return Promise.resolve();
  });
  const completion = mutations.completeWithUndo(parent).catch(error => error);
  await vi.waitFor(() => expect(typeof reject).toBe("function"));
  const waiting = mutations.updateItem(child, { title: "子项修改" });
  await mutations.updateItem(other, { title: "无关任务已提交" });
  expect(read().byId.get(3)?.title).toBe("无关任务已提交");
  expect(
    transport.invoke.mock.calls.some(
      ([name, payload]) => name === "todo:update-item" && payload.id === 2
    )
  ).toBe(false);
  reject(new Error("completion failed"));
  await completion;
  await waiting;
  expect(read().byId.get(2)).toMatchObject({ title: "子项修改", isCompleted: false });
});
