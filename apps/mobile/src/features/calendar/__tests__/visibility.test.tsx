import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Calendar } from "../types";
import { useCalendars } from "../queries";
import { useCalendarVisibility } from "../useCalendarVisibility";
import { CalendarFilterChips } from "../components/CalendarFilterChips";

const transport = vi.hoisted(() => ({ list: vi.fn(), update: vi.fn() }));
vi.mock("../../../services/tauri", () => ({
  calendarGetAll: transport.list,
  calendarUpdate: transport.update,
}));

let host: HTMLDivElement;
let root: Root | undefined;
let client: QueryClient;
afterEach(() => {
  if (root) act(() => root?.unmount());
  host?.remove();
  client?.clear();
  vi.clearAllMocks();
});

async function setup() {
  const calendars: Calendar[] = [1, 2].map(id => ({
    id,
    title: `calendar-${id}`,
    color: "blue",
    descriptionContentId: 0,
    archived: false,
    pinned: false,
    visible: true,
    orderIndex: id,
    groupId: null,
    createTime: 1,
    updateTime: 1,
    isInSystemGroup: false,
    eventCount: 0,
  }));
  const stored = new Map(calendars.map(calendar => [calendar.id, calendar]));
  const pending = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
  const onError = vi.fn();
  transport.list.mockImplementation(async () => [...stored.values()]);
  transport.update.mockImplementation(
    (patch: { id: number; visible: boolean }) =>
      new Promise<Calendar>((resolve, reject) => {
        pending.set(patch.id, {
          resolve: () => {
            const current = stored.get(patch.id);
            if (!current) throw new Error("日历不存在");
            const saved = { ...current, visible: patch.visible };
            stored.set(patch.id, saved);
            resolve(saved);
          },
          reject,
        });
      })
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["calendar", "calendars"], calendars);
  function Probe() {
    const { data = [] } = useCalendars();
    const visibility = useCalendarVisibility(onError);
    return (
      <CalendarFilterChips
        calendars={data}
        visibleIds={data.filter(calendar => calendar.visible).map(calendar => calendar.id)}
        onToggle={visibility.toggle}
        isUpdating={visibility.isUpdating}
      />
    );
  }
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
  const button = (id: number) => {
    const target = [...host.querySelectorAll("button")].find(
      button => button.textContent?.trim() === `calendar-${id}`
    );
    if (!target) throw new Error("日历开关不存在");
    return target;
  };
  return { pending, stored, onError, button };
}

it("同一日历提交期间禁用重复切换，保存后与数据库状态一致", async () => {
  const { button, pending, stored } = await setup();
  await act(async () => button(1).click());
  expect(button(1).disabled).toBe(true);
  await act(async () => button(1).click());
  expect(transport.update).toHaveBeenCalledOnce();
  await act(async () => pending.get(1)?.resolve());
  await act(async () => {
    await vi.waitFor(() => expect(button(1).disabled).toBe(false));
  });
  expect(stored.get(1)?.visible).toBe(false);
  expect(button(1).getAttribute("aria-pressed")).toBe("false");
});

it("不同日历并行保存即使反序返回也保留全部开关结果", async () => {
  const { button, pending, stored } = await setup();
  await act(async () => {
    button(1).click();
    button(2).click();
  });
  await act(async () => pending.get(2)?.resolve());
  await act(async () => pending.get(1)?.resolve());
  await act(async () => {
    await vi.waitFor(() => expect(button(1).disabled || button(2).disabled).toBe(false));
  });
  expect([...stored.values()].filter(calendar => calendar.visible)).toEqual([]);
  expect(button(1).getAttribute("aria-pressed")).toBe("false");
  expect(button(2).getAttribute("aria-pressed")).toBe("false");
});

it("切换失败后保留数据库值并允许安全重试", async () => {
  const { button, pending, onError } = await setup();
  await act(async () => button(1).click());
  await act(async () => pending.get(1)?.reject(new Error("offline")));
  await act(async () => {
    await vi.waitFor(() => expect(button(1).disabled).toBe(false));
  });
  expect(button(1).getAttribute("aria-pressed")).toBe("true");
  expect(onError).toHaveBeenCalledOnce();
  await act(async () => button(1).click());
  await act(async () => pending.get(1)?.resolve());
  await act(async () => {
    await vi.waitFor(() => expect(button(1).getAttribute("aria-pressed")).toBe("false"));
  });
});
