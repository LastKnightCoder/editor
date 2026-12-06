/**
 * 插件音频缓存：音频笔记要转录、画波形，插件来源的音频需先下载到本机。
 * 缓存身份 = 插件 ID + 规范化的引用（SDK 要求引用可长期保存，本身就是稳定身份）；
 * 取流仍调插件 getPlayback 拿临时直链，单流下载。索引与文件都在资料库下的同一目录，
 * 索引只存文件名，资料库整体搬家后无需改写。
 */

import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ipcMain, type WebContents } from "electron";
import log from "electron-log";
import type { AudioPlayback, AudioRef } from "@tau/plugins";
import { canonicalContractJson } from "@tau/db-schema/content-contracts";
import { libraryExecution } from "../services/library-storage/host";
import { libraryRequestHandler } from "../services/library-storage/request";
import { writeJsonAtomically } from "../services/library-storage/files";
import { isMissingFile } from "../services/library-storage/error";
import { pluginAudioRelay } from "../services/plugin-video";
import { fetchMediaStream } from "../services/online-video-stream-request";
import { onlineVideoStreamService } from "../services/online-video-stream";
import YtDlpService, { createYtDlpDownloadFailure } from "../utils/YtDlpService";
import { VideoCacheFailure, type VideoCacheResponse } from "../../../shared/video-cache-failure";
import { VideoHostFailure } from "../../../shared/video-host-failure";
import { validateAudioExtractSource } from "../../../shared/audio-extract";

