/**
 * 音频波形峰值：ffmpeg 解码为 8 kHz 单声道 PCM，每 0.25 秒取一个峰值；
 * 结果按文件路径 + 大小 + 修改时间缓存到应用目录，长录音也只解码一次。
 */

import { ipcMain } from "electron";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import log from "electron-log";
import FfmpegService from "../utils/FfmpegService";
import PathUtil from "../utils/PathUtil";

const SAMPLE_RATE = 8000;
const SAMPLES_PER_PEAK = SAMPLE_RATE / 4;
const CACHE_VERSION = 1;

export interface AudioPeaks {
  /** 归一化峰值（0 - 1），每个对应 0.25 秒 */
  peaks: number[];
  durationMs: number;
}

/** 把 16 位小端 PCM 流按固定样本数分桶取绝对值最大值；跨块的半个样本与未满的桶留到下一块 */
export function createPeakAccumulator(samplesPerPeak = SAMPLES_PER_PEAK) {
  const raw: number[] = [];
  let carry: Buffer | null = null;
  let bucketMax = 0;
  let bucketCount = 0;
  let samples = 0;
  return {
    push(chunk: Buffer) {
      const data = carry ? Buffer.concat([carry, chunk]) : chunk;
      const usable = data.length - (data.length % 2);
      carry = usable < data.length ? data.subarray(usable) : null;
      for (let offset = 0; offset < usable; offset += 2) {
        const value = Math.abs(data.readInt16LE(offset));
        if (value > bucketMax) bucketMax = value;
        if (++bucketCount === samplesPerPeak) {
          raw.push(bucketMax);
          bucketMax = 0;
          bucketCount = 0;
        }
      }
      samples += usable / 2;
    },
    finish(sampleRate = SAMPLE_RATE): AudioPeaks {
      if (bucketCount > 0) raw.push(bucketMax);
      const max = raw.reduce((a, b) => Math.max(a, b), 0);
      return {
        peaks: raw.map(value => (max > 0 ? Math.round((value / max) * 1000) / 1000 : 0)),
        durationMs: Math.round((samples / sampleRate) * 1000),
      };
    },
  };
}

const cacheDir = () => path.join(PathUtil.getAppDir(), "cache", "audio-peaks");

async function cacheKey(filePath: string) {
  const stat = await fs.stat(filePath);
  return crypto
    .createHash("sha1")
    .update(JSON.stringify([CACHE_VERSION, path.resolve(filePath), stat.size, stat.mtimeMs]))
    .digest("hex");
}

function decode(ffmpeg: string, filePath: string): Promise<AudioPeaks> {
  return new Promise((resolve, reject) => {
    const accumulator = createPeakAccumulator();
    const child = spawn(
      ffmpeg,
      [
        "-v",
        "error",
        "-i",
        filePath,
        "-vn",
        "-ac",
        "1",
        "-ar",
        String(SAMPLE_RATE),
        "-f",
        "s16le",
        "-",
      ],
      { windowsHide: true, timeout: 180_000 }
    );
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => accumulator.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", code =>
      code === 0
        ? resolve(accumulator.finish())
        : reject(new Error(`ffmpeg 解码失败（${code}）：${stderr.trim()}`))
    );
  });
}

const inFlight = new Map<string, Promise<AudioPeaks | null>>();
const waitingDecodes: Array<() => void> = [];
let activeDecodes = 0;

async function decodeWithLimit(filePath: string) {
  await new Promise<void>(resolve => {
    const start = () => {
      activeDecodes++;
      resolve();
    };
    if (activeDecodes < 2) start();
    else waitingDecodes.push(start);
  });
  try {
    return await decode(await FfmpegService.ensureBinary(), filePath);
  } finally {
    activeDecodes--;
    waitingDecodes.shift()?.();
  }
}

/** 取不到（文件不存在、ffmpeg 不可用、解码失败）时返回 null，界面退成普通进度条 */
export async function getAudioPeaks(filePath: string): Promise<AudioPeaks | null> {
  let key: string;
  try {
    key = await cacheKey(filePath);
  } catch {
    return null;
  }
  const cached = path.join(cacheDir(), `${key}.json`);
  try {
    return JSON.parse(await fs.readFile(cached, "utf8")) as AudioPeaks;
  } catch {
    // 未缓存
  }
  const running = inFlight.get(key);
  if (running) return running;
  const task = (async () => {
    try {
      const result = await decodeWithLimit(filePath);
      await fs.mkdir(cacheDir(), { recursive: true });
      await fs.writeFile(cached, JSON.stringify(result));
      return result;
    } catch (error) {
      log.warn("[audio-peaks] 计算波形失败", error instanceof Error ? error.message : error);
      return null;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, task);
  return task;
}

export default {
  init() {
    ipcMain.handle("audio-peaks:get", (_event, filePath: unknown) =>
      typeof filePath === "string" && filePath ? getAudioPeaks(filePath) : null
    );
  },
};
