import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { useMemoizedFn } from "ahooks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Role } from "@/constants";
import { useChatEntryLocation } from "../../useChatEntryLocation";
import { useChatScrolling } from "../useChatScrolling";

type Options = Parameters<typeof useChatScrolling>[0];
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let options: Options;

const messages = (count: number): Options["visibleMessages"] =>
  Array.from({ length: count }, (_, index) => ({
    clientId: `message-${index}`,
    piEntryIds: [`entry-${index}`],
    role: Role.Assistant,
    content: `回复 ${index}`,
  }));

function Probe({ value }: { value: Options }) {
  const scrolling = useChatScrolling(value);
  const current = useRef(value);
  current.current = value;
  const setViewport = useMemoizedFn((node: HTMLDivElement | null) => {
    if (node) {
      // jsdom 不布局：只替代视口几何，滚动决策、用户暂停与引用定位均走真实 hook。
      Object.defineProperties(node, {
        clientHeight: { configurable: true, value: 200 },
        scrollHeight: {
          configurable: true,
          get: () => current.current.visibleMessages.length * 100,
        },
      });
      node.getBoundingClientRect = () => new DOMRect(0, 0, 600, 200);
    }
    scrolling.setMessagesContainer(node);
  });
  useChatEntryLocation({
    sessionKey: value.currentChat.id,
    entry: value.entry,
    ready: value.transcriptReady,
    visible: value.isVisible,
    busy: value.sendLoading,
    messages: value.visibleMessages,
    findBranch: async () => null,
    scrollTo: index => {
      scrolling.setAutoScrollEnabled(false);
      value.coreRef.current?.scrollToIndex(index, { align: "start" });
    },
    onElsewhere: () => undefined,
    onError: error => {
      throw error;
    },
  });
  return (
    <div ref={setViewport}>
      {value.visibleMessages.map((message, index) => (
        <div
          key={message.clientId}
          data-virtual-message-item
          data-index={index}
          data-message-id={message.clientId}
          ref={node => {
            if (node) {
              node.getBoundingClientRect = () =>
                new DOMRect(0, index * 100 - (value.messagesRef.current?.scrollTop ?? 0), 600, 100);
            }
          }}
        />
      ))}
    </div>
  );
}

function initialize(chatId: string = crypto.randomUUID()) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const currentChat = {
    id: chatId,
    title: "对话",
    createTime: 1,
    updateTime: 1,
    sessionFile: `${chatId}.jsonl`,
    messages: [],
  };
  const messagesRef: Options["messagesRef"] = { current: null };
  const moveTo = (offset: number) => {
    const node = messagesRef.current;
    if (!node) return;
    node.scrollTop = Math.max(0, Math.min(offset, node.scrollHeight - node.clientHeight));
    node.dispatchEvent(new Event("scroll"));
  };
  options = {
    currentChat,
    actualChatRef: { current: currentChat },
    messagesRef,
    // 虚拟列表是几何边界：固定行高使断言直接对应阅读位置。
    coreRef: {
      current: {
        scrollToBottom: () => moveTo(messagesRef.current?.scrollHeight ?? 0),
        scrollToOffset: moveTo,
        scrollToItemOffset: (index, offset) => moveTo(index * 100 + offset),
        scrollToIndex: index => moveTo(index * 100),
      },
    },
    chatScope: "main-chat",
    transcriptReady: false,
    isVisible: true,
    preserveScrollPosition: false,
    visibleMessages: [],
    sendLoading: false,
    lastVisibleMessageRole: undefined,
    hasRestoredScrollPositionRef: { current: false },
    isRestoringScrollPositionRef: { current: false },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  initialize();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

async function render(patch: Partial<Options> = {}) {
  options = { ...options, ...patch };
  options.currentChat = { ...options.currentChat, messages: options.visibleMessages };
  options.actualChatRef.current = options.currentChat;
  options.lastVisibleMessageRole = options.visibleMessages.at(-1)?.role;
  await act(async () => root.render(<Probe value={options} />));
}

const advance = (milliseconds: number) => act(async () => vi.advanceTimersByTime(milliseconds));
const viewport = () => {
  const node = options.messagesRef.current;
  if (!node) throw new Error("消息视口尚未挂载");
  return node;
};
const readEarlier = async (offset: number) => {
  await act(async () => {
    viewport().dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
    viewport().scrollTop = offset;
    viewport().dispatchEvent(new Event("scroll"));
  });
};

it("历史消息就绪后才首次贴底，加载耗时不会提前消耗初始化", async () => {
  // 回归：空投影时标记已恢复，随后真正历史加载完却一直停在顶部。
  await render();
  await advance(500);
  await render({ visibleMessages: messages(10) });
  await advance(200);
  expect(viewport().scrollTop).toBe(0);
  await readEarlier(0);
  await render({ transcriptReady: true });
  await advance(200);
  expect(viewport().scrollTop).toBe(800);
});

it("待贴底期间消息变化取消旧任务后仍会完成首次贴底", async () => {
  await render({ visibleMessages: messages(10), transcriptReady: true });
  await readEarlier(0);
  await advance(50);
  await render({ visibleMessages: messages(11) });
  await advance(200);
  expect(viewport().scrollTop).toBe(900);
});

it("切换到消息数相同的对话时重新贴底，之后用户向上阅读不会被新消息拉回", async () => {
  await render({ visibleMessages: messages(10), transcriptReady: true });
  await advance(200);
  await readEarlier(250);
  options.hasRestoredScrollPositionRef.current = false;
  await render({ currentChat: { ...options.currentChat, id: "another-chat" } });
  await advance(200);
  expect(viewport().scrollTop).toBe(800);
  await readEarlier(250);
  await render({ visibleMessages: messages(11) });
  await advance(200);
  expect(viewport().scrollTop).toBe(250);
});

it("隐藏时不消耗首次贴底，显示后仍会定位到最新消息", async () => {
  await render({ visibleMessages: messages(10), transcriptReady: true, isVisible: false });
  await advance(200);
  expect(viewport().scrollTop).toBe(0);
  await render({ isVisible: true });
  await advance(200);
  expect(viewport().scrollTop).toBe(800);
});

it("引用等待历史就绪后定位，消费引用后新增消息也保留阅读位置", async () => {
  await render({ entry: "entry-2" });
  await advance(200);
  await render({ visibleMessages: messages(10), transcriptReady: true });
  await advance(200);
  expect(viewport().scrollTop).toBe(200);
  await render({ entry: undefined, visibleMessages: messages(11) });
  await advance(200);
  expect(viewport().scrollTop).toBe(200);
});

it("引用定位会取消尚未结束的多帧贴底", async () => {
  await render({ visibleMessages: messages(10), transcriptReady: true });
  await advance(100);
  await render({ entry: "entry-2" });
  await advance(200);
  expect(viewport().scrollTop).toBe(200);
});

it("重开侧栏时等待历史再恢复缓存锚点，不让加载中的空列表删除阅读位置", async () => {
  await render({
    visibleMessages: messages(10),
    transcriptReady: true,
    preserveScrollPosition: true,
  });
  await advance(200);
  await readEarlier(250);
  const chatId = options.currentChat.id;
  await act(async () => root.unmount());
  host.remove();
  initialize(chatId);
  await render({ preserveScrollPosition: true });
  await advance(200);
  await render({ visibleMessages: messages(10), transcriptReady: true });
  await advance(200);
  expect(viewport().scrollTop).toBe(250);
});
