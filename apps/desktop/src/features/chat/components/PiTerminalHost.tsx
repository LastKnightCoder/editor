import { useEffect, useSyncExternalStore } from "react";
import { create } from "zustand";
import { on, off, invoke } from "@/electron";
import { piChatSessionManager } from "@/services/piChatSession";
import type { JsonValue } from "@tau/plugins";
import type { PiSessionUiPromptUpdate } from "../../../../shared/agent-terminal";

interface PiTerminalState {
  /** 会话 → 未结束的原生交互层数（扩展可以嵌套弹出）。 */
  pending: Record<string, number>;
  /** 用户收起的会话：交互仍在等待，只显示等待条。 */
  collapsed: Record<string, true>;
  /** 用户主动打开终端的会话（没有交互也显示）。 */
  manual: Record<string, true>;
  /** 会话 → 当前挂着终端的停靠面板；同一会话只允许一个输入端。 */
  owners: Record<string, string>;
}

export const usePiTerminal = create<PiTerminalState>()(() => ({
  pending: {},
  collapsed: {},
  manual: {},
  owners: {},
}));

const without = <T,>(record: Record<string, T>, key: string): Record<string, T> => {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
};

export function isPiTerminalOpenInState(state: PiTerminalState, sessionId: string): boolean {
  return !!state.manual[sessionId] || (!!state.pending[sessionId] && !state.collapsed[sessionId]);
}

export function isPiTerminalOpen(sessionId: string): boolean {
  return isPiTerminalOpenInState(usePiTerminal.getState(), sessionId);
}

const subscribePiSessions = (listener: () => void) =>
  piChatSessionManager.subscribeSessions?.(listener) ?? (() => {});

/** 订阅某对话当前关联的 Pi 运行时 sessionId（启动中或活跃会话）。 */
export function usePiTerminalSessionId(
  chatScope: string,
  chatId: string,
  databaseName?: string
): string | undefined {
  return useSyncExternalStore(
    subscribePiSessions,
    () => piChatSessionManager.resolveSessionId?.(chatScope, chatId, databaseName),
    () => undefined
  );
}

export function openPiTerminal(sessionId: string): void {
  usePiTerminal.setState(state => ({
    manual: { ...state.manual, [sessionId]: true },
    collapsed: without(state.collapsed, sessionId),
  }));
}

/** 打开或收起；force 为 true 时只打开。 */
export function togglePiTerminal(sessionId: string, force = false): void {
  if (!force && isPiTerminalOpen(sessionId)) collapsePiTerminal(sessionId);
  else openPiTerminal(sessionId);
}

/** 收起：有交互时保留等待，没有交互时关掉手动打开的终端。 */
export function collapsePiTerminal(sessionId: string): void {
  usePiTerminal.setState(state =>
    state.pending[sessionId]
      ? {
          collapsed: { ...state.collapsed, [sessionId]: true },
          manual: without(state.manual, sessionId),
        }
      : { manual: without(state.manual, sessionId) }
  );
}

export function expandPiTerminal(sessionId: string): void {
  usePiTerminal.setState(state => ({ collapsed: without(state.collapsed, sessionId) }));
}

export function claimPiTerminal(sessionId: string, owner: string): boolean {
  const current = usePiTerminal.getState().owners[sessionId];
  if (current && current !== owner) return false;
  if (!current)
    usePiTerminal.setState(state => ({ owners: { ...state.owners, [sessionId]: owner } }));
  return true;
}

export function releasePiTerminal(sessionId: string, owner: string): void {
  usePiTerminal.setState(state =>
    state.owners[sessionId] === owner ? { owners: without(state.owners, sessionId) } : {}
  );
}

function promptChanged(sessionId: string, count: number, expand = false) {
  usePiTerminal.setState(state => {
    if (count > 0)
      return {
        pending: { ...state.pending, [sessionId]: count },
        // 新的交互弹出时自动展开，避免等待条下藏着一个没看到的问题。
        ...(expand ? { collapsed: without(state.collapsed, sessionId) } : {}),
      };
    return {
      pending: without(state.pending, sessionId),
      collapsed: without(state.collapsed, sessionId),
    };
  });
}

function sessionClosed(sessionId: string) {
  usePiTerminal.setState(state => ({
    pending: without(state.pending, sessionId),
    collapsed: without(state.collapsed, sessionId),
    manual: without(state.manual, sessionId),
  }));
}

/** 接收主进程的原生交互开合事件；界面由对话内的停靠面板按会话渲染。 */
export function PiTerminalHost() {
  useEffect(() => {
    usePiTerminal.setState({ pending: {}, collapsed: {}, manual: {} });
    let active = true;
    let snapshotPending = true;
    const changed = new Set<string>();
    const prompt = (_event: unknown, payload: PiSessionUiPromptUpdate) => {
      if (snapshotPending) changed.add(payload.sessionId);
      promptChanged(payload.sessionId, payload.pendingCount, payload.phase === "prompt-start");
    };
    const closed = (_event: unknown, payload: { sessionId: string }) => {
      if (snapshotPending) changed.add(payload.sessionId);
      sessionClosed(payload.sessionId);
    };
    on("pi-session-ui", prompt);
    on("pi-session-context-closed", closed);
    void invoke<{ sessionId: string; events: JsonValue[] }[]>("pi-session:ui-prompts")
      .then(snapshot => {
        if (!active) return;
        for (const item of snapshot) {
          // 实时事件带完整层数，可直接覆盖快照；增减事件无法独立还原重载前的交互。
          if (changed.has(item.sessionId)) continue;
          promptChanged(item.sessionId, item.events.length);
        }
      })
      .catch(console.error)
      .finally(() => {
        snapshotPending = false;
        changed.clear();
      });
    return () => {
      active = false;
      off("pi-session-ui", prompt);
      off("pi-session-context-closed", closed);
    };
  }, []);
  return null;
}
