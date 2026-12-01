import type { AudioRef } from "@tau/plugins";
import { invoke, off, on } from "@/electron";
import { bindDatabaseCommands, currentCommandScope } from "@/services/command-context";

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

export interface OnlineAudioCacheEntry {
  id: string;
  providerId: string;
  ref: AudioRef;
  title: string;
  localPath: string;
  fileSize: number;
  createdAt: string;
  lastAccessed: string;
}

/** 把插件音频缓存到本机（已缓存直接返回）；signal 中止时只有全部等待方都离开才停止下载 */
export async function ensureOnlineAudio(
  target: OnlineAudioTarget,
  options: { signal?: AbortSignal; onProgress?: (downloaded: number, total: number) => void } = {}
): Promise<OnlineAudioCacheResult> {
  options.signal?.throwIfAborted();
  const command = bindDatabaseCommands({ invoke }, currentCommandScope());
  const requestId = crypto.randomUUID();
  const listener = (
    _event: unknown,
    progress: { requestId: string; downloaded: number; total: number }
  ) => {
    if (progress.requestId === requestId) options.onProgress?.(progress.downloaded, progress.total);
  };
  const abort = () =>
    void command.invoke("online-audio-cache:cancel", requestId).catch(() => undefined);
  on("online-audio-cache:progress", listener);
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    return await command.invoke("online-audio-cache:ensure", requestId, target);
  } finally {
    off("online-audio-cache:progress", listener);
    options.signal?.removeEventListener("abort", abort);
  }
}

export const getOnlineAudioCacheStatus = (
  target: OnlineAudioTarget
): Promise<OnlineAudioCacheResult | null> => invoke("online-audio-cache:status", target);

export const listOnlineAudioCache = (): Promise<OnlineAudioCacheEntry[]> =>
  invoke("online-audio-cache:list");

export const deleteOnlineAudioCache = (id: string): Promise<boolean> =>
  invoke("online-audio-cache:delete", id);

export const clearOnlineAudioCache = (): Promise<void> => invoke("online-audio-cache:clear");
