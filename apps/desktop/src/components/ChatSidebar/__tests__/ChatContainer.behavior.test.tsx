/**
 * ChatContainer 拆分前的行为护栏：锁定发送流水线、待发送队列、停止、编辑重发、
 * 草稿登记与失败恢复这些「拆分后必须不变」的状态机。
 *
 * mock 边界只到两处：
 * - 传输层（window.electron 假桥：invoke 按通道分发、on/off 收集监听供测试注入事件）；
 * - UI 外壳桩（@tau/chat-ui 的 ChatContainerCore、MessageItem、ChatInputArea——
 *   只替换渲染，回调与 ref 句柄按真实 props 接线）。
 * store、piChatRuntime、piChatSessionManager、commands 全部走真实实现，断言落在
 * store 状态 / IPC 通道与载荷 / runtime 队列 / 对宿主的回调上。
 */
import type { MessageContentItem } from "@tau/shared";
import { act, type ReactNode } from "react";
import { OPENAI_IMAGE_RENDERER_KEY } from "@/tools/openaiImageTools";
import OpenAIImageResultRenderer from "@/tool-call-renderers/OpenAIImageResultRenderer";
import { toolActivityTranslator } from "@/tool-call-renderers/activity.i18n";
import { toast } from "@tau/ui";
import { desktopLocaleSource } from "@/app/i18n/runtime";
import { RightChatPanel } from "@/components/RightChatSidebar";
import { PageProvider } from "@/page/PageProvider";
import { registerPageMeta } from "@/page/core/pageMeta";
import { ChatShortcuts } from "@/app/ChatShortcuts";
import {
  useActivePageChatContext,
  openChatWithQuote,
  getPendingChatQuote,
  resetActivePageChatContexts,
  type ActivePageChatContext,
} from "@/services/active-page-chat-context";
import { useShellStore } from "@/app/shellStore";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => {
  type Handler = (...args: any[]) => unknown;
  const calls: Array<{ channel: string; args: any[] }> = [];
  const overrides = new Map<string, Handler>();
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const defaults = new Map<string, Handler>([
    ["module-init:init-module", () => ({ success: true })],
    // piSessionCreate 把 sessionId 放在首参对象里；宿主回传会话文件名供草稿登记
    [
      "pi-session:create",
      (input: any) => ({ ok: true, sessionFile: `f_${input.piSessionId}.jsonl` }),
    ],
    ["pi-session:prompt", () => ({ ok: true })],
    ["pi-session:abort", () => ({ ok: true })],
    ["pi-session:steer", () => ({ ok: true })],
    ["pi-session:set-system-prompt", () => ({ ok: true })],
    ["pi-session:set-active-tools", () => ({ ok: true })],
    // 重载恢复：找不到宿主会话，restoreSession 空转
    ["pi-session:find-by-scope", () => ({ ok: false })],
    ["pi-session:interactions", () => ({ ok: true, snapshots: [] })],
    ["pi-session:transcript", () => ({ ok: true, messages: [] })],
    ["pi-session:tree", () => ({ ok: true, nodes: [] })],
    ["pi-ai:thinking-levels", () => ({ ok: true, levels: [] })],
    ["pi-subagents:list", () => ({ revision: 0, agents: [] })],
    ["skill:list", () => []],
    ["chat-session:update", () => null],
    [
      "chat-session:create",
      (input: any) => ({
        id: input.id,
        scope: input.scope,
        domainRef: input.domainRef ?? null,
        sessionFile: input.sessionFile,
        cwd: input.cwd ?? "",
        title: input.title ?? "新对话",
        titleDirty: input.titleDirty ?? false,
        createTime: 1,
        updateTime: 1,
        messageCount: input.messageCount ?? 0,
        groupId: input.groupId ?? null,
        archived: false,
        orderNum: null,
      }),
    ],
  ]);
  window.electron = {
    platform: "darwin",
    invoke: (channel: string, ...args: any[]) => {
      calls.push({ channel, args });
      const handler = overrides.get(channel) ?? defaults.get(channel);
      return Promise.resolve(handler ? handler(...args) : { ok: true });
    },
    on: (channel: string, listener: (...args: any[]) => void) => {
      let set = listeners.get(channel);
      if (!set) listeners.set(channel, (set = new Set()));
      set.add(listener);
    },
    off: (channel: string, listener: (...args: any[]) => void) => {
      listeners.get(channel)?.delete(listener);
    },
    send: () => {},
  } as unknown as ElectronAPI;
  return {
    calls,
    overrides,
    emit: (channel: string, ...payload: any[]) => {
      listeners.get(channel)?.forEach(listener => listener(undefined, ...payload));
    },
    reset: () => {
      calls.length = 0;
      overrides.clear();
    },
  };
});

/* ChatContainerCore 桩：不渲染虚拟列表，但按真实协议调用 render* 回调与 ref，
   并把最新 props 暴露给测试（isLoading/error/queuedMessageCount/onStopGeneration） */
const coreShell = vi.hoisted(() => ({ props: null as any }));
const terminalConnections = vi.hoisted(() => new Set<string>());
vi.mock("@/services/piTerminal", () => ({
  connectPiTerminal: (_element: HTMLElement, sessionId: string) => {
    terminalConnections.add(sessionId);
    return { dispose: () => terminalConnections.delete(sessionId) };
  },
}));
vi.mock("@tau/chat-ui", async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  const React = await import("react");
  const CoreStub = React.forwardRef(function ChatContainerCoreStub(props: any, ref: any) {
    React.useImperativeHandle(
      ref,
      () => ({
        scrollToBottom: () => {},
        scrollToOffset: () => {},
        scrollToItemOffset: () => {},
        scrollToIndex: () => {},
      }),
      []
    );
    coreShell.props = props;
    const inputNode = props.renderChatInputArea
      ? props.renderChatInputArea({
          chatInputRef: props.inputRef,
          inputProps: { placeholder: "" },
        })
      : null;
    return React.createElement(
      "div",
      null,
      props.renderStatusBanner?.({ retryStatus: props.retryStatus, error: props.error }) ?? null,
      ...(props.messages ?? []).map((message: any, index: number) =>
        React.createElement(
          "div",
          { key: `stub-message-${index}` },
          props.renderMessage({ message, messageIndex: index })
        )
      ),
      props.renderInputWrapper
        ? React.createElement("div", { key: "stub-input" }, props.renderInputWrapper(inputNode))
        : null
    );
  });
  return { ...actual, ChatContainerCore: CoreStub };
});

/* ChatInputArea 桩：实现 ChatInputAreaHandle 协议（getValue/setValue/clear），测试经
   inputRef 读取输入框状态；onSteer 出现与否由组件的 canSteerNow 决定（桩只接线） */
const inputShell = vi.hoisted(() => ({
  native: false,
  state: null as null | {
    text: string;
    clears: number;
    setValues: string[];
    attachments: MessageContentItem[];
    revision: number;
  },
}));
vi.mock("@/components/ChatInputArea", async () => {
  const React = await import("react");
  const InputStub = React.forwardRef(function ChatInputAreaStub(_props: any, ref: any) {
    const state = React.useRef({
      text: "",
      clears: 0,
      setValues: [] as string[],
      attachments: [] as MessageContentItem[],
      revision: 0,
    });
    const field = React.useRef<HTMLTextAreaElement | null>(null);
    inputShell.state = state.current;
    React.useImperativeHandle(ref, () => ({
      getValue: () => [
        ...state.current.attachments,
        ...(state.current.text ? [{ type: "text" as const, text: state.current.text }] : []),
      ],
      getEditRevision: () => state.current.revision,
      setContent: (content: MessageContentItem[]) => {
        state.current.revision += 1;
        state.current.text = content
          .filter(item => item.type === "text")
          .map(item => item.text)
          .join("\n");
        state.current.attachments = content.filter(item => item.type !== "text");
        if (field.current) field.current.value = state.current.text;
      },
      setValue: (value: string) => {
        state.current.text = value;
        state.current.revision += 1;
        state.current.setValues.push(value);
        if (field.current) field.current.value = value;
      },
      clear: () => {
        state.current.text = "";
        state.current.attachments = [];
        state.current.clears += 1;
        if (field.current) field.current.value = "";
      },
      focusEnd: () => {},
      appendMention: () => {},
    }));
    if (inputShell.native)
      return React.createElement("textarea", {
        ref: field,
        "data-testid": "native-input-protocol",
        placeholder: _props.placeholder,
        defaultValue: state.current.text,
        onInput: (event: { currentTarget: HTMLTextAreaElement }) => {
          state.current.text = event.currentTarget.value;
          state.current.revision += 1;
        },
      });
    return _props.onSteer
      ? React.createElement("button", {
          type: "button",
          "aria-label": "stub-steer",
          onClick: () => void _props.onSteer(),
        })
      : null;
  });
  return { default: InputStub };
});

/* MessageItem 桩：把编辑/重新生成回调接成按钮，供测试以 DOM 事件触发 */
vi.mock("@/components/ChatSidebar/MessageItem", async () => {
  const React = await import("react");
  const textOf = (message: any) =>
    typeof message.content === "string"
      ? message.content
      : (message.content ?? [])
          .filter((item: any) => item.type === "text")
          .map((item: any) => item.text)
          .join("\n");
  const MessageItemStub = (props: any) =>
    React.createElement(
      "div",
      { "data-stub-message": props.messageIndex },
      props.onEditMessage
        ? React.createElement("button", {
            type: "button",
            "aria-label": `stub-edit-${props.messageIndex}`,
            onClick: () => props.onEditMessage(props.messageIndex, textOf(props.message)),
          })
        : null,
      props.onRegenerateMessage
        ? React.createElement("button", {
            type: "button",
            "aria-label": `stub-regen-${props.messageIndex}`,
            onClick: () => void props.onRegenerateMessage(props.messageIndex),
          })
        : null
    );
  return { default: MessageItemStub };
});

