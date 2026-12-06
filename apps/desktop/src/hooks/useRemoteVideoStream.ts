import { useCallback, useEffect, useState } from "react";
import { closeOnlineVideoStream, openRemoteVideoStream } from "@/commands/online-video-cache";
import { videoSourceFailureText } from "@/services/video-surface.binding";
import { useVideoSurfaceI18n } from "@/services/video-surface.i18n";

export interface UseRemoteVideoStreamResult {
  streamUrl: string | null;
  mode: "stream" | "hls" | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

/** 为远程公开视频直链（含 .m3u8）打开本机流式代理会话，卸载或换源时自动释放。 */
export function useRemoteVideoStream(url: string | undefined): UseRemoteVideoStreamResult {
  useVideoSurfaceI18n();
  const [state, setState] = useState<{
    source: string | undefined;
    streamUrl: string | null;
    mode: "stream" | "hls" | null;
    loading: boolean;
    error: unknown | null;
  }>({
    source: undefined,
    streamUrl: null,
    mode: null,
    loading: false,
    error: null,
  });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(value => value + 1), []);

  useEffect(() => {
    if (!url) {
      setState({ source: url, streamUrl: null, mode: null, loading: false, error: null });
      return;
    }
    let cancelled = false;
    let activeSessionId: string | null = null;
    setState({ source: url, streamUrl: null, mode: null, loading: true, error: null });

    openRemoteVideoStream(url)
      .then(result => {
        if (cancelled) {
          void closeOnlineVideoStream(result.sessionId);
          return;
        }
        activeSessionId = result.sessionId;
        setState({
          source: url,
          streamUrl: result.url,
          mode: result.mode,
          loading: false,
          error: null,
        });
      })
      .catch(error => {
        if (!cancelled) {
          setState({ source: url, streamUrl: null, mode: null, loading: false, error });
        }
      });

    return () => {
      cancelled = true;
      if (activeSessionId) {
        void closeOnlineVideoStream(activeSessionId);
        activeSessionId = null;
      }
    };
  }, [url, attempt]);

  const current =
    state.source === url ? state : { streamUrl: null, mode: null, loading: !!url, error: null };
  return {
    streamUrl: current.streamUrl,
    mode: current.mode,
    loading: current.loading,
    error: current.error === null ? null : videoSourceFailureText(current.error),
    retry,
  };
}
