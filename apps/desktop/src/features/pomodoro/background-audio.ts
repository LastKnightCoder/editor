import type { PomodoroAudioPlayback } from "@/types/pomodoro";
import { BACKGROUND_SOUND_FILES } from "@/constants/backgroundSounds";
import { off, on, send } from "@/electron";
import { cueDurationMs, playCue } from "./cue-sounds";

/** 提示音期间背景音压到原音量的这一比例 */
const DUCK_RATIO = 0.3;
/** 压低与恢复的渐变时长：直接跳变听起来像背景音断了一下 */
const DUCK_DOWN_MS = 180;
const DUCK_UP_MS = 900;

export function createPomodoroAudioPlayer() {
  let audio: HTMLAudioElement | undefined;
  let sound: PomodoroAudioPlayback["sound"] = null;
  let cueSeq = 0;
  let volume = 1;
  let duckUntil = 0;
  let duckTimer: number | undefined;
  let fadeFrame = 0;
  /** 背景音当前倍率：在 DUCK_RATIO 与 1 之间渐变 */
  let gain = 1;
  const setGain = () => {
    if (audio) audio.volume = Math.min(1, Math.max(0, volume * gain));
  };
  const fadeTo = (target: number, durationMs: number) => {
    cancelAnimationFrame(fadeFrame);
    const from = gain;
    const startAt = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - startAt) / durationMs);
      gain = from + (target - from) * (1 - (1 - t) * (1 - t));
      setGain();
      if (t < 1) fadeFrame = requestAnimationFrame(step);
    };
    fadeFrame = requestAnimationFrame(step);
  };
  const applyVolume = () => {
    const ducked = Date.now() < duckUntil;
    fadeTo(ducked ? DUCK_RATIO : 1, ducked ? DUCK_DOWN_MS : DUCK_UP_MS);
  };
  const cue = (next: PomodoroAudioPlayback["cue"]) => {
    if (!next || next.seq <= cueSeq) return;
    cueSeq = next.seq;
    try {
      playCue(next);
    } catch (error) {
      console.warn("番茄提示音播放失败", error);
      return;
    }
    // 只在提示音响着时压低，尾音一结束就开始回升
    duckUntil = Date.now() + cueDurationMs(next);
    applyVolume();
    window.clearTimeout(duckTimer);
    duckTimer = window.setTimeout(applyVolume, duckUntil - Date.now() + 50);
  };
  const release = () => {
    cancelAnimationFrame(fadeFrame);
    if (!audio) return;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    audio = undefined;
    sound = null;
  };
  const apply = (next: PomodoroAudioPlayback) => {
    cue(next.cue);
    if (!next.sound || !BACKGROUND_SOUND_FILES[next.sound] || !next.status) return release();
    if (next.status !== "running") {
      audio?.pause();
      return;
    }
    audio ??= new Audio();
    audio.loop = true;
    volume = next.volume / 100;
    setGain();
    if (sound !== next.sound) {
      sound = next.sound;
      const current = audio;
      const source = sound;
      current.onloadedmetadata = () => {
        if (audio === current && sound === source && next.positionMs >= 250 && current.duration > 0)
          current.currentTime = (next.positionMs / 1000) % current.duration;
      };
      current.onerror = () =>
        console.warn("番茄背景音加载失败", { sound: source, code: current.error?.code });
      current.src = BACKGROUND_SOUND_FILES[source];
    }
    if (audio.paused)
      void audio.play().catch(error => {
        if (error?.name !== "AbortError") console.warn("番茄背景音播放失败", error);
      });
  };
  return { apply, release };
}

export function connectPomodoroAudio() {
  const player = createPomodoroAudioPlayer();
  const update = (_event: unknown, state: PomodoroAudioPlayback) => player.apply(state);
  on("pomodoro:audio-state", update);
  send("pomodoro:audio-ready");
  const disconnect = () => {
    off("pomodoro:audio-state", update);
    window.removeEventListener("pagehide", disconnect);
    player.release();
  };
  window.addEventListener("pagehide", disconnect, { once: true });
  return disconnect;
}
