/**
 * 音视频卡片视觉资源层：
 * 1. 视频真实关键帧封面抽取（离屏 <video> + <canvas> 输出 16:9 WebP，交主进程落盘缓存）
 * 2. 音频真实峰值波形加载（直读主进程 audio-peaks 缓存并重采样为 64 柱，内存缓存防滚动重算）
 */

import { useEffect, useRef, useState } from "react";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import { convertFileSrc } from "@/commands/file";
import { getAudioPeaks } from "@/commands/audio-peaks";
import { saveMediaNoteCover } from "@/commands/media-note";
import { readLibraryFileContext } from "@/commands/library-storage";
import useSettingStore from "@/stores/useSettingStore";
import type { MediaNoteEntry } from "@/types/media-note";
import {
  bindDatabaseCommands,
  getDatabaseConnection,
  subscribeDatabaseConnections,
} from "@/services/command-context";
import { useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import { invalidateMediaNotes } from "@/components/MediaNote/libraryQueries";

const COVER_WIDTH = 480;
const COVER_HEIGHT = 270;
const MAX_CONCURRENT_EXTRACT = 2;

const inFlightCovers = new Map<
  string,
  { databaseName: string; connectionId: string; controller: AbortController }
>();
const failedCovers = new Set<string>();
const activeExtractQueue: Array<() => Promise<void>> = [];
let runningExtract = 0;

function runExtractQueue() {
  while (runningExtract < MAX_CONCURRENT_EXTRACT && activeExtractQueue.length > 0) {
    const job = activeExtractQueue.shift();
    if (!job) break;
    runningExtract += 1;
    void job().finally(() => {
      runningExtract -= 1;
      runExtractQueue();
    });
  }
}

async function captureVideoFrame(
  srcUrl: string,
  signal: AbortSignal
): Promise<{ bytes: Uint8Array; durationMs: number | null }> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.crossOrigin = "anonymous";

    let settled = false;
    const timeout = window.setTimeout(() => finish(new Error("抽帧超时")), 12_000);
    const cleanup = () => {
      window.clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      video.onerror = video.onloadedmetadata = video.onseeked = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
    const finish = (err?: Error, value?: { bytes: Uint8Array; durationMs: number | null }) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else if (value) resolve(value);
    };

    const abort = () => finish(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
    video.onerror = () => finish(new Error("视频加载失败"));
    video.onloadedmetadata = () => {
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const targetSec = dur > 0 ? Math.min(3, dur * 0.15) : 0.1;
      try {
        video.currentTime = targetSec;
      } catch {
        video.currentTime = 0;
      }
    };
    video.onseeked = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = COVER_WIDTH;
        canvas.height = COVER_HEIGHT;
        const ctx = canvas.getContext("2d");
        if (!ctx) return finish(new Error("无法创建画布"));
        const vw = video.videoWidth || COVER_WIDTH;
        const vh = video.videoHeight || COVER_HEIGHT;
        const scale = Math.max(COVER_WIDTH / vw, COVER_HEIGHT / vh);
        const dw = vw * scale;
        const dh = vh * scale;
        ctx.drawImage(video, (COVER_WIDTH - dw) / 2, (COVER_HEIGHT - dh) / 2, dw, dh);
        canvas.toBlob(
          blob => {
            if (!blob) return finish(new Error("编码封面失败"));
            void blob
              .arrayBuffer()
              .then(buf => {
                const dur =
                  Number.isFinite(video.duration) && video.duration > 0
                    ? Math.round(video.duration * 1000)
                    : null;
                finish(undefined, { bytes: new Uint8Array(buf), durationMs: dur });
              })
              .catch(() => finish(new Error("读取封面字节失败")));
          },
          "image/webp",
          0.82
        );
      } catch (e) {
        finish(e instanceof Error ? e : new Error("抽帧异常"));
      }
    };
    video.src = srcUrl;
  });
}

/** 异步为缺封面的本地视频抽取并缓存 16:9 封面帧（同一条目去重，支持手动强制重抽） */
export function requestVideoCoverExtraction(
  entry: MediaNoteEntry,
  options?: { force?: boolean; onDone?: () => void }
): boolean {
  if (
    entry.kind !== "video" ||
    entry.sourceKind !== "local" ||
    entry.sourceMissing ||
    !entry.sourcePath
  ) {
    return false;
  }
  const db = useSettingStore.getState().setting.database.active;
  const connectionId = getDatabaseConnection(db)?.connectionId;
  if (!connectionId) return false;
  const scope = { databaseName: db, connectionId };
  const current = () =>
    useSettingStore.getState().setting.database.active === db &&
    getDatabaseConnection(db)?.connectionId === connectionId;
  const commands = bindDatabaseCommands({ saveMediaNoteCover }, scope);
  const cacheKey = JSON.stringify([db, connectionId, entry.id, entry.sourcePath]);
  if (
    inFlightCovers.has(cacheKey) ||
    (!options?.force && (entry.coverPath || failedCovers.has(cacheKey)))
  ) {
    return false;
  }
  failedCovers.delete(cacheKey);
  const controller = new AbortController();
  inFlightCovers.set(cacheKey, { ...scope, controller });
  activeExtractQueue.push(async () => {
    try {
      if (!current() || controller.signal.aborted) return;
      const context = await readLibraryFileContext(scope);
      const url = await convertFileSrc(entry.sourcePath, context);
      const { bytes, durationMs } = await captureVideoFrame(url, controller.signal);
      if (!current() || controller.signal.aborted) return;
      await commands.saveMediaNoteCover({
        id: entry.id,
        image: bytes,
        durationMs,
        expectedSourcePath: entry.sourcePath,
        expectedContentHash: entry.contentHash,
      });
      invalidateMediaNotes(db);
      if (current() && !controller.signal.aborted) options?.onDone?.();
    } catch {
      if (!controller.signal.aborted && current()) failedCovers.add(cacheKey);
    } finally {
      inFlightCovers.delete(cacheKey);
    }
  });
  runExtractQueue();
  return true;
}

