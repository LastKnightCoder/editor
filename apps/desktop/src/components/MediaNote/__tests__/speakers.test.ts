import { describe, expect, it } from "vitest";
import { assignSpeakers, preserveSpeakerAssignments } from "../speakers";

const seg = (start: number, end: number): { start: number; end: number; speakerId?: string } => ({
  start,
  end,
});

describe("assignSpeakers", () => {
  it("每句归给重叠最长的说话人，编号按首次出现排为 S1、S2", () => {
    const result = assignSpeakers(
      [seg(0, 1000), seg(1000, 3000)],
      [
        { startMs: 0, endMs: 1200, speaker: "speaker_03" },
        { startMs: 1200, endMs: 3000, speaker: "speaker_00" },
      ]
    );
    expect(result.map(item => item.speakerId)).toEqual(["S1", "S2"]);
  });

  // 分离程序会跳过停顿与很短的片段，落在空隙里的句子不应变成「无人」打断分轮
  it("与任何轮次都不重叠的句子沿用上一句的说话人", () => {
    const result = assignSpeakers(
      [seg(0, 1000), seg(5000, 5500), seg(9000, 9500)],
      [
        { startMs: 0, endMs: 1000, speaker: "speaker_01" },
        { startMs: 9000, endMs: 9500, speaker: "speaker_02" },
      ]
    );
    expect(result.map(item => item.speakerId)).toEqual(["S1", "S1", "S2"]);
  });

  it("开头的句子没有任何重叠时不编造说话人", () => {
    const result = assignSpeakers([seg(0, 500)], [{ startMs: 1000, endMs: 2000, speaker: "x" }]);
    expect(result[0].speakerId).toBeUndefined();
  });
});

it("重新断句按累计重叠保留人工说话人编号且不向无归属区间外推", () => {
  const next = preserveSpeakerAssignments(
    [seg(0, 3000), seg(3000, 4500), seg(5000, 6000)],
    [
      { ...seg(0, 1000), speakerId: "S7" },
      { ...seg(1000, 1800), speakerId: "S2" },
      { ...seg(1800, 3000), speakerId: "S2" },
      { ...seg(3000, 4500), speakerId: "S7" },
    ]
  );
  expect(next.map(item => item.speakerId)).toEqual(["S2", "S7", undefined]);
});
