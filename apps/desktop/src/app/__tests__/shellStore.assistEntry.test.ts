import { afterEach, expect, it, vi } from "vitest";
import { useShellStore } from "../shellStore";

const initial = useShellStore.getState();
const storageKey = useShellStore.persist.getOptions().name;
const originalStorage = storageKey ? localStorage.getItem(storageKey) : null;

afterEach(() => {
  useShellStore.setState(initial);
  if (storageKey) {
    if (originalStorage === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, originalStorage);
  }
});

it("重复回写相同标题和参数不通知订阅者，已关闭项的迟到回写不改变状态", () => {
  const store = useShellStore.getState();
  const params = { kind: "card", id: 1 };
  store.showAssist("content", { view: "content", params, label: "笔记" });
  const entry = useShellStore.getState().assistStack[0];
  const notified = vi.fn();
  const unsubscribe = useShellStore.subscribe(notified);
  try {
    // 标题回写曾形成状态通知 → 重渲染 → 再次回写的循环，导致 React #185。
    store.updateAssistEntry(entry.key, { label: "笔记" });
    store.updateAssistEntry(entry.key, { params });
    store.updateAssistEntry(entry.key, {});
    expect(notified).not.toHaveBeenCalled();

    store.hideAssist();
    notified.mockClear();
    store.updateAssistEntry(entry.key, { label: "迟到标题" });
    expect(notified).not.toHaveBeenCalled();
    expect(useShellStore.getState().assistStack).toEqual([]);
  } finally {
    unsubscribe();
  }
});

it("回写被盖住项的标题和参数保留栈顶、返回目标身份与放大状态", async () => {
  const store = useShellStore.getState();
  store.showAssist("web", {
    view: "web",
    params: { url: "https://example.test/start" },
    label: "原网页",
  });
  const original = useShellStore.getState().assistStack[0];
  await store.pushAssist([{ view: "chat" }]);
  store.setAssistExpanded(true);
  const top = useShellStore.getState().assistStack[1];

  store.updateAssistEntry(original.key, {
    label: "跳转后的网页",
    params: { url: "https://example.test/next" },
  });
  const state = useShellStore.getState();
  expect(state.assistStack).toEqual([
    {
      ...original,
      label: "跳转后的网页",
      params: { url: "https://example.test/next" },
    },
    top,
  ]);
  expect(state.assistView).toBe(top.view);
  expect(state.assistExpanded).toBe(true);

  store.backAssist(original.key);
  expect(useShellStore.getState().assistStack).toEqual([state.assistStack[0]]);
});

it("显式清空标题或参数仍作为有效更新通知订阅者", () => {
  const store = useShellStore.getState();
  store.showAssist("web", { view: "web", params: { url: "https://example.test" }, label: "网页" });
  const entry = useShellStore.getState().assistStack[0];
  const notified = vi.fn();
  const unsubscribe = useShellStore.subscribe(notified);
  try {
    store.updateAssistEntry(entry.key, { label: undefined });
    expect(useShellStore.getState().assistStack[0]).toMatchObject({
      label: undefined,
      params: entry.params,
    });
    store.updateAssistEntry(entry.key, { params: undefined });
    expect(useShellStore.getState().assistStack[0]).toMatchObject({
      label: undefined,
      params: undefined,
    });
    expect(notified).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
  }
});
