import { afterEach, expect, it, vi } from "vitest";
import type { PomodoroAudioPlayback } from "@/types/pomodoro";

const bridge = vi.hoisted(() => ({
  receive: undefined as ((event: unknown, state: PomodoroAudioPlayback) => void) | undefined,
}));
vi.mock("@/electron", () => ({
  on: (_name: string, listener: typeof bridge.receive) => {
    bridge.receive = listener;
  },
  off: () => {
    bridge.receive = undefined;
  },
  send: vi.fn(),
}));
vi.mock("@/constants/backgroundSounds", () => ({
  BACKGROUND_SOUND_FILES: { brook: "/brook.mp3", rain: "/rain.mp3" },
}));

import { connectPomodoroAudio } from "../background-audio";

class FakeAudio {
  src = "";
  volume = 1;
  paused = true;
  currentTime = 0;
  duration = 7;
  preload = "";
  onloadedmetadata: (() => void) | null = null;
  ontimeupdate: (() => void) | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  async play() {
    this.paused = false;
  }
  pause() {
    this.paused = true;
  }
  removeAttribute() {
    this.src = "";
  }
  load = vi.fn();
}

function setup() {
  const created: FakeAudio[] = [];
  vi.stubGlobal(
    "Audio",
    vi.fn(function () {
      const audio = new FakeAudio();
      created.push(audio);
      return audio;
    })
  );
  const disconnect = connectPomodoroAudio();
  const update = (
    status: PomodoroAudioPlayback["status"],
    sound: PomodoroAudioPlayback["sound"],
    volume = 25,
    positionMs = 0
  ) => {
    if (!bridge.receive) throw new Error("播放器未注册");
    bridge.receive(null, { status, sound, volume, positionMs, cue: null });
  };
  const playing = () => created.filter(audio => !audio.paused);
  return { created, update, playing, disconnect };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("有会话且选了声音才播放，暂停后可续播，结束后释放音源", () => {
  const { created, update, playing, disconnect } = setup();
  try {
    update(null, "brook");
    update("running", null);
    expect(created).toHaveLength(0);
    update("running", "brook", 25, 9500);
    const [main] = playing();
    main.onloadedmetadata?.();
    expect(main.currentTime).toBe(2.5);
    expect(main.src).toBe("/brook.mp3");
    expect(main.volume).toBe(0.25);
    expect(playing()).toHaveLength(1);
    update("paused", "brook");
    expect(playing()).toHaveLength(0);
    update("running", "rain", 80);
    expect(playing().map(audio => [audio.src, audio.volume])).toEqual([["/rain.mp3", 0.8]]);
    update(null, "rain");
    expect(playing()).toHaveLength(0);
    expect(created.every(audio => audio.src === "")).toBe(true);
  } finally {
    disconnect();
  }
});

// 事故背景：<audio loop> 回到开头时会停顿一下，改为两个元素在循环点交叉淡化
it("快到结尾时另一个元素从头接上，两者交叉淡化后旧的停下", () => {
  vi.useFakeTimers();
  const { update, playing, disconnect } = setup();
  try {
    update("running", "brook", 100);
    const [first] = playing();
    first.currentTime = first.duration - 1;
    first.ontimeupdate?.();
    expect(playing()).toHaveLength(2);
    const second = playing().find(audio => audio !== first);
    if (!second) throw new Error("没有接上第二个元素");
    expect(second.currentTime).toBe(0);
    expect(second.src).toBe("/brook.mp3");
    // 交接中途两者都在响，音量此消彼长
    second.currentTime = 0.75;
    vi.advanceTimersByTime(50);
    expect(second.volume).toBeGreaterThan(0);
    expect(first.volume).toBeGreaterThan(0);
    expect(first.volume + second.volume).toBeGreaterThan(1);
    second.currentTime = 2;
    vi.advanceTimersByTime(50);
    expect(playing()).toEqual([second]);
    expect(second.volume).toBe(1);
  } finally {
    disconnect();
  }
});
