import { useRemoteVideoI18n } from "./remote-video-i18n";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

interface VideoProgressSemantic {
  code?: string;
  params?: Record<string, string | number | boolean | null>;
  fraction?: number;
}

// Type definitions
export interface RemoteVideoStreamProgress extends VideoProgressSemantic {
  downloaded: number;
  total: number;
  stage: "downloading" | "completed" | "error";
  message?: string;
  percent?: number;
}

export interface UseRemoteVideoResult {
  videoUrl: string | null;
  loading: boolean;
  error: string | null;
  streamProgress: RemoteVideoStreamProgress | null;
  /** 失败后重新取源 */
  retry: () => void;
  needsDownload: boolean;
  cached: boolean;
}

interface RemoteVideoOptions {
  autoDownload?: boolean;
}

// Platform-agnostic progress type
export interface RemoteVideoCacheProgress extends VideoProgressSemantic {
  progress: number;
  stage: string;
  message?: string;
  downloaded?: number;
  total?: number;
}

// Dependency injection interface - only what this hook needs
export interface UseRemoteVideoDeps {
  cacheVideo: (
    options: {
      url: string;
      fileName?: string;
    },
    onProgress?: (progress: RemoteVideoCacheProgress) => void
  ) => Promise<{ localUrl: string; fileSize: number; cached: boolean }>;
  getCacheStatus: (
    url: string
  ) => Promise<{ cached: boolean; localPath?: string; fileSize?: number } | null>;
  showError: (message: string) => void;
  errorText?: (error: unknown) => string | undefined;
  isRemoteUrl: (url: string) => boolean;
}

type ErrorPresentation = {
  t: ReturnType<typeof useRemoteVideoI18n>["t"];
  deps?: Pick<UseRemoteVideoDeps, "errorText">;
};
const errorMessage = (error: unknown, presentation: ErrorPresentation) =>
  presentation.deps?.errorText?.(error) ??
  (error instanceof Error ? error.message : presentation.t("error.fallback"));

// Base hook with explicit dependencies
export function useRemoteVideo(
  src?: string,
  deps?: UseRemoteVideoDeps,
  options: RemoteVideoOptions = {}
): UseRemoteVideoResult {
  const { t } = useRemoteVideoI18n();
  const presentation = useRef<ErrorPresentation>({ t, deps });
  presentation.current = { t, deps };
  const { autoDownload = true } = options;
  const empty = (source: string | undefined) => ({
    source,
    videoUrl: null as string | null,
    loading: !!source,
    error: null as { cause: unknown } | null,
    streamProgress: null as RemoteVideoStreamProgress | null,
    needsDownload: false,
    cached: false,
  });
  const [state, setState] = useState(() => empty(src));
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(value => value + 1), []);

  useEffect(() => {
    if (!deps) {
      console.warn("useRemoteVideo: deps not provided");
      return;
    }

    if (!src) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setState(empty(src));
    const patch = (value: Partial<typeof state>) => {
      if (!cancelled)
        setState(current => (current.source === src ? { ...current, ...value } : current));
    };
    const complete = (videoUrl: string, fileSize: number, cached: boolean) => {
      patch({
        videoUrl,
        loading: false,
        error: null,
        cached: true,
        needsDownload: false,
        streamProgress: {
          downloaded: fileSize,
          total: fileSize,
          stage: "completed",
          percent: 100,
          code: cached ? "video.remote.cached" : "video.remote.completed",
          params: { fileSize },
        },
      });
      timer = setTimeout(() => patch({ streamProgress: null }), 2000);
    };

    // Only handle remote URLs
    if (!deps.isRemoteUrl(src)) {
      patch({ videoUrl: src, loading: false });
      return;
    }

    const processVideo = async () => {
      try {
        // Check if already cached
        const cacheStatus = await deps.getCacheStatus(src);

        if (cancelled) return;
        if (cacheStatus?.cached && cacheStatus.localPath) {
          complete(cacheStatus.localPath, cacheStatus.fileSize || 0, true);
          return;
        }
        if (!autoDownload) {
          patch({ loading: false, needsDownload: true });
          return;
        }

        // Not cached, start download
        patch({
          loading: true,
          error: null,
          streamProgress: {
            downloaded: 0,
            total: 0,
            stage: "downloading",
            message: "Starting video download...",
            code: "video.remote.start",
            percent: 0,
          },
        });

        // Cache the video with progress
        const result = await deps.cacheVideo({ url: src }, progress => {
          patch({
            streamProgress: {
              downloaded: progress.downloaded || 0,
              total: progress.total || 0,
              stage: progress.stage as "downloading" | "completed" | "error",
              message: progress.message,
              code: progress.code,
              params: progress.params,
              fraction: progress.fraction,
              percent: progress.progress,
            },
          });
        });
        if (!cancelled) complete(result.localUrl, result.fileSize, result.cached);
      } catch (err) {
        if (cancelled) return;
        console.error("Failed to process remote video:", err);
        patch({ error: { cause: err }, videoUrl: src });
        deps.showError(
          presentation.current.t("error.notice", { error: errorMessage(err, presentation.current) })
        );
      } finally {
        patch({ loading: false });
      }
    };

    processVideo();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [src, deps, attempt, autoDownload]);

  const current = state.source === src ? state : empty(src);
  return {
    videoUrl: current.videoUrl,
    loading: current.loading,
    streamProgress: current.streamProgress,
    needsDownload: current.needsDownload,
    cached: current.cached,
    error: current.error ? errorMessage(current.error.cause, presentation.current) : null,
    retry,
  };
}

// Context for dependency injection
const RemoteVideoDepsContext = createContext<UseRemoteVideoDeps | null>(null);

// Convenience hook that gets deps from context
export function useRemoteVideoWithContext(
  src?: string,
  options?: RemoteVideoOptions
): UseRemoteVideoResult {
  const deps = useContext(RemoteVideoDepsContext);
  if (!deps) {
    throw new Error("useRemoteVideoWithContext must be used within RemoteVideoDepsProvider");
  }
  return useRemoteVideo(src, deps, options);
}

// Provider component
export function RemoteVideoDepsProvider({
  children,
  deps,
}: {
  children: React.ReactNode;
  deps: UseRemoteVideoDeps;
}) {
  return <RemoteVideoDepsContext.Provider value={deps}>{children}</RemoteVideoDepsContext.Provider>;
}
