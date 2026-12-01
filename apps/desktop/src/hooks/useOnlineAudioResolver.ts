import { useCallback, useEffect, useRef, useState } from "react";
import type { AudioRef, ResolvedAudio } from "@tau/plugins";
import { callPluginAudio, getAudioProviders } from "@/commands/plugin-audio";
import {
  AudioSelectionFailure,
  audioSourceFailureText,
  useAudioSourceI18n,
} from "@/services/audio-source.i18n";

export interface OnlineAudioSelection {
  /** 用户粘贴的来源页面链接 */
  url: string;
  providerId: string;
  title: string;
  cover?: string;
  author?: string;
  ref: AudioRef;
}

const providerName = (providerId: string) =>
  getAudioProviders().providers.find(provider => provider.id === providerId)?.name ?? providerId;

/** 粘贴音频页面链接 → 由指定的音频插件识别并解析。 */
export function useOnlineAudioResolver(providerId: string) {
  useAudioSourceI18n();
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<unknown | null>(null);
  const [resolved, setResolved] = useState<OnlineAudioSelection | null>(null);
  const controller = useRef<AbortController | null>(null);

  const reset = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    setAnalyzing(false);
    setError(null);
    setResolved(null);
  }, []);

  useEffect(() => () => controller.current?.abort(), []);

  const analyze = useCallback(
    async (input: string) => {
      const url = input.trim();
      if (!url) {
        setError(new AudioSelectionFailure("empty"));
        return;
      }
      try {
        new URL(url);
      } catch (cause) {
        setError(new AudioSelectionFailure("invalid", {}, { cause }));
        return;
      }
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      setAnalyzing(true);
      setError(null);
      try {
        const matched = await callPluginAudio(
          { kind: "match", url, pluginId: providerId },
          current.signal
        );
        if (!matched) {
          // 链接属于另一个已启用的插件时指明正确入口
          const other = await callPluginAudio({ kind: "match", url }, current.signal);
          setError(
            new AudioSelectionFailure(other ? "otherProvider" : "unsupported", {
              provider: providerName(other || providerId),
            })
          );
          return;
        }
        const info: ResolvedAudio = await callPluginAudio(
          { kind: "resolve", pluginId: providerId, url },
          current.signal
        );
        setResolved({ ...info, url, providerId });
      } catch (caught) {
        if (current.signal.aborted) return;
        setError(
          caught instanceof Error
            ? caught
            : new AudioSelectionFailure("resolve", {}, { cause: caught })
        );
      } finally {
        if (controller.current === current) {
          controller.current = null;
          setAnalyzing(false);
        }
      }
    },
    [providerId]
  );

  return {
    analyzing,
    error: error === null ? null : audioSourceFailureText(error),
    setError,
    resolved,
    analyze,
    reset,
  };
}
