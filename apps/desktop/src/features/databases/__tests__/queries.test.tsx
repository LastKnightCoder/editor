import { act, Activity } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DatabaseItem } from "@/types";

const transport = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const invoke = vi.fn();
  window.electron = {
    platform: "darwin",
    invoke,
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      const entries = listeners.get(channel) ?? new Set();
      entries.add(listener);
      listeners.set(channel, entries);
    },
    off: (channel: string, listener: (...args: unknown[]) => void) => {
      const entries = listeners.get(channel);
      entries?.delete(listener);
      if (!entries?.size) listeners.delete(channel);
    },
  } as unknown as ElectronAPI;
  return { invoke, listeners };
});

import { useDatabaseDetail, useDatabasesSnapshot } from "../queries";
import useSettingStore from "@/stores/useSettingStore";
import { rememberDatabaseConnection } from "@/services/command-context";
import { useItemUpdateListener } from "@/hooks/useItemUpdateListener";

vi.mock("@/commands", () => ({
  getCardById: vi.fn(),
  findOneArticle: vi.fn(),
  getProjectItemById: vi.fn(),
  getContentById: vi.fn(),
}));

const item: DatabaseItem = {
  id: 22,
  dataTableId: 1,
  title: "待删除",
  desc: [],
  archived: false,
  pinned: false,
  createTime: 1,
  updateTime: 1,
};
const previousSetting = useSettingStore.getState().setting;
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let deleted: boolean;

function Probe() {
  const { item } = useDatabaseDetail(22);
  const { items } = useDatabasesSnapshot();
  return (
    <div data-item={item?.id ?? "missing"} data-items={items.map(item => item.id).join(",")} />
  );
}

function WindowListeners() {
  useItemUpdateListener();
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  useSettingStore.setState({
    setting: { ...previousSetting, database: { ...previousSetting.database, active: "review.db" } },
  });
  transport.listeners.clear();
  rememberDatabaseConnection({ databaseName: "review.db", connectionId: "review-connection" });
  deleted = false;
  transport.invoke
    .mockReset()
    .mockImplementation(async channel =>
      channel === "database-item:get"
        ? deleted
          ? null
          : item
        : channel === "database-item:list"
          ? deleted
            ? []
            : [item]
          : undefined
    );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  expect(transport.listeners.size).toBe(0);
  host.remove();
  client.clear();
  vi.useRealTimers();
  useSettingStore.setState({ setting: previousSetting });
});

async function render(mode: "visible" | "hidden" = "visible") {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <WindowListeners />
        <Activity mode={mode}>
          <Probe />
        </Activity>
      </QueryClientProvider>
    )
  );
  await act(async () => vi.advanceTimersByTimeAsync(1));
}

async function mount() {
  await render();
  expect(host.firstElementChild?.getAttribute("data-item")).toBe("22");
}

async function notify(databaseName: string) {
  await act(async () => {
    for (const listener of transport.listeners.get("query-database:changed") ?? [])
      listener(null, { databaseName, tableId: 1, deletedItemId: 22 });
    await vi.advanceTimersByTimeAsync(1);
  });
}

it("删除通知清除详情并刷新列表，迟到的旧读取不能恢复删除对象", async () => {
  await mount();
  let complete: (value: DatabaseItem) => void = () => {
    throw new Error("读取尚未开始");
  };
  transport.invoke.mockImplementationOnce(
    () =>
      new Promise<DatabaseItem>(resolve => {
        complete = resolve;
      })
  );
  act(() => {
    void client.invalidateQueries({ queryKey: ["databases", "detail", 22] });
  });
  deleted = true;
  await notify("review.db");
  await act(async () => complete(item));
  expect(host.firstElementChild?.getAttribute("data-items")).toBe("");
  expect(host.firstElementChild?.getAttribute("data-item")).toBe("missing");
  expect(client.getQueryData(["databases", "detail", 22])).toBeNull();
});

it("其他资料库的同号删除不会清除当前详情", async () => {
  await mount();
  await notify("other.db");
  expect(host.firstElementChild?.getAttribute("data-item")).toBe("22");
  expect(host.firstElementChild?.getAttribute("data-items")).toBe("22");
});

it("详情隐藏期间被删除，恢复页面时不能复用仍在保鲜期的旧缓存", async () => {
  await mount();
  await render("hidden");
  deleted = true;
  await notify("review.db");
  await render();
  expect(host.firstElementChild?.getAttribute("data-item")).toBe("missing");
  expect(host.firstElementChild?.getAttribute("data-items")).toBe("");
});

it("列表首次读取尚未完成时删除，迟到的列表不能重新带回删除条目", async () => {
  const invoke = transport.invoke.getMockImplementation();
  if (!invoke) throw new Error("传输尚未初始化");
  let complete: (value: DatabaseItem[]) => void = () => {
    throw new Error("读取尚未开始");
  };
  let pending = true;
  transport.invoke.mockImplementation((channel, ...args) => {
    if (channel === "database-item:list" && pending) {
      pending = false;
      return new Promise<DatabaseItem[]>(resolve => {
        complete = resolve;
      });
    }
    return invoke(channel, ...args);
  });
  await mount();
  deleted = true;
  await notify("review.db");
  await act(async () => complete([item]));
  expect(client.getQueryData(["databases", "list"])).toEqual([]);
});
