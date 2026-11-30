import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (_event: unknown, payload: unknown) => void>(),
  invoke: vi.fn(),
  terminals: new Set<HTMLElement>(),
}));
vi.mock("@/electron", () => ({
  on: (channel: string, listener: (_event: unknown, payload: unknown) => void) =>
    mocks.handlers.set(channel, listener),
  off: (channel: string) => mocks.handlers.delete(channel),
  invoke: mocks.invoke,
}));
vi.mock("@/commands/piSession", () => ({
  piSessionTerminalInput: async () => ({ ok: true }),
}));
vi.mock("@/services/piTerminal", () => ({
  connectPiTerminal: (element: HTMLElement) => {
    mocks.terminals.add(element);
    return { dispose: () => mocks.terminals.delete(element) };
  },
}));
vi.mock("@tau/ui", () => ({
  Button: ({
    children,
    onClick,
    disabled,
  }: {
    children: ReactNode;
    onClick(): void;
    disabled?: boolean;
  }) => (
    <button onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
  IconButton: ({ children, onClick }: { children: ReactNode; onClick(): void }) => (
    <button onClick={onClick}>{children}</button>
  ),
  Popover: ({ trigger, children }: { trigger: ReactNode; children: ReactNode }) => (
    <div>
      {trigger}
      {children}
    </div>
  ),
  toast: { error: vi.fn() },
}));
vi.mock("@/components/ChatSidebar/sidebar.i18n", () => ({
  useSidebarI18n: () => ({ t: (key: string) => key }),
}));
vi.mock("@/services/piChatRuntime", () => ({
  piChatRuntime: {
    findBySessionId: (sessionId: string) => ({
      databaseName: sessionId === "other" ? "other" : "work",
      chatScope: "main-chat",
      chatId: sessionId,
      title: sessionId,
    }),
  },
}));
vi.mock("@/services/piChatSession", () => ({
  piChatSessionManager: { resolveStartingConversationKey: () => undefined },
}));
vi.mock("@/stores/useSettingStore", () => ({
  default: { getState: () => ({ setting: { database: { active: "work.db" } } }) },
}));
vi.mock("@/app/settingsStore", () => ({ useSettingsStore: { getState: () => ({ open: false }) } }));
vi.mock("@/services/page-navigation", () => ({ getPageNavigation: vi.fn() }));
vi.mock("@/services/notifications/notify", () => ({ appNotify: vi.fn() }));
vi.mock("@/services/notifications/aiTaskTargets", () => ({ openChatTarget: vi.fn() }));

import { PiTerminalHost, usePiTerminal } from "../PiTerminalHost";
import { PiTerminalDock } from "../PiTerminalDock";
import { PiTerminalAttention } from "../PiTerminalAttention";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.handlers.clear();
  mocks.terminals.clear();
  usePiTerminal.setState({ pending: {}, collapsed: {}, manual: {}, owners: {} });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("右栏隐藏后，对话页接管同一会话的终端并能在返回时交还", async () => {
  usePiTerminal.setState({ pending: { session: 1 } });
  const surfaces = (page: boolean) => (
    <>
      <div data-surface="dock" hidden={page}>
        <PiTerminalDock sessionId="session" isVisible={!page} />
      </div>
      {page && (
        <div data-surface="page">
          <PiTerminalDock sessionId="session" isVisible />
        </div>
      )}
    </>
  );
  await act(async () => root.render(surfaces(false)));
  expect([...mocks.terminals].every(element => element.closest('[data-surface="dock"]'))).toBe(
    true
  );
  await act(async () => root.render(surfaces(true)));
  expect(
    [...mocks.terminals].map(element =>
      element.closest("[data-surface]")?.getAttribute("data-surface")
    )
  ).toEqual(["page"]);
  await act(async () => root.render(surfaces(false)));
  expect(
    [...mocks.terminals].map(element =>
      element.closest("[data-surface]")?.getAttribute("data-surface")
    )
  ).toEqual(["dock"]);
});

it("资料库后缀不影响当前库的待处理提示，其他库不会混入", async () => {
  usePiTerminal.setState({ pending: { current: 1, other: 1 } });
  await act(async () => root.render(<PiTerminalAttention />));
  const targets = [...host.querySelectorAll("button")].filter(
    button => button.textContent === "current" || button.textContent === "other"
  );
  expect(targets.map(button => button.textContent)).toEqual(["current"]);
});

it("初始化期间的新交互携带完整层数，关闭一层不会隐藏剩下的交互", async () => {
  let snapshot!: (value: { sessionId: string; events: object[] }[]) => void;
  mocks.invoke.mockReturnValue(
    new Promise(resolve => {
      snapshot = resolve;
    })
  );
  await act(async () => root.render(<PiTerminalHost />));
  await act(async () =>
    mocks.handlers.get("pi-session-ui")?.(null, {
      sessionId: "session",
      phase: "prompt-start",
      pendingCount: 2,
    })
  );
  await act(async () => snapshot([{ sessionId: "session", events: [{}] }]));
  expect(usePiTerminal.getState().pending.session).toBe(2);
  await act(async () =>
    mocks.handlers.get("pi-session-ui")?.(null, {
      sessionId: "session",
      phase: "prompt-end",
      pendingCount: 1,
    })
  );
  expect(usePiTerminal.getState().pending.session).toBe(1);
});

it("新交互结束或会话关闭后，迟到快照不会恢复等待状态", async () => {
  let snapshot!: (value: { sessionId: string; events: object[] }[]) => void;
  mocks.invoke.mockReturnValue(
    new Promise(resolve => {
      snapshot = resolve;
    })
  );
  await act(async () => root.render(<PiTerminalHost />));
  await act(async () => {
    mocks.handlers.get("pi-session-ui")?.(null, {
      sessionId: "ended",
      phase: "prompt-end",
      pendingCount: 0,
    });
    mocks.handlers.get("pi-session-context-closed")?.(null, { sessionId: "closed" });
  });
  await act(async () =>
    snapshot([
      { sessionId: "ended", events: [{}] },
      { sessionId: "closed", events: [{}] },
    ])
  );
  expect(usePiTerminal.getState().pending).toEqual({});
});
