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

export async function runDiarization(
  audioPath: string,
  numSpeakers?: number,
  signal?: AbortSignal
): Promise<SpeakerTurn[]> {
  signal?.throwIfAborted();
  const requestId = crypto.randomUUID();
  const cancel = () => void invoke("speaker-diarization:cancel", requestId).catch(() => undefined);
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const result = await invoke<SpeakerTurn[]>(
      "speaker-diarization:run",
      requestId,
      audioPath,
      numSpeakers
    );
    signal?.throwIfAborted();
    return result;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
