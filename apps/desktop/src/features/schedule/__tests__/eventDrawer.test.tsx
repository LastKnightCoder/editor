import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarEvent, TodoItem } from "@/types";

const transport = vi.hoisted(() => {
  const state = { invoke: vi.fn(), confirmOpen: false, reminders: [] as number[] };
  Object.defineProperty(window, "electron", {
    configurable: true,
    value: { platform: "win32", invoke: state.invoke, on: () => undefined, off: () => undefined },
  });
  return state;
});
vi.mock("@/hooks/useDatabaseConnected", () => ({ default: () => true }));
vi.mock("@/page/PageProvider", () => ({
  usePage: () => ({ navigator: { push: vi.fn() } }),
  useOverlayDismiss: () => undefined,
}));
vi.mock("@/services/editorKit", () => ({ getContentKit: () => ({}) }));
vi.mock("@/features/todos/queries", () => ({
  useTodoGroups: () => [],
  useTodoSnapshot: () => ({ snapshot: undefined }),
}));
vi.mock("@/features/pomodoro/components/FocusStartButton", () => ({
  FocusStartButton: () => null,
}));
vi.mock("../components/ConvertToTodoDialog", () => ({ ConvertToTodoDialog: () => null }));
vi.mock("../components/EventTitle", () => ({
  EventTitle: ({ event }: { event: CalendarEvent }) => <span>{event.title}</span>,
  useEventDecor: () => () => ({}),
}));
vi.mock("@/components/ReminderMenu", () => ({
  ReminderMenu: ({ value, trigger }: { value: number[]; trigger: React.ReactNode }) => {
    transport.reminders = value;
    return trigger;
  },
}));
vi.mock("@tau/editor", () => ({
  Editor: ({ initValue, onChange }: { initValue: unknown; onChange: (value: unknown) => void }) => (
    <textarea
      value={JSON.stringify(initValue)}
      onChange={event =>
        onChange([
          { type: "paragraph", children: [{ type: "formatted", text: event.target.value }] },
        ])
      }
    />
  ),
}));
vi.mock("@tau/ui", async () => {
  const actual = await vi.importActual<typeof import("@tau/ui")>("@tau/ui");
  const Menu = Object.assign(
    ({ children, trigger }: { children: React.ReactNode; trigger: React.ReactNode }) => (
      <div>
        {trigger}
        {children}
      </div>
    ),
    {
      Item: ({
        children,
        onSelect,
        disabled,
      }: {
        children: React.ReactNode;
        onSelect(): void;
        disabled?: boolean;
      }) => (
        <button disabled={disabled} onClick={onSelect}>
          {children}
        </button>
      ),
      Separator: () => null,
    }
  );
  return {
    ...actual,
    Menu,
    Drawer: ({
      open,
      children,
      actions,
      footer,
    }: {
      open: boolean;
      children: React.ReactNode;
      actions: React.ReactNode;
      footer: React.ReactNode;
    }) =>
      open ? (
        <div>
          {actions}
          {children}
          {footer}
        </div>
      ) : null,
    ConfirmDialog: ({ open }: { open: boolean }) => {
      transport.confirmOpen = open;
      return null;
    },
  };
});

import { EventDrawer } from "../components/EventDrawer";
import { useScheduleMutations } from "../queries";
import { usePeekStore } from "../peekStore";
import { scheduleText } from "../i18n";

