import { describe, expect, it } from "vitest";
import { nextPhase, skipBreak, type PhaseStep } from "../pomodoro-cycle";

// 跑完整一组：每个阶段都按到点推进，返回经过的阶段序列
function runSet(rounds: number, longBreakMin: number): string[] {
  const trail: string[] = [];
  let cycle = { phase: "focus" as "focus" | "break" | "long-break", round: 1, rounds };
  for (let guard = 0; guard < 50; guard++) {
    trail.push(`${cycle.phase}${cycle.round}`);
    const step: PhaseStep = nextPhase({ longBreakMin }, cycle);
    if (step.kind === "done") return [...trail, "done"];
    cycle = { phase: step.phase, round: step.round, rounds };
  }
  throw new Error("循环未收敛");
}

describe("循环番茄阶段推进", () => {
  it("4 轮带长休息：专注与休息交替，最后一轮后长休息再收组", () => {
    expect(runSet(4, 15)).toEqual([
      "focus1",
      "break1",
      "focus2",
      "break2",
      "focus3",
      "break3",
      "focus4",
      "long-break4",
      "done",
    ]);
  });

  it("长休息设为 0 时最后一轮专注后直接收组", () => {
    expect(runSet(2, 0)).toEqual(["focus1", "break1", "focus2", "done"]);
  });

  it("休息中跳过进入下一轮专注，长休息中跳过直接收组", () => {
    expect(skipBreak({ phase: "break", round: 2, rounds: 4 })).toEqual({
      kind: "phase",
      phase: "focus",
      round: 3,
    });
    expect(skipBreak({ phase: "long-break", round: 4, rounds: 4 })).toEqual({ kind: "done" });
  });

  it("专注中不能跳过；停住等确认时按待进入的阶段判断", () => {
    expect(skipBreak({ phase: "focus", round: 1, rounds: 4 })).toBeNull();
    // 专注到点停住、待进入休息：跳过即开始下一轮
    expect(skipBreak({ phase: "focus", round: 1, rounds: 4, waiting: { next: "break" } })).toEqual({
      kind: "phase",
      phase: "focus",
      round: 2,
    });
    // 休息到点停住、待进入专注：没有可跳过的休息
    expect(
      skipBreak({ phase: "break", round: 1, rounds: 4, waiting: { next: "focus" } })
    ).toBeNull();
  });
});
