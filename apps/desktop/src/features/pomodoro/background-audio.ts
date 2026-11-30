import type { PomodoroAudioPlayback } from "@/types/pomodoro";
import { BACKGROUND_SOUND_FILES } from "@/constants/backgroundSounds";
import { off, on, send } from "@/electron";
import { cueDurationMs, playCue } from "@tau/shared/pomodoro-cue-sounds";

/** 提示音期间背景音压到原音量的这一比例 */
const DUCK_RATIO = 0.3;
/** 压低与恢复的渐变时长：直接跳变听起来像背景音断了一下 */
const DUCK_DOWN_MS = 180;
const DUCK_UP_MS = 900;

/** 循环点交叉淡化时长：素材首尾已接续，淡化只用来盖住两个元素交接的空隙 */
const LOOP_FADE_S = 1.5;
/** timeupdate 约 250ms 一次，提前量留出这段抖动，保证淡化在旧元素播完前走完 */
const LOOP_LEAD_S = LOOP_FADE_S + 0.3;
/** 隐藏窗口里 requestAnimationFrame 可能不触发，交接淡化用定时器推进 */
const LOOP_TICK_MS = 50;

interface Deck {
  el: HTMLAudioElement;
  /** 交接时的淡化倍率，平时为 1 */
  fade: number;
}

export function createPomodoroAudioPlayer() {
  /** 两个元素轮流播放：<audio loop> 回到开头时会停顿一下 */
  let decks: Deck[] = [];
  let current: Deck | undefined;
  let outgoing: Deck | undefined;
  let handoverTimer: number | undefined;
  let sound: PomodoroAudioPlayback["sound"] = null;
  let cueSeq = 0;
  let volume = 1;
  let duckUntil = 0;
  let duckTimer: number | undefined;
  let fadeFrame = 0;
  /** 背景音当前倍率：在 DUCK_RATIO 与 1 之间渐变 */
  let gain = 1;
  const setGain = () => {
    for (const deck of decks) deck.el.volume = Math.min(1, Math.max(0, volume * gain * deck.fade));
  };
  const play = (el: HTMLAudioElement) =>
    void el.play().catch(error => {
      if (error?.name !== "AbortError") console.warn("番茄背景音播放失败", error);
    });
  const finishHandover = () => {
    window.clearInterval(handoverTimer);
    handoverTimer = undefined;
    if (outgoing) {
      outgoing.el.pause();
      outgoing.fade = 0;
      outgoing = undefined;
    }
    if (current) current.fade = 1;
    setGain();
  };
  const tickHandover = () => {
    if (!current || !outgoing) return finishHandover();
    const t = Math.min(1, current.el.currentTime / LOOP_FADE_S);
    current.fade = Math.sin((t * Math.PI) / 2);
    outgoing.fade = Math.cos((t * Math.PI) / 2);
    setGain();
    if (t >= 1) finishHandover();
  };
  const startHandover = (from: Deck) => {
    const to = decks.find(deck => deck !== from);
    if (!to) return;
    outgoing = from;
    current = to;
    to.fade = 0;
    to.el.currentTime = 0;
    setGain();
    play(to.el);
    handoverTimer = window.setInterval(tickHandover, LOOP_TICK_MS);
  };
  const createDeck = (): Deck => {
    const deck: Deck = { el: new Audio(), fade: 1 };
    deck.el.preload = "auto";
    deck.el.ontimeupdate = () => {
      const { currentTime, duration } = deck.el;
      if (deck !== current || outgoing || !(duration > LOOP_LEAD_S * 2)) return;
      if (duration - currentTime <= LOOP_LEAD_S) startHandover(deck);
    };
    deck.el.onended = () => {
      if (deck === outgoing) return finishHandover();
      // 没赶上交接（例如 timeupdate 被节流）时退回到从头重播
      if (deck === current) {
        deck.el.currentTime = 0;
        play(deck.el);
      }
    };
    return deck;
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
    finishHandover();
    for (const deck of decks) {
      deck.el.pause();
      deck.el.removeAttribute("src");
      deck.el.load();
    }
    decks = [];
    current = undefined;
    sound = null;
  };
  const apply = (next: PomodoroAudioPlayback) => {
    cue(next.cue);
    if (!next.sound || !BACKGROUND_SOUND_FILES[next.sound] || !next.status) return release();
    if (next.status !== "running") {
      finishHandover();
      current?.el.pause();
      return;
    }
    if (!decks.length) decks = [createDeck(), createDeck()];
    volume = next.volume / 100;
    if (sound !== next.sound || !current) {
      finishHandover();
      sound = next.sound;
      const source = sound;
      const file = BACKGROUND_SOUND_FILES[source];
      const active = decks[0];
      current = active;
      for (const deck of decks) {
        deck.fade = deck === active ? 1 : 0;
        deck.el.onloadedmetadata = null;
        deck.el.onerror = () =>
          console.warn("番茄背景音加载失败", { sound: source, code: deck.el.error?.code });
        // 备用元素同时预加载，交接时能立刻出声
        deck.el.src = file;
      }
      active.el.onloadedmetadata = () => {
        const { duration } = active.el;
        if (current === active && sound === source && next.positionMs >= 250 && duration > 0)
          active.el.currentTime = (next.positionMs / 1000) % duration;
      };
    }
    setGain();
    if (current.el.paused) play(current.el);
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
