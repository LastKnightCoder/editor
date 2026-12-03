import { pomoText, pomoValue } from "./i18n";
// 活动会话控制器：订阅后端活动会话（query），本地 1s tick 推算 elapsed/remain，
// 提供 start/pause/resume/stop 编排（成功后 invalidate 整个 pomodoro 域）。
// 倒计时归零时自动以「完成」收尾（对齐桌面端 autoStop 语义）；循环会话到点时重拉一次，
// 由后端按真实时间结算阶段，前台时顺带响提示音。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PomodoroPreset, PomodoroSession } from "../../types";
import * as tauri from "../../services/tauri";
import { computeElapsedMs, computeRemainMs } from "./timer";
import { invalidatePomodoroQueries } from "./queries";
import { primeCueAudio, ringCue } from "./cue";
import { syncPomodoroLive } from "../reminders/pomodoroLive";
import { toast } from "../../components/toast";

const MIN_FOCUS_MS = 5 * 60 * 1000;

export type PomodoroTick = {
  session: PomodoroSession;
  elapsedMs: number;
  remainMs: number | null;
};

/** 一组循环的收尾：做完了几轮 */
export type PomodoroCycleResult = { completed: number; rounds: number };

export type UsePomodoroControllerResult = {
  session: PomodoroSession | null;
  /** 活动会话查询是否仍在路上：此时 session 为 null 不能断定"无会话" */
  isActiveLoading: boolean;
  preset: PomodoroPreset | null;
  tick: PomodoroTick | null;
  isRunning: boolean;
  isPaused: boolean;
  /** 倒计时归零自动完成后的标记（UI 展示庆祝态，用户离开页面/点击后清除） */
  justCompleted: boolean;
  /** 自动完成落库的会话快照（庆祝态展示用，不依赖预设仍存在） */
  lastCompleted: PomodoroSession | null;
  /** 循环整组自然走完时的结果（庆祝态展示「本组完成」） */
  cycleResult: PomodoroCycleResult | null;
  /** 循环停住等确认 */
  isWaiting: boolean;
  /** 循环在休息阶段（含停住等进入专注之前的休息） */
  isResting: boolean;
  skipBreak: () => Promise<void>;
  advance: () => Promise<void>;
  clearJustCompleted: () => void;
  /** 成功建立会话返回 true；失败返回 false（错误已上报 onError） */
  start: (preset: PomodoroPreset) => Promise<boolean>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  /** 结束；不足 5 分钟时由 UI 先行确认，此处直接调用（后端对 <5min 不落库） */
  stop: (asComplete?: boolean) => Promise<PomodoroSession | null>;
  busy: boolean;
};

