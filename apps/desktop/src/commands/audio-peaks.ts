import { invoke } from "@/electron";

export interface AudioPeaks {
  /** 归一化峰值（0 - 1），每个对应 0.25 秒 */
  peaks: number[];
  durationMs: number;
}

/** 本地音频文件的波形峰值；取不到时为 null */
export const getAudioPeaks = (filePath: string): Promise<AudioPeaks | null> =>
  invoke("audio-peaks:get", filePath);
