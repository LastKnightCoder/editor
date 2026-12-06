import { VideoHostFailure } from "../../../shared/video-host-failure";
import { VideoCacheFailure, type VideoCacheResponse } from "../../../shared/video-cache-failure";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ipcMain, type WebContents } from "electron";
import ffmpeg from "fluent-ffmpeg";
import log from "electron-log";
import type { VideoPlaybackSource, VideoRef, VideoStream } from "@tau/plugins";
import { libraryExecution } from "../services/library-storage/host";
import { libraryRequestHandler } from "../services/library-storage/request";
import { resourceContextForLocation } from "../services/library-storage/resource-context";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import { containsPath, writeJsonAtomically } from "../services/library-storage/files";
import { isMissingFile } from "../services/library-storage/error";
import FfmpegService from "../utils/FfmpegService";
import MediaUtil from "../utils/MediaUtil";
import YtDlpService, { createYtDlpDownloadFailure } from "../utils/YtDlpService";
import { pluginVideoRelay } from "../services/plugin-video";
import {
  isHttpVideoUrl,
  onlineVideoStreamService,
  type StreamRefreshFn,
} from "../services/online-video-stream";
import { isHlsVideoUrl } from "../services/online-video-hls";
import type {
  OnlineVideoCacheProgress,
  OnlineVideoCacheResult,
  OnlineVideoMediaResult,
  OnlineVideoPlaybackResult,
  RemoteVideoStreamResult,
} from "../../../shared/video-renderer";

const CACHE_DIR = "online-video-cache";
const INDEX_FILE = "online-video-cache.json";
const PROGRESS_INTERVAL = 150;

export interface OnlineVideoTarget {
  providerId: string;
  ref: VideoRef;
  title?: string;
}

interface CacheEntry {
  providerId: string;
  ref?: VideoRef;
  title: string;
  localPath: string;
  fileSize: number;
  createdAt: string;
  lastAccessed: string;
}

type CacheIndex = Record<string, CacheEntry>;
type Progress = Omit<OnlineVideoCacheProgress, "requestId">;

const appDir = () => libraryExecution.paths().location.root;
const cacheDir = () => path.join(appDir(), CACHE_DIR);
const registerLibraryHandler: typeof ipcMain.handle = (channel, handler) =>
  ipcMain.handle(channel, libraryRequestHandler(handler));

