import {
  unwrapVideoCacheResponse,
  type VideoCacheResponse,
} from "../../shared/video-cache-failure";
import type { VideoRef } from "@tau/plugins";
import { invoke, off, on } from "@/electron";
import { withModule } from "./module-init";
import { bindDatabaseCommands, currentCommandScope } from "@/services/command-context";
import type {
  OnlineVideoCacheProgress,
  OnlineVideoCacheResult,
  OnlineVideoMediaResult,
  OnlineVideoPlaybackResult,
  RemoteVideoStreamResult,
} from "../../shared/video-renderer";

export interface OnlineVideoTarget {
  providerId: string;
  ref: VideoRef;
  title?: string;
}

const module = <T>(run: (command: { invoke: typeof invoke }) => Promise<T>) => {
  const command = bindDatabaseCommands({ invoke }, currentCommandScope());
  return withModule("online-video-cache", () => run(command));
};

function runTracked<Result>(
  channel: string,
  payload: unknown,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: OnlineVideoCacheProgress) => void;
  } = {},
  discard?: (result: Result) => Promise<void>
): Promise<Result> {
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
      const result = await command.invoke<VideoCacheResponse<Result>>(channel, requestId, payload);
      if (options.signal?.aborted) {
        if (result.ok) await discard?.(result.value);
        options.signal.throwIfAborted();
      }
      return unwrapVideoCacheResponse(result);
    } finally {
      off("online-video-cache:progress", listener);
      options.signal?.removeEventListener("abort", cancel);
    }
  });
}

/** 确保在线视频已缓存到本地，返回本地文件路径；进度按本次请求过滤。 */
export function ensureOnlineVideo(
  target: OnlineVideoTarget,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: OnlineVideoCacheProgress) => void;
  } = {}
): Promise<OnlineVideoCacheResult> {
  return runTracked<OnlineVideoCacheResult>("online-video-cache:ensure", target, options);
}

/** 打开在线视频用于播放：流式源返回本机代理地址，下载型或已缓存源返回本地文件路径。 */
export function openOnlineVideoPlayback(
  target: OnlineVideoTarget,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: OnlineVideoCacheProgress) => void;
  } = {}
): Promise<OnlineVideoPlaybackResult> {
  return runTracked<OnlineVideoPlaybackResult>(
    "online-video-cache:open",
    target,
    options,
    result =>
      result.mode === "local" ? Promise.resolve() : closeOnlineVideoStream(result.sessionId)
  );
}

/** 为转录/索引准备本地媒体：下载型返回本地视频，流式源按需仅提取临时音频轨。 */
export function ensureOnlineVideoMedia(
  target: OnlineVideoTarget,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: OnlineVideoCacheProgress) => void;
  } = {}
): Promise<OnlineVideoMediaResult> {
  return runTracked<OnlineVideoMediaResult>(
    "online-video-cache:ensure-media",
    target,
    options,
    releaseOnlineVideoMedia
  );
}

/** 按不透明句柄释放临时音频；不允许渲染端提交任意删除路径。 */
export function releaseOnlineVideoMedia(media: OnlineVideoMediaResult): Promise<void> {
  if (!media.temporary) return Promise.resolve();
  return withModule("online-video-cache", () =>
    invoke<void>("online-video-stream:release-media", media.temporaryId)
  ).catch(() => undefined);
}

/** 释放当前窗口持有的流式播放代理会话。 */
export function closeOnlineVideoStream(sessionId: string): Promise<void> {
  return withModule("online-video-cache", () =>
    invoke<void>("online-video-stream:close", sessionId)
  ).catch(() => undefined);
}

/** 为公开远程视频直链（含 .m3u8）打开本机流式代理会话。 */
export function openRemoteVideoStream(url: string): Promise<RemoteVideoStreamResult> {
  return withModule("online-video-cache", async () =>
    unwrapVideoCacheResponse(
      await invoke<VideoCacheResponse<RemoteVideoStreamResult>>("remote-video-stream:open", url)
    )
  );
}

/** 对远程流式视频按需仅提取临时音频轨，供转录使用。 */
export function extractRemoteVideoAudio(
  url: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: OnlineVideoCacheProgress) => void;
  } = {}
): Promise<OnlineVideoMediaResult> {
  return runTracked<OnlineVideoMediaResult>(
    "remote-video-stream:extract-audio",
    url,
    options,
    releaseOnlineVideoMedia
  );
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
