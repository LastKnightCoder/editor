// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Navigator } from "@/page/PageProvider";
import { useSearchStore } from "@/features/search/searchStore";
import { useSettingsStore } from "../settingsStore";
import { useShellStore } from "../shellStore";
import { useHistoryNavigation, WINDOW_HISTORY_NAVIGATE_CHANNEL } from "../useHistoryNavigation";

const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

vi.mock("@/electron", () => ({
  on: (channel: string, listener: (...args: unknown[]) => void) => {
    let set = listeners.get(channel);
    if (!set) {
      set = new Set();
      listeners.set(channel, set);
    }
    set.add(listener);
  },
  off: (channel: string, listener: (...args: unknown[]) => void) => {
    listeners.get(channel)?.delete(listener);
  },
}));

function emitIpc(channel: string, ...args: unknown[]) {
  for (const listener of listeners.get(channel) ?? []) listener({}, ...args);
}

function createNavigator(): Navigator {
  return {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    popToTop: vi.fn(),
    canBack: () => true,
    canForward: () => true,
    current: () => undefined,
  };
}

function Harness({ navigator }: { navigator: Navigator }) {
  useHistoryNavigation(navigator);
  return null;
}

describe("useHistoryNavigation", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    listeners.clear();
    useShellStore.setState({ assistExpanded: false });
    useSettingsStore.setState({ open: false });
    useSearchStore.setState({ open: false });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("鼠标侧键触发后退与前进、阻止默认事件，并在右栏放大时先收回右栏", async () => {
    const navigator = createNavigator();
    await act(async () => root.render(<Harness navigator={navigator} />));

    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 3 });
    const upBack = new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 3 });
    const aux = new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 3 });
    window.dispatchEvent(down);
    window.dispatchEvent(upBack);
    window.dispatchEvent(aux);

    expect(down.defaultPrevented).toBe(true);
    expect(upBack.defaultPrevented).toBe(true);
    expect(aux.defaultPrevented).toBe(true);
    expect(navigator.back).toHaveBeenCalledTimes(1);

    // 连续两次侧键点击均生效，不被误去重
    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 3 }));
    expect(navigator.back).toHaveBeenCalledTimes(2);

    // 右栏放大时，后退侧键先收回放大态而不退页
    useShellStore.setState({ assistExpanded: true });
    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 3 }));
    expect(useShellStore.getState().assistExpanded).toBe(false);
    expect(navigator.back).toHaveBeenCalledTimes(2);

    // 前进侧键（button 4）
    const upForward = new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 4 });
    window.dispatchEvent(upForward);
    expect(upForward.defaultPrevented).toBe(true);
    expect(navigator.forward).toHaveBeenCalledTimes(1);
  });

  it("Windows/Linux 下 DOM mouseup 与 app-command 跨源去重（双向顺序均只触发一次）", async () => {
    const navigator = createNavigator();
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    await act(async () => root.render(<Harness navigator={navigator} />));

    // 顺序 1：mouseup 先到，app-command 10ms 后到达
    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 3 }));
    now += 10;
    emitIpc(WINDOW_HISTORY_NAVIGATE_CHANNEL, "back");
    expect(navigator.back).toHaveBeenCalledTimes(1);

    // 超过去重窗口后，顺序 2：app-command 先到，mouseup 10ms 后到达
    now += 200;
    emitIpc(WINDOW_HISTORY_NAVIGATE_CHANNEL, "forward");
    now += 10;
    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 4 }));
    expect(navigator.forward).toHaveBeenCalledTimes(1);
  });

  it("打开设置页、命令面板或模态弹窗时不触发后台页面跳转", async () => {
    const navigator = createNavigator();
    await act(async () => root.render(<Harness navigator={navigator} />));

    useSettingsStore.setState({ open: true });
    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 3 }));
    expect(navigator.back).not.toHaveBeenCalled();

    useSettingsStore.setState({ open: false });
    useSearchStore.setState({ open: true });
    emitIpc(WINDOW_HISTORY_NAVIGATE_CHANNEL, "forward");
    expect(navigator.forward).not.toHaveBeenCalled();

    useSearchStore.setState({ open: false });
    const modal = document.createElement("div");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    try {
      window.dispatchEvent(
        new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 3 })
      );
      expect(navigator.back).not.toHaveBeenCalled();
    } finally {
      modal.remove();
    }
  });

  it("焦点在右栏 webview 内时 app-command 让位给网页自身历史", async () => {
    const navigator = createNavigator();
    await act(async () => root.render(<Harness navigator={navigator} />));

    const webview = document.createElement("webview");
    webview.tabIndex = 0;
    document.body.append(webview);
    webview.focus();
    try {
      emitIpc(WINDOW_HISTORY_NAVIGATE_CHANNEL, "back");
      expect(navigator.back).not.toHaveBeenCalled();
    } finally {
      webview.remove();
    }
  });
});