import type { ChatContainerHandle } from "../ChatContainer";
import ChatContainer from "../ChatContainer";
import { chatSessionKey } from "@/services/piChatSession";
import { piChatRuntime } from "@/services/piChatRuntime";
import { PiTerminalHost, usePiTerminal } from "@/features/chat/components/PiTerminalHost";
import { usePiInteractionStore } from "@/services/piInteractions";
import useChatSessionStore, { ChatBucketStatus } from "@/stores/useChatSessionStore";
import useSettingStore from "@/stores/useSettingStore";
import { Role } from "@/constants";
import type { ChatMessage, RequestMessage, ResponseMessage, ToolCallExecutionState } from "@/types";
import type { ChatSessionRow } from "@/types/chat-session";

registerPageMeta({ key: "pdf-detail", match: "single", label: "PDF", fields: {} });

if (typeof window.requestAnimationFrame !== "function") {
  window.requestAnimationFrame = (callback: FrameRequestCallback) =>
    setTimeout(() => callback(performance.now()), 0) as unknown as number;
  window.cancelAnimationFrame = (handle: number) => clearTimeout(handle);
}

const text = (value: string) => [{ type: "text" as const, text: value }];
const flushMicrotasks = async (rounds = 25) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
};
// 覆盖 effect 里的 setTimeout(0)/100 与 settled 异步收尾链
const settleAct = async (ms = 40) => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
  });
};

const CHAT_MODEL = { id: "m1", name: "模型一", input: ["text"], reasoning: false };
const CHAT_PROVIDER = {
  id: "p1",
  name: "服务商一",
  baseUrl: "http://localhost:1",
  apiKey: "key",
  api: "openai-completions",
  models: [CHAT_MODEL],
};

const draftChat = (id: string): ChatMessage =>
  ({
    id,
    createTime: 1,
    updateTime: 1,
    messages: [],
    title: "新对话",
    titleDirty: false,
    groupId: null,
    archived: false,
    orderNum: null,
    scope: "main-chat",
    domainRef: null,
  }) as ChatMessage;

const savedChat = (id: string, messages: ChatMessage["messages"]): ChatMessage => ({
  ...draftChat(id),
  titleDirty: true,
  sessionFile: `f_${id}.jsonl`,
  messages,
});

const userMessage = (body: string, entryIds?: string[]): RequestMessage =>
  ({
    clientId: `u-${body}`,
    role: Role.User,
    content: text(body),
    ...(entryIds ? { piEntryIds: entryIds } : {}),
  }) as RequestMessage;

const assistantMessage = (body: string, entryIds?: string[]): ResponseMessage =>
  ({
    clientId: `a-${body}`,
    role: Role.Assistant,
    content: body,
    ...(entryIds ? { piEntryIds: entryIds } : {}),
  }) as ResponseMessage;

/** editChat 要在目录里找到行才允许改会话树 */
const seedSessionRow = (chat: ChatMessage) => {
  const row: ChatSessionRow = {
    id: chat.id,
    scope: "main-chat",
    domainRef: null,
    sessionFile: chat.sessionFile!,
    cwd: "",
    title: chat.title,
    titleDirty: true,
    createTime: 1,
    updateTime: 1,
    messageCount: chat.messages.length,
    groupId: null,
    archived: false,
    orderNum: null,
    source: "desktop",
  };
  useChatSessionStore.setState({
    buckets: {
      ...useChatSessionStore.getState().buckets,
      "main-chat|": { rows: [row], status: ChatBucketStatus.SUCCESS },
    },
  });
};

interface MountOptions {
  followPublishedChat?: boolean;
  composerAccessory?: ReactNode;
  chat: ChatMessage;
  chatScope?: string;
  beforeSendUserMessage?: (content: any[]) => Promise<boolean | void | "defer">;
  queueBlocked?: boolean;
  prepareUserContent?: (content: MessageContentItem[]) => MessageContentItem[];
  beforeSubmitUserMessage?: (content: MessageContentItem[]) => boolean;
  onUserContentSubmitted?: (content: MessageContentItem[], accepted: boolean) => void;
  getTurnContext?: () => string | null | undefined;
}

let host: HTMLDivElement;
let root: Root;
let usedSessionKeys: string[] = [];

const mountChat = (options: MountOptions) => {
  const handle = { current: null as ChatContainerHandle | null };
  const sendLoadingValues: boolean[] = [];
  const onChatCreated = vi.fn();
  usedSessionKeys.push(
    chatSessionKey(options.chatScope ?? "main-chat", options.chat.id, options.chat.databaseName)
  );
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Harness = () => {
    const chat = useChatSessionStore(state =>
      options.followPublishedChat ? (state.opened[options.chat.id] ?? options.chat) : options.chat
    );
    return (
      <QueryClientProvider client={queryClient}>
        <PageProvider initialKey="pdf-detail">
          <DndProvider backend={HTML5Backend}>
            <ChatContainer
              ref={handle}
              composerAccessory={options.composerAccessory}
              prepareUserContent={options.prepareUserContent}
              beforeSubmitUserMessage={options.beforeSubmitUserMessage}
              queueBlocked={options.queueBlocked}
              onUserContentSubmitted={options.onUserContentSubmitted}
              getTurnContext={options.getTurnContext}
              currentChat={chat}
              isDark={false}
              markdownComponents={{}}
              isVisible
              sendLoading={false}
              setSendLoading={value => sendLoadingValues.push(value)}
              titleRef={{ current: null }}
              onCreateNewMessage={() => {}}
              createMessageLoading={false}
              {...(options.chatScope ? { chatScope: options.chatScope } : {})}
              onChatCreated={onChatCreated}
              {...(options.beforeSendUserMessage
                ? { beforeSendUserMessage: options.beforeSendUserMessage }
                : {})}
            />
          </DndProvider>
        </PageProvider>
      </QueryClientProvider>
    );
  };
  return { handle, sendLoadingValues, onChatCreated, Harness };
};

const renderChat = async (options: MountOptions) => {
  const mounted = mountChat(options);
  await act(async () => {
    root.render(<mounted.Harness />);
  });
  await settleAct(10);
  return mounted;
};

const send = async (handle: { current: ChatContainerHandle | null }, body: string) => {
  let result: boolean | undefined;
  await act(async () => {
    result = await handle.current!.sendUserMessage(text(body));
  });
  return result;
};

const emitPiEvent = (sessionId: string, event: Record<string, unknown>) => {
  act(() => {
    ipc.emit("pi-session-event", { sessionId, event });
  });
};

const callsOf = (channel: string) => ipc.calls.filter(call => call.channel === channel);
const promptPayloads = () => callsOf("pi-session:prompt").map(call => call.args[0]);
const createdSessionId = () => callsOf("pi-session:create")[0]?.args[0]?.sessionId as string;

const clickStub = async (selector: string) => {
  const button = host.querySelector<HTMLElement>(selector);
  expect(button, `缺少交互按钮：${selector}`).toBeTruthy();
  await act(async () => {
    button!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushMicrotasks();
  });
};

