/**
 * 循环番茄的阶段推进：给定预设与当前阶段，算出到点或跳过后去哪。
 * 纯函数，桌面主进程与手机端共用（手机端 Rust 侧 pomodoro_cycle.rs 同口径）。
 */

export type PomodoroPhase = "focus" | "break" | "long-break";

interface PomodoroCycleSettings {
  breakMin: number;
  longBreakMin: number;
}

interface PomodoroCycleState {
  rounds: number;
  round: number;
  phase: PomodoroPhase;
  waiting?: { next: PomodoroPhase };
}

export const MINUTE_MS = 60_000;

export type PhaseStep = { kind: "phase"; phase: PomodoroPhase; round: number } | { kind: "done" };

/** 提示音声型：专注结束两下、休息结束一下、整组完成三下 */
export function cueTimes(from: PomodoroPhase, step: PhaseStep): number {
  if (step.kind === "done") return 3;
  return from === "focus" ? 2 : 1;
}

/** 当前阶段自然结束后的下一步 */
export function nextPhase(
  settings: Pick<PomodoroCycleSettings, "longBreakMin">,
  cycle: Pick<PomodoroCycleState, "phase" | "round" | "rounds">
): PhaseStep {
  if (cycle.phase === "focus") {
    if (cycle.round < cycle.rounds) return { kind: "phase", phase: "break", round: cycle.round };
    return settings.longBreakMin > 0
      ? { kind: "phase", phase: "long-break", round: cycle.round }
      : { kind: "done" };
  }
  if (cycle.phase === "break") return { kind: "phase", phase: "focus", round: cycle.round + 1 };
  return { kind: "done" };
}

/** 跳过休息：普通休息进下一轮专注，长休息直接收组。专注中不能跳过，返回 null */
export function skipBreak(
  cycle: Pick<PomodoroCycleState, "phase" | "round" | "rounds" | "waiting">
): PhaseStep | null {
  const pending = cycle.waiting?.next ?? cycle.phase;
  if (pending === "focus") return null;
  if (pending === "long-break") return { kind: "done" };
  // 等确认停在「休息前」时 round 仍是刚完成的那轮；休息中同样是上一轮
  return { kind: "phase", phase: "focus", round: cycle.round + 1 };
}

/** 阶段的预期时长 */
export function phaseMs(
  settings: Pick<PomodoroCycleSettings, "breakMin" | "longBreakMin">,
  focusMin: number,
  phase: PomodoroPhase
): number {
  const minutes =
    phase === "focus" ? focusMin : phase === "break" ? settings.breakMin : settings.longBreakMin;
  return minutes * MINUTE_MS;
}
