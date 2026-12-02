import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useShellStore } from "../shellStore";
import useSettingStore from "@/stores/useSettingStore";
import { queryClient } from "@/queryClient";

const ORDER = {
  groups: ["knowledge", "daily", "plugin:inactive:group"],
  items: { daily: ["todos", "plugin:inactive:item", "home"] },
};
function persistedKey(): string {
  const name = useShellStore.persist.getOptions().name;
  if (!name) throw new Error("壳层偏好缺少持久化位置");
  return name;
}
const storageKey = persistedKey();
const initial = useShellStore.getState();
let originalStorage: string | null;

beforeEach(() => {
  originalStorage = localStorage.getItem(storageKey);
  useShellStore.getState().setSidebarOrder(null);
});
afterEach(() => {
  useShellStore.setState(initial);
  if (originalStorage === null) localStorage.removeItem(storageKey);
  else localStorage.setItem(storageKey, originalStorage);
  vi.restoreAllMocks();
});

it("切换资料库和清空工作区查询不改变顺序，重启恢复仍保留幽灵项", async () => {
  useShellStore.getState().setSidebarOrder(ORDER);
  const before = useSettingStore.getState().setting;
  try {
    useSettingStore.setState({
      setting: { ...before, database: { ...before.database, active: "another-library.db" } },
    });
    queryClient.getQueryCache().clear();
    expect(useShellStore.getState().sidebarOrder).toEqual(ORDER);
    const stored = localStorage.getItem(storageKey);
    if (!stored) throw new Error("本机排序未持久化");
    useShellStore.setState({ sidebarOrder: null });
    localStorage.setItem(storageKey, stored);
    await useShellStore.persist.rehydrate();
    expect(useShellStore.getState().sidebarOrder).toEqual(ORDER);
  } finally {
    useSettingStore.setState({ setting: before });
  }
});

it("连续设置采用最后一次顺序，恢复默认会删除持久化顺序且不影响折叠偏好", async () => {
  const store = useShellStore.getState();
  store.toggleNavSection("example");
  const folded = useShellStore.getState().navSectionCollapsed;
  store.setSidebarOrder(ORDER);
  const latest = { groups: ["daily", "knowledge"], items: { daily: ["home", "todos"] } };
  store.setSidebarOrder(latest);
  await useShellStore.persist.rehydrate();
  expect(useShellStore.getState().sidebarOrder).toEqual(latest);
  store.setSidebarOrder(null);
  const persisted = JSON.parse(localStorage.getItem(storageKey) ?? "null");
  expect(Object.hasOwn(persisted.state, "sidebarOrder")).toBe(false);
  await useShellStore.persist.rehydrate();
  expect(useShellStore.getState().sidebarOrder).toBeNull();
  expect(useShellStore.getState().navSectionCollapsed).toEqual(folded);
});

it("损坏的本机顺序回默认值，非法写入不改变当前有效顺序", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  useShellStore.getState().setSidebarOrder(ORDER);
  const invalid = { groups: [], items: Object.fromEntries([["__proto__", ["home"]]]) };
  expect(() => useShellStore.getState().setSidebarOrder(invalid)).toThrow();
  expect(useShellStore.getState().sidebarOrder).toEqual(ORDER);
  const persisted = JSON.parse(localStorage.getItem(storageKey) ?? "null");
  persisted.state.sidebarOrder = invalid;
  localStorage.setItem(storageKey, JSON.stringify(persisted));
  await useShellStore.persist.rehydrate();
  expect(useShellStore.getState().sidebarOrder).toBeNull();
  expect(warn).toHaveBeenCalled();
});
