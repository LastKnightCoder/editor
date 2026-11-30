import { WebContentsView, type WebContents } from "electron";
import path from "node:path";
import log from "electron-log";
import type {
  PomodoroAudioPlayback,
  PomodoroAudioState,
  PomodoroCuePlayback,
} from "@/types/pomodoro";
import { isAppQuitting } from "../app-quit-state";
import { windowContext } from "./context";

const hosts = new Set<WebContents>();
let background: WebContentsView | undefined;
let backgroundReady = false;
let state: PomodoroAudioState = { status: null, sound: null, volume: 50 };
let cue: PomodoroCuePlayback | null = null;
/** 提示音播完前保留隐藏播放页，整组完成时会话已结束也要响完 */
let cueHoldUntil = 0;
let cueReleaseTimer: NodeJS.Timeout | undefined;
const CUE_HOLD_MS = 6_000;

let elapsedMs = 0;
let playingSince = 0;

function playbackPosition(now: number) {
  return elapsedMs + (state.status === "running" && state.sound ? now - playingSince : 0);
}

function sendPlayback(contents: WebContents) {
  const playback: PomodoroAudioPlayback = {
    ...state,
    positionMs: playbackPosition(performance.now()),
    cue,
  };
  // 每次提示音只交付一次：之后换宿主窗口不重放
  cue = null;
  contents.send("pomodoro:audio-state", playback);
}

function releaseBackground() {
  const contents = background?.webContents;
  background = undefined;
  backgroundReady = false;
  if (contents && !contents.isDestroyed()) {
    contents.setAudioMuted(true);
    contents.close();
  }
}

function syncPlayer() {
  if (isAppQuitting()) return;
  const host = hosts.values().next().value;
  if (host) {
    releaseBackground();
    sendPlayback(host);
    return;
  }
  // 有会话就保留播放页：阶段提示音要在只剩托盘时也能响
  if (!state.status && Date.now() >= cueHoldUntil) {
    releaseBackground();
    return;
  }
  if (background) {
    if (backgroundReady) sendPlayback(background.webContents);
    return;
  }

  // 最后一个窗口关闭后，仍在运行的番茄钟可以在托盘里继续播放。
  const { devServerUrl, indexHtml, preload } = windowContext();
  const view = new WebContentsView({
    webPreferences: {
      preload,
      sandbox: true,
      contextIsolation: true,
      autoplayPolicy: "no-user-gesture-required",
      additionalArguments: ["--tau-window-role=pomodoro-audio"],
    },
  });
  background = view;
  const contents = view.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", event => event.preventDefault());
  contents.ipc.once("pomodoro:audio-ready", () => {
    if (view !== background) return;
    backgroundReady = true;
    sendPlayback(contents);
  });
  contents.once("render-process-gone", (_event, details) => {
    if (background !== view) return;
    log.warn("背景音播放进程已退出", details);
    releaseBackground();
  });
  const load = devServerUrl
    ? contents.loadURL(new URL("pomodoro-audio.html", devServerUrl).href)
    : contents.loadFile(path.join(path.dirname(indexHtml), "pomodoro-audio.html"));
  void load.catch(error => {
    if (background !== view) return;
    log.error("背景音播放页加载失败", error);
    releaseBackground();
  });
}

export function setPomodoroAudioState(next: PomodoroAudioState) {
  const now = performance.now();
  elapsedMs = state.sound === next.sound && next.status && state.status ? playbackPosition(now) : 0;
  playingSince = now;
  state = next;
  syncPlayer();
}

/** 响一次提示音：随播放状态下发，播放端按 seq 去重 */
export function playPomodoroCue(next: PomodoroCuePlayback) {
  cue = next;
  cueHoldUntil = Date.now() + CUE_HOLD_MS;
  clearTimeout(cueReleaseTimer);
  cueReleaseTimer = setTimeout(syncPlayer, CUE_HOLD_MS + 100);
  syncPlayer();
}

/** 只给第一个就绪窗口发送播放状态，切换焦点不会打断声音。 */
export function registerPomodoroAudioHost(contents: WebContents) {
  contents.ipc.on("pomodoro:audio-ready", event => {
    if (event.senderFrame !== contents.mainFrame || hosts.has(contents)) return;
    hosts.add(contents);
    if (hosts.size === 1) syncPlayer();
  });
  const remove = () => {
    const owner = hosts.values().next().value === contents;
    hosts.delete(contents);
    if (owner) syncPlayer();
  };
  contents.on("did-navigate", remove);
  contents.on("render-process-gone", remove);
  contents.once("destroyed", remove);
}
