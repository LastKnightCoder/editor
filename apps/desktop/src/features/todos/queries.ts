/**
 * 待办页数据源：一次拉全量快照（项目 + 未归档任务 + 周期规则 + 近一年打卡 + 关联笔记），
 * 渲染期纯函数派生（model.ts）。数量级：个人待办通常数百条以内，全量轻表足够，不做分页窗口。
 *
 * 刷新：模块级订阅 todo mutation 事件（本页操作、AI 工具、其他窗口经 websocket 广播）统一失效重拉
 * ——页面未挂载时也生效，首页待办卡读同一份缓存（ensureTodoSnapshot）不会读到旧数据；
 * 本页的变更函数只负责「调命令 + 发事件」，失效由订阅兜底——同一条路径，不会漏刷。
 * 勾选 / 打卡走乐观更新（先改缓存再落库），列表手感即时。
 */

import { useEffect, useState } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { queryClient as globalQueryClient } from "@/queryClient";
import type { Descendant } from "slate";
import { bindDatabaseCommands, currentCommandScope } from "@/services/command-context";
import {
  archiveTodoGroup,
  attachExistingNote,
  batchUpdateTodoItems,
  prepareTodoCompletion,
  changeTodoItemType,
  completeRecurrence,
  createAndAttachNote,
  createTodoGroup,
  createTodoItem,
  createTodoWithSchedule,
  createTodoWithRecurrence,
  deleteTodoGroup,
  deleteTodoItemCascade,
  detachNote,
  getRecurrenceCompletionsByRecurrenceIds,
  getRecurrencesByItemIds,
  listArchivedTodoGroups,
  listTodoGroups,
  listTodoItemsByType,
  listTodoNotesByTodoIds,
  moveAndReorderTodoItem,
  removeTodoTag,
  renameTodoTag,
  skipRecurrence,
  toggleCompleteCascade,
  uncompleteRecurrence,
  updateNoteTitleSnapshot,
  updateRecurrence,
  updateTodoGroup,
  updateTodoItem,
  updateTodoReminders,
} from "@/commands/todo";
import { splitTodoReminders, getReminderTranslator } from "@tau/shared/reminders";
import { desktopI18n } from "@/app/i18n/runtime";
import { toast } from "@tau/ui";
import { createContent } from "@/commands/content";
import { getContentLength } from "@/utils/helper";
import { emitTodoMutation, TODO_MUTATION_ACTIONS } from "@/mcp/todo/mutation";
import { subscribeTodoMutationEvent } from "@/mcp/todo/events";
import type {
  MoveAndReorderPayload,
  TodoBatchUpdatePayload,
  TodoGroup,
  TodoItemType,
  TodoMutationEntityType,
  TodoRecurrence,
  UpdateTodoItem,
  UpdateTodoRecurrence,
} from "@/types";
import type { QuickAddResult } from "./quickAdd";
import { DAY_MS, startOfDay, doneToday } from "./model";
import type { OccurrenceMark, TodoEntry, TodoSnapshot } from "./types";
import { todosMessages } from "./i18n";

const SNAPSHOT_KEY = ["todos", "snapshot"] as const;
const SOURCE = "todos-page";
const STALE_MS = 30_000;

/* 任意来源的待办变更 → 失效重拉（首页待办卡同源数据一并失效） */
subscribeTodoMutationEvent(() => {
  void globalQueryClient.invalidateQueries({ queryKey: ["todos"] });
  void globalQueryClient.invalidateQueries({ queryKey: ["home"] });
});

/* ---------- 快照 ---------- */

/** IN (...) 占位符分批（SQLite 变量上限保守取 500） */
async function chunked<T>(ids: number[], fetch: (part: number[]) => Promise<Record<number, T>>) {
  const out: Record<number, T> = {};
  for (let i = 0; i < ids.length; i += 500) Object.assign(out, await fetch(ids.slice(i, i + 500)));
  return out;
}

