/**
 * 说话人分离：调用按需下载的 sherpa-onnx 分离程序（子进程，不在主进程加载原生模块），
 * 输出「谁在哪段时间说话」。运行包随版本固定清单（bundle-<平台>.json）下载并校验，
 * 装进模型存放位置的运行时目录；程序与模型在同一个包里。
 */

import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import fs from "fs-extra";
import { modelStorage } from "../model-storage";
import { streamToFile } from "../../utils/model-download";
import FfmpegService from "../../utils/FfmpegService";
import darwinArm64 from "./bundle-darwin-arm64.json";
import darwinX64 from "./bundle-darwin-x64.json";
import win32X64 from "./bundle-win32-x64.json";

const execute = promisify(execFile);

interface Bundle {
  layout: number;
  sha256: string;
  bytes: number;
  url: string;
}

const BUNDLES: Record<string, Bundle> = {
  "darwin-arm64": darwinArm64,
  "darwin-x64": darwinX64,
  "win32-x64": win32X64,
};
const bundle = (): Bundle | undefined => BUNDLES[`${process.platform}-${process.arch}`];
const windows = process.platform === "win32";
const EXECUTABLE = windows
  ? "bin/sherpa-onnx-offline-speaker-diarization.exe"
  : "bin/sherpa-onnx-offline-speaker-diarization";
const runtimeId = (b: Bundle) => `speaker-diarization-${b.sha256}`;

export interface SpeakerTurn {
  startMs: number;
  endMs: number;
  speaker: string;
}

export interface DiarizationStatus {
  supported: boolean;
  installed: boolean;
  bytes: number;
}

export async function diarizationStatus(): Promise<DiarizationStatus> {
  const b = bundle();
  if (!b) return { supported: false, installed: false, bytes: 0 };
  const info = await fs.lstat(modelStorage.runtimeFile(runtimeId(b), EXECUTABLE)).catch(() => null);
  return { supported: true, installed: !!info?.isFile(), bytes: b.bytes };
}

const installing = new Map<string, Promise<void>>();

/** 下载、校验、解压运行包；同一目录的并发调用共用一次安装 */
export function installDiarization(onProgress?: (received: number, total: number) => void) {
  const b = bundle();
  if (!b) return Promise.reject(new Error("当前系统不支持说话人区分"));
  return modelStorage.use("transcription", () => {
    const target = path.join(modelStorage.runtimeDirectory(), runtimeId(b));
    const active = installing.get(target);
    if (active) return active;
    const task = installBundle(b, target, onProgress).finally(() => {
      installing.delete(target);
    });
    installing.set(target, task);
    return task;
  });
}

async function installBundle(
  b: Bundle,
  target: string,
  onProgress?: (received: number, total: number) => void
) {
  await fs.ensureDir(path.dirname(target));
  const staging = await fs.mkdtemp(target + "-");
  try {
    const archive = path.join(staging, "runtime.tar.gz");
    await streamToFile(b.url, archive, { onBytes: received => onProgress?.(received, b.bytes) });
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    if ((await fs.stat(archive)).size !== b.bytes || hash.digest("hex") !== b.sha256)
      throw new Error("说话人模型校验失败，请重新下载");
    const unpacked = path.join(staging, "unpacked");
    await fs.mkdir(unpacked);
    // Windows 10 起系统自带 bsdtar，可直接解 tar.gz
    const tar = windows
      ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
      : "/usr/bin/tar";
    await execute(tar, ["-xzf", archive, "-C", unpacked], { windowsHide: true });
    await modelStorage.installRuntime(runtimeId(b), unpacked);
  } finally {
    await fs.remove(staging);
  }
}

export async function removeDiarization() {
  const b = bundle();
  if (b) await modelStorage.removeRuntime(runtimeId(b));
}

/** 分离程序的输出行：`0.638 -- 6.848 speaker_00` */
export function parseTurns(output: string): SpeakerTurn[] {
  return [...output.matchAll(/^\s*([\d.]+)\s+--\s+([\d.]+)\s+(speaker_\d+)\s*$/gm)].map(m => ({
    startMs: Math.round(Number(m[1]) * 1000),
    endMs: Math.round(Number(m[2]) * 1000),
    speaker: m[3],
  }));
}

/** 对一个音频文件做说话人分离；numSpeakers 不传时按阈值自动判断人数 */
export function diarize(
  audioPath: string,
  options: { numSpeakers?: number; signal?: AbortSignal } = {}
): Promise<SpeakerTurn[]> {
  return modelStorage.use("transcription", () => diarizeAtDirectory(audioPath, options));
}

async function diarizeAtDirectory(
  audioPath: string,
  options: { numSpeakers?: number; signal?: AbortSignal }
): Promise<SpeakerTurn[]> {
  const b = bundle();
  if (!b) throw new Error("当前系统不支持说话人区分");
  const id = runtimeId(b);
  const executable = modelStorage.runtimeFile(id, EXECUTABLE);
  const runtime = path.dirname(path.dirname(executable));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tau-diarize-"));
  try {
    const wav = path.join(dir, "input.wav");
    const ffmpeg = await FfmpegService.ensureBinary();
    await execute(
      ffmpeg,
      ["-v", "error", "-y", "-i", audioPath, "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", wav],
      { windowsHide: true, signal: options.signal }
    );
    const threads = Math.max(1, Math.min(4, os.cpus().length - 1));
    const args = [
      `--segmentation.pyannote-model=${path.join(runtime, "models/segmentation.int8.onnx")}`,
      `--embedding.model=${path.join(runtime, "models/embedding.onnx")}`,
      `--segmentation.num-threads=${threads}`,
      `--embedding.num-threads=${threads}`,
      options.numSpeakers && options.numSpeakers > 0
        ? `--clustering.num-clusters=${Math.round(options.numSpeakers)}`
        : "--clustering.cluster-threshold=0.5",
      wav,
    ];
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(executable, args, {
        windowsHide: true,
        signal: options.signal,
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 4000) stderr += chunk.toString();
      });
      child.on("error", reject);
      child.on("close", code =>
        code === 0
          ? resolve(stdout)
          : reject(new Error(`说话人分离失败（${code}）：${stderr.slice(-500)}`))
      );
    });
    return parseTurns(output);
  } finally {
    await fs.remove(dir);
  }
}
