import { taskKey } from "@tau/shared/task-assistant";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PluginConflictError, type PluginContext } from "@tau/plugins";

const electron = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/electron", () => ({
  invoke: electron.invoke,
  on: vi.fn(),
  off: vi.fn(),
}));
vi.mock("@/commands/module-init", () => ({
  withModule: (_: string, run: () => unknown) => run(),
}));

import useSettingStore from "@/stores/useSettingStore";
import { createDesktopData } from "../data";

const DATABASE = "data.db";
const context = {
  pluginId: "weekly",
  signal: new AbortController().signal,
} as PluginContext;
const task = {
  taskRef: { kind: "todo", todoId: 4, createdAt: 9 },
  revision: "r2",
  title: "交周报",
  completed: true,
  completedAt: 0,
  archived: false,
  dueAt: null,
  groupId: null,
  writable: true,
};

describe("插件写入适配", () => {
  beforeEach(() => {
    electron.invoke.mockReset();
    useSettingStore.setState(state => ({
      setting: {
        ...state.setting,
        database: { ...state.setting.database, active: DATABASE },
      },
    }));
  });

  it("目录版本冲突可识别，目录请求固定绑定插件和资料库，停用后不发起写入", async () => {
    const adapter = createDesktopData(DATABASE);
    electron.invoke.mockRejectedValue(new Error("PLUGIN_CONFLICT:目录已变化"));
    await expect(
      adapter.directoryWrites!.write(context, {
        entity: "calendar",
        action: "update",
        id: "1",
        patch: { title: "新名" },
        expectedRevision: "old",
      })
    ).rejects.toBeInstanceOf(PluginConflictError);
    expect(electron.invoke.mock.calls[0]).toEqual([
      "data-directory:write",
      "weekly",
      {
        entity: "calendar",
        action: "update",
        id: "1",
        patch: { title: "新名" },
        expectedRevision: "old",
      },
      { databaseName: DATABASE },
    ]);
    electron.invoke.mockReset();
    const controller = new AbortController();
    controller.abort();
    await expect(
      adapter.directoryWrites!.write(
        { ...context, signal: controller.signal },
        { entity: "todo-list", action: "create", input: { title: "项目" }, requestId: "stable" }
      )
    ).rejects.toThrow();
    expect(electron.invoke).not.toHaveBeenCalled();
  });

  it("待办：解析 ID，先预检再写入，记录发起插件", async () => {
    electron.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === "task-assistant:preflight") return args[1];
      if (channel === "task-assistant:write")
        return { requestId: "x", status: "succeeded", result: task };
      throw new Error(`未预期的调用 ${channel}`);
    });
    const todo = await createDesktopData(DATABASE).writeTodo(context, {
      action: "complete",
      id: "todo:4:9",
      completed: true,
      completedAt: 0,
      expectedRevision: "r1",
    });
    expect(todo).toMatchObject({
      id: "todo:4:9",
      revision: "r2",
      completed: true,
      completedAt: 0,
    });
    const [, name, input, , conversationKey] = electron.invoke.mock.calls[1];
    expect(name).toBe("set_todo_completed");
    expect(input).toMatchObject({
      taskRef: { kind: "todo", todoId: 4, createdAt: 9 },
      revision: "r1",
      completed: true,
      completedAt: 0,
    });
    expect(conversationKey).toBe("plugin:weekly");
  });

  it("日程地点在插件查询和写入结果中保留，清除字段传到业务命令", async () => {
    const event = {
      eventId: 7,
      createdAt: 10,
      revision: "r1",
      title: "评审",
      start: "2026-12-04",
      end: "2026-12-05",
      allDay: true,
      calendarId: 1,
      writable: true,
      location: "https://meet.example.com/room#work",
    };
    electron.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === "task-assistant:read") return { items: [event] };
      if (channel === "task-assistant:preflight") return args[1];
      if (channel === "task-assistant:write")
        return { requestId: "x", status: "succeeded", result: event };
      throw new Error(`未预期的调用 ${channel}`);
    });
    const data = createDesktopData(DATABASE);
    const page = await data.calendar(context, { view: "stored", limit: 50 });
    expect(page.items[0]).toMatchObject({ id: "7:10", location: event.location });
    const created = await data.writeCalendar(context, {
      action: "create",
      input: {
        title: event.title,
        start: event.start,
        end: event.end,
        allDay: event.allDay,
        location: event.location,
      },
    });
    expect(created).toMatchObject({ id: "7:10", location: event.location });
    await data.writeCalendar(context, {
      action: "update",
      id: "7:10",
      expectedRevision: "r1",
      patch: { location: null },
    });
    const writes = electron.invoke.mock.calls.filter(
      ([channel]) => channel === "task-assistant:write"
    );
    expect(writes.map(([, name, input]) => [name, input])).toEqual([
      ["create_calendar_event", expect.objectContaining({ location: event.location })],
      ["update_calendar_event", expect.objectContaining({ eventId: 7, patch: { location: null } })],
    ]);
  });

  it("正文身份含实例样式后缀时仍读取原任务并保留不透明身份", async () => {
    const taskRef = {
      kind: "document" as const,
      contentId: 50,
      createdAt: 10,
      taskId: "task@2026-11-25",
    };
    electron.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel !== "task-assistant:read") throw new Error(`未预期通道 ${channel}`);
      expect(args[0]).toBe("get_task_object");
      expect(args[1]).toMatchObject({ taskRef });
      expect((args[1] as { occurrenceDate?: string }).occurrenceDate).toBeUndefined();
      return { ...task, taskRef };
    });
    const result = await createDesktopData(DATABASE).schedule!.get(
      context,
      "todo",
      taskKey(taskRef)
    );
    expect(result).toMatchObject({ id: taskKey(taskRef), title: task.title });
  });
  it("助理返回版本冲突时抛出 PluginConflictError", async () => {
    electron.invoke.mockImplementation(async (channel: string, ...args: unknown[]) =>
      channel === "task-assistant:preflight"
        ? args[1]
        : {
            requestId: "x",
            status: "failed",
            error: { code: "VERSION_CONFLICT", message: "已变化" },
          }
    );
    await expect(
      createDesktopData(DATABASE).writeTodo(context, {
        action: "update",
        id: "todo:4:9",
        patch: { title: "新" },
        expectedRevision: "r0",
      })
    ).rejects.toBeInstanceOf(PluginConflictError);
  });

  it("主进程的冲突前缀转为 PluginConflictError", async () => {
    electron.invoke.mockRejectedValue(
      new Error("Error invoking remote method: Error: PLUGIN_CONFLICT:数据已被修改")
    );
    await expect(
      createDesktopData(DATABASE).update(context, "card", "3", { pinned: true }, "1")
    ).rejects.toMatchObject({
      name: "PluginConflictError",
      message: "数据已被修改",
    });
  });

  it("插件新建的内容登记为它能看到的引用，之后不需要读取权限也能关联", async () => {
    const record = (id: number) => ({
      id,
      revision: "1",
      title: "新文章",
      tags: [],
      wordCount: 0,
      createdAt: 1,
      updatedAt: 1,
      contentId: null,
      contentCreatedAt: null,
    });
    electron.invoke.mockImplementation(async (channel: string) => {
      if (channel === "plugin-data:create") return record(8);
      if (channel === "plugin-data:create-document") return record(9);
      if (channel === "plugin-refs:grant") return 1;
      throw new Error(`未预期的调用 ${channel}`);
    });
    const data = createDesktopData(DATABASE);
    await data.create(context, "article", { title: "新文章" });
    await data.createDocument(context, { projectId: "3", title: "文档" });
    expect(
      electron.invoke.mock.calls.filter(([channel]) => channel === "plugin-refs:grant")
    ).toEqual([
      [
        "plugin-refs:grant",
        {
          databaseName: DATABASE,
          pluginId: "weekly",
          refs: [{ kind: "article", id: "8" }],
        },
      ],
      [
        "plugin-refs:grant",
        {
          databaseName: DATABASE,
          pluginId: "weekly",
          refs: [{ kind: "document", id: "9" }],
        },
      ],
    ]);
  });

  it("删除待办后登记撤销凭据，恢复走助理撤销", async () => {
    electron.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === "task-assistant:read") return { items: [task], nextCursor: null };
      if (channel === "task-assistant:preflight") return args[1];
      if (channel === "task-assistant:write")
        return { requestId: "x", status: "succeeded", operationId: "op-1" };
      return undefined;
    });
    const data = createDesktopData(DATABASE);
    await data.writeTodo(context, {
      action: "delete",
      id: "todo:4:9",
      expectedRevision: "r2",
    });
    expect(electron.invoke).toHaveBeenCalledWith("plugin-data:record-operation", {
      databaseName: DATABASE,
      pluginId: "weekly",
      entity: "todo",
      entityId: "todo:4:9",
      title: "交周报",
      operationId: "op-1",
    });
    electron.invoke.mockClear();
    await data.restore({
      id: 5,
      action: "delete",
      entity: "todo",
      entityId: "todo:4:9",
      title: "交周报",
      createdAt: 1,
      restoredAt: null,
      operationId: "op-1",
    });
    const names = electron.invoke.mock.calls.map(([channel, name]) =>
      channel === "task-assistant:write" ? `${channel}:${name}` : channel
    );
    expect(names).toEqual([
      "task-assistant:preflight",
      "task-assistant:write:undo_task_operation",
      "plugin-data:mark-restored",
    ]);
  });

  it("Notebook、材料与对话走只读命令，结果原样交给插件", async () => {
    const notebook = { id: "6", title: "线代", resourceCount: 0 };
    electron.invoke.mockImplementation(async (channel: string) => {
      if (channel === "plugin-data:readonly-query") return { items: [notebook] };
      if (channel === "plugin-data:readonly-get") return notebook;
      if (channel === "plugin-data:notebook-resources") return [];
      throw new Error(`未预期的调用 ${channel}`);
    });
    const data = createDesktopData(DATABASE);
    expect(await data.query(context, "notebook", { limit: 5 })).toEqual({
      items: [notebook],
    });
    expect(await data.get(context, "material", "excerpt:3")).toEqual(notebook);
    expect(await data.notebookResources(context, "6")).toEqual([]);
    expect(electron.invoke.mock.calls.map(call => [call[0], call[1]])).toEqual([
      [
        "plugin-data:readonly-query",
        { databaseName: DATABASE, entity: "notebook", query: { limit: 5 } },
      ],
      ["plugin-data:readonly-get", { databaseName: DATABASE, entity: "material", id: "excerpt:3" }],
      ["plugin-data:notebook-resources", { databaseName: DATABASE, notebookId: 6 }],
    ]);
    await expect(data.notebookResources(context, "x")).rejects.toThrow("ID 无效");
  });

  it("重复日程：暴露 supportsRecurrence，透传 occurrenceDate/scope 并映射 series 与复合 ID", async () => {
    const adapter = createDesktopData(DATABASE);
    expect(adapter.schedule?.supportsRecurrence).toBe(true);
    const occurrence = {
      eventId: 7,
      createdAt: 100,
      revision: "r-occ",
      title: "例会",
      calendarId: 2,
      start: "2026-12-08T09:00:00+08:00",
      end: "2026-12-08T10:00:00+08:00",
      allDay: false,
      recurrence: { type: "weekly", interval: 1, weekdays: [2] },
      series: { masterId: "7:100", originalDate: "2026-12-08", detached: false },
    };
    electron.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === "task-assistant:read") return occurrence;
      if (channel === "task-assistant:preflight") return args[1];
      if (channel === "task-assistant:write")
        return { requestId: "x", status: "succeeded", result: occurrence };
      throw new Error(`未预期的调用 ${channel}`);
    });

    const fetched = await adapter.schedule!.get(context, "event", "7:100@2026-12-08");
    expect(fetched).toMatchObject({
      id: "7:100@2026-12-08",
      recurrence: { type: "weekly", interval: 1, weekdays: [2] },
      series: { masterId: "7:100", originalDate: "2026-12-08", detached: false },
    });
    expect(electron.invoke).toHaveBeenCalledWith(
      "task-assistant:read",
      "get_task_object",
      { kind: "event", id: 7, createdAt: 100, occurrenceDate: "2026-12-08" },
      { databaseName: DATABASE }
    );

    electron.invoke.mockClear();
    await adapter.writeCalendar(context, {
      action: "update",
      id: "7:100@2026-12-08",
      patch: { title: "改期" },
      scope: "this",
      expectedRevision: "r-occ",
    });
    expect(electron.invoke.mock.calls[0]).toEqual([
      "task-assistant:preflight",
      "update_calendar_event",
      [
        expect.objectContaining({
          eventId: 7,
          createdAt: 100,
          occurrenceDate: "2026-12-08",
          scope: "this",
          revision: "r-occ",
          patch: { title: "改期" },
        }),
      ],
      { databaseName: DATABASE },
    ]);
  });
});
