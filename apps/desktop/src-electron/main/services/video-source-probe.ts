import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { VideoSourceProbe, VideoTrackInfo } from "../../../shared/video-playback-diagnostics";
import FfmpegService from "../utils/FfmpegService";

export function parseVideoSourceMetadata(stderr: string): VideoSourceProbe {
  const tracks: VideoTrackInfo[] = [];
  let audioTracks = 0;
  for (const line of stderr.split(/\r?\n/)) {
    if (!/^\s*Stream #\d+:\d+/.test(line)) continue;
    if (/Audio:/.test(line)) audioTracks++;
    const video = line.match(/Video:\s*([a-zA-Z0-9_]+)(?:\s+\(([^)]+)\))?/);
    if (!video || /attached pic/.test(line)) continue;
    const dimensions = line.match(/[, ](\d{1,6})x(\d{1,6})(?:[, \[]|$)/);
    const pixel = line.match(/\b((?:yuv|yuva|gbrp|gray|nv12|p010)[a-zA-Z0-9]*)\b/);
    const fps = line.match(/([\d.]+) fps\b/);
    const depth = pixel?.[1].match(/(?:p|gray)(9|10|12|14|16)(?:le|be)?$/);
    tracks.push({
      codec: video[1].toLowerCase(),
      profile: video[2] && /^[a-zA-Z0-9 ._-]{1,64}$/.test(video[2]) ? video[2] : undefined,
      pixelFormat: pixel?.[1],
      bitDepth: depth ? Number(depth[1]) : pixel ? 8 : undefined,
      width: dimensions ? Number(dimensions[1]) : undefined,
      height: dimensions ? Number(dimensions[2]) : undefined,
      fps: fps ? Number(fps[1]) : undefined,
    });
  }
  return tracks.length || audioTracks
    ? { status: "available", videoTracks: tracks.slice(0, 8), audioTracks }
    : { status: "failed", reason: "metadata-unrecognized" };
}

let running = false;
let activeChild: ChildProcess | undefined;
export function stopVideoSourceProbe() {
  activeChild?.kill("SIGKILL");
}
const cached = new Map<string, VideoSourceProbe>();
export async function probeVideoSource(filename: string | undefined): Promise<VideoSourceProbe> {
  if (
    !filename ||
    !path.isAbsolute(filename) ||
    filename.includes("\0") ||
    !/\.(mp4|m4v|mov|mkv|webm|avi|ogv|mpeg|mpg|ts|m2ts)$/i.test(filename)
  )
    return { status: "unavailable", reason: "local-file-unavailable" };
  try {
    const info = await stat(filename);
    if (!info.isFile()) return { status: "failed", reason: "not-a-file" };
    const key = `${filename}:${info.size}:${info.mtimeMs}`;
    const hit = cached.get(key);
    if (hit) return structuredClone(hit);
    if (running) return { status: "unavailable", reason: "probe-busy" };
    const binary = await FfmpegService.installedBinary();
    if (!binary) return { status: "unavailable", reason: "ffmpeg-not-installed" };
    if (running) return { status: "unavailable", reason: "probe-busy" };
    running = true;
    try {
      const result = await inspect(binary, filename);
      if (result.status === "available") {
        cached.set(key, result);
        if (cached.size > 16) cached.delete(cached.keys().next().value as string);
      }
      return result;
    } finally {
      running = false;
    }
  } catch (error) {
    const reason =
      error instanceof Error && "code" in error && error.code === "ENOENT"
        ? "file-missing"
        : "file-read-failed";
    return { status: "failed", reason };
  }
}

function inspect(binary: string, filename: string): Promise<VideoSourceProbe> {
  return new Promise(resolve => {
    const child = spawn(
      binary,
      [
        "-hide_banner",
        "-nostdin",
        "-probesize",
        "1048576",
        "-analyzeduration",
        "1000000",
        "-i",
        filename,
      ],
      {
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
      }
    );
    activeChild = child;
    let stderr = "";
    let settled = false;
    const finish = (result: VideoSourceProbe) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activeChild === child) activeChild = undefined;
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ status: "failed", reason: "probe-timeout" });
    }, 5000);
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (Buffer.byteLength(stderr) > 65536) {
        child.kill("SIGKILL");
        finish({ status: "failed", reason: "probe-output-limit" });
      }
    });
    child.once("error", () => finish({ status: "failed", reason: "probe-spawn-failed" }));
    // 无输出目标的 ffmpeg -i 正常以 1 退出；只接受已解析到真实轨道的结果。
    child.once("close", (code, signal) =>
      finish(
        !signal && (code === 0 || code === 1)
          ? parseVideoSourceMetadata(stderr)
          : { status: "failed", reason: "probe-exited" }
      )
    );
  });
}