beforeEach(() => {
  inputShell.native = false;
  ipc.reset();
  useChatSessionStore.setState({
    buckets: {},
    opened: {},
    currentIds: {},
    groups: [],
    draftCwds: {},
  });
  usePiInteractionStore.setState({ sessions: {}, readySessions: {} });
  useSettingStore.setState(state => ({
    setting: {
      ...state.setting,
      llmProviders: [CHAT_PROVIDER as never],
      llmUsageSettings: {
        ...state.setting.llmUsageSettings,
        chat: { providerId: "p1", modelId: "m1" },
        // 标题模型缺席：标题摘要流程短路，测试只锁定发送与队列状态机
        titleSummary: null,
      },
    },
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => desktopLocaleSource.setLocale("zh-CN"));
  act(() => root.unmount());
  host.remove();
  for (const key of usedSessionKeys) piChatRuntime.disposeConversation(key);
  usedSessionKeys = [];
});

it("扩展启动时提问可挂接终端作答，创建完成前不发送模型请求", async () => {
  const chat = savedChat("startup-native-ui", []);
  const { handle, Harness } = mountChat({ chat });
  let finishCreate!: (value: { ok: boolean }) => void;
  ipc.overrides.set("pi-session:ui-prompts", () => []);
  ipc.overrides.set("pi-session:create", () => new Promise(resolve => (finishCreate = resolve)));
  await act(async () =>
    root.render(
      <>
        <PiTerminalHost />
        <Harness />
      </>
    )
  );
  let sending!: Promise<boolean>;
  await act(async () => {
    sending = handle.current!.sendUserMessage(text("启动扩展"));
    await flushMicrotasks();
  });
  await vi.waitFor(() => expect(createdSessionId()).toBeTypeOf("string"));
  const sessionId = createdSessionId();
  try {
    await act(async () => {
      ipc.emit("pi-session-ui", { sessionId, phase: "prompt-start", pendingCount: 1 });
    });
    await vi.waitFor(() => expect([...terminalConnections]).toEqual([sessionId]));
    expect(promptPayloads()).toEqual([]);
  } finally {
    await act(async () => {
      ipc.emit("pi-session-ui", { sessionId, phase: "prompt-end", pendingCount: 0 });
      finishCreate({ ok: true });
      await sending;
    });
    usePiTerminal.setState({ pending: {}, collapsed: {}, manual: {}, owners: {} });
  }
  expect(promptPayloads()).toHaveLength(1);
});

it.each([
  { scenario: "未分配时可以首次选择模型", previous: null },
  {
    scenario: "切换已有分配时保留思考档位",
    previous: { providerId: "old-provider", modelId: "old-model", thinkingLevel: "high" as const },
  },
])("输入框选择模型：$scenario", async ({ previous }) => {
  // 新服务商已保存模型时，对话分配仍可能为空。
  useSettingStore.getState().updateLLMUsageSetting("chat", previous);
  await renderChat({ chat: savedChat("chat-model-selection", []) });
  const input = coreShell.props.renderChatInputArea({ inputProps: {} });
  const item = input.props.modelGroups[0].children[0];
  await act(async () => input.props.onModelSelect({ key: item.key }));
  expect(useSettingStore.getState().setting.llmUsageSettings.chat).toEqual({
    ...(previous && { thinkingLevel: "high" }),
    providerId: CHAT_PROVIDER.id,
    modelId: CHAT_MODEL.id,
  });
});

describe("发送流水线", () => {
  it("在重开的对话里压缩当前文件，命令不进入消息历史或下一轮队列", async () => {
    const chat = savedChat("chat-compact", [userMessage("早先的问题"), assistantMessage("回答")]);
    const { handle } = await renderChat({ chat });
    ipc.overrides.set("pi-session:compact", ({ sessionId }) => {
      ipc.emit("pi-session-event", {
        sessionId,
        modelRef: { providerId: CHAT_PROVIDER.id, modelId: CHAT_MODEL.id },
        event: {
          type: "compaction_end",
          reason: "manual",
          aborted: false,
          result: { tokensBefore: 8200, estimatedTokensAfter: 300 },
        },
      });
      return { ok: true, estimatedTokensAfter: 300 };
    });
    expect(await send(handle, "/compact")).toBe(true);
    expect(callsOf("pi-session:create").at(-1)?.args[0]).toMatchObject({
      sessionFile: chat.sessionFile,
    });
    expect(callsOf("pi-session:compact").at(-1)?.args[0]).toEqual({
      sessionId: createdSessionId(),
    });
    expect(promptPayloads()).toEqual([]);
    expect(useChatSessionStore.getState().opened[chat.id]?.compaction).toMatchObject({
      tokensBefore: 8200,
      estimatedTokensAfter: 300,
      isCurrent: true,
    });

    await send(handle, "解释一下 /compact");
    expect(promptPayloads().map(payload => payload.text)).toEqual(["解释一下 /compact"]);
    expect(await send(handle, "/compact")).toBe(false);
    expect(piChatRuntime.listQueue(chatSessionKey("main-chat", chat.id))).toEqual([]);
    expect(callsOf("pi-session:compact")).toHaveLength(1);
  });

  it("压缩进行中换语保留同一任务与常驻反馈，不重发压缩或prompt", async () => {
    const chat = savedChat("compact-language", [
      userMessage("原始问题"),
      assistantMessage("原始回答"),
    ]);
    const { handle, Harness } = mountChat({ chat });
    await act(async () => {
      root.render(<Harness />);
      await flushMicrotasks();
    });
    let finish!: (result: { ok: true; estimatedTokensAfter: number }) => void;
    ipc.overrides.set(
      "pi-session:compact",
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    let pending!: Promise<boolean>;
    await act(async () => {
      const currentHandle = handle.current;
      if (!currentHandle) throw new Error("missing chat handle");
      pending = currentHandle.sendUserMessage(text("/compact"));
      await flushMicrotasks();
    });
    const loading = toast.items().find(item => item.type === "loading");
    if (!loading?.getMessage) throw new Error("missing dynamic compaction feedback");
    const initial = loading.getMessage();
    for (const locale of ["en-US", "zh-TW"] as const) {
      await act(async () => desktopLocaleSource.setLocale(locale));
      expect(toast.items().find(item => item.id === loading.id)).toBe(loading);
      expect(loading.getMessage()).not.toBe(initial);
      expect(callsOf("pi-session:compact")).toHaveLength(1);
      expect(callsOf("pi-session:create")).toHaveLength(1);
      expect(promptPayloads()).toEqual([]);
      expect(callsOf("pi-session:abort")).toEqual([]);
    }
    await act(async () => {
      finish({ ok: true, estimatedTokensAfter: 50 });
      expect(await pending).toBe(true);
    });
    expect(toast.items().find(item => item.id === loading.id)).toBeUndefined();
  });

  it("首轮发送乐观写入用户消息与助手占位，并把展示形态随 prompt 交给宿主", async () => {
    const chat = draftChat("draft-1");
    const { handle, sendLoadingValues } = await renderChat({ chat });

    expect(await send(handle, "第一问")).toBe(true);

    expect(promptPayloads()).toHaveLength(1);
    const payload = promptPayloads()[0];
    expect(payload.text).toBe("第一问");
    expect(payload.images).toEqual([]);
    // display 携带 clientId：重开对话时文件卡片/mention 按原样显示的前提
    expect(payload.display).toMatchObject({
      content: [{ type: "text", text: "第一问" }],
    });
    expect(payload.display.clientId).toBeTruthy();

    const opened = useChatSessionStore.getState().opened["draft-1"];
    expect(opened?.messages).toHaveLength(2);
    expect(opened!.messages[0]).toMatchObject({ role: Role.User });
    expect(opened!.messages[1]).toMatchObject({ role: Role.Assistant });

    expect(sendLoadingValues).toContain(true);
  });

  it("草稿首轮登记为正式对话（id 不变）并交回宿主，settled 后以 JSONL 投影为准", async () => {
    const chat = draftChat("draft-2");
    const { handle, onChatCreated } = await renderChat({ chat });
    await send(handle, "第一问");

    expect(onChatCreated).toHaveBeenCalledWith("draft-2");
    const registerInput = callsOf("chat-session:create")[0]?.args[0];
    expect(registerInput).toMatchObject({
      id: "draft-2",
      scope: "main-chat",
      sessionFile: expect.any(String),
    });

    // pi 写完 JSONL 后的投影覆盖乐观写入（带 entry id）
    ipc.overrides.set("pi-session:transcript", () => ({
      ok: true,
      messages: [userMessage("第一问", ["e1"]), assistantMessage("回答", ["e2"])],
    }));
    const sessionId = createdSessionId();
    emitPiEvent(sessionId, { type: "agent_start" });
    emitPiEvent(sessionId, { type: "agent_settled" });
    await settleAct();

    const settled = useChatSessionStore.getState().opened["draft-2"];
    expect(settled?.messages).toHaveLength(2);
    expect(settled!.messages[1]).toMatchObject({ role: Role.Assistant, piEntryIds: ["e2"] });
    expect(coreShell.props.error).toBeFalsy();
  });

  it("beforeSendUserMessage 否决时整轮不发：不建会话、不写聊天行", async () => {
    const chat = draftChat("draft-3");
    const { handle } = await renderChat({
      chat,
      beforeSendUserMessage: async () => false,
    });

    expect(await send(handle, "被否决的问题")).toBe(false);
    expect(callsOf("pi-session:create")).toHaveLength(0);
    expect(callsOf("pi-session:prompt")).toHaveLength(0);
    expect(useChatSessionStore.getState().opened["draft-3"]?.messages ?? []).toHaveLength(0);
  });

  it("带参数的会话域（pdf-chat）按 scope 分桶登记，会话键带域前缀", async () => {
    const chat = draftChat("draft-4");
    const { handle } = await renderChat({ chat, chatScope: "pdf-chat:12" });
    await send(handle, "PDF 里的问题");

    const registerInput = callsOf("chat-session:create")[0]?.args[0];
    expect(registerInput).toMatchObject({ id: "draft-4", scope: "pdf-chat", domainRef: "12" });
    // 宿主登记键 = 会话键（`pdf-chat:<chatId>`），重载后 find-by-scope 靠它收养
    expect(callsOf("pi-session:create")[0]?.args[0]).toMatchObject({ scope: "pdf-chat:draft-4" });
  });
});

describe("运行中排队与停止", () => {
  it("流式中提交进待发送队列，本轮结束后自动按序发出（同一宿主会话）", async () => {
    const chat = draftChat("draft-q1");
    const { handle } = await renderChat({ chat });
    await send(handle, "第一条");
    const sessionId = createdSessionId();
    emitPiEvent(sessionId, { type: "agent_start" });

    // 运行中提交：入队而非直接发
    expect(await send(handle, "排队的")).toBe(true);
    expect(promptPayloads()).toHaveLength(1);
    expect(coreShell.props.queuedMessageCount).toBe(1);
    const key = chatSessionKey("main-chat", "draft-q1");
    expect(piChatRuntime.queueSize(key)).toBe(1);
    const queued = piChatRuntime.listQueue(key)[0];
    const current = useChatSessionStore.getState().opened[chat.id];
    act(() => handle.current?.setInputValue("未发送草稿"));
    const inputState = inputShell.state;
    for (const locale of ["en-US", "zh-TW"] as const) {
      await act(async () => desktopLocaleSource.setLocale(locale));
      expect(piChatRuntime.listQueue(key)[0]).toBe(queued);
      expect(useChatSessionStore.getState().opened[chat.id]).toBe(current);
      expect(inputShell.state).toBe(inputState);
      expect(inputShell.state?.text).toBe("未发送草稿");
      expect(promptPayloads().map(payload => payload.text)).toEqual(["第一条"]);
      expect(callsOf("pi-session:create")).toHaveLength(1);
      expect(callsOf("pi-session:abort")).toEqual([]);
    }

    emitPiEvent(sessionId, { type: "agent_settled" });
    await settleAct();

    expect(promptPayloads().map(payload => payload.text)).toEqual(["第一条", "排队的"]);
    expect(promptPayloads()[1].sessionId).toBe(sessionId);
    expect(piChatRuntime.queueSize(key)).toBe(0);
  });

  it("同一会话在两处打开时，恢复的视图显示新回复且两处都解除发送占用", async () => {
    // 停靠栏与对话页都保活时，结束回调可能属于另一处视图，发送方也必须恢复空闲。
    const chat = savedChat("shared-chat-pending", []);
    const first = mountChat({ chat, followPublishedChat: true });
    const secondOptions = { chat };
    const second = mountChat(secondOptions);
    await act(async () => {
      root.render(
        <>
          <first.Harness />
          <second.Harness />
        </>
      );
    });
    await act(flushMicrotasks);
    await send(first.handle, "第一轮");
    const sessionId = createdSessionId();
    emitPiEvent(sessionId, { type: "agent_start" });
    expect(first.sendLoadingValues.at(-1)).toBe(true);
    expect(second.sendLoadingValues.at(-1)).toBe(true);

    const response = {
      role: "assistant",
      content: [{ type: "text", text: "第一轮输出" }],
      stopReason: "stop",
    };
    emitPiEvent(sessionId, { type: "message_start", message: response });
    emitPiEvent(sessionId, { type: "message_end", message: response });
    await act(flushMicrotasks);

    const latest = useChatSessionStore.getState().opened[chat.id];
    if (!latest) throw new Error("missing shared chat snapshot");
    // 模拟保活视图恢复时收到快照，此时另一处已经同步过共享运行时引用。
    secondOptions.chat = latest;
    await act(async () => {
      root.render(
        <>
          <first.Harness />
          <second.Harness />
        </>
      );
    });
    expect(coreShell.props.messages.at(-1)?.content).toBe("第一轮输出");

    emitPiEvent(sessionId, { type: "agent_settled" });
    await act(flushMicrotasks);
    expect(first.sendLoadingValues.at(-1)).toBe(false);
    expect(second.sendLoadingValues.at(-1)).toBe(false);

    await send(first.handle, "下一轮");
    expect(promptPayloads().map(payload => payload.text)).toEqual(["第一轮", "下一轮"]);
    expect(piChatRuntime.queueSize(chatSessionKey("main-chat", chat.id))).toBe(0);
  });

  it("停止立即中止宿主会话并解除发送占用；排队消息只暂停不丢，手动发送后接着排空", async () => {
    const chat = draftChat("draft-q2");
    const { handle, sendLoadingValues } = await renderChat({ chat });
    await send(handle, "第一条");
    const sessionId = createdSessionId();
    emitPiEvent(sessionId, { type: "agent_start" });
    await send(handle, "停止时排队的");
    const key = chatSessionKey("main-chat", "draft-q2");

    act(() => {
      coreShell.props.onStopGeneration();
    });
    expect(callsOf("pi-session:abort")[0]?.args[0]).toEqual({ sessionId });
    expect(sendLoadingValues.at(-1)).toBe(false);
    expect(piChatRuntime.isStreaming(key)).toBe(false);
    expect(piChatRuntime.isQueuePaused(key)).toBe(true);

    // 停止后的收尾不自动排空队列
    emitPiEvent(sessionId, { type: "agent_settled" });
    await settleAct();
    expect(promptPayloads()).toHaveLength(1);
    expect(piChatRuntime.queueSize(key)).toBe(1);

    // 手动发送 = 用户要继续：新内容直接发，旧队列随后自动排空
    await send(handle, "手动继续");
    expect(promptPayloads().map(payload => payload.text)).toEqual(["第一条", "手动继续"]);
    emitPiEvent(sessionId, { type: "agent_settled" });
    await settleAct();
    expect(promptPayloads().map(payload => payload.text)).toEqual([
      "第一条",
      "手动继续",
      "停止时排队的",
    ]);
    expect(piChatRuntime.queueSize(key)).toBe(0);
  });
});

describe("发送失败与恢复", () => {
  it("prompt 被拒时展示错误、解除占用并恢复输入草稿，乐观消息保留", async () => {
    const chat = draftChat("draft-e1");
    const { handle, sendLoadingValues } = await renderChat({ chat });
    ipc.overrides.set("pi-session:prompt", () => ({ ok: false, error: "网络异常" }));

    expect(await send(handle, "第一问")).toBe(true);

    expect(coreShell.props.error).toBe("网络异常");
    for (const locale of ["en-US", "zh-TW"] as const) {
      await act(async () => desktopLocaleSource.setLocale(locale));
      expect(coreShell.props.error).toBe("网络异常");
      expect(promptPayloads().map(payload => payload.text)).toEqual(["第一问"]);
    }
    expect(sendLoadingValues.at(-1)).toBe(false);
    // 发送时清空输入，失败后非中止类错误要恢复草稿（setTimeout 100ms）
    expect(inputShell.state!.clears).toBeGreaterThanOrEqual(1);
    await settleAct(150);
    expect(inputShell.state!.text).toBe("第一问");

    // 乐观写入的用户消息与占位不回滚：失败重试语义由用户显式触发
    const opened = useChatSessionStore.getState().opened["draft-e1"];
    expect(opened?.messages).toHaveLength(2);
  });

  it("自产发送失败按当前语言展示，换语不重发或更换草稿会话", async () => {
    const chat = draftChat("draft-language-error");
    const { handle, Harness } = mountChat({ chat });
    await act(async () => {
      root.render(<Harness />);
      await flushMicrotasks();
    });
    ipc.overrides.set("pi-session:prompt", () => ({ ok: false }));
    await send(handle, "原始问题");
    const original = coreShell.props.error;
    const opened = useChatSessionStore.getState().opened[chat.id];
    for (const locale of ["en-US", "zh-TW"] as const) {
      await act(async () => desktopLocaleSource.setLocale(locale));
      expect(coreShell.props.error).not.toBe(original);
      expect(useChatSessionStore.getState().opened[chat.id]).toBe(opened);
      expect(promptPayloads().map(payload => payload.text)).toEqual(["原始问题"]);
      expect(callsOf("pi-session:create")).toHaveLength(1);
    }
  });

  it("宿主还在处理上一轮时，等 settled 事件后自动重提同一载荷", async () => {
    const chat = draftChat("draft-e2");
    const { handle } = await renderChat({ chat });
    let attempt = 0;
    ipc.overrides.set("pi-session:prompt", () => {
      attempt += 1;
      return attempt === 1 ? { ok: false, error: "pi host is already processing" } : { ok: true };
    });

    // 发送在等宿主 settled 事件：act 内启动但不 await，等第一支 prompt 被拒后再注入事件
    let sendResult: boolean | undefined;
    let pending!: Promise<boolean>;
    await act(async () => {
      pending = handle.current!.sendUserMessage(text("第一问"));
      await flushMicrotasks();
    });
    expect(promptPayloads()).toHaveLength(1);
    expect(coreShell.props.error).toBeFalsy();

    const sessionId = createdSessionId();
    emitPiEvent(sessionId, { type: "agent_settled" });
    await act(async () => {
      sendResult = await pending;
    });
    await settleAct();

    expect(sendResult).toBe(true);
    expect(promptPayloads()).toHaveLength(2);
    expect(promptPayloads()[1]).toEqual(promptPayloads()[0]);
    expect(coreShell.props.error).toBeFalsy();
  });
});

describe("编辑重发", () => {
  it("编辑已落盘的用户消息：先回退会话树，再以新内容发送并截断旧回答", async () => {
    const chat = savedChat("chat-edit", [
      userMessage("旧问题", ["e1"]),
      assistantMessage("旧回答", ["e2"]),
      userMessage("第二问", ["e3"]),
      assistantMessage("第二答", ["e4"]),
    ]);
    seedSessionRow(chat);
    const { handle } = await renderChat({ chat });

    await clickStub('[aria-label="stub-edit-0"]');
    // 编辑态：原内容回填输入框
    expect(inputShell.state!.setValues).toContain("旧问题");
    act(() => {
      handle.current!.setInputValue("新问题");
    });
    const editState = inputShell.state;
    for (const locale of ["en-US", "zh-TW"] as const) {
      await act(async () => desktopLocaleSource.setLocale(locale));
      expect(inputShell.state).toBe(editState);
      expect(inputShell.state?.text).toBe("新问题");
      expect(promptPayloads()).toEqual([]);
      expect(callsOf("pi-session:edit")).toEqual([]);
    }

    // 回退投影：会话树上只剩被编辑的那条用户消息
    ipc.overrides.set("pi-session:edit", () => ({
      ok: true,
      messages: [userMessage("旧问题", ["e1"])],
    }));

    expect(await send(handle, "新问题")).toBe(true);

    expect(callsOf("pi-session:edit")[0]?.args[0]?.edit).toEqual({ kind: "rewind", entryId: "e1" });
    expect(promptPayloads()[0]?.text).toBe("新问题");
    // 回退先于发送（顺序错了会带着旧回答继续对话）
    expect(ipc.calls.findIndex(call => call.channel === "pi-session:edit")).toBeLessThan(
      ipc.calls.findIndex(call => call.channel === "pi-session:prompt")
    );

    // 回退投影 + 新的乐观写入：旧回答与第二问被截掉
    const opened = useChatSessionStore.getState().opened["chat-edit"];
    expect(opened?.messages).toHaveLength(3);
    expect(opened!.messages[0]).toMatchObject({ role: Role.User, piEntryIds: ["e1"] });
    expect(opened!.messages[1]).toMatchObject({ role: Role.User });
    expect(opened!.messages[2]).toMatchObject({ role: Role.Assistant });
  });

  it("编辑尚未落盘的消息被拒绝：不改会话树、退出编辑态后可正常发送", async () => {
    const chat = savedChat("chat-edit2", [userMessage("还没落盘的问题")]);
    const { handle } = await renderChat({ chat });

    await clickStub('[aria-label="stub-edit-0"]');
    expect(await send(handle, "改后的内容")).toBe(false);
    expect(callsOf("pi-session:edit")).toHaveLength(0);
    expect(callsOf("pi-session:prompt")).toHaveLength(0);

    // 编辑态已退出：下一条消息按普通发送处理
    expect(await send(handle, "直接问")).toBe(true);
    expect(promptPayloads()[0]?.text).toBe("直接问");
    expect(callsOf("pi-session:edit")).toHaveLength(0);
  });
});

describe("运行中插话", () => {
  it("运行中插话交给宿主 steer 并登记待送达，成功交出后才清空输入", async () => {
    const chat = draftChat("draft-s1");
    const { handle } = await renderChat({ chat });
    await send(handle, "第一条");
    const sessionId = createdSessionId();
    emitPiEvent(sessionId, { type: "agent_start" });

    act(() => {
      handle.current!.setInputValue("插一句");
    });
    await clickStub('[aria-label="stub-steer"]');

    expect(callsOf("pi-session:steer")[0]?.args[0]).toMatchObject({
      sessionId,
      text: "插一句",
    });
    expect(piChatRuntime.listPendingSteers(chatSessionKey("main-chat", "draft-s1"))).toMatchObject([
      { text: "插一句" },
    ]);
    // 只有成功交出去才清输入框
    expect(inputShell.state!.clears).toBeGreaterThanOrEqual(1);
  });
});

it("快捷输入提交失败可保留原文重试，首条消息被接收时切换主会话并写入血缘", async () => {
  const bucket = { scope: "main-chat" as const, domainRef: null };
  const store = useChatSessionStore.getState();
  store.setCurrent(bucket, "previous");
  const previousKey = chatSessionKey("main-chat", "previous");
  usedSessionKeys.push(previousKey);
  piChatRuntime.ensureConversation(previousKey, savedChat("previous", [userMessage("上一问")]), {
    publish: store.publishChat,
    settle: chat => store.settleChat(chat.id, chat.databaseName, chat.sessionFile),
  });
  piChatRuntime.bindSession(previousKey, "running-session");
  emitPiEvent("running-session", { type: "agent_start" });
  const origin = document.createElement("button");
  function Reader() {
    useActivePageChatContext({
      pageKey: "pdf-detail",
      databaseName: "",
      entityKey: "pdf:42",
      lineageNode: { kind: "pdf", id: 42 },
      kind: "pdf",
      entityId: 42,
      title: "Attention Paper",
      badgeLabel: "Attention Paper · P.3",
      buildTurnContext: () => `<active_pdf pdfId="42" page="3" />`,
    });
    return <ChatShortcuts />;
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <PageProvider initialKey="pdf-detail">
          <Reader />
        </PageProvider>
      </QueryClientProvider>
    )
  );
  host.append(origin);
  origin.focus();
  const shortcut = (key: string, shiftKey = false) =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        metaKey: key !== "Escape",
        shiftKey,
        bubbles: true,
        cancelable: true,
      })
    );
  await act(async () => {
    shortcut("J", true);
    await import("@/features/chat/components/QuickChatInput");
  });
  expect(document.activeElement).toBeInstanceOf(HTMLTextAreaElement);
  expect(useShellStore.getState().assistView).toBeNull();
  await act(async () => {
    shortcut("Escape");
  });
  expect(document.activeElement).toBe(origin);
  expect(callsOf("chat-session:create")).toHaveLength(0);
  await act(async () => {
    shortcut("j");
  });
  expect(useShellStore.getState().assistView).toBe("chat");
  await act(async () => {
    shortcut("j");
  });
  expect(useShellStore.getState().assistView).toBeNull();
  await act(async () => {
    shortcut("J", true);
  });
  const field = document.activeElement;
  if (!(field instanceof HTMLTextAreaElement)) throw new Error("快捷输入框未聚焦");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      field,
      "解释这一页"
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const submit = (isComposing = false) =>
    field.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        isComposing,
        bubbles: true,
        cancelable: true,
      })
    );
  await act(async () => {
    submit(true);
  });
  expect(callsOf("pi-session:prompt")).toHaveLength(0);

  act(() => useSettingStore.getState().updateLLMUsageSetting("chat", null));
  await act(async () => submit());
  const configAlert = document.querySelector('[role="alert"]');
  expect(configAlert?.textContent).not.toBe("");
  const configText = configAlert?.textContent;
  field.setSelectionRange(1, 3);
  for (const locale of ["en-US", "zh-TW"] as const) {
    await act(async () => desktopLocaleSource.setLocale(locale));
    expect(document.querySelector('[role="alert"]')).toBe(configAlert);
    expect(configAlert?.textContent).not.toBe(configText);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("解释这一页");
    expect([field.selectionStart, field.selectionEnd]).toEqual([1, 3]);
    expect(callsOf("pi-session:create")).toHaveLength(0);
    expect(callsOf("pi-session:prompt")).toHaveLength(0);
  }
  act(() =>
    useSettingStore.getState().updateLLMUsageSetting("chat", { providerId: "p1", modelId: "m1" })
  );

  ipc.overrides.set("pi-session:prompt", () => ({ ok: false, error: "暂时不可用" }));
  await act(async () => {
    submit();
  });
  expect(field.value).toBe("解释这一页");
  expect(useChatSessionStore.getState().currentIds["main-chat|"]).toBe("previous");
  expect(useChatSessionStore.getState().buckets["main-chat|"]?.rows ?? []).toEqual([]);
  expect(document.activeElement).toBe(field);
  await act(async () => desktopLocaleSource.setLocale("en-US"));
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("暂时不可用");
  expect(promptPayloads()).toHaveLength(1);

  const reply = Promise.withResolvers<{ ok: boolean }>();
  ipc.overrides.set("pi-session:prompt", () => reply.promise);
  await act(async () => {
    submit();
    submit();
  });
  const prompts = promptPayloads();
  expect(prompts).toHaveLength(2);
  const { sessionId, text: prompt } = prompts[1];
  expect(prompt).toContain('<active_pdf pdfId="42" page="3" />');
  expect(prompt).toContain("解释这一页");
  const created = callsOf("pi-session:create").at(-1)?.args[0];
  expect(created).toMatchObject({ chatScope: "main-chat" });
  expect(useChatSessionStore.getState().currentIds["main-chat|"]).toBe("previous");
  await act(async () => desktopLocaleSource.setLocale("zh-TW"));
  expect(document.activeElement).toBe(field);
  expect(field.readOnly).toBe(true);
  expect(promptPayloads()).toEqual(prompts);
  emitPiEvent(sessionId, { type: "agent_start" });
  emitPiEvent(sessionId, {
    type: "message_start",
    message: { role: "user", content: text(prompt) },
  });
  const current = useChatSessionStore.getState();
  expect(current.currentIds["main-chat|"]).toBe(created.piSessionId);
  expect(current.opened[created.piSessionId]?.messages[0]).toMatchObject({
    role: Role.User,
    content: text("解释这一页"),
  });
  expect(piChatRuntime.isStreaming(previousKey)).toBe(true);
  expect(piChatRuntime.queueSize(previousKey)).toBe(0);
  expect(field.isConnected).toBe(false);
  expect(useShellStore.getState().assistView).toBe("chat");
  expect(callsOf("lineage:record")).toContainEqual({
    channel: "lineage:record",
    args: [
      {
        src: { kind: "pdf", id: 42 },
        dst: { kind: "chat-session", id: created.piSessionId },
        relation: "discussed_in",
      },
    ],
  });
  usedSessionKeys.push(chatSessionKey("main-chat", created.piSessionId));
  await act(async () => {
    reply.resolve({ ok: true });
  });
  expect(useChatSessionStore.getState().currentIds["main-chat|"]).toBe(created.piSessionId);
});

