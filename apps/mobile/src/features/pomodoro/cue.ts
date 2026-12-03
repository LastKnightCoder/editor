// 阶段提示音（本机设置，存 localStorage）：前台时 Web Audio 尽力播放；
// App 在后台时页面不运行，由系统通知的声音提示。

import { useSyncExternalStore } from "react";
import { playCue, primeCueAudio, type PomodoroCueVoice } from "@tau/shared/pomodoro-cue-sounds";

export type CueSound = PomodoroCueVoice | null;

export interface CueSettings {
  sound: CueSound;
  volume: number;
}

export const CUE_SOUNDS: readonly CueSound[] = ["woodblock", "chime", "bell", "drop", "tap", null];

const STORAGE_KEY = "tau-mobile-pomodoro-cue";
const DEFAULT_CUE: CueSettings = { sound: "woodblock", volume: 70 };
const listeners = new Set<() => void>();

function read(): CueSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<CueSettings>;
    if (!raw || typeof raw !== "object") return DEFAULT_CUE;
    const sound = CUE_SOUNDS.includes(raw.sound as CueSound)
      ? (raw.sound as CueSound)
      : DEFAULT_CUE.sound;
    const volume = Number.isFinite(raw.volume)
      ? Math.min(100, Math.max(0, Math.round(raw.volume as number)))
      : DEFAULT_CUE.volume;
    return { sound, volume };
  } catch {
    return DEFAULT_CUE;
  }
}

let snapshot = read();

export function cueSettings(): CueSettings {
  return snapshot;
}

export function setCueSettings(patch: Partial<CueSettings>) {
  snapshot = { ...snapshot, ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // localStorage 不可用时本次会话内仍生效
  }
  listeners.forEach(listener => listener());
}

export function useCueSettings(): CueSettings {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    cueSettings,
    cueSettings
  );
}

/** 响几下提示音；后台提醒由系统通知承担。 */
export function ringCue(times: number, settings: CueSettings = snapshot) {
  const details = { ...settings, times, visibility: document.visibilityState };
  if (!settings.sound || settings.volume <= 0) {
    console.info("[pomodoro] cue-disabled", details);
    return;
  }
  try {
    playCue({ sound: settings.sound, volume: settings.volume, times });
    console.info("[pomodoro] cue-scheduled", details);
  } catch (error) {
    console.warn("[pomodoro] cue-failed", details, error);
  }
}

export { primeCueAudio };
