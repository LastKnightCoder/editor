import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMobilePlugins } from "../../app/plugins/context";
import { getMobileSettingSnapshot } from "../../services/mobileSettingsBridge";
import { withMobilePluginTTS } from "../../services/plugin-tts";
import {
  findTtsAccount,
  getTtsAccounts,
  getTtsUsage,
  listTtsProviders,
  resolveTtsModel,
  resolveTtsVoice,
} from "../settings/tts/model";

export interface MobileFlashcardTtsHandle {
  supported: boolean;
  speaking: boolean;
  loading: boolean;
  engine: "plugin" | "system";
  speak(text: string, rate?: number): void;
  stop(): void;
}

/**
 * 移动端闪卡朗读 Hook：优先调用已配置的移动端插件 TTS 服务（withMobilePluginTTS），
 * 未配置或合成失败时自动降级到系统 Web Speech API。
 */
export function useMobileFlashcardTts(): MobileFlashcardTtsHandle {
  const runtime = useMobilePlugins();
  const systemSupported =
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined";

  const pluginTarget = useMemo(() => {
    if (!runtime) return null;
    const setting = getMobileSettingSnapshot();
    const providers = listTtsProviders(runtime);
    if (!providers.length) return null;
    const accounts = getTtsAccounts(setting).filter(
      item => item.models.length > 0 && providers.some(p => p.context.pluginId === item.pluginId)
    );
    if (!accounts.length) return null;
    const usage = getTtsUsage(setting);
    const preferred = usage?.providerId ? findTtsAccount(setting, usage.providerId) : undefined;
    const account =
      preferred && accounts.some(a => a.id === preferred.id) ? preferred : accounts[0];
    const modelId = resolveTtsModel(account, usage);
    if (!modelId) return null;
    const voiceId = resolveTtsVoice(account, usage, modelId);
    return { account, modelId, voiceId };
  }, [runtime]);

  const supported = Boolean(pluginTarget) || systemSupported;
  const [speaking, setSpeaking] = useState(false);
  const [loading, setLoading] = useState(false);
  const [engine, setEngine] = useState<"plugin" | "system">(() =>
    pluginTarget ? "plugin" : "system"
  );

  const runIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  const stop = useCallback(() => {
    runIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setSpeaking(false);
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    if (systemSupported) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore speech synthesis cancel errors
      }
    }
  }, [systemSupported]);

  const speakWithSystem = useCallback(
    (text: string, rate: number, runId: number) => {
      if (!systemSupported) {
        if (runIdRef.current === runId) {
          setLoading(false);
          setSpeaking(false);
        }
        return;
      }
      setEngine("system");
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate = Math.min(2, Math.max(0.5, rate));
        utterance.lang = /[\u4e00-\u9fff]/.test(text) ? "zh-CN" : "en-US";
        utterance.onstart = () => {
          if (runIdRef.current === runId) {
            setLoading(false);
            setSpeaking(true);
          }
        };
        utterance.onend = () => {
          if (runIdRef.current === runId) {
            setLoading(false);
            setSpeaking(false);
          }
        };
        utterance.onerror = () => {
          if (runIdRef.current === runId) {
            setLoading(false);
            setSpeaking(false);
          }
        };
        setLoading(false);
        setSpeaking(true);
        window.speechSynthesis.speak(utterance);
      } catch {
        if (runIdRef.current === runId) {
          setLoading(false);
          setSpeaking(false);
        }
      }
    },
    [systemSupported]
  );

  const speak = useCallback(
    (rawText: string, rate = 1) => {
      if (!supported) return;
      const text = rawText.replace(/\s+/g, " ").trim();
      if (!text) return;
      stop();
      const runId = ++runIdRef.current;
      const clampedRate = Math.min(2, Math.max(0.5, rate));

      if (!runtime || !pluginTarget) {
        speakWithSystem(text, clampedRate, runId);
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setEngine("plugin");
      setLoading(true);
      void (async () => {
        try {
          const audioResult = await withMobilePluginTTS(
            runtime,
            {
              pluginId: pluginTarget.account.pluginId,
              config: pluginTarget.account.config,
              modelId: pluginTarget.modelId,
            },
            async session => {
              let voiceId = pluginTarget.voiceId.trim();
              if (!voiceId) {
                const voices = await session.voices(controller.signal).catch(() => []);
                voiceId = voices[0]?.id ?? "";
              }
              return session.synthesize(
                {
                  text,
                  voiceId,
                  options: { speed: clampedRate },
                },
                controller.signal
              );
            },
            controller.signal
          );
          if (runIdRef.current !== runId || controller.signal.aborted) return;
          if (!audioResult.audio.byteLength) {
            speakWithSystem(text, clampedRate, runId);
            return;
          }
          const bytes = new Uint8Array(audioResult.audio);
          const blob = new Blob([bytes.buffer], { type: audioResult.mime || "audio/mpeg" });
          const url = URL.createObjectURL(blob);
          objectUrlRef.current = url;
          const audio = new Audio(url);
          audio.playbackRate = 1;
          audioRef.current = audio;
          audio.onended = () => {
            if (runIdRef.current === runId) {
              setSpeaking(false);
              setLoading(false);
            }
          };
          audio.onerror = () => {
            if (runIdRef.current === runId) {
              speakWithSystem(text, clampedRate, runId);
            }
          };
          setLoading(false);
          setSpeaking(true);
          await audio.play();
        } catch {
          if (runIdRef.current === runId && !controller.signal.aborted) {
            speakWithSystem(text, clampedRate, runId);
          }
        }
      })();
    },
    [supported, runtime, pluginTarget, stop, speakWithSystem]
  );

  useEffect(() => () => stop(), [stop]);

  return { supported, speaking, loading, engine, speak, stop };
}