it("图片编辑提示经真实Provider和ChatContainer换语，保留同一输入框草稿与原隐藏上下文", async () => {
  inputShell.native = true;
  const imageUrl = "data:image/png;base64,iVBORw0KGgo=";
  const prompt = "原始图像生成提示";
  const execution = {
    toolCallId: "image-original",
    toolName: "generate_image",
    status: "success",
    input: "original image input",
    timestamp: 1,
    metadata: {
      render: {
        rendererKey: OPENAI_IMAGE_RENDERER_KEY,
        payload: {
          success: true,
          mode: "generate",
          prompt,
          parameters: {},
          images: [{ url: imageUrl, mimeType: "image/png", fileName: "original.png" }],
        },
      },
    },
  } as ToolCallExecutionState;
  const { handle, Harness } = mountChat({
    chat: draftChat("image-edit-locale"),
    composerAccessory: (
      <OpenAIImageResultRenderer
        execution={execution}
        parsedInput={{}}
        isDark={false}
        renderDefault={() => null}
      />
    ),
  });
  await act(async () => {
    root.render(<Harness />);
    await flushMicrotasks();
  });
  const expand = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    button => button.title === toolActivityTranslator.t("activity.image.expand")
  );
  if (!expand) throw new Error("Missing image expansion");
  await act(async () => expand.click());
  const edit = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    button => button.title === toolActivityTranslator.t("activity.image.edit")
  );
  if (!edit) throw new Error("Missing image edit action");
  await act(async () => edit.click());
  const field = host.querySelector<HTMLTextAreaElement>('[data-testid="native-input-protocol"]');
  const inputState = inputShell.state;
  if (!field || !inputState || !handle.current) throw new Error("Missing real composer state");
  expect(field.placeholder).toBe(toolActivityTranslator.t("activity.image.inputHint"));
  await act(async () => handle.current?.setInputValue("保留原始编辑要求"));
  field.focus();
  field.setSelectionRange(2, 4);
  const setValues = [...inputState.setValues];
  let previous = field.placeholder;
  for (const locale of ["en-US", "zh-TW"] as const) {
    await act(async () => desktopLocaleSource.setLocale(locale));
    expect(host.querySelector('[data-testid="native-input-protocol"]')).toBe(field);
    expect(field.placeholder).not.toBe(previous);
    previous = field.placeholder;
    expect(field.value).toBe("保留原始编辑要求");
    expect([field.selectionStart, field.selectionEnd]).toEqual([2, 4]);
    expect(document.activeElement).toBe(field);
    expect(inputShell.state).toBe(inputState);
    expect(inputState.setValues).toEqual(setValues);
    expect(promptPayloads()).toEqual([]);
    expect(callsOf("pi-session:create")).toEqual([]);
  }
  const sent = await send(handle, field.value);
  expect(sent).toBe(true);
  const requests = promptPayloads();
  expect(requests).toHaveLength(1);
  expect(requests[0].text).toBe(
    `请调用 edit_image 工具基于这张图片继续编辑：${imageUrl}\n\n原始生成提示：${prompt}\n\n用户编辑要求：保留原始编辑要求`
  );
  expect(execution.input).toBe("original image input");
});