const CACHE_DIR = "online-audio-cache";
const INDEX_FILE = "index.json";
const PROGRESS_INTERVAL = 150;
const EXTENSIONS = new Set(["mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "webm"]);

export interface OnlineAudioTarget {
  providerId: string;
  ref: AudioRef;
  title?: string;
}

export interface OnlineAudioCacheResult {
  localPath: string;
  fileSize: number;
  cached: boolean;
}

export interface OnlineAudioCacheProgress {
  requestId: string;
  downloaded: number;
  total: number;
}

export interface OnlineAudioStreamResult {
  url: string;
  sessionId?: string;
  /** extract 等需先落盘的播放源直接返回本机缓存文件路径 */
  localPath?: string;
}

interface CacheEntry {
  providerId: string;
  ref: AudioRef;
  title: string;
  file: string;
  fileSize: number;
  createdAt: string;
  lastAccessed: string;
}
type CacheIndex = Record<string, CacheEntry>;

const cacheDir = () => path.join(libraryExecution.paths().location.root, CACHE_DIR);
const registerLibraryHandler: typeof ipcMain.handle = (channel, handler) =>
  ipcMain.handle(channel, libraryRequestHandler(handler));

/** 同一提供方、同一引用（键顺序无关）得到同一缓存 */
export const onlineAudioCacheId = (target: Pick<OnlineAudioTarget, "providerId" | "ref">) =>
  createHash("sha256")
    .update(`${target.providerId}\0${canonicalContractJson(target.ref)}`)
    .digest("hex");

const chains = new Map<string, Promise<unknown>>();
/** 索引读改写按目录串行，避免并发下载互相覆盖 */
function withIndex<T>(update: (index: CacheIndex, dir: string) => T | Promise<T>): Promise<T> {
  const dir = cacheDir();
  const file = path.join(dir, INDEX_FILE);
  const run = (chains.get(dir) ?? Promise.resolve()).then(async () => {
    let index: CacheIndex = {};
    try {
      const raw: unknown = JSON.parse(await fs.readFile(file, "utf8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw))
        throw new Error("音频缓存索引损坏，已保留原文件");
      index = raw as CacheIndex;
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
    const before = JSON.stringify(index);
    const result = await update(index, dir);
    if (JSON.stringify(index) !== before) {
      await fs.mkdir(dir, { recursive: true });
      await writeJsonAtomically(file, index);
    }
    return result;
  });
  const settled = run.catch(() => undefined);
  chains.set(dir, settled);
  void settled.finally(() => {
    if (chains.get(dir) === settled) chains.delete(dir);
  });
  return run;
}

/** 文件名只能是本目录下的普通文件，防止索引被改写后越出缓存目录 */
const fileIn = (dir: string, name: string) => {
  if (path.basename(name) !== name || name === INDEX_FILE) throw new Error("音频缓存文件名无效");
  return path.join(dir, name);
};

async function readCached(id: string): Promise<OnlineAudioCacheResult | null> {
  return withIndex(async (index, dir) => {
    const entry = index[id];
    if (!entry) return null;
    try {
      const localPath = fileIn(dir, entry.file);
      const stat = await fs.stat(localPath);
      entry.lastAccessed = new Date().toISOString();
      return { localPath, fileSize: stat.size, cached: true };
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      delete index[id];
      return null;
    }
  });
}

function extensionFromMime(mime: string | null | undefined) {
  const fromType = mime?.match(/audio\/(?:x-)?([a-z0-9]+)/i)?.[1]?.toLowerCase();
  if (fromType === "mpeg") return "mp3";
  if (fromType === "mp4") return "m4a";
  return fromType && EXTENSIONS.has(fromType) ? fromType : null;
}

function extensionOf(url: string, contentType: string | null, mimeType?: string) {
  const fromUrl = path.extname(new URL(url).pathname).slice(1).toLowerCase();
  if (EXTENSIONS.has(fromUrl)) return fromUrl;
  return extensionFromMime(contentType) ?? extensionFromMime(mimeType) ?? "audio";
}

interface Flight {
  promise: Promise<OnlineAudioCacheResult>;
  listeners: Set<(done: number, total: number) => void>;
  controller: AbortController;
  waiters: number;
  providerId: string;
}
const flights = new Map<string, Flight>();

async function downloadTo(
  target: OnlineAudioTarget,
  id: string,
  flight: Flight,
  initialPlayback?: AudioPlayback
) {
  const playback =
    initialPlayback ??
    (await pluginAudioRelay.call(
      { kind: "playback", pluginId: target.providerId, ref: target.ref },
      flight.controller.signal
    ));
  const dir = cacheDir();
  await fs.mkdir(dir, { recursive: true });
  const prefix = `${id}.${randomUUID()}`;
  let name: string;

  if (playback.kind === "extract") {
    const source = validateAudioExtractSource(playback);
    const tempBase = `${prefix}.tmp`;
    let last = 0;
    try {
      const downloaded = await YtDlpService.downloadAudio({
        url: source.url,
        audioFormatId: source.audioFormat,
        outputDir: dir,
        basename: tempBase,
        proxy: source.proxy,
        signal: flight.controller.signal,
        onProgress: progress => {
          if (progress.downloadedBytes === undefined) return;
          const now = Date.now();
          if (now - last < PROGRESS_INTERVAL && progress.percent < 100) return;
          last = now;
          const done = progress.downloadedBytes;
          const total = progress.totalBytes ?? 0;
          flight.listeners.forEach(listener => listener(done, total));
        },
      }).catch(error => {
        if (flight.controller.signal.aborted) throw error;
        const raw = error instanceof Error ? error.message : String(error);
        const failure =
          error instanceof VideoCacheFailure ? error : createYtDlpDownloadFailure(raw, error);
        log.error(`[OnlineAudioCache] yt-dlp 音频下载失败：${failure.code}`);
        throw failure;
      });
      const rawExt = path.extname(downloaded.outputPath).slice(1).toLowerCase();
      if (!EXTENSIONS.has(rawExt)) throw new VideoCacheFailure("format");
      flight.controller.signal.throwIfAborted();
      name = `${prefix}.${rawExt}`;
      await fs.rename(downloaded.outputPath, fileIn(dir, name));
    } finally {
      const leftovers = await fs.readdir(dir).catch(() => [] as string[]);
      await Promise.all(
        leftovers
          .filter(file => file.startsWith(`${tempBase}.`))
          .map(file => fs.rm(path.join(dir, file), { force: true }).catch(() => undefined))
      );
    }
  } else {
    const { url } = playback;
    const response = await fetchMediaStream(playback, { signal: flight.controller.signal });
    if (!response.ok || !response.body) throw new Error(`下载音频失败（HTTP ${response.status}）`);
    const total = Number(response.headers.get("content-length")) || 0;
    name = `${prefix}.${extensionOf(url, response.headers.get("content-type"), playback.mimeType)}`;
    const temporary = path.join(dir, `${prefix}.tmp`);
    let done = 0;
    let last = 0;
    const source = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream);
    source.on("data", (chunk: Buffer) => {
      done += chunk.length;
      const now = Date.now();
      if (now - last < PROGRESS_INTERVAL) return;
      last = now;
      flight.listeners.forEach(listener => listener(done, total));
    });
    try {
      await pipeline(source, createWriteStream(temporary), { signal: flight.controller.signal });
      await fs.rename(temporary, fileIn(dir, name));
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  try {
    flight.controller.signal.throwIfAborted();
    const { size } = await fs.stat(fileIn(dir, name));
    const now = new Date().toISOString();
    await withIndex(index => {
      flight.controller.signal.throwIfAborted();
      index[id] = {
        providerId: target.providerId,
        ref: target.ref,
        title: target.title ?? "",
        file: name,
        fileSize: size,
        createdAt: now,
        lastAccessed: now,
      };
    });
    return { localPath: fileIn(dir, name), fileSize: size, cached: false };
  } catch (error) {
    await fs.rm(fileIn(dir, name), { force: true });
    throw error;
  }
}

/** 确保音频已缓存：命中不调用插件，同一音频并发请求共用一次下载，全部等待方离开才中止 */
export async function ensureOnlineAudio(
  target: OnlineAudioTarget,
  options: {
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
    initialPlayback?: AudioPlayback;
  } = {}
): Promise<OnlineAudioCacheResult> {
  options.signal?.throwIfAborted();
  const id = onlineAudioCacheId(target);
  const cached = await readCached(id);
  options.signal?.throwIfAborted();
  if (cached) return cached;
  const key = `${cacheDir()}\0${id}`;
  let flight = flights.get(key);
  if (!flight || flight.controller.signal.aborted) {
    const created: Flight = {
      promise: Promise.resolve(null as never),
      listeners: new Set(),
      controller: new AbortController(),
      waiters: 0,
      providerId: target.providerId,
    };
    created.promise = downloadTo(target, id, created, options.initialPlayback).finally(() => {
      if (flights.get(key) === created) flights.delete(key);
    });
    created.promise.catch(() => undefined);
    flights.set(key, created);
    flight = created;
  }
  const current = flight;
  const listener = options.onProgress;
  if (listener) current.listeners.add(listener);
  current.waiters += 1;
  const signal = options.signal;
  let abort: (() => void) | undefined;
  try {
    if (!signal) return await current.promise;
    signal.throwIfAborted();
    return await Promise.race([
      current.promise,
      new Promise<never>((_resolve, reject) => {
        abort = () => reject(new DOMException("音频下载已取消", "AbortError"));
        signal.addEventListener("abort", abort, { once: true });
      }),
    ]);
  } finally {
    if (abort) signal?.removeEventListener("abort", abort);
    if (listener) current.listeners.delete(listener);
    current.waiters -= 1;
    if (signal?.aborted && current.waiters === 0) current.controller.abort();
  }
}

export interface OnlineAudioCacheEntry extends Omit<CacheEntry, "file"> {
  id: string;
  localPath: string;
}

const listCache = () =>
  withIndex((index, dir) =>
    Object.entries(index).map(([id, { file, ...entry }]): OnlineAudioCacheEntry => ({
      id,
      ...entry,
      localPath: fileIn(dir, file),
    }))
  );

const deleteCache = (id: string) =>
  withIndex(async (index, dir) => {
    const entry = index[id];
    if (!entry) return false;
    await fs.rm(fileIn(dir, entry.file), { force: true });
    delete index[id];
    return true;
  });

const clearCache = () =>
  withIndex(async (index, dir) => {
    for (const [id, entry] of Object.entries(index)) {
      await fs.rm(fileIn(dir, entry.file), { force: true });
      delete index[id];
    }
  });

const requests = new Map<string, AbortController>();
let unsubscribeAudioProviders: (() => void) | null = null;
let knownAudioProviders = new Set<string>();

const send = (sender: WebContents, progress: OnlineAudioCacheProgress) => {
  if (!sender.isDestroyed()) sender.send("online-audio-cache:progress", progress);
};

async function openOnlineAudioStream(
  owner: WebContents,
  target: OnlineAudioTarget,
  signal: AbortSignal
): Promise<OnlineAudioStreamResult> {
  const playback = await pluginAudioRelay.call(
    { kind: "playback", pluginId: target.providerId, ref: target.ref },
    signal
  );
  signal.throwIfAborted();
  if (owner.isDestroyed()) throw new DOMException("播放窗口已关闭", "AbortError");
  if (playback.kind === "extract") {
    if (!libraryExecution.optionalPaths()) throw new VideoHostFailure("audioLibraryRequired");
    const cached = await ensureOnlineAudio(target, { signal, initialPlayback: playback });
    return { url: cached.localPath, localPath: cached.localPath };
  }
  if (!playback.headers && playback.expiresAt === undefined) {
    return { url: playback.url };
  }
  const opened = onlineVideoStreamService.openStream({
    owner,
    providerId: target.providerId,
    kind: "stream",
    stream: {
      url: playback.url,
      ...(playback.headers ? { headers: playback.headers } : {}),
    },
    ...(playback.mimeType ? { mimeType: playback.mimeType } : {}),
    ...(playback.expiresAt !== undefined ? { expiresAt: playback.expiresAt } : {}),
    refresh: async refreshSignal => {
      const next = await pluginAudioRelay.call(
        { kind: "playback", pluginId: target.providerId, ref: target.ref },
        refreshSignal
      );
      if (next.kind === "extract") return null;
      return {
        stream: {
          url: next.url,
          ...(next.headers ? { headers: next.headers } : {}),
        },
        ...(next.mimeType ? { mimeType: next.mimeType } : {}),
        ...(next.expiresAt !== undefined ? { expiresAt: next.expiresAt } : {}),
      };
    },
  });
  return { url: opened.url, sessionId: opened.sessionId };
}

export function init() {
  unsubscribeAudioProviders?.();
  knownAudioProviders = new Set(
    pluginAudioRelay.providers().providers.map(provider => provider.id)
  );
  unsubscribeAudioProviders = pluginAudioRelay.subscribeProviders(state => {
    const active = new Set(state.providers.map(provider => provider.id));
    for (const previous of knownAudioProviders) {
      if (!active.has(previous)) {
        onlineVideoStreamService.closeProvider(previous);
        for (const flight of flights.values()) {
          if (flight.providerId === previous) flight.controller.abort();
        }
      }
    }
    knownAudioProviders = active;
  });

  ipcMain.handle(
    "online-audio-cache:open-stream",
    libraryRequestHandler(
      async (
        event,
        requestId: string,
        target: OnlineAudioTarget
      ): Promise<VideoCacheResponse<OnlineAudioStreamResult>> => {
        const key = `${event.sender.id}\0${requestId}`;
        const controller = new AbortController();
        requests.set(key, controller);
        const release = () => controller.abort();
        event.sender.once("destroyed", release);
        event.sender.once("did-navigate", release);
        event.sender.once("render-process-gone", release);
        try {
          return {
            ok: true,
            value: await openOnlineAudioStream(event.sender, target, controller.signal),
          };
        } catch (error) {
          if (error instanceof VideoHostFailure || error instanceof VideoCacheFailure)
            return { ok: false, failure: error.toData() };
          throw error;
        } finally {
          requests.delete(key);
          event.sender.off("destroyed", release);
          event.sender.off("did-navigate", release);
          event.sender.off("render-process-gone", release);
        }
      },
      true
    )
  );
  ipcMain.handle("online-audio-cache:close-stream", (event, sessionId: string) => {
    if (typeof sessionId === "string" && sessionId)
      onlineVideoStreamService.close(sessionId, event.sender.id);
  });
  registerLibraryHandler(
    "online-audio-cache:ensure",
    async (event, requestId: string, target: OnlineAudioTarget) => {
      const key = `${event.sender.id}\0${requestId}`;
      const controller = new AbortController();
      requests.set(key, controller);
      const release = () => controller.abort();
      event.sender.once("destroyed", release);
      try {
        return await ensureOnlineAudio(target, {
          signal: controller.signal,
          onProgress: (downloaded, total) => send(event.sender, { requestId, downloaded, total }),
        });
      } finally {
        requests.delete(key);
        event.sender.off("destroyed", release);
      }
    }
  );
  ipcMain.handle("online-audio-cache:cancel", (event, requestId: string) => {
    requests.get(`${event.sender.id}\0${requestId}`)?.abort();
  });
  registerLibraryHandler("online-audio-cache:status", (_event, target: OnlineAudioTarget) =>
    readCached(onlineAudioCacheId(target))
  );
  registerLibraryHandler("online-audio-cache:list", () => listCache());
  registerLibraryHandler("online-audio-cache:delete", (_event, id: string) => deleteCache(id));
  registerLibraryHandler("online-audio-cache:clear", () => clearCache());
}

export default { init };