async function fetchTodoSnapshot(): Promise<TodoSnapshot> {
  const [groups, archivedGroups, items] = await Promise.all([
    listTodoGroups(),
    listArchivedTodoGroups(),
    listTodoItemsByType("all"),
  ]);
  const ids = items.map(item => item.id);
  const recurringIds = items.filter(item => item.type === "recurring").map(item => item.id);
  const [recurrences, notes] = await Promise.all([
    chunked(recurringIds, getRecurrencesByItemIds),
    chunked(ids, listTodoNotesByTodoIds),
  ]);
  const today = startOfDay(Date.now());
  const recurrenceIds = Object.values(recurrences).map(r => r.id);
  const completions = await chunked(recurrenceIds, part =>
    getRecurrenceCompletionsByRecurrenceIds(part, today - 366 * DAY_MS, today + DAY_MS)
  );

  const childIds = new Map<number, number[]>();
  for (const item of [...items].sort((a, b) => a.sortIndex - b.sortIndex)) {
    if (item.parentId == null) continue;
    const list = childIds.get(item.parentId) ?? [];
    list.push(item.id);
    childIds.set(item.parentId, list);
  }

  const entries: TodoEntry[] = items.map(item => {
    const recurrence = recurrences[item.id] ?? null;
    const occurrences = new Map<number, OccurrenceMark>();
    for (const c of (recurrence && completions[recurrence.id]) || []) {
      if (c.skipped) occurrences.set(startOfDay(c.scheduledDate), "skip");
      else if (c.completedAt) occurrences.set(startOfDay(c.scheduledDate), "done");
    }
    for (const [key, state] of Object.entries(recurrence?.occurrenceState ?? {})) {
      const original = key.slice(key.lastIndexOf("/") + 1);
      const day = startOfDay(new Date(`${original}T00:00:00`).getTime());
      if (state.scheduledAt) occurrences.delete(day);
      const actual = state.scheduledAt
        ? startOfDay(
            new Date(
              state.scheduledAt.length === 10 ? `${state.scheduledAt}T00:00:00` : state.scheduledAt
            ).getTime()
          )
        : day;
      if (state.skipped) occurrences.set(actual, "skip");
      else if (state.completedAt) occurrences.set(actual, "done");
      else occurrences.delete(actual);
    }
    return {
      ...item,
      recurrence,
      occurrences,
      noteLinks: notes[item.id] ?? [],
      childIds: childIds.get(item.id) ?? [],
    };
  });

  return {
    groups,
    archivedGroups,
    entries,
    byId: new Map(entries.map(entry => [entry.id, entry])),
  };
}

/** 非 React 场景（首页汇总）取快照：与待办页共享缓存，新鲜则不重复拉取 */
export function ensureTodoSnapshot(): Promise<TodoSnapshot> {
  return globalQueryClient.fetchQuery({
    queryKey: SNAPSHOT_KEY,
    queryFn: fetchTodoSnapshot,
    staleTime: STALE_MS,
  });
}

export function useTodoSnapshot(): { snapshot: TodoSnapshot | undefined; loading: boolean } {
  const query = useQuery({
    queryKey: SNAPSHOT_KEY,
    queryFn: fetchTodoSnapshot,
    staleTime: STALE_MS,
    refetchOnWindowFocus: true,
  });

  return { snapshot: query.data, loading: query.isPending };
}

const NO_GROUPS: TodoGroup[] = [];

/** 进行中项目列表（与待办页共享快照缓存）；enabled=false 时不拉取，命令面板打开时才用 */
export function useTodoGroups(enabled = true): TodoGroup[] {
  const query = useQuery({
    queryKey: SNAPSHOT_KEY,
    queryFn: fetchTodoSnapshot,
    staleTime: STALE_MS,
    enabled,
  });
  return query.data?.groups ?? NO_GROUPS;
}

/** 渲染期「现在」：每分钟跳一次（「现在」刻度线、跨零点后今天 / 明天分段自动滚动） */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/* ---------- 变更 ---------- */