const indexChains = new Map<string, Promise<unknown>>();
/** 索引读改写串行执行，避免并发缓存互相覆盖。 */
function withIndex<T>(update: (index: CacheIndex) => T | Promise<T>): Promise<T> {
  const root = appDir();
  const indexPath = path.join(root, INDEX_FILE);
  const run = (indexChains.get(root) ?? Promise.resolve()).then(async () => {
    if (appDir() !== root) throw new Error("视频缓存所属库位置已经改变");
    let index: CacheIndex = {};
    try {
      const raw: unknown = JSON.parse(await fs.readFile(indexPath, "utf-8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw))
        throw new Error("视频缓存索引损坏，已保留原文件");
      index = raw as CacheIndex;
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
    const before = JSON.stringify(index);
    const result = await update(index);
    if (JSON.stringify(index) !== before) {
      if (appDir() !== root) throw new Error("视频缓存所属库位置已经改变");
      await writeJsonAtomically(indexPath, index);
    }
    return result;
  });
  const settled = run.catch(() => undefined);
  indexChains.set(root, settled);
  void settled.finally(() => {
    if (indexChains.get(root) === settled) indexChains.delete(root);
  });
  return run;
}

async function availableCacheFile(filename: string): Promise<string> {
  const base = cacheDir();
  filename = path.resolve(
    resolveLibraryResourcePath(
      filename,
      resourceContextForLocation(libraryExecution.paths().location)
    )
  );
  if (!containsPath(base, filename)) throw new Error("视频缓存文件不属于当前资料库");
  const [actual, directory] = await Promise.all([fs.realpath(filename), fs.realpath(base)]);
  if (!containsPath(directory, actual) || !(await fs.stat(actual)).isFile())
    throw new Error("视频缓存文件越出当前资料库或不是普通文件");
  return actual;
}

async function removeCacheFile(filename: string): Promise<void> {
  try {
    await fs.rm(await availableCacheFile(filename), { force: true });
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }
}

export async function onlineVideoCacheId(target: OnlineVideoTarget, signal?: AbortSignal) {
  const key = await pluginVideoRelay.call(
    { kind: "cacheKey", pluginId: target.providerId, ref: target.ref },
    signal
  );
  if (typeof key !== "string" || !key) throw new VideoCacheFailure("identity");
  return createHash("sha256").update(`${target.providerId}\0${key}`).digest("hex");
}

async function readCached(id: string): Promise<OnlineVideoCacheResult | null> {
  return withIndex(async index => {
    const entry = index[id];
    if (!entry) return null;
    try {
      const filename = await availableCacheFile(entry.localPath);
      const stat = await fs.stat(filename);
      entry.localPath = filename;
      entry.lastAccessed = new Date().toISOString();
      return { localPath: entry.localPath, fileSize: stat.size, cached: true };
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      delete index[id];
      return null;
    }
  });
}

export async function getOnlineVideoCacheStatus(target: OnlineVideoTarget, signal?: AbortSignal) {
  return readCached(await onlineVideoCacheId(target, signal));
}

function throttle(report: (progress: Progress) => void) {
  let last = 0;
  return (progress: Progress, force = false) => {
    const now = Date.now();
    if (!force && now - last < PROGRESS_INTERVAL) return;
    last = now;
    report(progress);
  };
}

async function download(
  stream: VideoStream,
  file: string,
  signal: AbortSignal,
  onBytes: (done: number, total: number) => void
) {
  const response = await fetch(stream.url, { headers: stream.headers, signal });
  if (!response.ok || !response.body)
    throw new VideoCacheFailure("http", { status: response.status });
  const total = Number(response.headers.get("content-length")) || 0;
  let done = 0;
  const source = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream);
  source.on("data", (chunk: Buffer) => {
    done += chunk.length;
    onBytes(done, total);
  });
  await pipeline(source, createWriteStream(file), { signal });
}

async function merge(
  video: string,
  audio: string,
  output: string,
  signal: AbortSignal,
  onPercent: (percent: number) => void
) {
  await FfmpegService.ensureFluentFfmpegPath();
  await new Promise<void>((resolve, reject) => {
    const command = ffmpeg(video)
      .input(audio)
      .outputOptions(["-c:v copy", "-c:a copy", "-shortest"])
      .on("progress", progress => onPercent(progress.percent || 0))
      .on("end", () => resolve())
      .on("error", error =>
        reject(
          signal.aborted
            ? new DOMException("视频下载已取消", "AbortError")
            : new Error(`合并音视频失败：${error.message}`)
        )
      );
    signal.addEventListener("abort", () => command.kill("SIGKILL"), { once: true });
    command.save(output);
  });
}

async function fetchSource(
  source: VideoPlaybackSource,
  id: string,
  signal: AbortSignal,
  report: ReturnType<typeof throttle>
): Promise<string> {
  const dir = cacheDir();
  await fs.mkdir(dir, { recursive: true });
  const output = path.join(dir, `${id}.mp4`);
  const temporary = [`${id}.video.tmp`, `${id}.audio.tmp`, `${id}.tmp.mp4`].map(name =>
    path.join(dir, name)
  );
  try {
    if (source.kind === "file" || source.kind === "stream") {
      await download(source.stream, temporary[2], signal, (downloaded, total) =>
        report({
          stage: "downloading",
          code: "video.downloading",
          downloaded,
          total,
          percent: total ? (downloaded / total) * 100 : undefined,
        })
      );
      await fs.rename(temporary[2], output);
    } else if (source.kind === "hls") {
      throw new VideoHostFailure("playback");
    } else if (source.kind === "split") {
      const progress: Progress = {
        stage: "downloading",
        message: "正在下载视频与音频…",
        code: "video.tracks.downloading",
      };
      await Promise.all(
        (["video", "audio"] as const).map((track, position) =>
          download(source[track], temporary[position], signal, (downloaded, total) => {
            progress[`${track}Downloaded`] = downloaded;
            progress[`${track}Total`] = total;
            report({ ...progress });
          })
        )
      );
      report(
        { stage: "merging", percent: 0, message: "正在合并音视频…", code: "video.merge" },
        true
      );
      await merge(temporary[0], temporary[1], temporary[2], signal, percent =>
        report({ stage: "merging", percent, message: "正在合并音视频…", code: "video.merge" })
      );
      await fs.rename(temporary[2], output);
    } else {
      const result = await YtDlpService.downloadVideo({
        url: source.url,
        videoFormatId: source.videoFormat ?? "",
        audioFormatId: source.audioFormat ?? "",
        outputDir: dir,
        basename: id,
        targetExt: "mp4",
        proxy: source.proxy,
        signal,
        onProgress: progress =>
          report(
            progress.stage === "merging"
              ? {
                  stage: "merging",
                  percent: progress.percent,
                  message: progress.message,
                  code: progress.code,
                  params: progress.params,
                }
              : {
                  stage: "downloading",
                  code: progress.code,
                  params: progress.params,
                  message: progress.message,
                  percent: progress.percent,
                  ...(progress.type
                    ? {
                        [`${progress.type}Downloaded`]: progress.downloadedBytes,
                        [`${progress.type}Total`]: progress.totalBytes,
                      }
                    : { downloaded: progress.downloadedBytes, total: progress.totalBytes }),
                }
          ),
      }).catch(error => {
        if (signal.aborted) throw error;
        const raw = error instanceof Error ? error.message : String(error);
        log.error(`[OnlineVideoCache] yt-dlp 下载失败：${raw}`);
        throw createYtDlpDownloadFailure(raw, error);
      });
      if (result.outputPath !== output) await fs.rename(result.outputPath, output);
    }
    return output;
  } catch (error) {
    await fs.rm(output, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await Promise.all(temporary.map(file => fs.rm(file, { force: true }).catch(() => undefined)));
  }
}

interface Flight {
  promise: Promise<OnlineVideoCacheResult>;
  listeners: Set<(progress: Progress) => void>;
  controller: AbortController;
  waiters: number;
}
const flights = new Map<string, Flight>();

const isStreamingSource = (
  source: VideoPlaybackSource
): source is Extract<VideoPlaybackSource, { kind: "stream" | "hls" }> =>
  source.kind === "stream" || source.kind === "hls";

function createStreamRefresh(
  target: OnlineVideoTarget,
  expectedKind: "stream" | "hls"
): StreamRefreshFn {
  return async signal => {
    const next = await pluginVideoRelay.call(
      { kind: "playback", pluginId: target.providerId, ref: target.ref },
      signal
    );
    if (next.kind !== expectedKind) return null;
    return {
      stream: next.stream,
      ...(next.kind === "stream" && next.mimeType ? { mimeType: next.mimeType } : {}),
      ...(next.expiresAt !== undefined ? { expiresAt: next.expiresAt } : {}),
    };
  };
}

const temporaryMedia = new Map<string, { localPath: string; ownerId?: number }>();
const temporaryOwners = new WeakSet<WebContents>();

export async function releaseOnlineVideoMedia(
  temporaryId: string,
  ownerId?: number
): Promise<void> {
  const entry = temporaryMedia.get(temporaryId);
  if (!entry || (ownerId !== undefined && entry.ownerId !== ownerId)) return;
  try {
    await fs.rm(entry.localPath, { force: true });
    temporaryMedia.delete(temporaryId);
  } catch {
    log.warn("[online-video-stream] 临时音频清理失败");
  }
}

function rememberTemporaryMedia(localPath: string, owner?: WebContents): OnlineVideoMediaResult {
  const temporaryId = randomUUID();
  temporaryMedia.set(temporaryId, { localPath, ownerId: owner?.id });
  if (owner && !temporaryOwners.has(owner)) {
    temporaryOwners.add(owner);
    const ownerId = owner.id;
    const release = () => {
      for (const [id, entry] of temporaryMedia)
        if (entry.ownerId === ownerId) void releaseOnlineVideoMedia(id, ownerId);
    };
    owner.once("destroyed", release);
    owner.on("did-navigate", release);
    owner.on("render-process-gone", release);
  }
  return { localPath, mediaKind: "audio", temporary: true, temporaryId };
}

async function extractAudioFromStream(
  streamUrl: string,
  signal?: AbortSignal,
  onPercent?: (percent: number) => void,
  hls = false
): Promise<string> {
  const outputPath = path.join(os.tmpdir(), `tau-stream-audio-${randomUUID()}.mp3`);
  try {
    await MediaUtil.extractAudioForTranscription(streamUrl, outputPath, onPercent, signal, { hls });
    signal?.throwIfAborted();
    return outputPath;
  } catch (error) {
    await fs.rm(outputPath, { force: true }).catch(() => undefined);
    if (signal?.aborted) throw error;
    log.warn("[online-video-stream] 音频提取失败");
    throw new VideoHostFailure("playback");
  }
}

async function ensureOnlineVideoFlight(
  directory: string,
  id: string,
  target: OnlineVideoTarget,
  options: { signal?: AbortSignal; onProgress?: (progress: Progress) => void },
  preloadedSource?: VideoPlaybackSource
): Promise<OnlineVideoCacheResult> {
  const flightKey = directory + "\0" + id;
  let flight = flights.get(flightKey);
  if (!flight) {
    const controller = new AbortController();
    const listeners = new Set<(progress: Progress) => void>();
    const report = throttle(progress => listeners.forEach(listener => listener(progress)));
    const promise = (async () => {
      const source =
        preloadedSource ??
        (await pluginVideoRelay.call(
          { kind: "playback", pluginId: target.providerId, ref: target.ref },
          controller.signal
        ));
      const localPath = await fetchSource(source, id, controller.signal, report);
      const { size } = await fs.stat(localPath);
      const now = new Date().toISOString();
      await withIndex(index => {
        index[id] = {
          providerId: target.providerId,
          ref: target.ref,
          title: target.title ?? "",
          localPath,
          fileSize: size,
          createdAt: now,
          lastAccessed: now,
        };
      });
      report({ stage: "completed", message: "视频已就绪", code: "video.ready" }, true);
      return { localPath, fileSize: size, cached: false };
    })().finally(() => flights.delete(flightKey));
    // 全部等待方都已离开时下载被中止，失败不再有人接收。
    promise.catch(() => undefined);
    flight = { promise, listeners, controller, waiters: 0 };
    flights.set(flightKey, flight);
  }
  const current = flight;
  const listener = options.onProgress;
  if (listener) current.listeners.add(listener);
  current.waiters += 1;
  const signal = options.signal;
  try {
    if (!signal) return await current.promise;
    signal.throwIfAborted();
    return await Promise.race([
      current.promise,
      new Promise<never>((_resolve, reject) =>
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("视频下载已取消", "AbortError")),
          { once: true }
        )
      ),
    ]);
  } finally {
    if (listener) current.listeners.delete(listener);
    current.waiters -= 1;
    // 所有等待方都取消后才中止下载，其他窗口仍在等待时继续。
    if (signal?.aborted && current.waiters === 0) current.controller.abort();
  }
}

/** 确保视频已缓存到本地：命中缓存不调用插件取流，同一视频并发请求共用一次下载。 */
export async function ensureOnlineVideo(
  target: OnlineVideoTarget,
  options: { signal?: AbortSignal; onProgress?: (progress: Progress) => void } = {}
): Promise<OnlineVideoCacheResult> {
  const directory = appDir();
  const id = await onlineVideoCacheId(target, options.signal);
  const cached = await readCached(id);
  if (cached) return cached;
  return ensureOnlineVideoFlight(directory, id, target, options);
}

/**
 * 打开在线视频用于播放：
 * - 已缓存直接走本地；
 * - 插件返回 stream / hls 时签发本机流式代理会话直接起播；
 * - 返回 file / split / extract 时沿用既有缓存管线（不重复调用 getPlayback）。
 */
export async function openOnlineVideoPlayback(
  owner: WebContents | null,
  target: OnlineVideoTarget,
  options: { signal?: AbortSignal; onProgress?: (progress: Progress) => void } = {}
): Promise<OnlineVideoPlaybackResult> {
  const directory = appDir();
  const id = await onlineVideoCacheId(target, options.signal);
  const cached = await readCached(id);
  if (cached) return { mode: "local", ...cached };
  if (flights.has(directory + "\0" + id)) {
    const result = await ensureOnlineVideoFlight(directory, id, target, options);
    return { mode: "local", ...result };
  }
  const source = await pluginVideoRelay.call(
    { kind: "playback", pluginId: target.providerId, ref: target.ref },
    options.signal
  );
  options.signal?.throwIfAborted();
  if (isStreamingSource(source)) {
    if (!isHttpVideoUrl(source.stream.url)) throw new VideoHostFailure("playback");
    const opened = onlineVideoStreamService.openStream({
      owner,
      providerId: target.providerId,
      kind: source.kind,
      stream: source.stream,
      ...(source.kind === "stream" && source.mimeType ? { mimeType: source.mimeType } : {}),
      ...(source.expiresAt !== undefined ? { expiresAt: source.expiresAt } : {}),
      refresh: createStreamRefresh(target, source.kind),
    });
    return { mode: opened.mode, url: opened.url, sessionId: opened.sessionId };
  }
  const result = await ensureOnlineVideoFlight(directory, id, target, options, source);
  return { mode: "local", ...result };
}

/**
 * 为转录 / 索引准备本地媒体：
 * 已有缓存或下载型源返回视频文件；流式源（stream / hls）按需仅经本机代理抽取临时音频轨。
 */
export async function ensureOnlineVideoMedia(
  target: OnlineVideoTarget,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: Progress) => void;
    owner?: WebContents;
  } = {}
): Promise<OnlineVideoMediaResult> {
  const directory = appDir();
  const id = await onlineVideoCacheId(target, options.signal);
  const cached = await readCached(id);
  if (cached) return { localPath: cached.localPath, mediaKind: "video" };
  if (flights.has(directory + "\0" + id)) {
    const result = await ensureOnlineVideoFlight(directory, id, target, options);
    return { localPath: result.localPath, mediaKind: "video" };
  }
  const source = await pluginVideoRelay.call(
    { kind: "playback", pluginId: target.providerId, ref: target.ref },
    options.signal
  );
  options.signal?.throwIfAborted();
  if (isStreamingSource(source)) {
    if (!isHttpVideoUrl(source.stream.url)) throw new VideoHostFailure("playback");
    const opened = onlineVideoStreamService.openStream({
      owner: options.owner ?? null,
      providerId: target.providerId,
      kind: source.kind,
      stream: source.stream,
      ...(source.kind === "stream" && source.mimeType ? { mimeType: source.mimeType } : {}),
      ...(source.expiresAt !== undefined ? { expiresAt: source.expiresAt } : {}),
      refresh: createStreamRefresh(target, source.kind),
    });
    const report = options.onProgress ? throttle(options.onProgress) : undefined;
    try {
      const localPath = await extractAudioFromStream(
        opened.url,
        options.signal,
        percent => report?.({ stage: "downloading", code: "video.downloading", percent }),
        opened.mode === "hls"
      );
      return rememberTemporaryMedia(localPath, options.owner);
    } finally {
      onlineVideoStreamService.close(opened.sessionId);
    }
  }
  const result = await ensureOnlineVideoFlight(directory, id, target, options, source);
  return { localPath: result.localPath, mediaKind: "video" };
}

