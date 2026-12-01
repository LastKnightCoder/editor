/** 番茄示意的循环阶段推进：每个阶段的时长、示意压缩速度与下一阶段 */

export interface CycleSetting {
  rounds: number;
  breakMin: number;
  /** 0 = 最后一轮后直接结束 */
  longBreakMin: number;
}

export type CyclePhase = "focus" | "break" | "long-break";

/** 示意里每个阶段走几秒：一整组十几秒看完 */
const PHASE_DEMO_SECONDS: Record<CyclePhase, number> = {
  focus: 2.5,
  break: 1.5,
  "long-break": 2,
};

export const phaseSeconds = (phase: CyclePhase, focusMin: number, cycle: CycleSetting) =>
  (phase === "focus" ? focusMin : phase === "break" ? cycle.breakMin : cycle.longBreakMin) * 60;

/** 每 100ms 推进的模拟秒数 */
export const phaseStep = (phase: CyclePhase, focusMin: number, cycle: CycleSetting) =>
  phaseSeconds(phase, focusMin, cycle) / PHASE_DEMO_SECONDS[phase] / 10;

/** 一个阶段走完（或跳过休息）后的去向；null 表示整组结束 */
export function nextPhase(phase: CyclePhase, done: number, cycle: CycleSetting): CyclePhase | null {
  if (phase === "long-break") return null;
  if (phase === "break") return "focus";
  if (done < cycle.rounds) return "break";
  return cycle.longBreakMin > 0 ? "long-break" : null;
}