describe("Notebook 引用消费回执", () => {
  it("资料全部取消勾选时保留队列及引用内容，恢复范围后按顺序发送", async () => {
    const options: MountOptions = {
      chat: draftChat("notebook-queue-scope"),
      queueBlocked: false,
      beforeSendUserMessage: async () => (options.queueBlocked ? "defer" : true),
    };
    const { handle, Harness } = await renderChat(options);
    await send(handle, "首轮");
    const sessionId = createdSessionId();
    emitPiEvent(sessionId, { type: "agent_start" });
    await send(handle, "> 引用正文\n\n第一个问题");
    await send(handle, "第二个问题");
    const key = chatSessionKey("main-chat", options.chat.id);
    const queued = piChatRuntime.listQueue(key);
    options.queueBlocked = true;
    await act(async () => root.render(<Harness />));
    emitPiEvent(sessionId, { type: "agent_settled" });
    await settleAct();
    expect(piChatRuntime.listQueue(key)).toEqual(queued);
    expect(promptPayloads().map(payload => payload.text)).toEqual(["首轮"]);
    options.queueBlocked = false;
    await act(async () => root.render(<Harness />));
    await settleAct();
    expect(promptPayloads().map(payload => payload.text)).toEqual([
      "首轮",
      "> 引用正文\n\n第一个问题",
    ]);
    emitPiEvent(sessionId, { type: "agent_settled" });
    await settleAct();
    expect(promptPayloads().map(payload => payload.text)).toEqual([
      "首轮",
      "> 引用正文\n\n第一个问题",
      "第二个问题",
    ]);
  });

  it("范围在队列发送预检期间变空时把已取出的内容放回队首", async () => {
    const gate = Promise.withResolvers<boolean | "defer">();
    let checks = 0;
    const options: MountOptions = {
      chat: draftChat("notebook-queue-race"),
      queueBlocked: false,
      beforeSendUserMessage: () => (++checks === 2 ? gate.promise : Promise.resolve(true)),
    };
    const { handle, Harness } = await renderChat(options);
    await send(handle, "首轮");
    const sessionId = createdSessionId();
    emitPiEvent(sessionId, { type: "agent_start" });
    await send(handle, "排队问题");
    emitPiEvent(sessionId, { type: "agent_settled" });
    await settleAct();
    options.queueBlocked = true;
    await act(async () => root.render(<Harness />));
    await act(async () => gate.resolve("defer"));
    const key = chatSessionKey("main-chat", options.chat.id);
    expect(piChatRuntime.listQueue(key)).toEqual([text("排队问题")]);
    options.queueBlocked = false;
    await act(async () => root.render(<Harness />));
    await settleAct();
    expect(promptPayloads().map(payload => payload.text)).toEqual(["首轮", "排队问题"]);
  });

  it("引用在本次 inputId 被接收后立即消费，其他输入和 agent_start 不构成回执", async () => {
    const finish = Promise.withResolvers<{ ok: boolean }>();
    ipc.overrides.set("pi-session:prompt", () => finish.promise);
    const receipt = vi.fn();
    const prepared = text("> 引用正文\n\n问题");
    const { handle } = await renderChat({
      chat: draftChat("notebook-quote-ack"),
      prepareUserContent: () => prepared,
      onUserContentSubmitted: receipt,
    });
    let sending: Promise<boolean> | undefined;
    await act(async () => {
      sending = handle.current?.sendUserMessage(text("问题"));
      await flushMicrotasks();
    });
    await vi.waitFor(() => expect(promptPayloads()).toHaveLength(1));
    const { sessionId, inputId } = promptPayloads()[0];
    expect(typeof inputId).toBe("string");
    emitPiEvent(sessionId, { type: "agent_start" });
    act(() => ipc.emit("pi-session-input-accepted", { sessionId, inputId: "other" }));
    act(() => ipc.emit("pi-session-input-accepted", { sessionId: "other", inputId }));
    expect(receipt).not.toHaveBeenCalled();
    act(() => ipc.emit("pi-session-input-accepted", { sessionId, inputId }));
    expect(receipt).toHaveBeenCalledExactlyOnceWith(prepared, true);
    await act(async () => {
      finish.resolve({ ok: true });
      await sending;
    });
    act(() => ipc.emit("pi-session-input-accepted", { sessionId, inputId }));
    expect(receipt).toHaveBeenCalledTimes(1);
  });

  it("预检拒绝时保留待发引用，重试受理后才消费", async () => {
    const receipt = vi.fn();
    const before = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const prepared = [{ type: "text" as const, text: "> 原文引用\n\n问题" }];
    const { handle } = await renderChat({
      chat: draftChat("notebook-quote"),
      beforeSendUserMessage: before,
      prepareUserContent: () => prepared,
      onUserContentSubmitted: receipt,
    });
    await send(handle, "问题");
    expect(receipt).toHaveBeenLastCalledWith(prepared, false);
    await send(handle, "问题");
    expect(receipt).toHaveBeenLastCalledWith(prepared, true);
  });
  it("宿主拒绝发送时不将引用报告为已消费", async () => {
    ipc.overrides.set("pi-session:prompt", () => ({ ok: false, error: "发送失败" }));
    const receipt = vi.fn();
    const prepared = [{ type: "text" as const, text: "> 原文引用\n\n问题" }];
    const { handle } = await renderChat({
      chat: draftChat("notebook-quote-failed"),
      prepareUserContent: () => prepared,
      onUserContentSubmitted: receipt,
    });
    await send(handle, "问题");
    expect(receipt).toHaveBeenCalledWith(prepared, false);
    expect(receipt).not.toHaveBeenCalledWith(prepared, true);
  });
});