export function openRemoteVideoStream(
  owner: WebContents | null,
  url: string
): RemoteVideoStreamResult {
  if (!isHttpVideoUrl(url)) throw new VideoHostFailure("playback");
  const opened = onlineVideoStreamService.openStream({
    owner,
    kind: isHlsVideoUrl(url) ? "hls" : "stream",
    stream: { url },
  });
  return { mode: opened.mode, url: opened.url, sessionId: opened.sessionId };
}

export async function extractRemoteVideoAudio(
  url: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: Progress) => void;
    owner?: WebContents;
  } = {}
): Promise<OnlineVideoMediaResult> {
  if (!isHttpVideoUrl(url)) throw new VideoHostFailure("playback");
  const opened = onlineVideoStreamService.openStream({
    owner: options.owner ?? null,
    kind: isHlsVideoUrl(url) ? "hls" : "stream",
    stream: { url },
  });
  const report = options.onProgress ? throttle(options.onProgress) : undefined;
  try {
    const localPath = await extractAudioFromStream(
      opened.url,
      options.signal,
      percent => report?.({ stage: "downloading", code: "video.downloading", percent }),
      opened.mode === "hls"
    );
    return rememberTemporaryMedia(localPath, options.owner);
  } finally {
    onlineVideoStreamService.close(opened.sessionId);
  }
}

