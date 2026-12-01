import { invoke, off, on } from "@/electron";
import type { SpeakerTurn } from "@/components/MediaNote/speakers";

export interface DiarizationStatus {
  supported: boolean;
  installed: boolean;
  bytes: number;
}

export const getDiarizationStatus = (): Promise<DiarizationStatus> =>
  invoke("speaker-diarization:status");

/** 下载说话人模型（分离程序与模型同一个包） */
export async function installDiarization(onProgress?: (received: number, total: number) => void) {
  const listener = (_event: unknown, progress: { received: number; total: number }) =>
    onProgress?.(progress.received, progress.total);
  on("speaker-diarization:progress", listener);
  try {
    await invoke("speaker-diarization:install");
  } finally {
    off("speaker-diarization:progress", listener);
  }
}

export const removeDiarization = (): Promise<void> => invoke("speaker-diarization:remove");

export const runDiarization = (audioPath: string, numSpeakers?: number): Promise<SpeakerTurn[]> =>
  invoke("speaker-diarization:run", crypto.randomUUID(), audioPath, numSpeakers);
