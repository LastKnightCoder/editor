import { act, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarEvent, TodoItem } from "@/types";

const transport = vi.hoisted(() => {
  const state = {
    invoke: vi.fn(),
    confirmOpen: false,
    reminders: [] as number[],
    changeReminders: vi.fn<(value: number[]) => void>() as (value: number[]) => void,
    changeDescription: vi.fn<(value: unknown) => void>() as (value: unknown) => void,
  };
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
vi.mock("@/services/editorKit", () => ({
  getContentKit: () => ({}),
  prepareNewContent: async (content: unknown) => ({ content, contracts: {} }),
}));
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
  ReminderMenu: ({
    value,
    trigger,
    onChange,
  }: {
    value: number[];
    trigger: React.ReactNode;
    onChange: (value: number[]) => void;
  }) => {
    transport.changeReminders = onChange;
    transport.reminders = value;
    return trigger;
  },
}));
vi.mock("@tau/editor", () => ({
  Editor: ({
    initValue,
    onChange,
    onInit,
  }: {
    initValue: unknown;
    onChange: (value: unknown) => void;
    onInit: (editor: { children: unknown }) => void;
  }) => {
    transport.changeDescription = onChange;
    const initialized = useRef(false);
    useEffect(() => {
      if (initialized.current) return;
      initialized.current = true;
      onInit?.({ children: initValue });
    }, [onInit, initValue]);
    return (
      <textarea
        value={JSON.stringify(initValue)}
        onChange={event =>
          onChange([
            { type: "paragraph", children: [{ type: "formatted", text: event.target.value }] },
          ])
        }
      />
    );
  },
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
  vi.useRealTimers();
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

it("撤销恢复备注和可编辑标题后编辑失焦自动保存，仍提交恢复的正文引用", async () => {
  await mount();
  expect(titleInput().disabled).toBe(true);
  transport.invoke.mockResolvedValueOnce({ ...original, todoItemId: null, detailContentId: 9 });
  await act(async () => {
    await mutations.undoConvertEventToTodo({ item, undo: { token: "undo" } });
  });
  await act(async () => {
    await vi.waitFor(() => expect(titleInput().disabled).toBe(false));
  });
  expect(transport.confirmOpen).toBe(false);
  await act(async () => {
    changeInput(titleInput(), "A（已编辑）");
  });
  await act(async () => {
    titleInput().dispatchEvent(new FocusEvent("blur", { bubbles: true }));
  });
  await vi.waitFor(() => {
    const saved = transport.invoke.mock.calls.find(
      ([channel]) => channel === "calendar-event:update"
    );
    expect(saved?.[1]).toEqual(
      expect.objectContaining({
        id: original.id,
        title: "A（已编辑）",
        detailContentId: 9,
        todoItemId: null,
        expectedTodoItemId: null,
      })
    );
  });
});

it("提醒异步载入不误触自动保存或未保存守卫，载入前不提交更新", async () => {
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
  await act(async () => {
    changeInput(titleInput(), "提醒加载前改标题");
    titleInput().dispatchEvent(new FocusEvent("blur", { bubbles: true }));
  });
  expect(transport.invoke.mock.calls.some(([channel]) => channel === "calendar-event:update")).toBe(
    false
  );
  await act(async () => finish([600_000]));
  await vi.waitFor(async () => {
    await act(async () => undefined);
    expect(transport.reminders).toEqual([600_000]);
  });
  expect(transport.confirmOpen).toBe(false);
});

it("单次日程隐藏底栏保存按钮并在切换日程时静默刷盘，重复日程保留显式保存按钮", async () => {
  await mount({ ...original, todoItemId: null });
  expect(
    [...host.querySelectorAll("button")].some(
      node => node.textContent === scheduleText("action.save")
    )
  ).toBe(false);
  await act(async () => changeInput(titleInput(), "直接切换也保存"));
  await act(async () =>
    usePeekStore.getState().peek({
      ...original,
      id: 2,
      title: "重复周会",
      todoItemId: null,
      recurrence: { type: "weekly", interval: 1, weekdays: [2] },
    })
  );
  expect(transport.confirmOpen).toBe(false);
  await vi.waitFor(() => {
    const saved = transport.invoke.mock.calls.find(
      ([channel]) => channel === "calendar-event:update"
    );
    expect(saved?.[1]).toEqual(
      expect.objectContaining({ id: original.id, title: "直接切换也保存" })
    );
  });
  await vi.waitFor(() => {
    expect(
      [...host.querySelectorAll("button")].some(
        node => node.textContent === scheduleText("action.save")
      )
    ).toBe(true);
  });
});

const updates = () =>
  transport.invoke.mock.calls.filter(([channel]) => channel === "calendar-event:update");
const flushTitle = () => titleInput().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));

it("保存中继续输入并切换时，先保存旧事件的最后一份草稿再展示新事件", async () => {
  await mount({ ...original, todoItemId: null });
  const fallback = transport.invoke.getMockImplementation();
  let finish!: (event: CalendarEvent) => void;
  let first: CalendarEvent | undefined;
  transport.invoke.mockImplementation((channel: string, input: CalendarEvent) => {
    if (channel === "calendar-event:update" && !first) {
      first = input;
      return new Promise(resolve => {
        finish = resolve;
      });
    }
    return fallback?.(channel, input);
  });
  await act(async () => changeInput(titleInput(), "第一次修改"));
  await act(async () => flushTitle());
  await vi.waitFor(() => expect(updates()).toHaveLength(1));
  await act(async () => changeInput(titleInput(), "最后的修改"));
  await act(async () =>
    usePeekStore.getState().peek({ ...original, id: 2, title: "B", todoItemId: null })
  );
  expect(titleInput().value).toBe("最后的修改");
  if (!first) throw new Error("首个保存请求未发出");
  const savedFirst = first;
  await act(async () => finish(savedFirst));
  await vi.waitFor(() => expect(titleInput().value).toBe("B"));
  expect(updates().map(call => ({ id: call[1].id, title: call[1].title }))).toEqual([
    { id: 1, title: "第一次修改" },
    { id: 1, title: "最后的修改" },
  ]);
});

it("提醒写入中再次选择时仍保存最后一次选择", async () => {
  await mount({ ...original, todoItemId: null });
  const fallback = transport.invoke.getMockImplementation();
  let finish!: (offsets: number[]) => void;
  let first = false;
  transport.invoke.mockImplementation((channel: string, input: unknown) => {
    if (channel === "calendar-event:update-reminders" && !first) {
      first = true;
      return new Promise(resolve => {
        finish = resolve;
      });
    }
    return fallback?.(channel, input);
  });
  await act(async () => transport.changeReminders([300_000]));
  await vi.waitFor(() => expect(first).toBe(true));
  await act(async () => transport.changeReminders([600_000]));
  await act(async () => finish([300_000]));
  await vi.waitFor(() => {
    const writes = transport.invoke.mock.calls.filter(
      ([channel]) => channel === "calendar-event:update-reminders"
    );
    expect(writes.at(-1)?.[1]).toEqual({ eventId: original.id, offsets: [600_000] });
  });
});

it("只改备注格式也会保存，异步载入备注本身不触发写入", async () => {
  const content: NonNullable<CalendarEvent["detailContent"]> = [
    { type: "paragraph", children: [{ type: "formatted", text: "备注" }] },
  ];
  await mount({ ...original, todoItemId: null, detailContentId: 9, detailContent: content });
  expect(updates()).toEqual([]);
  vi.useFakeTimers();
  const formatted = [
    { type: "paragraph", children: [{ type: "formatted", text: "备注", bold: true }] },
  ];
  await act(async () => transport.changeDescription(formatted));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600);
  });
  expect(updates().at(-1)?.[1]).toMatchObject({ id: original.id, detailContentPatch: formatted });
});