export interface OnlineVideoCacheEntry extends CacheEntry {
  id: string;
}

const listCache = () =>
  withIndex(index =>
    Object.entries(index).map(([id, entry]): OnlineVideoCacheEntry => ({ id, ...entry }))
  );

const deleteCache = (id: string) =>
  withIndex(async index => {
    const entry = index[id];
    if (!entry) return false;
    await removeCacheFile(entry.localPath);
    delete index[id];
    return true;
  });

async function clearCache() {
  await withIndex(async index => {
    for (const [id, entry] of Object.entries(index)) {
      await removeCacheFile(entry.localPath);
      delete index[id];
    }
  });
}

const requests = new Map<string, { owner: number; controller: AbortController }>();
const requestKey = (owner: number, requestId: string) => `${appDir()}\0${owner}\0${requestId}`;

function send(sender: WebContents, progress: OnlineVideoCacheProgress) {
  if (!sender.isDestroyed()) sender.send("online-video-cache:progress", progress);
}

let knownProviders = new Set<string>();
let unsubscribeProviders: (() => void) | null = null;

async function runCancellableRequest<Result>(
  event: { sender: WebContents },
  requestId: string,
  execute: (signal: AbortSignal, onProgress: (progress: Progress) => void) => Promise<Result>
): Promise<VideoCacheResponse<Result>> {
  const key = requestKey(event.sender.id, requestId);
  try {
    if (requests.has(key)) throw new VideoCacheFailure("duplicate");
    const controller = new AbortController();
    requests.set(key, { owner: event.sender.id, controller });
    const release = () => controller.abort();
    event.sender.once("destroyed", release);
    event.sender.once("did-navigate", release);
    event.sender.once("render-process-gone", release);
    try {
      return {
        ok: true,
        value: await execute(controller.signal, progress =>
          send(event.sender, { ...progress, requestId })
        ),
      };
    } finally {
      requests.delete(key);
      event.sender.off("destroyed", release);
      event.sender.off("did-navigate", release);
      event.sender.off("render-process-gone", release);
    }
  } catch (error) {
    if (error instanceof VideoCacheFailure || error instanceof VideoHostFailure)
      return { ok: false, failure: error.toData() };
    throw error;
  }
}