it("内容准备取消时既不发送也不消费待发引用", async () => {
  const receipt = vi.fn();
  const { handle } = await renderChat({
    chat: draftChat("notebook-empty-scope"),
    beforeSubmitUserMessage: () => false,
    onUserContentSubmitted: receipt,
  });
  expect(await send(handle, "问题")).toBe(false);
  expect(callsOf("pi-session:prompt")).toHaveLength(0);
  expect(receipt).not.toHaveBeenCalled();
});

describe("Notebook 回合上下文", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const flushContextTimers = async () => {
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
  };
  const renderContextChat = async (options: MountOptions) => {
    const mounted = mountChat(options);
    await act(async () => {
      root.render(<mounted.Harness />);
    });
    await flushContextTimers();
    return mounted;
  };

  it("getTurnContext 仅附加到发给模型的 promptText，不污染用户展示气泡", async () => {
    const { handle } = await renderContextChat({
      chat: draftChat("notebook-turn-context"),
      getTurnContext: () => "<notebook_context>\n当前正在阅读：Raft论文\n</notebook_context>",
    });
    expect(await send(handle, "选举超时如何设置？")).toBe(true);
    const payload = promptPayloads()[0];
    expect(payload?.text).toBe(
      "<notebook_context>\n当前正在阅读：Raft论文\n</notebook_context>\n\n选举超时如何设置？"
    );
    expect(payload?.display?.content).toEqual([{ type: "text", text: "选举超时如何设置？" }]);
  });

  it("带阅读上下文的插话只送达一次，气泡和待发队列保持干净", async () => {
    const chat = draftChat("notebook-steer-context");
    const context = "<notebook_context>当前阅读 A</notebook_context>";
    const { handle } = await renderContextChat({ chat, getTurnContext: () => context });
    await send(handle, "第一问");
    const sessionId = createdSessionId();
    emitPiEvent(sessionId, { type: "agent_start" });
    emitPiEvent(sessionId, {
      type: "message_start",
      message: { role: "user", content: text(`${context}\n\n第一问`) },
    });
    act(() => handle.current?.setInputValue("插话问题"));
    await clickStub('[aria-label="stub-steer"]');
    const delivered = callsOf("pi-session:steer")[0]?.args[0]?.text;
    expect(delivered).toBe(`${context}\n\n插话问题`);
    emitPiEvent(sessionId, {
      type: "message_start",
      message: { role: "user", content: text(delivered) },
    });
    const key = chatSessionKey("main-chat", chat.id);
    expect(piChatRuntime.listPendingSteers(key)).toEqual([]);
    expect(useChatSessionStore.getState().opened[chat.id]?.messages.at(-2)?.content).toEqual(
      text("插话问题")
    );
    emitPiEvent(sessionId, { type: "agent_settled" });
    await flushContextTimers();
    expect(piChatRuntime.listQueue(key)).toEqual([]);
    expect(promptPayloads()).toHaveLength(1);
  });

  it("失败问题原位重试时附带当前阅读范围，原用户展示内容不变", async () => {
    const chat = savedChat("notebook-retry-context", [userMessage("这篇的结论", ["u1"])]);
    seedSessionRow(chat);
    let context = "<notebook_context>A</notebook_context>";
    await renderContextChat({ chat, getTurnContext: () => context });
    context = "<notebook_context>B</notebook_context>";
    await clickStub('[aria-label="stub-regen-0"]');
    const payload = promptPayloads()[0];
    expect(payload?.retry).toMatchObject({ entryId: "u1" });
    expect(payload?.text).toBe(context);
    expect(payload?.display?.content).toEqual(text("这篇的结论"));
  });

  it("队列实际发送时取当前上下文，纯图片也保留独立展示内容", async () => {
    useSettingStore.setState(state => ({
      setting: {
        ...state.setting,
        llmProviders: state.setting.llmProviders.map(provider => ({
          ...provider,
          models: provider.models.map(model => ({
            ...model,
            input: [...model.input, "image" as const],
          })),
        })),
      },
    }));
    const chat = draftChat("notebook-queue-context");
    let context = "<notebook_context>A</notebook_context>";
    const { handle } = await renderContextChat({ chat, getTurnContext: () => context });
    await send(handle, "第一问");
    const sessionId = createdSessionId();
    emitPiEvent(sessionId, { type: "agent_start" });
    await send(handle, "排队追问");
    context = "<notebook_context>B</notebook_context>";
    emitPiEvent(sessionId, { type: "agent_settled" });
    await flushContextTimers();
    expect(promptPayloads()[1]?.text).toBe(`${context}\n\n排队追问`);
    emitPiEvent(sessionId, { type: "agent_settled" });
    await flushContextTimers();
    const image: MessageContentItem = { type: "image", image: "data:image/png;base64,AQ==" };
    await act(async () => {
      await handle.current?.sendUserMessage([image]);
    });
    const imagePayload = promptPayloads().at(-1);
    expect(imagePayload?.text).toBe(context);
    expect(imagePayload?.images).toHaveLength(1);
    expect(imagePayload?.display?.content).toEqual([image]);
  });

  it.each(["edit", "regenerate"])("%s 重新构造问题时只附带一份当前上下文", async operation => {
    const chat = savedChat(`notebook-${operation}-context`, [
      userMessage("原问题", ["u1"]),
      assistantMessage("原回答", ["a1"]),
    ]);
    seedSessionRow(chat);
    const context = "<notebook_context>当前阅读 B</notebook_context>";
    const { handle } = await renderContextChat({ chat, getTurnContext: () => context });
    ipc.overrides.set("pi-session:edit", () => ({ ok: true, messages: [] }));
    if (operation === "edit") {
      await clickStub('[aria-label="stub-edit-0"]');
      await send(handle, "新问题");
    } else {
      await clickStub('[aria-label="stub-regen-0"]');
    }
    const body = operation === "edit" ? "新问题" : "原问题";
    expect(promptPayloads()[0]?.text).toBe(`${context}\n\n${body}`);
    expect(promptPayloads()[0]?.display?.content).toEqual(text(body));
  });
});