export function usePomodoroController(
  presets: PomodoroPreset[],
  onError: (error: unknown, fallback: string) => void
): UsePomodoroControllerResult {
  const activeQuery = useQuery({
    queryKey: ["pomodoro", "active"],
    queryFn: () => tauri.pomodoroGetActiveSession(),
    staleTime: 0,
    // 每次挂载/窗口聚焦都重拉：沉浸页与主页共用同一后端会话
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });

  const session = activeQuery.data ?? null;
  const isActiveLoading = activeQuery.isPending;
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [justCompleted, setJustCompleted] = useState(false);
  const [lastCompleted, setLastCompleted] = useState<PomodoroSession | null>(null);
  const [cycleResult, setCycleResult] = useState<PomodoroCycleResult | null>(null);
  const autoStopRef = useRef(false);
  /** 已处理过到点的阶段（会话 id 随阶段更新） */
  const phaseEndRef = useRef<number | null>(null);

  // tick：仅存在活动会话时驱动；暂停状态保持 tick（暂停时长仍在累计，表盘冻结在 elapsed）
  const sessionId = session?.id ?? null;
  useEffect(() => {
    if (sessionId == null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [sessionId]);

  useEffect(() => {
    if (!session) {
      autoStopRef.current = false;
    }
  }, [session]);

  const elapsedMs = session ? computeElapsedMs(session, now) : 0;
  const remainMs = session ? computeRemainMs(session, now) : null;

  const stop = useCallback(
    async (asComplete = true) => {
      setBusy(true);
      try {
        const cycle = activeQuery.data?.cycle;
        const saved = await tauri.pomodoroStopSession(asComplete);
        await activeQuery.refetch();
        invalidatePomodoroQueries();
        if (cycle) {
          // 专注中结束时这一轮记下了才算；休息或等确认时上一轮已经算过
          const inFocus = cycle.phase === "focus" && !cycle.waiting;
          const completed = inFocus ? cycle.round - 1 + (saved ? 1 : 0) : cycle.round;
          toast.info(
            pomoText("feedback.cycleEnded", {
              completed: pomoValue(completed),
              rounds: pomoValue(cycle.rounds),
            })
          );
        }
        return saved;
      } catch (error) {
        onError(error, pomoText("feedback.stopFailed"));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [activeQuery, onError]
  );

  // 循环阶段到点：重拉活动会话，后端结算（到点的专注落库、进入下一阶段或停住等确认）
  useEffect(() => {
    const cycle = session?.cycle;
    if (!session || !cycle || session.status !== "running" || cycle.waiting) return;
    if (remainMs == null || remainMs > 0 || phaseEndRef.current === session.id) return;
    phaseEndRef.current = session.id;
    console.info("[pomodoro] cycle-phase-due", {
      sessionId: session.id,
      cycleId: cycle.cycleId,
      phase: cycle.phase,
      round: cycle.round,
      dueAt: session.startTime + session.pauseTotalMs + (session.expectedMs ?? 0),
      processedAt: Date.now(),
      visibility: document.visibilityState,
    });
    // busy 期间沉浸页不会因「暂无会话」退场：整组走完时要先切到庆祝态
    setBusy(true);
    void (async () => {
      try {
        const next = (await activeQuery.refetch()).data ?? null;
        invalidatePomodoroQueries();
        void syncPomodoroLive("cycle-due");
        ringCue(!next ? 3 : cycle.phase === "focus" ? 2 : 1);
        if ("vibrate" in navigator) navigator.vibrate?.(200);
        if (!next) {
          setCycleResult({ completed: cycle.rounds, rounds: cycle.rounds });
          setJustCompleted(true);
        }
      } finally {
        setBusy(false);
      }
    })();
  }, [session, remainMs, activeQuery]);

  // 倒计时归零自动完成（单次番茄：running 态、每会话只触发一次）
  useEffect(() => {
    if (!session || session.cycle || session.status !== "running") return;
    if (remainMs == null || remainMs > 0) return;
    if (autoStopRef.current) return;
    autoStopRef.current = true;
    console.info("[pomodoro] session-due", {
      sessionId: session.id,
      dueAt: session.startTime + session.pauseTotalMs + (session.expectedMs ?? 0),
      processedAt: Date.now(),
      visibility: document.visibilityState,
    });
    void (async () => {
      const saved = await stop(true);
      if (saved) {
        setJustCompleted(true);
        setLastCompleted(saved);
        ringCue(3);
        if ("vibrate" in navigator) navigator.vibrate?.(200);
      }
    })();
  }, [session, remainMs, stop]);

  const start = useCallback(
    async (preset: PomodoroPreset): Promise<boolean> => {
      setBusy(true);
      primeCueAudio();
      setCycleResult(null);
      try {
        const expectedMs = preset.mode === "countdown" ? preset.durationMin * 60 * 1000 : undefined;
        await tauri.pomodoroStartSession(preset.id, expectedMs);
        await activeQuery.refetch();
        return true;
      } catch (error) {
        onError(error, pomoText("feedback.startFailed"));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [activeQuery, onError]
  );

  const pause = useCallback(async () => {
    setBusy(true);
    try {
      await tauri.pomodoroPauseSession();
      await activeQuery.refetch();
    } catch (error) {
      onError(error, pomoText("feedback.pauseFailed"));
    } finally {
      setBusy(false);
    }
  }, [activeQuery, onError]);

  const resume = useCallback(async () => {
    setBusy(true);
    try {
      await tauri.pomodoroResumeSession();
      await activeQuery.refetch();
    } catch (error) {
      onError(error, pomoText("feedback.resumeFailed"));
    } finally {
      setBusy(false);
    }
  }, [activeQuery, onError]);

  const runPhaseAction = useCallback(
    async (action: () => Promise<PomodoroSession | null>, fallback: string) => {
      setBusy(true);
      primeCueAudio();
      try {
        const before = activeQuery.data?.cycle;
        const next = await action();
        await activeQuery.refetch();
        // 长休息被跳过即整组收尾
        if (!next && before) {
          setCycleResult({ completed: before.rounds, rounds: before.rounds });
          setJustCompleted(true);
        }
      } catch (error) {
        onError(error, fallback);
      } finally {
        setBusy(false);
      }
    },
    [activeQuery, onError]
  );

  const skipBreak = useCallback(
    () => runPhaseAction(tauri.pomodoroSkipBreak, pomoText("cycle.couldNotSkip")),
    [runPhaseAction]
  );
  const advance = useCallback(
    () => runPhaseAction(tauri.pomodoroAdvancePhase, pomoText("cycle.couldNotAdvance")),
    [runPhaseAction]
  );

  const preset = useMemo(
    () => (session ? (presets.find(item => item.id === session.presetId) ?? null) : null),
    [session, presets]
  );

  return {
    session,
    isActiveLoading,
    preset,
    tick: session ? { session, elapsedMs, remainMs } : null,
    isRunning: session?.status === "running",
    isPaused: session?.status === "paused",
    justCompleted,
    lastCompleted,
    cycleResult,
    isWaiting: Boolean(session?.cycle?.waiting),
    isResting: isRestingCycle(session),
    skipBreak,
    advance,
    clearJustCompleted: () => {
      setJustCompleted(false);
      setLastCompleted(null);
      setCycleResult(null);
    },
    start,
    pause,
    resume,
    stop,
    busy,
  };
}

/** 休息阶段：正在休息，或停住等进入休息 */
function isRestingCycle(session: PomodoroSession | null): boolean {
  const cycle = session?.cycle;
  if (!cycle) return false;
  return cycle.waiting ? cycle.waiting.next !== "focus" : cycle.phase !== "focus";
}

/** 结束前判断：专注不足 5 分钟需要 UI 二次确认（对齐桌面端规则）；休息与等确认时不记录，无需确认 */
export function needsStopConfirm(tick: PomodoroTick | null): boolean {
  const cycle = tick?.session.cycle;
  if (cycle && (cycle.phase !== "focus" || cycle.waiting)) return false;
  return tick != null && computeElapsedMs(tick.session, Date.now()) < MIN_FOCUS_MS;
}
