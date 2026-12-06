import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";

const io = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: io.spawn, default: { spawn: io.spawn } }));
vi.mock("node:fs/promises", () => ({
  default: {
    stat: async () => ({ size: 10, mtimeMs: 1 }),
    readFile: async () => {
      throw new Error("uncached");
    },
    mkdir: async () => undefined,
    writeFile: async () => undefined,
  },
}));
vi.mock("../../utils/PathUtil", () => ({ default: { getAppDir: () => "/test-audio-cache" } }));

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock("electron-log", () => ({ default: { warn: vi.fn() } }));
vi.mock("../../utils/FfmpegService", () => ({ default: { ensureBinary: vi.fn() } }));

import { createPeakAccumulator, getAudioPeaks } from "../audio-peaks";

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

it("不同音频解码受共享并发上限约束，解码失败仍释放名额", async () => {
  const children: Array<EventEmitter & { stdout: EventEmitter; stderr: EventEmitter }> = [];
  io.spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    children.push(child);
    return child;
  });
  const requests = ["/one.wav", "/two.wav", "/three.wav"].map(getAudioPeaks);
  await vi.waitFor(() => expect(children).toHaveLength(2));
  children[0].emit("close", 1);
  await vi.waitFor(() => expect(children).toHaveLength(3));
  for (const child of children.slice(1)) {
    child.stdout.emit("data", pcm(100, -400));
    child.emit("close", 0);
  }
  const results = await Promise.all(requests);
  expect(results[0]).toBeNull();
  expect(results.slice(1).map(result => result?.peaks)).toEqual([[1], [1]]);
});
