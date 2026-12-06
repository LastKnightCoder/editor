import { useVideoSurfaceI18n } from "@/services/video-surface.i18n";
import { videoSourceFailureText } from "@/services/video-surface.binding";
import { VideoProviderMissing } from "@/services/video-source-error";
import { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc } from "@/commands";
import { closeOnlineVideoStream, openOnlineVideoPlayback } from "@/commands/online-video-cache";
import { isOnlineVideoType, onlineVideoRef } from "@/types/online-video";
import type { VideoLoaderStreamProgress } from "@/editor-providers/types";
import { useVideoProviders } from "./useVideoProviders";

export type OnlineVideoPlaybackMode = "local" | "stream" | "hls";

export interface UseOnlineVideoResult {
  videoUrl: string | null;
  mode: OnlineVideoPlaybackMode | null;
  loading: boolean;
  error: string | null;
  streamProgress: VideoLoaderStreamProgress | null;
  retry: () => void;
}

/**
 * 在线视频取源：按提供方返回的播放源类型，缓存到本地或经本机流式代理直接播放。
 * meta 不是在线视频（本地 / 远程 / 缺省）时不做任何事。
 */
export function useOnlineVideo(meta: object | null | undefined): UseOnlineVideoResult {
  useVideoSurfaceI18n();
  const [state, setState] = useState<
    Omit<UseOnlineVideoResult, "retry" | "error"> & { error: unknown | null }
  >({
    videoUrl: null,
    mode: null,
    loading: false,
    error: null,
    streamProgress: null,
  });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const fields = meta as Record<string, unknown> | null | undefined;
  const providerId = isOnlineVideoType(fields?.type) ? fields.type : undefined;
  const refKey = useMemo(() => (fields ? JSON.stringify(onlineVideoRef(fields)) : ""), [fields]);
  const title = typeof fields?.title === "string" ? fields.title : undefined;
  const { ready, providers } = useVideoProviders();
  const available = !!providerId && providers.some(provider => provider.id === providerId);

  useEffect(() => {
    if (!providerId) {
      setState({ videoUrl: null, mode: null, loading: false, error: null, streamProgress: null });
      return;
    }
    // 插件随应用启动异步激活：就绪前等待，启用后自动重新取源。
    if (!available) {
      setState({
        videoUrl: null,
        mode: null,
        loading: !ready,
        error: ready ? new VideoProviderMissing(providerId) : null,
        streamProgress: ready
          ? null
          : { stage: "preparing", message: "正在准备…", code: "video.source.preparing" },
      });
      return;
    }
    const controller = new AbortController();
    let activeSessionId: string | null = null;
    setState({
      videoUrl: null,
      mode: null,
      loading: true,
      error: null,
      streamProgress: {
        stage: "preparing",
        message: "正在获取视频信息…",
        code: "video.source.info",
      },
    });
    openOnlineVideoPlayback(
      { providerId, ref: JSON.parse(refKey), title },
      {
        signal: controller.signal,
        onProgress: progress =>
          setState(current => ({
            ...current,
            streamProgress: {
              ...current.streamProgress,
              ...progress,
              code: progress.code,
              params: progress.params,
            },
          })),
      }
    )
      .then(async result => {
        if (result.mode === "local") {
          const videoUrl = await convertFileSrc(result.localPath);
          if (!controller.signal.aborted)
            setState({
              videoUrl,
              mode: "local",
              loading: false,
              error: null,
              streamProgress: null,
            });
          return;
        }
        if (controller.signal.aborted) {
          void closeOnlineVideoStream(result.sessionId);
          return;
        }
        activeSessionId = result.sessionId;
        setState({
          videoUrl: result.url,
          mode: result.mode,
          loading: false,
          error: null,
          streamProgress: null,
        });
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        setState({
          videoUrl: null,
          mode: null,
          loading: false,
          error,
          streamProgress: null,
        });
      });
    return () => {
      controller.abort();
      if (activeSessionId) {
        void closeOnlineVideoStream(activeSessionId);
        activeSessionId = null;
      }
    };
  }, [providerId, available, ready, refKey, title, attempt]);

  return {
    ...state,
    error: state.error === null ? null : videoSourceFailureText(state.error),
    retry,
  };
}