const coverUrlCache = new Map<string, string>();

/** 封面 URL 按资料库连接和文件修订隔离。 */
export function useCoverImageUrl(coverPath: string, revision = ""): string {
  const db = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(db);
  const key = JSON.stringify([db, connectionId, coverPath, revision]);
  const direct = !coverPath || /^https?:\/\//i.test(coverPath) || coverPath.startsWith("data:");
  const [resolved, setResolved] = useState<{ key: string; url: string } | null>(null);
  useEffect(() => {
    if (direct || !connectionId) return;
    const cached = coverUrlCache.get(key);
    if (cached) {
      setResolved({ key, url: cached });
      return;
    }
    let cancelled = false;
    void readLibraryFileContext({ databaseName: db, connectionId })
      .then(context => convertFileSrc(coverPath, context))
      .then(url => {
        if (cancelled) return;
        const versioned = revision
          ? `${url}${url.includes("?") ? "&" : "?"}mediaCover=${encodeURIComponent(revision)}`
          : url;
        if (coverUrlCache.size >= 256) coverUrlCache.clear();
        coverUrlCache.set(key, versioned);
        setResolved({ key, url: versioned });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [key, db, connectionId, coverPath, revision, direct]);
  return direct ? coverPath : resolved?.key === key ? resolved.url : "";
}

/** 将任意长度的 audio-peaks 数组重采样为固定柱数（默认 64 柱） */
export function downsamplePeaks(peaks: readonly number[], bars = 64): number[] {
  if (peaks.length === 0) return [];
  if (peaks.length <= bars) return peaks.map(v => Math.max(0.08, Math.min(1, v)));
  const out: number[] = [];
  const step = peaks.length / bars;
  for (let i = 0; i < bars; i++) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let max = 0;
    for (let j = start; j < end && j < peaks.length; j++) {
      if (peaks[j] > max) max = peaks[j];
    }
    out.push(Math.max(0.08, Math.min(1, max)));
  }
  return out;
}

const audioPeaksCache = new Map<string, number[]>();

/** 只有进入视口附近的音频卡片才请求峰值，卸载后不再发布结果。 */
export function useAudioCardPeaks(entry: MediaNoteEntry) {
  const ref = useRef<HTMLDivElement>(null);
  const db = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(db);
  const cacheKey = JSON.stringify([
    db,
    connectionId,
    entry.key,
    entry.sourcePath,
    entry.contentHash,
  ]);
  const [visible, setVisible] = useState(false);
  const [loaded, setLoaded] = useState<{ key: string; peaks: number[] } | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(item => item.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "160px" }
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (
      !visible ||
      !connectionId ||
      entry.kind !== "audio" ||
      entry.sourceMissing ||
      (entry.sourceKind !== "local" && entry.sourceKind !== "recording")
    )
      return;
    const cached = audioPeaksCache.get(cacheKey);
    if (cached) setLoaded({ key: cacheKey, peaks: cached });
    let cancelled = false;
    const load = async () => {
      let localPath = entry.sourcePath;
      if (entry.sourceKind === "recording") {
        const resourcePath = (entry.metaInfo as { resourcePath?: string }).resourcePath;
        if (!resourcePath) return;
        const context = await readLibraryFileContext({ databaseName: db, connectionId });
        localPath = resolveLibraryResourcePath(resourcePath, context);
      }
      if (cancelled || !localPath) return;
      const result = await getAudioPeaks(localPath);
      if (
        cancelled ||
        getDatabaseConnection(db)?.connectionId !== connectionId ||
        !result?.peaks?.length
      )
        return;
      const peaks = downsamplePeaks(result.peaks, 64);
      if (audioPeaksCache.size >= 256) audioPeaksCache.clear();
      audioPeaksCache.set(cacheKey, peaks);
      setLoaded({ key: cacheKey, peaks });
    };
    void load().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [
    visible,
    db,
    connectionId,
    cacheKey,
    entry.kind,
    entry.metaInfo,
    entry.sourceKind,
    entry.sourceMissing,
    entry.sourcePath,
  ]);
  return { ref, peaks: loaded?.key === cacheKey ? loaded.peaks : null };
}

function discardStaleCovers() {
  for (const job of inFlightCovers.values()) {
    if (
      useSettingStore.getState().setting.database.active !== job.databaseName ||
      getDatabaseConnection(job.databaseName)?.connectionId !== job.connectionId
    )
      job.controller.abort();
  }
  failedCovers.clear();
  coverUrlCache.clear();
  audioPeaksCache.clear();
}
const stopCoverSettings = useSettingStore.subscribe((state, previous) => {
  if (state.setting.database.active !== previous.setting.database.active) discardStaleCovers();
});
const stopCoverConnections = subscribeDatabaseConnections(discardStaleCovers);
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    stopCoverSettings();
    stopCoverConnections();
    for (const job of inFlightCovers.values()) job.controller.abort();
  });
