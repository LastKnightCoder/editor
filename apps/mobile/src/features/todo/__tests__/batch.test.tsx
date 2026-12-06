import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nRuntimeProvider } from "@tau/i18n/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mobileI18n } from "../../../services/i18n";
import { setActiveDatabase } from "../../../services/database-runtime";
import { getQueryClient } from "../../../router";
import { toastQueue } from "../../../components/toast";
import type { TodoItem } from "../../../types";
import { TodoPage } from "../TodoPage";
import { todoTranslator } from "../i18n";
import { useTodoStore } from "../store/useTodoStore";

const boundary = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", async original => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: boundary.invoke,
}));
const item: TodoItem = {
  id: 17,
  groupId: 7,
  parentId: null,
  title: "准备评审",
  type: "deadline",
  dueAt: 1,
  isCompleted: false,
  sortIndex: 0,
  isArchived: false,
  createTime: 1,
  updateTime: 1,
  priority: "none",
  tags: [],
};
const snapshot = [
  {
    id: 17,
    action: "setPriority",
    expectedFingerprint: "committed-state",
    groupId: 7,
    parentId: null,
    dueAt: 1,
    type: "deadline",
    priority: "none",
    tags: [],
    sortIndex: 0,
    reminders: [0],
  },
];
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let failBatch = false;
const onError = vi.fn();
const openDetail = vi.fn();
const client = getQueryClient();
const originalOptions = client.getDefaultOptions();
const batchCalls = () =>
  boundary.invoke.mock.calls.filter(([command]) => command === "todo_batch_update_items");
const button = (key: Parameters<typeof todoTranslator.t>[0]) => {
  const text = todoTranslator.t(key);
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    el => el.getAttribute("aria-label") === text || el.textContent?.trim() === text
  );
  if (!found) throw new Error(`Missing action: ${key}`);
  return found;
};
const click = async (key: Parameters<typeof todoTranslator.t>[0]) => {
  await act(async () => button(key).click());
};

beforeEach(async () => {
  failBatch = false;
  onError.mockClear();
  openDetail.mockClear();
  boundary.invoke.mockReset();
  client.clear();
  client.setDefaultOptions({ queries: { retry: false } });
  toastQueue.clearAll();
  setActiveDatabase("A");
  boundary.invoke.mockImplementation(async (command: string) => {
    switch (command) {
      case "database_generation":
        return "original-generation";
      case "todo_list_groups":
        return [
          {
            id: 7,
            title: "工作",
            isSystem: false,
            systemType: null,
            isArchived: false,
            sortIndex: 0,
            createTime: 1,
            updateTime: 1,
          },
        ];
      case "todo_list_items":
        return [item];
      case "todo_get_assistant_states":
        return {};
      case "todo_batch_update_items":
        if (failBatch) throw new Error("write failed");
        return { updatedIds: [17], undoSnapshot: snapshot };
      default:
        return [];
    }
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(400);
  useTodoStore.setState({ activeGroupId: 7, filters: { type: "all" }, initializing: false });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <I18nRuntimeProvider runtime={mobileI18n}>
        <QueryClientProvider client={client}>
          <TodoPage databaseName="A" onBack={vi.fn()} onOpenDetail={openDetail} onError={onError} />
        </QueryClientProvider>
      </I18nRuntimeProvider>
    )
  );
  await act(async () => {
    await vi.waitFor(() =>
      expect(boundary.invoke.mock.calls.some(([command]) => command === "todo_list_items")).toBe(
        true
      )
    );
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  client.setDefaultOptions(originalOptions);
  toastQueue.clearAll();
  setActiveDatabase("");
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("长按进入多选，失败保留选择，重试成功后撤销恢复原快照", async () => {
  await act(async () => {
    await vi.waitFor(() => expect(host.querySelector('[data-todo-row-id="17"]')).not.toBeNull());
  });
  const row = host.querySelector('[data-todo-row-id="17"]');
  if (!row) throw new Error("待办行未挂载");
  vi.useFakeTimers();
  await act(async () => {
    row.dispatchEvent(
      new TouchEvent("touchstart", {
        bubbles: true,
        touches: [{ clientX: 10, clientY: 10 } as Touch],
      })
    );
    await vi.advanceTimersByTimeAsync(321);
    row.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [] }));
    await vi.advanceTimersByTimeAsync(121);
  });
  expect(host.querySelector('button[aria-pressed="true"]')).not.toBeNull();
  expect(openDetail).not.toHaveBeenCalled();
  vi.useRealTimers();
  failBatch = true;
  await click("batch.priority");
  await click("priority.full.high");
  expect(onError).toHaveBeenCalledOnce();
  expect(host.querySelector('button[aria-pressed="true"]')).not.toBeNull();
  failBatch = false;
  await click("batch.priority");
  await click("priority.full.high");
  expect(batchCalls().at(-1)?.[1]).toMatchObject({
    databaseName: "A",
    expectedGeneration: "original-generation",
    payload: { action: "setPriority", ids: [17], priority: "high" },
  });
  const undo = toastQueue.list().at(-1)?.action;
  if (!undo) throw new Error("撤销动作未提供");
  await act(async () => undo.onClick());
  expect(batchCalls().at(-1)?.[1]).toMatchObject({
    databaseName: "A",
    expectedGeneration: "original-generation",
    payload: { action: "restoreSnapshot", snapshot },
  });
});

it("逾期顺延提供撤销，切换资料库后旧撤销不会写入新库", async () => {
  await act(async () => useTodoStore.setState({ filters: { type: "all", overdue: true } }));
  await click("overdue.rescheduleAll");
  await click("overdue.toTomorrow");
  expect(batchCalls().at(-1)?.[1]).toMatchObject({
    payload: { action: "reschedule", ids: [17], preserveTime: true },
  });
  const undo = toastQueue.list().at(-1)?.action;
  if (!undo) throw new Error("撤销动作未提供");
  const count = batchCalls().length;
  setActiveDatabase("B");
  await act(async () => undo.onClick());
  expect(batchCalls()).toHaveLength(count);
});