function emit(
  entityType: TodoMutationEntityType,
  action: (typeof TODO_MUTATION_ACTIONS)[keyof typeof TODO_MUTATION_ACTIONS],
  params: { entityId?: number; groupId?: number | null; relatedItemId?: number | null } = {}
) {
  emitTodoMutation({ source: SOURCE, entityType, action, ...params });
}

/** 乐观补丁：按 id 改缓存里的条目（落库失败由随后的失效重拉纠正） */
function patchEntry(queryClient: QueryClient, id: number, patch: (entry: TodoEntry) => TodoEntry) {
  queryClient.setQueryData<TodoSnapshot>(SNAPSHOT_KEY, prev => {
    if (!prev || !prev.byId.has(id)) return prev;
    const entries = prev.entries.map(entry => (entry.id === id ? patch(entry) : entry));
    return { ...prev, entries, byId: new Map(entries.map(e => [e.id, e])) };
  });
}

type TodoWriteKey = number | "all";
const todoWriteQueues = new WeakMap<
  QueryClient,
  Map<string, Map<TodoWriteKey, Promise<unknown>>>
>();

/** 相交条目按提交顺序应用补丁；全库动作等待已有写入，无关条目可并行。 */
function enqueueTodoWrite<T>(
  client: QueryClient,
  scope: string,
  ids: number[] | null,
  write: () => Promise<T>
): Promise<T> {
  const scopes =
    todoWriteQueues.get(client) ?? new Map<string, Map<TodoWriteKey, Promise<unknown>>>();
  todoWriteQueues.set(client, scopes);
  const queue = scopes.get(scope) ?? new Map<TodoWriteKey, Promise<unknown>>();
  scopes.set(scope, queue);
  const keys: TodoWriteKey[] = ids == null ? ["all"] : [...new Set(ids)];
  const previous =
    ids == null ? [...queue.values()] : [queue.get("all"), ...keys.map(key => queue.get(key))];
  const pending = Promise.allSettled(previous).then(write);
  for (const key of keys) queue.set(key, pending);
  void pending
    .finally(() => {
      for (const key of keys) if (queue.get(key) === pending) queue.delete(key);
      if (!queue.size && scopes.get(scope) === queue) scopes.delete(scope);
    })
    .catch(() => undefined);
  return pending;
}