const readingContext = (id: number): ActivePageChatContext => ({
  pageKey: "pdf-detail",
  databaseName: "",
  entityKey: `pdf:${id}`,
  lineageNode: { kind: "pdf", id },
  kind: "pdf",
  entityId: id,
  title: `PDF ${id}`,
  badgeLabel: `PDF ${id}`,
  buildTurnContext: () => `<active_pdf id="${id}" />`,
});
const mountReadingDock = async (contextFor = readingContext, visibility = { open: true }) => {
  ipc.overrides.set("lineage:find-dst", () => []);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Reader({ id }: { id: number }) {
    useActivePageChatContext(contextFor(id));
    return <RightChatPanel open={visibility.open} />;
  }
  const render = (id: number) =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <PageProvider initialKey="pdf-detail">
          <DndProvider backend={HTML5Backend}>
            <Reader id={id} />
          </DndProvider>
        </PageProvider>
      </QueryClientProvider>
    );
  await act(async () => render(42));
  await act(async () => {
    await import("@/components/ChatSidebar/ChatContainer");
    await flushMicrotasks();
  });
  return render;
};

describe("阅读 ChatDock 的受理与失败恢复", () => {
  beforeEach(() => resetActivePageChatContexts());
  afterEach(() => resetActivePageChatContexts());
  const quote = (value: string) => ({
    kind: "media" as const,
    media: "video" as const,
    text: value,
    timeSec: 5,
  });
  it("旧请求受理不会清掉后来替换的新引用，切换页面和会话不会改写其归属", async () => {
    const render = await mountReadingDock();
    await act(async () => openChatWithQuote(quote("引用 A"), readingContext(42)));
    const response = Promise.withResolvers<{ ok: boolean }>();
    ipc.overrides.set("pi-session:prompt", () => response.promise);
    let sending: Promise<void>;
    await act(async () => {
      sending = coreShell.props.onSendMessageContent(text("问题"));
      await flushMicrotasks();
    });
    const created = callsOf("pi-session:create").at(-1)?.args[0];
    expect(callsOf("lineage:record")).toEqual([]);
    expect(promptPayloads().at(-1)?.text).toContain('<active_pdf id="42" />');
    await act(async () => {
      const other = savedChat("other-reading-chat", []);
      seedSessionRow(other);
      useChatSessionStore.getState().publishChat(other);
      useChatSessionStore.getState().setCurrent({ scope: "main-chat", domainRef: null }, other.id);
      render(99);
      openChatWithQuote(quote("引用 B"), readingContext(99));
    });
    await act(async () => {
      response.resolve({ ok: true });
      await sending;
    });
    expect(getPendingChatQuote()).toMatchObject({ text: "引用 B" });
    expect(callsOf("lineage:record").map(call => call.args[0])).toEqual([
      {
        src: { kind: "pdf", id: 42 },
        dst: { kind: "chat-session", id: created.piSessionId },
        relation: "discussed_in",
      },
    ]);
    usedSessionKeys.push(chatSessionKey("main-chat", created.piSessionId));
  });
  it("被拒请求保留原始草稿和引用，重试只合并一次且受理后才关联", async () => {
    await mountReadingDock();
    await act(async () => openChatWithQuote(quote("唯一引用"), readingContext(42)));
    ipc.overrides.set("pi-session:prompt", () => ({ ok: false, error: "拒绝请求" }));
    await act(async () => coreShell.props.onSendMessageContent(text("原始问题")));
    expect(inputShell.state?.text).toBe("原始问题");
    expect(getPendingChatQuote()).toMatchObject({ text: "唯一引用" });
    expect(callsOf("lineage:record")).toEqual([]);
    ipc.overrides.set("pi-session:prompt", () => ({ ok: true }));
    await act(async () => coreShell.props.onSendMessageContent(text(inputShell.state?.text ?? "")));
    expect(
      promptPayloads()
        .at(-1)
        ?.text.match(/唯一引用/g)
    ).toHaveLength(1);
    expect(getPendingChatQuote()).toBeNull();
    expect(callsOf("lineage:record")).toHaveLength(1);
    usedSessionKeys.push(
      chatSessionKey("main-chat", callsOf("pi-session:create").at(-1)?.args[0].piSessionId)
    );
  });
  it("排队后切页仍发送原文档上下文，受理前不写血缘", async () => {
    const render = await mountReadingDock();
    await act(async () => coreShell.props.onSendMessageContent(text("第一问")));
    const created = callsOf("pi-session:create").at(-1)?.args[0];
    const sessionId = created.sessionId;
    const key = chatSessionKey("main-chat", created.piSessionId);
    usedSessionKeys.push(key);
    emitPiEvent(sessionId, { type: "agent_start" });
    await act(async () => openChatWithQuote(quote("排队引用"), readingContext(42)));
    await act(async () => coreShell.props.onSendMessageContent(text("追问")));
    const recorded = callsOf("lineage:record").length;
    expect(getPendingChatQuote()).toBeNull();
    await act(async () => render(99));
    emitPiEvent(sessionId, { type: "agent_settled" });
    await vi.waitFor(() => expect(promptPayloads()).toHaveLength(2));
    expect(promptPayloads()[1].text).toContain('<active_pdf id="42" />');
    expect(promptPayloads()[1].text).not.toContain('<active_pdf id="99" />');
    expect(callsOf("lineage:record")).toHaveLength(recorded + 1);
  });
});

it("手动移除待发引用后，迟到的拒绝不会重新挂回引用", async () => {
  resetActivePageChatContexts();
  await mountReadingDock();
  await act(async () =>
    openChatWithQuote(
      { kind: "media", media: "video", text: "主动取消的引用", timeSec: 1 },
      readingContext(42)
    )
  );
  const reply = Promise.withResolvers<{ ok: boolean; error?: string }>();
  ipc.overrides.set("pi-session:prompt", () => reply.promise);
  let sending: Promise<void>;
  await act(async () => {
    sending = coreShell.props.onSendMessageContent(text("问题"));
    await flushMicrotasks();
  });
  const remove = host.querySelector<HTMLButtonElement>('[aria-label="移除引用"]');
  if (!remove) throw new Error("缺少引用移除入口");
  await act(async () => remove.click());
  expect(getPendingChatQuote()).toBeNull();
  await act(async () => {
    reply.resolve({ ok: false, error: "请求取消" });
    await sending;
  });
  expect(getPendingChatQuote()).toBeNull();
  expect(callsOf("lineage:record")).toEqual([]);
  usedSessionKeys.push(
    chatSessionKey("main-chat", callsOf("pi-session:create").at(-1)?.args[0].piSessionId)
  );
});

