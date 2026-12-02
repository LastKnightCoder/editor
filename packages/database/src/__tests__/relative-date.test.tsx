import { Activity, act, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Database from "../Database";
import { DatabaseContext, type DatabaseStoreType } from "../DatabaseContext";
import { defineDatabaseExtension } from "../extensions";
import type { ColumnDef, DatabaseView, TableViewConfig } from "../types";

let root: Root;
let host: HTMLDivElement;
let store: DatabaseStoreType | null;
const getState = () => {
  if (!store) throw new Error("数据库探针尚未挂载");
  return store.getState();
};
function Probe() {
  store = useContext(DatabaseContext);
  return null;
}
const extensions = [
  defineDatabaseExtension({
    id: "test.date",
    create: () => ({
      views: [{ type: "test.date", name: "日期", icon: () => null, Component: Probe }],
    }),
  }),
];
const timestamp = (day: number) => new Date(2026, 11, day).getTime();
const columns: ColumnDef[] = [{ id: "d", title: "日期", type: "date" }];
const rows = [
  { id: "yesterday", d: { start: timestamp(2), end: null } },
  { id: "today", d: { start: timestamp(3), end: null } },
];
const config: TableViewConfig = {
  columnOrder: ["d"],
  rowOrder: ["yesterday", "today"],
  sorts: [],
  filters: {
    id: "root",
    type: "group",
    logic: "and",
    children: [
      {
        id: "c",
        type: "condition",
        fieldId: "d",
        operator: "是",
        value: { kind: "relative", preset: "today" },
      },
    ],
  },
};
const view: DatabaseView = { id: 1, name: "日期", type: "test.date", order: 0, config };
const render = (node: React.ReactNode) =>
  act(async () => {
    root.render(<DndProvider backend={HTML5Backend}>{node}</DndProvider>);
  });

beforeEach(() => {
  store = null;
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date(2026, 11, 2, 23, 50));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {
        return undefined;
      }
      unobserve() {
        return undefined;
      }
      disconnect() {
        return undefined;
      }
    }
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("跨过午夜静默更新行集，不保存配置也不改变撤销历史", async () => {
  const onDataChange = vi.fn();
  const onViewConfigChange = vi.fn();
  await render(
    <Database
      columns={columns}
      data={rows}
      views={[view]}
      activeViewId={1}
      viewConfig={config}
      extensions={extensions}
      onDataChange={onDataChange}
      onViewConfigChange={onViewConfigChange}
    />
  );
  expect(getState().projection.rowIds).toEqual(["yesterday"]);
  const before = getState();
  await act(async () => vi.advanceTimersByTime(601000));
  expect(getState().projection.rowIds).toEqual(["today"]);
  expect(getState().history).toBe(before.history);
  expect(getState().lastChange).toBe(before.lastChange);
  expect(onDataChange).not.toHaveBeenCalled();
  expect(onViewConfigChange).not.toHaveBeenCalled();
});

it("保活隐藏的数据库跨天恢复后立即更新行集", async () => {
  // PageHost 隐藏页面时清理 effect，但保留同一个 Store。
  const database = (
    <Database
      columns={columns}
      data={rows}
      views={[view]}
      activeViewId={1}
      viewConfig={config}
      extensions={extensions}
    />
  );
  await render(<Activity mode="visible">{database}</Activity>);
  expect(getState().projection.rowIds).toEqual(["yesterday"]);
  const before = store;
  await render(<Activity mode="hidden">{database}</Activity>);
  vi.setSystemTime(new Date(2026, 11, 3, 12));
  await render(<Activity mode="visible">{database}</Activity>);
  expect(store).toBe(before);
  expect(getState().projection.rowIds).toEqual(["today"]);
});

it("从绝对日期视图切到相对日期视图后开始预约跨天更新", async () => {
  const absolute = { ...config, filters: null };
  const second = { ...view, id: 2, config: absolute };
  await render(
    <Database
      columns={columns}
      data={rows}
      views={[view, second]}
      activeViewId={2}
      viewConfig={absolute}
      extensions={extensions}
    />
  );
  await act(async () => getState().setActiveViewId(1));
  expect(getState().projection.rowIds).toEqual(["yesterday"]);
  await act(async () => vi.advanceTimersByTime(601000));
  expect(getState().projection.rowIds).toEqual(["today"]);
});

it("休眠多天后回到前台重算一次，并继续预约下一天", async () => {
  await render(
    <Database
      columns={columns}
      data={rows}
      views={[view]}
      activeViewId={1}
      viewConfig={config}
      extensions={extensions}
    />
  );
  vi.setSystemTime(new Date(2026, 11, 6, 12));
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(getState().projection.rowIds).toEqual([]);
  const projection = getState().projection;
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(getState().projection).toBe(projection);
  await act(async () => vi.advanceTimersByTime(12 * 60 * 60 * 1000 + 1000));
  expect(getState().projection).not.toBe(projection);
  visibility.mockRestore();
});
