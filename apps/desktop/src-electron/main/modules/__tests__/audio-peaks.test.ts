import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock("electron-log", () => ({ default: { warn: vi.fn() } }));
vi.mock("../../utils/FfmpegService", () => ({ default: { ensureBinary: vi.fn() } }));

import { createPeakAccumulator } from "../audio-peaks";

const pcm = (...samples: number[]) => {
  const buffer = Buffer.alloc(samples.length * 2);
  samples.forEach((value, index) => buffer.writeInt16LE(value, index * 2));
  return buffer;
};

describe("createPeakAccumulator", () => {
  it("样本被拆在两块数据之间时仍按完整样本取峰值", () => {
    const data = pcm(100, -400, 200, 800);
    const accumulator = createPeakAccumulator(2);
    // ffmpeg 的输出块可能在样本中间切开
    accumulator.push(data.subarray(0, 3));
    accumulator.push(data.subarray(3));
    expect(accumulator.finish(4)).toEqual({ peaks: [0.5, 1], durationMs: 1000 });
  });

  it("末尾不满一格的样本也算一个峰值，时长按全部样本计", () => {
    const accumulator = createPeakAccumulator(4);
    accumulator.push(pcm(10, 20, 30, 40, -20));
    expect(accumulator.finish(5)).toEqual({ peaks: [1, 0.5], durationMs: 1000 });
  });

  it("全是静音时峰值为 0 而不是 NaN", () => {
    const accumulator = createPeakAccumulator(2);
    accumulator.push(pcm(0, 0, 0));
    expect(accumulator.finish(3).peaks).toEqual([0, 0]);
  });
});
