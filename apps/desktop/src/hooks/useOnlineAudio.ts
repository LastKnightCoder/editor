import { useCallback, useEffect, useMemo, useState } from "react";
import { callPluginAudio } from "@/commands/plugin-audio";
import { getOnlineAudioCacheStatus } from "@/commands/online-audio-cache";
import { audioSourceFailureText, useAudioSourceI18n } from "@/services/audio-source.i18n";
import { onlineAudioRef, type OnlineAudioMetaInfo } from "@/types/online-audio";
import { VideoHostFailure } from "../../shared/video-host-failure";
import { useAudioProviders } from "./useAudioProviders";

interface OnlineAudioState {
  url: string | null;
  /** url 是本机缓存文件（音频笔记缓存过）而不是临时直链 */
  cached?: boolean;
  loading: boolean;
  error: unknown | null;
}

/** 在线音频取源：每次挂载经提供方插件取播放地址（直链可能过期，不持久化）。 */
export function useOnlineAudio(meta: OnlineAudioMetaInfo) {
  useAudioSourceI18n();
  const [state, setState] = useState<OnlineAudioState>({ url: null, loading: true, error: null });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const providerId = meta.type;
  const refKey = useMemo(() => JSON.stringify(onlineAudioRef(meta)), [meta]);
  const { ready, providers } = useAudioProviders();
  const available = providers.some(provider => provider.id === providerId);

  useEffect(() => {
    // 插件随应用启动异步激活：就绪前等待，启用后自动重新取源。
    if (!available) {
      setState({
        url: null,
        loading: !ready,
        error: ready ? new VideoHostFailure("providerMissing", { pluginId: providerId }) : null,
      });
      return;
    }
    const controller = new AbortController();
    setState({ url: null, loading: true, error: null });
    const ref = JSON.parse(refKey);
    getOnlineAudioCacheStatus({ providerId, ref })
      .catch(() => null)
      .then(async cached => {
        if (controller.signal.aborted) return;
        if (cached)
          return setState({ url: cached.localPath, cached: true, loading: false, error: null });
        const { url } = await callPluginAudio(
          { kind: "playback", pluginId: providerId, ref },
          controller.signal
        );
        if (!controller.signal.aborted) setState({ url, loading: false, error: null });
      })
      .catch(error => {
        if (!controller.signal.aborted) setState({ url: null, loading: false, error });
      });
    return () => controller.abort();
  }, [providerId, available, ready, refKey, attempt]);

  return {
    ...state,
    error: state.error === null ? null : audioSourceFailureText(state.error),
    retry,
  };
}