it("切换时保存失败仍保留原草稿，修正后可以重试", async () => {
  await mount({ ...original, todoItemId: null });
  const fallback = transport.invoke.getMockImplementation();
  transport.invoke.mockImplementation((channel: string, input: unknown) =>
    channel === "calendar-event:update"
      ? Promise.reject(new Error("写入失败"))
      : fallback?.(channel, input)
  );
  await act(async () => changeInput(titleInput(), "保留的草稿"));
  await act(async () =>
    usePeekStore.getState().peek({ ...original, id: 2, title: "B", todoItemId: null })
  );
  await vi.waitFor(() => expect(transport.confirmOpen).toBe(true));
  expect(titleInput().value).toBe("保留的草稿");
  if (!fallback) throw new Error("IPC 测试传输未就绪");
  transport.invoke.mockImplementation(fallback);
  const retry = [...host.querySelectorAll("button")].find(node =>
    node.textContent?.includes(scheduleText("drawer.retry"))
  );
  if (!retry) throw new Error("保存失败后未提供重试操作");
  const failedWrites = updates().length;
  await act(async () => retry.click());
  await vi.waitFor(() => expect(updates().length).toBeGreaterThan(failedWrites));
  expect(updates().at(-1)?.[1]).toMatchObject({ title: "保留的草稿" });
  await vi.waitFor(() => expect(host.contains(retry)).toBe(false));
});

