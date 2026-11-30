/**
 * 番茄阶段提示音：Web Audio 现场合成的短音，不依赖音频文件；桌面与手机共用。
 * 每种声音一个合成函数；times 次之间间隔 CUE_GAP_MS。
 */

export type PomodoroCueVoice = "woodblock" | "chime" | "bell" | "drop" | "tap";

/** 一次提示音：声音、音量（0–100）与响几下 */
export interface PomodoroCue {
  sound: PomodoroCueVoice;
  volume: number;
  times: number;
}

type CueSound = PomodoroCueVoice;

interface Voice {
  /** 尾音长度（秒），用于收尾与背景音恢复 */
  tail: number;
  play(ctx: AudioContext, out: AudioNode, start: number): void;
}

/** 正弦分量：瞬起、指数衰减 */
function tone(
  ctx: AudioContext,
  out: AudioNode,
  start: number,
  { freq, gain, decay }: { freq: number; gain: number; decay: number }
) {
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, start);
  env.gain.setValueAtTime(0.0001, start);
  env.gain.exponentialRampToValueAtTime(gain, start + 0.005);
  env.gain.exponentialRampToValueAtTime(0.0001, start + decay);
  osc.connect(env).connect(out);
  osc.start(start);
  osc.stop(start + decay + 0.05);
  return osc;
}

let noise: AudioBuffer | undefined;
function noiseBuffer(ctx: AudioContext) {
  if (noise && noise.sampleRate === ctx.sampleRate) return noise;
  noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.2), ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return noise;
}

const VOICES: Record<CueSound, Voice> = {
  woodblock: {
    tail: 0.12,
    play(ctx, out, start) {
      tone(ctx, out, start, { freq: 820, gain: 1, decay: 0.12 });
      tone(ctx, out, start, { freq: 1640, gain: 0.35, decay: 0.06 });
    },
  },
  chime: {
    tail: 1.6,
    play(ctx, out, start) {
      tone(ctx, out, start, { freq: 1318.5, gain: 0.8, decay: 1.6 });
      tone(ctx, out, start, { freq: 1975.5, gain: 0.35, decay: 1.1 });
      tone(ctx, out, start, { freq: 2637, gain: 0.18, decay: 0.7 });
    },
  },
  bell: {
    tail: 2.2,
    play(ctx, out, start) {
      tone(ctx, out, start, { freq: 523.25, gain: 0.9, decay: 2.2 });
      tone(ctx, out, start, { freq: 1046.5, gain: 0.4, decay: 1.4 });
      tone(ctx, out, start, { freq: 1568, gain: 0.2, decay: 0.9 });
    },
  },
  // 水滴「嘀嗒」：极短的正弦，音高在 20ms 内从低急升到高，一出声就收；
  // 再叠一个更弱、稍高的回声，模拟水面二次振动
  drop: {
    tail: 0.14,
    play(ctx, out, start) {
      const plip = (at: number, from: number, to: number, peak: number, decay: number) => {
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(from, at);
        osc.frequency.exponentialRampToValueAtTime(to, at + 0.02);
        env.gain.setValueAtTime(0.0001, at);
        env.gain.exponentialRampToValueAtTime(peak, at + 0.003);
        env.gain.exponentialRampToValueAtTime(0.0001, at + decay);
        osc.connect(env).connect(out);
        osc.start(at);
        osc.stop(at + decay + 0.02);
      };
      plip(start, 700, 2100, 1, 0.07);
      plip(start + 0.06, 900, 2600, 0.25, 0.05);
    },
  },
  // 指节轻敲桌面：带通噪声的瞬态给出「嗒」，低频短正弦给一点木头的实感
  tap: {
    tail: 0.06,
    play(ctx, out, start) {
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer(ctx);
      const band = ctx.createBiquadFilter();
      band.type = "bandpass";
      band.frequency.value = 2200;
      band.Q.value = 1.2;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, start);
      env.gain.exponentialRampToValueAtTime(1.4, start + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0001, start + 0.035);
      src.connect(band).connect(env).connect(out);
      src.start(start);
      src.stop(start + 0.06);
      tone(ctx, out, start, { freq: 190, gain: 0.6, decay: 0.05 });
    },
  },
};

/** 两下之间的间隔 */
export const CUE_GAP_MS = 420;

/** 整段提示音时长（含尾音），播放端据此恢复背景音音量 */
export function cueDurationMs(cue: Pick<PomodoroCue, "sound" | "times">): number {
  return (cue.times - 1) * CUE_GAP_MS + VOICES[cue.sound].tail * 1000;
}

let context: AudioContext | undefined;

function audioContext(): AudioContext {
  context ??= new AudioContext();
  if (context.state === "suspended") void context.resume();
  return context;
}

/**
 * 在用户手势里先建好并唤醒音频上下文：移动端 WebView 只允许手势内启动音频，
 * 之后到点时由计时器触发的提示音才能出声。
 */
export function primeCueAudio(): void {
  try {
    audioContext();
  } catch {
    // 环境不支持 Web Audio 时提示音静默，交给系统通知
  }
}

export function playCue(cue: PomodoroCue): void {
  const ctx = audioContext();
  const master = ctx.createGain();
  master.gain.value = (cue.volume / 100) * 0.6;
  master.connect(ctx.destination);
  const voice = VOICES[cue.sound];
  for (let i = 0; i < cue.times; i++)
    voice.play(ctx, master, ctx.currentTime + 0.02 + (i * CUE_GAP_MS) / 1000);
}
