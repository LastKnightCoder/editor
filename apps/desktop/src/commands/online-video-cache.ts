import {
  unwrapVideoCacheResponse,
  type VideoCacheResponse,
} from "../../shared/video-cache-failure";
import type { VideoRef } from "@tau/plugins";
import { invoke, off, on } from "@/electron";
import { withModule } from "./module-init";
import { bindDatabaseCommands, currentCommandScope } from "@/services/command-context";
import type { OnlineVideoCacheProgress, OnlineVideoCacheResult } from "../../shared/video-renderer";

export interface OnlineVideoTarget {
  providerId: string;
  ref: VideoRef;
  title?: string;
}

const module = <T>(run: (command: { invoke: typeof invoke }) => Promise<T>) => {
  const command = bindDatabaseCommands({ invoke }, currentCommandScope());
  return withModule("online-video-cache", () => run(command));
};

/** 确保在线视频已缓存到本地，返回本地文件路径；进度按本次请求过滤。 */
export function ensureOnlineVideo(
  target: OnlineVideoTarget,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: OnlineVideoCacheProgress) => void;
  } = {}
): Promise<OnlineVideoCacheResult> {
  return module(async command => {
    options.signal?.throwIfAborted();
    const requestId = crypto.randomUUID();
    const listener = (_event: unknown, progress: OnlineVideoCacheProgress) => {
      if (progress.requestId === requestId) options.onProgress?.(progress);
    };
    const cancel = () => {
      void command.invoke("online-video-cache:cancel", requestId).catch(() => undefined);
    };
    on("online-video-cache:progress", listener);
    options.signal?.addEventListener("abort", cancel, { once: true });
    try {
      const result = await command.invoke<VideoCacheResponse<OnlineVideoCacheResult>>(
        "online-video-cache:ensure",
        requestId,
        target
      );
      options.signal?.throwIfAborted();
      return unwrapVideoCacheResponse(result);
    } finally {
      off("online-video-cache:progress", listener);
      options.signal?.removeEventListener("abort", cancel);
    }
  });
}

export const getOnlineVideoCacheStatus = (target: OnlineVideoTarget) =>
  module(async command =>
    unwrapVideoCacheResponse(
      await command.invoke<VideoCacheResponse<OnlineVideoCacheResult | null>>(
        "online-video-cache:status",
        target
      )
    )
  );

export interface OnlineVideoCacheEntry {
  id: string;
  providerId: string;
  title: string;
  localPath: string;
  fileSize: number;
  createdAt: string;
  lastAccessed: string;
}

export const listOnlineVideoCache = () =>
  module(command => command.invoke<OnlineVideoCacheEntry[]>("online-video-cache:list"));

export const deleteOnlineVideoCache = (id: string) =>
  module(command => command.invoke<boolean>("online-video-cache:delete", id));

export const clearOnlineVideoCache = () =>
  module(command => command.invoke<void>("online-video-cache:clear"));
