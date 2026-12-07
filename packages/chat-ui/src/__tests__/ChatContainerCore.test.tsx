import { act, forwardRef, useImperativeHandle, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createI18nRuntime, createLocaleStore } from "@tau/i18n";
import { I18nRuntimeProvider } from "@tau/i18n/react";
import type { ChatInputAreaHandle } from "@tau/shared";
import ChatContainerCore, {
  type ChatContainerCoreHandle,
  type ChatContainerCoreInputRendererParams,
  type ChatContainerCoreProps,
} from "../ChatContainerCore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const InputBoundary = forwardRef<
  ChatInputAreaHandle,
  ChatContainerCoreInputRendererParams["inputProps"]
>((props, ref) => {
  const [draft, setDraft] = useState("");
  useImperativeHandle(ref, () => ({
    getValue: () => (draft ? [{ type: "text", text: draft }] : []),
    clear: () => setDraft(""),
    setValue: setDraft,
    focusEnd: () => undefined,
  }));
  return (
    <>
      <textarea
        value={draft}
        onChange={event => setDraft(event.target.value)}
        placeholder={props.placeholder}
        data-model={props.currentModelName}
      />
      <button onClick={props.onPressEnter} disabled={!props.contentEditable} />
    </>
  );
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const inputRenderer = ({ chatInputRef, inputProps }: ChatContainerCoreInputRendererParams) => (
  <InputBoundary ref={chatInputRef} {...inputProps} />
);
const base: ChatContainerCoreProps = {
  isConnected: true,
  messages: [],
  isLoading: false,
  renderMessage: () => null,
  renderChatInputArea: inputRenderer,
};

it("换语保留输入实例、草稿选区与发送载荷，显式空字符串继续覆盖默认值", async () => {
  const source = createLocaleStore("zh-CN");
  const runtime = createI18nRuntime({ localeSource: source });
  const send = vi.fn();
  const userSend = vi.fn();
  const render = (props: Partial<ChatContainerCoreProps> = {}) =>
    root.render(
      <I18nRuntimeProvider runtime={runtime}>
        <ChatContainerCore {...base} onSendMessageContent={send} onUserSend={userSend} {...props} />
      </I18nRuntimeProvider>
    );
  await act(async () => render());
  const input = container.querySelector("textarea");
  if (!input) throw new Error("missing input boundary");
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (!setValue) throw new Error("missing native textarea setter");
  await act(async () => {
    setValue.call(input, "用户原文与 :tool[id] 协议");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  input.focus();
  input.setSelectionRange(2, 6);
  const placeholder = input.placeholder;
  for (const locale of ["en-US", "zh-TW"] as const) {
    await act(async () => source.setLocale(locale));
    expect(container.querySelector("textarea")).toBe(input);
    expect(input.value).toBe("用户原文与 :tool[id] 协议");
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 6]);
    expect(document.activeElement).toBe(input);
    expect(send).not.toHaveBeenCalled();
    expect(userSend).not.toHaveBeenCalled();
  }
  expect(input.placeholder).not.toBe(placeholder);
  await act(async () => render({ placeholder: "", currentModelName: "" }));
  expect(input.placeholder).toBe("");
  expect(input.dataset.model).toBe("");
  await act(async () => source.setLocale("en-US"));
  expect(input.placeholder).toBe("");
  expect(input.dataset.model).toBe("");
  await act(async () => container.querySelector("button")?.click());
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith([{ type: "text", text: "用户原文与 :tool[id] 协议" }]);
  expect(userSend).toHaveBeenCalledTimes(1);
  expect(input.value).toBe("");
  runtime.dispose();
});

it("换语不重启连接延时，连接恢复只切换展示", async () => {
  vi.useFakeTimers();
  const source = createLocaleStore("zh-CN");
  const runtime = createI18nRuntime({ localeSource: source });
  const send = vi.fn();
  const render = (isConnected: boolean) =>
    root.render(
      <I18nRuntimeProvider runtime={runtime}>
        <ChatContainerCore
          {...base}
          isConnected={isConnected}
          showConnectingDelayMs={800}
          onSendMessageContent={send}
        />
      </I18nRuntimeProvider>
    );
  await act(async () => render(false));
  await act(async () => vi.advanceTimersByTime(500));
  expect(container.childElementCount).toBe(0);
  await act(async () => source.setLocale("en-US"));
  await act(async () => vi.advanceTimersByTime(300));
  expect(container.childElementCount).toBeGreaterThan(0);
  expect(container.querySelector("textarea")).toBeNull();
  await act(async () => render(true));
  expect(container.querySelector("textarea")).not.toBeNull();
  expect(send).not.toHaveBeenCalled();
  runtime.dispose();
});

it("只有宿主待发附件时允许空输入提交，普通空输入仍拦截", async () => {
  const send = vi.fn();
  const render = (hasExternalContent: boolean) =>
    root.render(
      <ChatContainerCore
        {...base}
        hasExternalContent={hasExternalContent}
        onSendMessageContent={send}
      />
    );
  await act(async () => render(false));
  await act(async () => container.querySelector("button")?.click());
  expect(send).not.toHaveBeenCalled();
  await act(async () => render(true));
  await act(async () => container.querySelector("button")?.click());
  expect(send).toHaveBeenCalledWith([]);
});

function createVirtualChat() {
  vi.useFakeTimers();
  const dimensions = { width: 600, height: 160 };
  const handle = { current: null as ChatContainerCoreHandle | null };
  let viewport: HTMLDivElement | null = null;
  const messages = Array.from({ length: 100 }, (_, index) => ({
    id: `message-${index}`,
    role: "assistant" as const,
    content: String(index),
    timestamp: index,
  }));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
    return new DOMRect(0, 0, dimensions.width, dimensions.height);
  });
  const scrollTo = vi.fn((options?: ScrollToOptions | number) => {
    if (!viewport || typeof options !== "object") return;
    const element = viewport;
    const next = Math.max(
      0,
      Math.min(options.top ?? 0, element.scrollHeight - element.clientHeight)
    );
    if (next === element.scrollTop) return;
    element.scrollTop = next;
    window.setTimeout(() => element.dispatchEvent(new Event("scroll")), 0);
  });
  const setViewport = (element: HTMLDivElement | null) => {
    viewport = element;
    if (!element) return;
    Object.defineProperties(element, {
      offsetHeight: { configurable: true, value: 400 },
      clientHeight: { configurable: true, value: 400 },
      scrollHeight: {
        configurable: true,
        get: () =>
          element.firstElementChild instanceof HTMLElement
            ? Number.parseFloat(element.firstElementChild.style.height) || 0
            : 0,
      },
    });
    element.scrollTo = scrollTo;
  };
  return {
    dimensions,
    handle,
    scrollTo,
    get viewport() {
      if (!viewport) throw new Error("missing message viewport");
      return viewport;
    },
    render: () =>
      root.render(
        <ChatContainerCore
          {...base}
          ref={handle}
          messagesContainerRef={setViewport}
          messages={messages}
          renderMessage={({ message }) => <span data-message={message.id} />}
        />
      ),
  };
}