it("空标题阻止自动保存并暴露校验状态，恢复合法标题后可保存", async () => {
  await mount({ ...original, todoItemId: null });
  vi.useFakeTimers();
  await act(async () => changeInput(titleInput(), ""));
  await act(async () => {
    flushTitle();
    await vi.advanceTimersByTimeAsync(600);
  });
  expect(titleInput().getAttribute("aria-invalid")).toBe("true");
  expect(updates()).toEqual([]);
  await act(async () => changeInput(titleInput(), "恢复标题"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600);
  });
  expect(updates().at(-1)?.[1]).toMatchObject({ title: "恢复标题" });
});

it("单次日程启用重复后继续编辑，必须显式选择作用域才更新序列", async () => {
  await mount({ ...original, todoItemId: null });
  const findButton = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      node => node.textContent === text
    );
  await act(async () => findButton(scheduleText("recurrence.none"))?.click());
  const popover = document.querySelector('[role="dialog"]');
  await act(async () => popover?.querySelector<HTMLElement>('[role="combobox"]')?.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    node => node.textContent === scheduleText("recurrence.weekly")
  );
  if (!option) throw new Error("重复规则选项未就绪");
  await act(async () => option.click());
  await vi.waitFor(() =>
    expect(updates().at(-1)?.[1].recurrence).toMatchObject({ type: "weekly" })
  );
  await act(async () => changeInput(titleInput(), "新的序列标题"));
  await act(async () => flushTitle());
  expect(updates()).toHaveLength(1);
  await act(async () => button("action.save").click());
  const scope = [...document.querySelectorAll<HTMLButtonElement>("button")].find(node =>
    node.textContent?.startsWith(scheduleText("recurrence.scopeAll"))
  );
  if (!scope) throw new Error("重复日程作用域未就绪");
  await act(async () => scope.click());
  const write = transport.invoke.mock.calls.find(
    ([channel]) => channel === "calendar-event:update-recurring"
  );
  expect(write?.[1]).toMatchObject({
    masterId: original.id,
    scope: "all",
    event: { title: "新的序列标题" },
  });
});

it("在途保存完成不会提前提交仍处于防抖期的文本", async () => {
  await mount({ ...original, todoItemId: null });
  vi.useFakeTimers();
  const fallback = transport.invoke.getMockImplementation();
  let finish!: (event: CalendarEvent) => void;
  let first: CalendarEvent | undefined;
  transport.invoke.mockImplementation((channel: string, input: CalendarEvent) => {
    if (channel === "calendar-event:update" && !first) {
      first = input;
      return new Promise(resolve => {
        finish = resolve;
      });
    }
    return fallback?.(channel, input);
  });
  await act(async () => changeInput(titleInput(), "第一次修改"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600);
  });
  expect(updates()).toHaveLength(1);
  await act(async () => changeInput(titleInput(), "还在输入"));
  if (!first) throw new Error("首个保存请求未发出");
  const savedFirst = first;
  await act(async () => finish(savedFirst));
  expect(updates()).toHaveLength(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600);
  });
  expect(updates().at(-1)?.[1]).toMatchObject({ title: "还在输入" });
});