export async function init() {
  unsubscribeProviders?.();
  knownProviders = new Set(pluginVideoRelay.providers().providers.map(provider => provider.id));
  unsubscribeProviders = pluginVideoRelay.subscribeProviders(state => {
    const active = new Set(state.providers.map(provider => provider.id));
    for (const previous of knownProviders) {
      if (!active.has(previous)) onlineVideoStreamService.closeProvider(previous);
    }
    knownProviders = active;
  });

  registerLibraryHandler(
    "online-video-cache:ensure",
    async (
      event,
      requestId: string,
      target: OnlineVideoTarget
    ): Promise<VideoCacheResponse<OnlineVideoCacheResult>> =>
      runCancellableRequest(event, requestId, (signal, onProgress) =>
        ensureOnlineVideo(target, { signal, onProgress })
      )
  );
  registerLibraryHandler(
    "online-video-cache:open",
    async (
      event,
      requestId: string,
      target: OnlineVideoTarget
    ): Promise<VideoCacheResponse<OnlineVideoPlaybackResult>> =>
      runCancellableRequest(event, requestId, (signal, onProgress) =>
        openOnlineVideoPlayback(event.sender, target, { signal, onProgress })
      )
  );
  registerLibraryHandler(
    "online-video-cache:ensure-media",
    async (
      event,
      requestId: string,
      target: OnlineVideoTarget
    ): Promise<VideoCacheResponse<OnlineVideoMediaResult>> =>
      runCancellableRequest(event, requestId, (signal, onProgress) =>
        ensureOnlineVideoMedia(target, { signal, onProgress, owner: event.sender })
      )
  );
  ipcMain.handle("online-video-stream:release-media", (event, temporaryId: string) => {
    if (typeof temporaryId === "string")
      return releaseOnlineVideoMedia(temporaryId, event.sender.id);
  });
  ipcMain.handle("online-video-stream:close", (event, sessionId: string) => {
    if (typeof sessionId === "string" && sessionId)
      onlineVideoStreamService.close(sessionId, event.sender.id);
  });
  ipcMain.handle(
    "remote-video-stream:open",
    (event, url: string): VideoCacheResponse<RemoteVideoStreamResult> => {
      try {
        return { ok: true, value: openRemoteVideoStream(event.sender, url) };
      } catch (error) {
        if (error instanceof VideoCacheFailure || error instanceof VideoHostFailure)
          return { ok: false, failure: error.toData() };
        throw error;
      }
    }
  );
  registerLibraryHandler(
    "remote-video-stream:extract-audio",
    async (
      event,
      requestId: string,
      url: string
    ): Promise<VideoCacheResponse<OnlineVideoMediaResult>> =>
      runCancellableRequest(event, requestId, (signal, onProgress) =>
        extractRemoteVideoAudio(url, { signal, onProgress, owner: event.sender })
      )
  );
  registerLibraryHandler("online-video-cache:cancel", (event, requestId: string) => {
    const request = requests.get(requestKey(event.sender.id, requestId));
    if (request?.owner === event.sender.id) request.controller.abort();
  });
  registerLibraryHandler(
    "online-video-cache:status",
    async (
      _event,
      target: OnlineVideoTarget
    ): Promise<VideoCacheResponse<OnlineVideoCacheResult | null>> => {
      try {
        return { ok: true, value: await getOnlineVideoCacheStatus(target) };
      } catch (error) {
        if (error instanceof VideoCacheFailure || error instanceof VideoHostFailure)
          return { ok: false, failure: error.toData() };
        throw error;
      }
    }
  );
  registerLibraryHandler("online-video-cache:list", () => listCache());
  registerLibraryHandler("online-video-cache:delete", (_event, id: string) => deleteCache(id));
  registerLibraryHandler("online-video-cache:clear", () => clearCache());
  ipcMain.handle("video-extractor:probe", (_event, url: string, proxy?: string) =>
    YtDlpService.probe(url, proxy)
  );
}

export default { init };