it("暂时测不到消息尺寸时保留虚拟布局，恢复后仍可定位历史消息", async () => {
  // 隐藏消息不能被当作零高度，否则列表会连续扩大渲染范围。
  const chat = createVirtualChat();
  chat.dimensions.width = 0;
  chat.dimensions.height = 0;
  await act(async () => chat.render());
  expect(container.querySelector('[data-message="message-99"]')).toBeNull();

  chat.dimensions.width = 600;
  chat.dimensions.height = 160;
  await act(async () => {
    chat.handle.current?.scrollToIndex(50);
    vi.advanceTimersByTime(0);
  });
  expect(container.querySelector('[data-message="message-50"]')).not.toBeNull();
});

it("自动滚动到达底部后停止重复请求，用户阅读历史时取消待执行的贴底", async () => {
  const chat = createVirtualChat();
  await act(async () => chat.render());
  chat.scrollTo.mockClear();

  await act(async () => {
    chat.handle.current?.scrollToBottom();
    chat.handle.current?.scrollToBottom();
    vi.advanceTimersToNextFrame();
    vi.advanceTimersByTime(0);
  });
  expect(chat.viewport.scrollTop).toBe(chat.viewport.scrollHeight - chat.viewport.clientHeight);
  const settledCalls = chat.scrollTo.mock.calls.length;
  await act(async () => {
    chat.handle.current?.scrollToBottom();
    vi.advanceTimersByTime(200);
  });
  expect(chat.scrollTo.mock.calls.length).toBe(settledCalls);

  await act(async () => {
    chat.viewport.scrollTop = 0;
    chat.handle.current?.scrollToBottom();
    chat.viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
    vi.advanceTimersByTime(200);
  });
  expect(chat.viewport.scrollTop).toBe(0);

  await act(async () => {
    chat.handle.current?.scrollToBottom();
    chat.handle.current?.scrollToIndex(50);
    vi.advanceTimersByTime(200);
  });
  expect(container.querySelector('[data-message="message-50"]')).not.toBeNull();
  expect(chat.viewport.scrollTop).toBeLessThan(
    chat.viewport.scrollHeight - chat.viewport.clientHeight
  );

  await act(async () => {
    chat.handle.current?.scrollToBottom();
    root.unmount();
  });
  const unmountedCalls = chat.scrollTo.mock.calls.length;
  await act(async () => vi.advanceTimersByTime(200));
  expect(chat.scrollTo.mock.calls.length).toBe(unmountedCalls);
});