const original: CalendarEvent = {
  id: 1,
  title: "A",
  calendarId: 1,
  startDate: new Date(2026, 10, 10).getTime(),
  endDate: null,
  startTime: 540,
  endTime: 600,
  allDay: false,
  color: null,
  detailContentId: 0,
  createTime: 1,
  updateTime: 1,
  todoItemId: 3,
};
const item: TodoItem = {
  id: 3,
  title: "A",
  groupId: 1,
  parentId: null,
  type: "normal",
  isCompleted: false,
  isArchived: false,
  sortIndex: 0,
  createTime: 1,
  updateTime: 1,
};
let root: Root | undefined;
let host: HTMLDivElement;
let client: QueryClient;
let mutations: ReturnType<typeof useScheduleMutations>;
function Probe() {
  mutations = useScheduleMutations();
  return <EventDrawer />;
}
beforeEach(() => {
  notifyManager.setNotifyFunction(callback => {
    act(callback);
  });
  transport.invoke.mockReset();
  transport.confirmOpen = false;
  transport.reminders = [];
  Object.defineProperty(window, "electron", {
    configurable: true,
    value: {
      platform: "win32",
      invoke: transport.invoke,
      on: () => undefined,
      off: () => undefined,
    },
  });
  transport.invoke.mockImplementation(async (channel: string, input?: unknown) => {
    if (channel === "calendar:get-all")
      return [{ id: 1, title: "工作", color: "blue", archived: false, isInSystemGroup: false }];
    if (
      channel === "calendar-group:get-all" ||
      channel === "calendar-event:get-reminders" ||
      channel === "calendarNote:list"
    )
      return [];
    if (channel === "todo:get-event-conversion-block") return null;
    if (channel === "content:get-by-id")
      return {
        content: [{ type: "paragraph", children: [{ type: "formatted", text: "恢复的备注" }] }],
      };
    if (channel === "calendar-event:update") return input;
    return undefined;
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  client.clear();
  usePeekStore.getState().close();
  notifyManager.setNotifyFunction(callback => callback());
});
async function mount(initial = original) {
  usePeekStore.getState().peek(initial);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>
    )
  );
  await act(async () => {
    await vi.waitFor(() =>
      expect(button(initial.todoItemId != null ? "linked.unlink" : "convert.action").disabled).toBe(
        false
      )
    );
  });
}
function button(key: "linked.unlink" | "action.save" | "convert.action") {
  const found = [...host.querySelectorAll("button")].find(
    node => node.textContent === scheduleText(key)
  );
  if (!found) throw new Error("操作按钮未就绪");
  return found;
}
function titleInput() {
  const found = host.querySelector<HTMLInputElement>(
    `input[placeholder="${scheduleText("event.titlePlaceholder")}"]`
  );
  if (!found) throw new Error("标题输入框未就绪");
  return found;
}
function changeInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setter) throw new Error("输入框不可写");
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("解除关联的迟到回包保留新日程的未保存草稿", async () => {
  await mount();
  let finish!: (event: CalendarEvent) => void;
  transport.invoke.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  await act(async () => button("linked.unlink").click());
  await act(async () =>
    usePeekStore.getState().peek({ ...original, id: 2, title: "B", todoItemId: null })
  );
  await act(async () => changeInput(titleInput(), "B 的草稿"));
  await act(async () => finish({ ...original, todoItemId: null }));
  expect(usePeekStore.getState().event?.id).toBe(2);
  expect(titleInput().value).toBe("B 的草稿");
  expect(transport.confirmOpen).toBe(false);
});

it("撤销恢复备注和可编辑标题后保存，仍提交恢复的正文引用", async () => {
  await mount();
  expect(titleInput().disabled).toBe(true);
  transport.invoke.mockResolvedValueOnce({ ...original, todoItemId: null, detailContentId: 9 });
  await act(async () => {
    await mutations.undoConvertEventToTodo({ item, undo: { token: "undo" } });
  });
  await act(async () => {
    await vi.waitFor(() => expect(titleInput().disabled).toBe(false));
  });
  await act(async () => {
    await vi.waitFor(() => expect(button("action.save").disabled).toBe(false));
  });
  expect(transport.confirmOpen).toBe(false);
  await act(async () => button("action.save").click());
  const saved = transport.invoke.mock.calls.find(
    ([channel]) => channel === "calendar-event:update"
  );
  expect(saved?.[1]).toEqual(
    expect.objectContaining({
      id: original.id,
      detailContentId: 9,
      todoItemId: null,
      expectedTodoItemId: null,
    })
  );
});

it("提醒异步载入不误触未保存守卫，载入前禁止保存", async () => {
  let finish!: (offsets: number[]) => void;
  const fallback = transport.invoke.getMockImplementation();
  transport.invoke.mockImplementation((channel: string, ...args: unknown[]) =>
    channel === "calendar-event:get-reminders"
      ? new Promise(resolve => {
          finish = resolve;
        })
      : fallback?.(channel, ...args)
  );
  await mount({ ...original, todoItemId: null });
  expect(button("action.save").disabled).toBe(true);
  await act(async () => finish([600_000]));
  await vi.waitFor(async () => {
    await act(async () => undefined);
    expect(transport.reminders).toEqual([600_000]);
  });
  expect(button("convert.action").disabled).toBe(false);
  await act(async () => usePeekStore.getState().peek({ ...original, id: 2, title: "B" }));
  expect(titleInput().value).toBe("B");
  expect(transport.confirmOpen).toBe(false);
});