it("切页和标注筛选只改变当轮上下文，不重建主会话或修改系统提示与工具清单", async () => {
  resetActivePageChatContexts();
  const render = await mountReadingDock(id => ({
    ...readingContext(id),
    pdfAnnotations: { totalCount: 1, matchedCount: () => 1 },
    buildTurnContext: options =>
      `<active_pdf id="${id}" />${options.includeAnnotations ? `<annotations scope="${options.annotationScope}" />` : ""}`,
  }));
  await act(async () => coreShell.props.onSendMessageContent(text("第一问")));
  const created = callsOf("pi-session:create").at(-1)?.args[0];
  const key = chatSessionKey("main-chat", created.piSessionId);
  usedSessionKeys.push(key);
  emitPiEvent(created.sessionId, { type: "agent_settled" });
  const toggle = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(button =>
    button.textContent?.includes("带入标注")
  );
  if (!toggle) throw new Error("缺少标注开关");
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  const filter = host.querySelector<HTMLSelectElement>('select[aria-label="标注范围"]');
  if (!filter) throw new Error("缺少标注筛选");
  await act(async () => {
    filter.value = "notes";
    filter.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => coreShell.props.onSendMessageContent(text("标注问题")));
  expect(promptPayloads().at(-1)?.text).toContain('<annotations scope="notes" />');
  expect(promptPayloads().at(-1)?.display?.content).toEqual(text("标注问题"));
  emitPiEvent(created.sessionId, { type: "agent_settled" });
  await act(async () => render(99));
  await act(async () => coreShell.props.onSendMessageContent(text("另一份文档")));
  expect(promptPayloads().at(-1)?.text).toContain('<active_pdf id="99" />');
  expect(callsOf("pi-session:create")).toHaveLength(1);
  for (const refresh of callsOf("pi-session:set-system-prompt")) {
    expect(refresh.args[0].systemPrompt).toBe(created.systemPrompt);
  }
  expect(callsOf("pi-session:set-active-tools")).toEqual([]);
});

// 队列编辑与迟到回执不能把已保留的来源、附件或新草稿替换掉。
it("排队编辑后仍携带原文档上下文并向原文档记录关联", async () => {
  await act(async () => resetActivePageChatContexts());
  const render = await mountReadingDock();
  await act(async () => coreShell.props.onSendMessageContent(text("第一问")));
  const created = callsOf("pi-session:create").at(-1)?.args[0];
  const key = chatSessionKey("main-chat", created.piSessionId);
  usedSessionKeys.push(key);
  emitPiEvent(created.sessionId, { type: "agent_start" });
  await act(async () =>
    openChatWithQuote(
      { kind: "pdf", quote: { kind: "selection", pageNumber: 3, text: "来自 A 的证据" } },
      readingContext(42)
    )
  );
  await act(async () => coreShell.props.onSendMessageContent(text("解释这段")));
  expect(piChatRuntime.listQueue(key)).toHaveLength(1);
  await act(async () => render(99));
  await clickStub('[aria-label="编辑待发送消息"]');
  expect(inputShell.state?.text).toContain("来自 A 的证据");
  await act(async () =>
    coreShell.props.onSendMessageContent(coreShell.props.inputRef.current.getValue())
  );
  emitPiEvent(created.sessionId, { type: "agent_settled" });
  await vi.waitFor(() => expect(promptPayloads()).toHaveLength(2));
  expect(promptPayloads()[1].text).toContain('<active_pdf id="42" />');
  expect(promptPayloads()[1].text).not.toContain('<active_pdf id="99" />');
  expect(callsOf("lineage:record").map(call => call.args[0].src)).toEqual([
    { kind: "pdf", id: 42 },
    { kind: "pdf", id: 42 },
  ]);
  await act(async () => resetActivePageChatContexts());
});

it("迟到的发送失败保留用户后来输入的草稿", async () => {
  await act(async () => resetActivePageChatContexts());
  await mountReadingDock();
  await act(async () =>
    openChatWithQuote(
      { kind: "media", media: "video", text: "A 引用", timeSec: 5 },
      readingContext(42)
    )
  );
  const reply = Promise.withResolvers<{ ok: boolean; error?: string }>();
  ipc.overrides.set("pi-session:prompt", () => reply.promise);
  let sending!: Promise<void>;
  await act(async () => {
    sending = coreShell.props.onSendMessageContent(text("原始问题 A"));
    await flushMicrotasks();
  });
  const created = callsOf("pi-session:create").at(-1)?.args[0];
  usedSessionKeys.push(chatSessionKey("main-chat", created.piSessionId));
  await act(async () => coreShell.props.inputRef.current.setValue("正在编辑的新问题 B"));
  await act(async () => {
    reply.resolve({ ok: false, error: "请求被拒绝" });
    await sending;
  });
  expect(inputShell.state?.text).toBe("正在编辑的新问题 B");
  await act(async () => resetActivePageChatContexts());
});

it("关闭后重新打开 ChatDock 保留本轮移除上下文的选择", async () => {
  await act(async () => resetActivePageChatContexts());
  const visibility = { open: true };
  const render = await mountReadingDock(readingContext, visibility);
  await act(async () =>
    openChatWithQuote(
      { kind: "media", media: "video", text: "原句", timeSec: 5 },
      readingContext(42)
    )
  );
  await clickStub('button[title="本轮对话自动感知当前打开的文档；点击可暂时移出"]');
  await act(async () => {
    visibility.open = false;
    render(42);
  });
  await act(async () => {
    visibility.open = true;
    render(42);
  });
  await act(async () => coreShell.props.onSendMessageContent(text("仅解释选句")));
  const created = callsOf("pi-session:create").at(-1)?.args[0];
  usedSessionKeys.push(chatSessionKey("main-chat", created.piSessionId));
  expect(promptPayloads().at(-1)?.text).not.toContain("<active_pdf");
  expect(callsOf("lineage:record")).toEqual([]);
  await act(async () => resetActivePageChatContexts());
});
it("排队编辑后区域截图仍作为附件送给模型", async () => {
  useSettingStore.setState(state => ({
    setting: {
      ...state.setting,
      llmProviders: state.setting.llmProviders.map(provider => ({
        ...provider,
        models: provider.models.map(model => ({
          ...model,
          input: [...model.input, "image" as const],
        })),
      })),
    },
  }));
  await act(async () => resetActivePageChatContexts());
  await mountReadingDock();
  await act(async () => coreShell.props.onSendMessageContent(text("第一问")));
  const created = callsOf("pi-session:create").at(-1)?.args[0];
  const key = chatSessionKey("main-chat", created.piSessionId);
  usedSessionKeys.push(key);
  emitPiEvent(created.sessionId, { type: "agent_start" });
  await act(async () =>
    openChatWithQuote(
      {
        kind: "pdf",
        quote: { kind: "area", pageNumber: 3, text: "", imageUrl: "data:image/png;base64,AQ==" },
      },
      readingContext(42)
    )
  );
  await act(async () => coreShell.props.onSendMessageContent(text("解释截图")));
  expect(piChatRuntime.listQueue(key)[0].some(item => item.type === "image")).toBe(true);
  await clickStub('[aria-label="编辑待发送消息"]');
  await act(async () =>
    coreShell.props.onSendMessageContent(coreShell.props.inputRef.current.getValue())
  );
  emitPiEvent(created.sessionId, { type: "agent_settled" });
  await vi.waitFor(() => expect(promptPayloads()).toHaveLength(2));
  expect(promptPayloads()[1].images).toEqual([{ dataUrl: "data:image/png;base64,AQ==" }]);
  expect(promptPayloads()[1].display.content).toContainEqual(
    expect.objectContaining({ type: "image", image: "data:image/png;base64,AQ==" })
  );
  await act(async () => resetActivePageChatContexts());
});

it("队列编辑在对话面卸载后保留最新内容与原来源，重新打开只发送一次", async () => {
  await act(async () => resetActivePageChatContexts());
  await mountReadingDock();
  await act(async () => coreShell.props.onSendMessageContent(text("第一问")));
  const created = callsOf("pi-session:create").at(-1)?.args[0];
  const key = chatSessionKey("main-chat", created.piSessionId);
  usedSessionKeys.push(key);
  emitPiEvent(created.sessionId, { type: "agent_start" });
  await act(async () => coreShell.props.onSendMessageContent(text("待编辑问题")));
  await clickStub('[aria-label="编辑待发送消息"]');
  await act(async () => coreShell.props.inputRef.current.setValue("修改后的问题"));
  await act(async () => root.unmount());
  expect(piChatRuntime.listQueue(key)).toEqual([text("修改后的问题")]);
  root = createRoot(host);
  const render = await mountReadingDock();
  await act(async () => render(99));
  emitPiEvent(created.sessionId, { type: "agent_settled" });
  await vi.waitFor(() => expect(promptPayloads()).toHaveLength(2));
  expect(promptPayloads()[1].text).toContain('<active_pdf id="42" />');
  expect(promptPayloads()[1].display.content).toEqual(text("修改后的问题"));
  expect(piChatRuntime.listQueue(key)).toEqual([]);
});
