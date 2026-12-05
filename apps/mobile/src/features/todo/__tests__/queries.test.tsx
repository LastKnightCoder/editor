import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { TodoItem, TodoRecurrenceDay } from "../../../types";
import { useTodayRecurringCompletions } from "../queries";

const transport = vi.hoisted(() => ({ days: vi.fn() }));
vi.mock("../../../services/tauri", () => ({ todoGetRecurrenceDays: transport.days }));

let root: Root | undefined;
let host: HTMLDivElement;
let client: QueryClient;
afterEach(() => {
  if (root) act(() => root?.unmount());
  host?.remove();
  client?.clear();
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function mount() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 5, 23, 59, 59));
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  const items: TodoItem[] = [1, 2].map(id => ({
    id,
    groupId: 1,
    parentId: null,
    title: `task-${id}`,
    type: "recurring",
    isCompleted: false,
    isArchived: false,
    sortIndex: id,
    createTime: 1,
    updateTime: 1,
    priority: "none",
    tags: [],
    recurrence: {
      id,
      todoItemId: id,
      type: "daily",
      interval: 1,
      startDate: 0,
      excludeHolidays: false,
      createTime: 1,
      updateTime: 1,
    },
  }));
  const first = new Date(2026, 11, 5).getTime();
  transport.days.mockImplementation(async (ids: number[], date: number) =>
    Object.fromEntries(
      ids.map(id => [
        id,
        [
          {
            recurrenceId: id,
            scheduledDate: date,
            originalScheduledDate: date,
            completedAt: date === first ? 123 : null,
            skipped: false,
          } satisfies TodoRecurrenceDay,
        ],
      ])
    )
  );
  function Probe() {
    const query = useTodayRecurringCompletions(items);
    return (
      <output>
        {query.data
          ? `${query.data[1]?.completedAt ?? "open"}/${query.data[2]?.completedAt ?? "open"}`
          : "loading"}
      </output>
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
  await act(async () => {
    await vi.waitFor(() => expect(host.textContent).toBe("123/123"));
  });
}

it("持续停留跨过午夜后，两项任务都改读新一天的状态", async () => {
  await mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  await act(async () => {
    await vi.waitFor(() => expect(host.textContent).toBe("open/open"));
  });
  expect(transport.days).toHaveBeenLastCalledWith(
    [1, 2],
    new Date(2026, 11, 6).getTime(),
    new Date(2026, 11, 6).getTime(),
    expect.any(String)
  );
});

it("挂起期间跨日，恢复焦点后重新读取当天", async () => {
  await mount();
  await act(async () => {
    vi.setSystemTime(new Date(2026, 11, 7, 8));
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(host.textContent).toBe("open/open"));
  });
  expect(transport.days).toHaveBeenLastCalledWith(
    [1, 2],
    new Date(2026, 11, 7).getTime(),
    new Date(2026, 11, 7).getTime(),
    expect.any(String)
  );
});
