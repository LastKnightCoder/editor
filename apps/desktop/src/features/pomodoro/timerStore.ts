/**
 * 番茄钟运行态 store —— 计时在主进程，这里只镜像「当前会话 + 背景音」并推导结束结果。
 *
 * 通知 handler 在模块级随 WebSocket client 常驻注册（client 替换时迁移），不随页面卸载或
 * Activity 停驻丢失；主页面、侧栏徽标、小窗、沉浸窗各自的渲染进程各有一份。
 * 显示用的秒级时间由组件以本机时钟推导（sessionTiming），store 只在会话状态变化时更新，
 * 避免每秒 tick 让全部订阅者重渲染。
 */

import { create } from "zustand";
import { useEffect, useState } from "react";
import {
  advancePomodoroPhase,
  getActivePomodoroSession,
  getPomodoroCue,
  setPomodoroCue,
  skipPomodoroBreak,
  getBackgroundSound,
  pausePomodoroSession,
  resumePomodoroSession,
  setBackgroundSound,
  startPomodoroSession,
  stopPomodoroSession,
  updatePomodoroBinding,
} from "@/commands/pomodoro";
import { useBackendWebsocketStore } from "@/stores/useBackendWebsocketStore";
import type { BackgroundSoundType, PomodoroCueSettings } from "@/types/pomodoro";
import type { PomodoroBindTarget, PomodoroPreset, PomodoroSession } from "@/types";
import { endedSession, sessionTiming, type EndedSession } from "./model";

export interface PomodoroEndResult extends EndedSession {
  /** 循环整组结束：完成的轮数与总轮数（单次番茄为空） */
  cycle?: { completed: number; rounds: number };
  /** 每次结束自增，订阅方据此判断「新结果」 */
  seq: number;
  endedAt: number;
}

interface PomodoroTimerState {
  session: PomodoroSession | null;
  sound: BackgroundSoundType;
  volume: number;
  cue: PomodoroCueSettings;
  /** 已与主进程同步过一次（未同步前不渲染「空闲」以免闪烁） */
  ready: boolean;
  lastResult: PomodoroEndResult | null;
  /** 每离开一个会落库的阶段自增：循环中各轮落库后据此刷新账本 */
  recordSeq: number;
}

export const usePomodoroTimer = create<PomodoroTimerState>()(() => ({
  session: null,
  sound: null,
  volume: 50,
  cue: { sound: "woodblock", volume: 70 },
  ready: false,
  lastResult: null,
  recordSeq: 0,
}));

const sameSession = (a: PomodoroSession | null, b: PomodoroSession | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.startTime === b.startTime &&
    a.status === b.status &&
    a.pauseCount === b.pauseCount &&
    a.pauseTotalMs === b.pauseTotalMs &&
    a.boundEventId === b.boundEventId &&
    a.boundTodoId === b.boundTodoId &&
    a.boundTitle === b.boundTitle &&
    a.cycle?.phase === b.cycle?.phase &&
    a.cycle?.round === b.cycle?.round &&
    a.cycle?.waiting?.next === b.cycle?.waiting?.next);

/**
 * 结束回报：单次番茄在会话消失时产出；循环只在整组结束时产出一次，
 * 汇总本组落库的专注（休息、等确认阶段不计）。
 */
const cycleTally = { cycleId: 0, completed: 0, focusMs: 0, startTime: 0 };

function tallyFocus(prev: PomodoroSession, endedAt: number) {
  const cycle = prev.cycle;
  if (!cycle) return;
  if (cycleTally.cycleId !== cycle.cycleId)
    Object.assign(cycleTally, {
      cycleId: cycle.cycleId,
      completed: 0,
      focusMs: 0,
      startTime: prev.startTime,
    });
  if (cycle.phase !== "focus" || cycle.waiting) return;
  const ended = endedSession(prev, endedAt);
  if (ended.saved) {
    cycleTally.completed++;
    cycleTally.focusMs += ended.focusMs;
  }
}

function applySession(next: PomodoroSession | null) {
  const { session: prev, lastResult } = usePomodoroTimer.getState();
  if (sameSession(prev, next)) return;
  const endedAt = Date.now();
  // 同组内离开一个专注阶段（进入休息 / 停住等确认）即计一次
  const leftFocus =
    !!prev?.cycle &&
    !prev.cycle.waiting &&
    prev.cycle.phase === "focus" &&
    (!next || next.startTime !== prev.startTime || !!next.cycle?.waiting);
  if (prev?.cycle && leftFocus) tallyFocus(prev, endedAt);
  if (leftFocus && next) usePomodoroTimer.setState(state => ({ recordSeq: state.recordSeq + 1 }));
  if (prev && !next) {
    const base = endedSession(prev, endedAt);
    const result: PomodoroEndResult = prev.cycle
      ? {
          ...base,
          startTime: cycleTally.startTime || prev.startTime,
          focusMs: cycleTally.focusMs,
          saved: cycleTally.completed > 0,
          expectedMs: undefined,
          cycle: { completed: cycleTally.completed, rounds: prev.cycle.rounds },
          seq: (lastResult?.seq ?? 0) + 1,
          endedAt,
        }
      : { ...base, seq: (lastResult?.seq ?? 0) + 1, endedAt };
    usePomodoroTimer.setState({ session: null, lastResult: result });
    return;
  }
  usePomodoroTimer.setState({ session: next });
}

