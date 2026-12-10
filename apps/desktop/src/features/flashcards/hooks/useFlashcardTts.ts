import { useCallback, useEffect, useRef, useState } from "react";
import TTSProviderFactory from "@/utils/tts/TTSProviderFactory";
import useSettingStore from "@/stores/useSettingStore";

export interface FlashcardTtsHandle {
  speaking: boolean;
  loading: boolean;
  engine: "plugin" | "system";
  speak(text: string, rate?: number): void;
  stop(): void;
}

/**
 * 闪卡朗读 Hook：优先调用 Tau 已配置的插件 TTS 服务，未配置或合成失败时自动降级到系统 Web Speech。
 */
export function useFlashcardTts(): FlashcardTtsHandle {
  const [speaking, setSpeaking] = useState(false);
  const [loading, setLoading] = useState(false);
  const [engine, setEngine] = useState<"plugin" | "system">(() =>
    TTSProviderFactory.getSpeechSynthesizer() ? "plugin" : "system"
  );
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runIdRef = useRef(0);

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
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore Web Speech cancel errors
      }
    }
  }, []);

  const speakWithSystem = useCallback((text: string, rate: number, runId: number) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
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
      setSpeaking(true);
      setLoading(false);
      window.speechSynthesis.speak(utterance);
    } catch {
      if (runIdRef.current === runId) {
        setLoading(false);
        setSpeaking(false);
      }
    }
  }, []);

  const speak = useCallback(
    (rawText: string, rate = 1) => {
      const text = rawText.replace(/\s+/g, " ").trim();
      if (!text) return;
      stop();
      const runId = ++runIdRef.current;

      const synthesizer = TTSProviderFactory.getSpeechSynthesizer();
      if (!synthesizer) {
        speakWithSystem(text, rate, runId);
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setEngine("plugin");
      setLoading(true);
      void (async () => {
        try {
          const configuredVoice =
            useSettingStore.getState().setting.ttsUsageSettings.default?.voiceId ?? "";
          let voiceId = configuredVoice;
          if (!voiceId) {
            const voices = await synthesizer.getVoiceList().catch(() => []);
            if (runIdRef.current !== runId || controller.signal.aborted) return;
            voiceId = voices[0]?.id ?? "";
          }
          const audioResult = await synthesizer.synthesizeSpeech(
            text,
            voiceId,
            { speed: rate },
            controller.signal
          );
          if (runIdRef.current !== runId || controller.signal.aborted) return;
          const bytes = new Uint8Array(audioResult.audio);
          const blob = new Blob([bytes], { type: audioResult.mime || "audio/mpeg" });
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
              speakWithSystem(text, rate, runId);
            }
          };
          setLoading(false);
          setSpeaking(true);
          await audio.play();
        } catch {
          if (runIdRef.current === runId && !controller.signal.aborted) {
            speakWithSystem(text, rate, runId);
          }
        } finally {
          void synthesizer.dispose?.().catch(() => undefined);
        }
      })();
    },
    [stop, speakWithSystem]
  );

  useEffect(() => () => stop(), [stop]);

  return { speaking, loading, engine, speak, stop };
}