async function optimisticTodoWrite<T>(
  client: QueryClient,
  ids: number[],
  patch: (entry: TodoEntry) => TodoEntry,
  write: () => Promise<T>,
  didWrite: (result: T) => boolean = () => true
): Promise<T> {
  await client.cancelQueries({ queryKey: ["todos"] });
  const before = client.getQueryData<TodoSnapshot>(SNAPSHOT_KEY);
  for (const id of ids) patchEntry(client, id, patch);
  const applied = new Map(
    client
      .getQueryData<TodoSnapshot>(SNAPSHOT_KEY)
      ?.entries.filter(entry => ids.includes(entry.id))
      .map(entry => [entry.id, entry])
  );
  const restore = () => {
    client.setQueryData<TodoSnapshot>(SNAPSHOT_KEY, current => {
      if (!current || !before) return current;
      const entries = current.entries.map(entry =>
        entry === applied.get(entry.id) ? (before.byId.get(entry.id) ?? entry) : entry
      );
      return { ...current, entries, byId: new Map(entries.map(entry => [entry.id, entry])) };
    });
    void client.invalidateQueries({ queryKey: ["todos"] });
    void client.invalidateQueries({ queryKey: ["home"] });
  };
  try {
    const result = await write();
    if (!didWrite(result)) restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

export function showTodoMutationError(error: unknown, undo = false) {
  console.error("Todo mutation failed:", error);
  const message = error instanceof Error ? error.message : "";
  const key = message.includes("TODO_UNDO_CONFLICT")
    ? "toast.undoConflict"
    : message.includes("HOLIDAY_DATA_UNAVAILABLE")
      ? "toast.holidayUnavailable"
      : undo
        ? "toast.undoFailed"
        : "toast.updateFailed";
  toast.error(desktopI18n.get(todosMessages).t(key));
}

function descendantsOf(snapshot: TodoSnapshot | undefined, id: number): number[] {
  if (!snapshot) return [];
  const out: number[] = [];
  const walk = (pid: number) =>
    snapshot.byId.get(pid)?.childIds.forEach(cid => {
      out.push(cid);
      walk(cid);
    });
  walk(id);
  return out;
}

const DEFAULT_RECURRENCE = (startDate: number) => ({
  type: "daily" as const,
  interval: 1,
  excludeHolidays: false,
  startDate,
});

/**
 * 快速添加落库（命令面板等非待办页入口也走这里）：周期任务同时建规则，否则日历上不会出现；
 * 写了时段的同时安排进日历（主进程同一事务）。
 */
export async function createTodoFromQuickAdd(parsed: QuickAddResult, groupId: number) {
  const commands = bindDatabaseCommands(
    { createTodoItem, createTodoWithSchedule, createTodoWithRecurrence },
    currentCommandScope()
  );
  const base = {
    groupId,
    title: parsed.title,
    type: parsed.type,
    dueAt: parsed.dueAt,
    priority: parsed.priority,
    tags: parsed.tags,
  };
  const item =
    parsed.type === "recurring" && parsed.recurrence
      ? await commands.createTodoWithRecurrence({
          ...base,
          recurrence: {
            ...DEFAULT_RECURRENCE(startOfDay(Date.now())),
            type: parsed.recurrence.type,
            weekdays: parsed.recurrence.weekdays ?? null,
            monthDay: parsed.recurrence.monthDay ?? null,
          },
        })
      : parsed.schedule
        ? (await commands.createTodoWithSchedule({ ...base, schedule: parsed.schedule })).item
        : await commands.createTodoItem({ ...base, startAt: parsed.startAt });
  emit("item", TODO_MUTATION_ACTIONS.CREATE_ITEM, { entityId: item.id, groupId });
  return item;
}

export function useTodoMutations() {
  const queryClient = useQueryClient();
  const snapshot = () => queryClient.getQueryData<TodoSnapshot>(SNAPSHOT_KEY);
  const scope = currentCommandScope();
  const commands = bindDatabaseCommands(
    {
      createTodoItem,
      changeTodoItemType,
      updateRecurrence,
      createContent,
      moveAndReorderTodoItem,
      deleteTodoItemCascade,
      renameTodoTag,
      removeTodoTag,
      createTodoGroup,
      updateTodoGroup,
      archiveTodoGroup,
      deleteTodoGroup,
      attachExistingNote,
      createAndAttachNote,
      detachNote,
      updateNoteTitleSnapshot,
      createTodoFromQuickAdd,
      prepareTodoCompletion,
      batchUpdateTodoItems,
      toggleCompleteCascade,
      completeRecurrence,
      skipRecurrence,
      uncompleteRecurrence,
      updateTodoItem,
      updateTodoReminders,
    },
    scope
  );

  const completeWithUndo = async (entry: TodoEntry) => {
    const now = Date.now();
    const ids =
      entry.type === "recurring" ? [entry.id] : [entry.id, ...descendantsOf(snapshot(), entry.id)];
    return optimisticTodoWrite(
      queryClient,
      ids,
      e => {
        if (entry.type !== "recurring") return { ...e, isCompleted: true, completedAt: now };
        return { ...e, occurrences: new Map(e.occurrences).set(startOfDay(now), "done") };
      },
      async () => {
        await commands.prepareTodoCompletion([entry.id]);
        const result = await commands.batchUpdateTodoItems({
          action: "complete",
          ids: [entry.id],
        });
        emit("item", TODO_MUTATION_ACTIONS.UPDATE_ITEM, {
          entityId: entry.id,
          groupId: entry.groupId,
        });
        return result;
      },
      result => result.updatedIds.length > 0
    );
  };

  const mutations = {
    createFromQuickAdd: commands.createTodoFromQuickAdd,

    async addSubtask(parent: TodoEntry, title: string) {
      const item = await commands.createTodoItem({
        groupId: parent.groupId,
        parentId: parent.id,
        title,
      });
      emit("item", TODO_MUTATION_ACTIONS.CREATE_ITEM_CHILD, {
        entityId: item.id,
        groupId: parent.groupId,
      });
      return item;
    },

    completeWithUndo,

    /** 一次性任务完成切换（连带全部子孙，主进程级联） */
    async setCompleted(entry: TodoEntry, completed: boolean) {
      if (completed) return completeWithUndo(entry);
      const now = Date.now();
      return optimisticTodoWrite(
        queryClient,
        [entry.id, ...descendantsOf(snapshot(), entry.id)],
        e => ({
          ...e,
          isCompleted: completed,
          completedAt: completed ? now : null,
        }),
        async () => {
          await commands.toggleCompleteCascade(entry.id, completed);
          emit(
            "item",
            completed ? TODO_MUTATION_ACTIONS.COMPLETE_ITEM : TODO_MUTATION_ACTIONS.UNCOMPLETE_ITEM,
            { entityId: entry.id, groupId: entry.groupId }
          );
        }
      );
    },

    /** 周期任务某计划日打卡：done / skip / null（撤销） */
    async setOccurrence(entry: TodoEntry, day: number, mark: OccurrenceMark | null) {
      const recurrence = entry.recurrence;
      if (!recurrence) return;
      const key = startOfDay(day);
      return optimisticTodoWrite(
        queryClient,
        [entry.id],
        e => {
          const occurrences = new Map(e.occurrences);
          if (mark) occurrences.set(key, mark);
          else occurrences.delete(key);
          return { ...e, occurrences };
        },
        async () => {
          if (mark === "done") await commands.completeRecurrence(recurrence.id, key);
          else if (mark === "skip") await commands.skipRecurrence(recurrence.id, key);
          else await commands.uncompleteRecurrence(recurrence.id, key);
          emit(
            "recurrence",
            mark === "done"
              ? TODO_MUTATION_ACTIONS.COMPLETE_OCCURRENCE
              : mark === "skip"
                ? TODO_MUTATION_ACTIONS.SKIP_OCCURRENCE
                : TODO_MUTATION_ACTIONS.UNCOMPLETE_OCCURRENCE,
            { entityId: recurrence.id, relatedItemId: entry.id, groupId: entry.groupId }
          );
        }
      );
    },

    /** 字段更新（标题 / 时间 / 提醒）；日历同步由主进程 updateItem 内部完成 */
    async updateItem(entry: TodoEntry, patch: Omit<UpdateTodoItem, "id">) {
      return optimisticTodoWrite(
        queryClient,
        [entry.id],
        e => ({ ...e, ...patch, ...(patch.remindBefore === null ? { extraReminders: [] } : {}) }),
        async () => {
          await commands.updateTodoItem({ id: entry.id, ...patch });
          emit("item", TODO_MUTATION_ACTIONS.UPDATE_ITEM, {
            entityId: entry.id,
            groupId: entry.groupId,
          });
        }
      );
    },

    /** 截止任务（提前毫秒）或重复待办（当天负数钟点）的多条提醒；传入 expectedOffsets 防并发覆盖 */
    async setReminders(entry: TodoEntry, offsets: number[], expectedOffsets?: number[]) {
      const { first, extras } = splitTodoReminders(offsets);
      try {
        await optimisticTodoWrite(
          queryClient,
          [entry.id],
          e => ({
            ...e,
            remindBefore: first,
            extraReminders: extras,
          }),
          () =>
            commands.updateTodoReminders(entry.id, offsets, expectedOffsets, {
              type: entry.type,
              dueAt: entry.dueAt ?? null,
              createTime: entry.createTime,
            })
        );
      } catch (error) {
        if (error instanceof Error && error.message.includes("REMINDER_CONFLICT")) {
          toast.info(getReminderTranslator(desktopI18n.getSnapshot()).t("ui.conflict"));
          return;
        }
        throw error;
      }
      emit("item", TODO_MUTATION_ACTIONS.UPDATE_ITEM, {
        entityId: entry.id,
        groupId: entry.groupId,
      });
    },

    /** 类型切换：补齐目标类型的必要字段；切到周期且无规则时建默认规则（每天，自今天起） */
    async changeType(entry: TodoEntry, type: TodoItemType) {
      if (type === entry.type) return;
      await commands.changeTodoItemType(entry.id, type);
      emit("item", TODO_MUTATION_ACTIONS.UPDATE_ITEM, {
        entityId: entry.id,
        groupId: entry.groupId,
      });
    },

    async updateRecurrence(recurrence: TodoRecurrence, patch: Omit<UpdateTodoRecurrence, "id">) {
      await commands.updateRecurrence({ id: recurrence.id, ...patch });
      emit("recurrence", TODO_MUTATION_ACTIONS.UPDATE_RECURRENCE, {
        entityId: recurrence.id,
        relatedItemId: recurrence.todoItemId,
      });
    },

    /** 描述首次写入时创建正文并挂到任务上，后续编辑由文档会话持久化。 */
    async attachDescription(entry: TodoEntry, content: Descendant[]) {
      const contentId = await commands.createContent(content, getContentLength(content));
      if (!contentId) return;
      await commands.updateTodoItem({ id: entry.id, descriptionContentId: contentId });
      emit("item", TODO_MUTATION_ACTIONS.UPDATE_ITEM, {
        entityId: entry.id,
        groupId: entry.groupId,
      });
    },

    /** 移动到其他项目（子树随父迁移，主进程级联 group_id；追加到目标项目末尾） */
    async moveToGroup(entry: TodoEntry, groupId: number) {
      await commands.moveAndReorderTodoItem({ id: entry.id, toGroupId: groupId, toParentId: null });
      emit("item", TODO_MUTATION_ACTIONS.MOVE_ITEM, { entityId: entry.id, groupId });
    },

    /** 拖拽重排 / 跨项目落位（支持精确 beforeId / afterId） */
    async moveAndReorder(payload: MoveAndReorderPayload) {
      await commands.moveAndReorderTodoItem(payload);
      emit("item", TODO_MUTATION_ACTIONS.MOVE_ITEM, {
        entityId: payload.id,
        groupId: payload.toGroupId,
      });
    },

    /** 批量更新（逾期顺延 / 改优先级 / 追加标签 / 移动项目 / 删除 / 快照撤销） */
    async batchUpdate(payload: TodoBatchUpdatePayload) {
      if (payload.action === "complete") await commands.prepareTodoCompletion(payload.ids);
      const result = await commands.batchUpdateTodoItems(payload);
      emit("item", TODO_MUTATION_ACTIONS.UPDATE_ITEM);
      return result;
    },

    async remove(id: number) {
      await commands.deleteTodoItemCascade(id);
      emit("item", TODO_MUTATION_ACTIONS.DELETE_ITEM_CASCADE, { entityId: id });
    },

    async renameTag(from: string, to: string) {
      await commands.renameTodoTag(from, to);
      emit("item", TODO_MUTATION_ACTIONS.UPDATE_ITEM);
    },

    async removeTag(tag: string) {
      await commands.removeTodoTag(tag);
      emit("item", TODO_MUTATION_ACTIONS.UPDATE_ITEM);
    },

    /* ----- 项目 ----- */

    async createGroup(title: string, color: string) {
      const group = await commands.createTodoGroup({ title, color });
      emit("group", TODO_MUTATION_ACTIONS.CREATE_GROUP, { groupId: group.id });
      return group;
    },

    async updateGroup(id: number, title: string, color: string) {
      await commands.updateTodoGroup({ id, title, color });
      emit("group", TODO_MUTATION_ACTIONS.UPDATE_GROUP, { groupId: id });
    },

    async setGroupArchived(id: number, archived: boolean) {
      await commands.archiveTodoGroup(id, archived);
      emit(
        "group",
        archived ? TODO_MUTATION_ACTIONS.ARCHIVE_GROUP : TODO_MUTATION_ACTIONS.UNARCHIVE_GROUP,
        { groupId: id }
      );
    },

    async deleteGroup(id: number) {
      const removed = await commands.deleteTodoGroup(id);
      emit("group", TODO_MUTATION_ACTIONS.DELETE_GROUP, { groupId: id });
      return removed;
    },

    /* ----- 关联笔记 ----- */

    async attachNote(todoId: number, contentId: number, title: string, type: string) {
      await commands.attachExistingNote({ todoId, contentId, title, type });
      emit("note-link", TODO_MUTATION_ACTIONS.ATTACH_NOTE, { relatedItemId: todoId });
    },

    async createNote(todoId: number) {
      const result = await commands.createAndAttachNote(todoId, "未命名文档");
      emit("note-link", TODO_MUTATION_ACTIONS.CREATE_AND_ATTACH_NOTE, { relatedItemId: todoId });
      return result;
    },

    async detachNote(todoId: number, linkId: number) {
      await commands.detachNote(linkId);
      emit("note-link", TODO_MUTATION_ACTIONS.DETACH_NOTE, {
        entityId: linkId,
        relatedItemId: todoId,
      });
    },

    async renameNote(todoId: number, linkId: number, title: string) {
      await commands.updateNoteTitleSnapshot(linkId, title);
      emit("note-link", TODO_MUTATION_ACTIONS.UPDATE_NOTE_TITLE_SNAPSHOT, {
        entityId: linkId,
        relatedItemId: todoId,
      });
    },
  };
  const writeIds = (name: string, args: unknown[]): number[] | null => {
    if (["updateGroup", "setGroupArchived", "deleteGroup", "renameTag", "removeTag"].includes(name))
      return null;
    let ids: number[];
    if (name === "batchUpdate") {
      const payload = args[0] as TodoBatchUpdatePayload;
      ids =
        payload.action === "restoreSnapshot" ? payload.snapshot.map(item => item.id) : payload.ids;
    } else if (typeof args[0] === "number") {
      ids = [args[0]];
    } else if (args[0] && typeof args[0] === "object" && "id" in args[0]) {
      const item = args[0] as { id: number; todoItemId?: number };
      ids = [item.todoItemId ?? item.id];
    } else return null;
    return [...new Set(ids.flatMap(id => [id, ...descendantsOf(snapshot(), id)]))];
  };
  return Object.fromEntries(
    Object.entries(mutations).map(([name, write]) => [
      name,
      (...args: unknown[]) =>
        enqueueTodoWrite(
          queryClient,
          scope?.connectionId ?? scope?.databaseName ?? "",
          writeIds(name, args),
          () => {
            const active = currentCommandScope();
            if (
              active?.databaseName !== scope?.databaseName ||
              active?.connectionId !== scope?.connectionId
            )
              throw new Error("DATABASE_REPLACED: 待办操作上下文已失效");
            return Reflect.apply(write, undefined, args);
          }
        ),
    ])
  ) as typeof mutations;
}

export type TodoMutations = ReturnType<typeof useTodoMutations>;

/** 首页、列表和详情的完成动作共享提交后的快照撤销。 */
export async function toggleTodoWithUndo(entry: TodoEntry, mutations: TodoMutations, now: number) {
  const { t } = desktopI18n.get(todosMessages);
  try {
    if (entry.type === "recurring" && doneToday(entry, now)) {
      await mutations.setOccurrence(entry, now, null);
    } else if (entry.type !== "recurring" && entry.isCompleted) {
      await mutations.setCompleted(entry, false);
    } else {
      const result = await mutations.completeWithUndo(entry);
      if (!result.updatedIds.length) {
        if (entry.type === "recurring") toast.info(t("habit.notScheduled"));
        return;
      }
      toast.success(
        t(entry.type === "recurring" ? "toast.checked" : "toast.completed", { title: entry.title }),
        {
          action: {
            get label() {
              return desktopI18n.get(todosMessages).t("common.undo");
            },
            onClick: () =>
              void mutations
                .batchUpdate({ action: "restoreSnapshot", snapshot: result.undoSnapshot })
                .catch(error => showTodoMutationError(error, true)),
          },
        }
      );
    }
  } catch (error) {
    showTodoMutationError(error);
  }
}