const onActiveChanged = (payload: unknown) => applySession((payload as PomodoroSession) ?? null);
const onTick = (payload: unknown) =>
  applySession((payload as { session: PomodoroSession }).session);
const onSoundChanged = (payload: unknown) => {
  const { backgroundSound, backgroundVolume } = payload as {
    backgroundSound: BackgroundSoundType;
    backgroundVolume: number;
  };
  usePomodoroTimer.setState({ sound: backgroundSound, volume: backgroundVolume });
};

/** 主动对齐主进程（首次就绪、窗口重新可见时） */
export async function syncPomodoroTimer() {
  const [session, sound, cue] = await Promise.all([
    getActivePomodoroSession(),
    getBackgroundSound(),
    getPomodoroCue(),
  ]);
  if (session?.cycle && cycleTally.cycleId !== session.cycle.cycleId)
    // 中途打开的窗口不知道之前几轮的时长：只按轮次计数，时长汇总以账本为准
    Object.assign(cycleTally, {
      cycleId: session.cycle.cycleId,
      completed: session.cycle.round - 1,
      focusMs: 0,
      startTime: session.cycle.cycleId,
    });
  usePomodoroTimer.setState({
    cue,
    session,
    sound: sound.backgroundSound,
    volume: sound.backgroundVolume,
    ready: true,
  });
}

type Client = ReturnType<typeof useBackendWebsocketStore.getState>["client"];
let boundClient: Client = null;
function bindClient(client: Client) {
  if (client === boundClient) return;
  boundClient?.unregisterNotificationHandler("pomodoro:active-session-changed", onActiveChanged);
  boundClient?.unregisterNotificationHandler("pomodoro:tick", onTick);
  boundClient?.unregisterNotificationHandler("pomodoro:background-sound-changed", onSoundChanged);
  client?.registerNotificationHandler("pomodoro:active-session-changed", onActiveChanged);
  client?.registerNotificationHandler("pomodoro:tick", onTick);
  client?.registerNotificationHandler("pomodoro:background-sound-changed", onSoundChanged);
  boundClient = client;
}

const syncQuietly = () =>
  syncPomodoroTimer().catch(error => console.error("番茄钟状态同步失败:", error));

bindClient(useBackendWebsocketStore.getState().client);
if (useBackendWebsocketStore.getState().isServerReady) void syncQuietly();
useBackendWebsocketStore.subscribe((state, prev) => {
  bindClient(state.client);
  if (state.isServerReady && !prev.isServerReady) void syncQuietly();
});

/* ---------- 命令 ---------- */

export const pomodoroActions = {
  start(preset: PomodoroPreset, target?: PomodoroBindTarget | null) {
    const expectedMs = preset.mode === "countdown" ? preset.durationMin * 60_000 : undefined;
    return startPomodoroSession({ presetId: preset.id, expectedMs, target });
  },
  /** 修改 / 清除进行中会话的绑定 */
  bind: (target: PomodoroBindTarget | null) => updatePomodoroBinding(target),
  pause: () => pausePomodoroSession(),
  skipBreak: () => skipPomodoroBreak(),
  advance: () => advancePomodoroPhase(),
  setCue(patch: Partial<PomodoroCueSettings>, preview = false) {
    usePomodoroTimer.setState(state => ({ cue: { ...state.cue, ...patch } }));
    return setPomodoroCue({ ...patch, preview });
  },
  resume: () => resumePomodoroSession(),
  toggle() {
    const { session } = usePomodoroTimer.getState();
    if (!session) return Promise.resolve(null);
    return session.status === "paused" ? resumePomodoroSession() : pausePomodoroSession();
  },
  /** 用户手动结束：倒计时未到点记为 stopped（到点 / 正计时记为 completed）；循环中结束整组 */
  stop() {
    const { session } = usePomodoroTimer.getState();
    if (!session) return Promise.resolve(null);
    if (session.cycle && (session.cycle.phase !== "focus" || session.cycle.waiting))
      return stopPomodoroSession(false);
    const { remainMs } = sessionTiming(session, Date.now());
    return stopPomodoroSession(!(remainMs !== undefined && remainMs > 0));
  },
  setSound(sound: BackgroundSoundType) {
    usePomodoroTimer.setState({ sound });
    return setBackgroundSound({ backgroundSound: sound });
  },
  setVolume(volume: number) {
    usePomodoroTimer.setState({ volume });
    return setBackgroundSound({ backgroundVolume: volume });
  },
};

/**
 * 秒级「现在」：有会话时每秒刷新一次（按整秒边界去重），无会话时停表。
 * 计时显示由此推导，不依赖主进程 tick 的到达节奏。
 */
export function useSecondNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    let lastSecond = Math.floor(Date.now() / 1000);
    const timer = window.setInterval(() => {
      const t = Date.now();
      const second = Math.floor(t / 1000);
      if (second !== lastSecond) {
        lastSecond = second;
        setNow(t);
      }
    }, 200);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

/** 当前会话 + 秒级计时（无会话时 timing 为 null） */
export function useLiveTiming() {
  const session = usePomodoroTimer(s => s.session);
  const now = useSecondNow(session != null);
  return { session, timing: session ? sessionTiming(session, now) : null, now };
}
