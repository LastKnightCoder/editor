import type { LocalTranscriptionEngine } from "./local-transcription";

export interface TranscriptionProcessContext {
  engine: LocalTranscriptionEngine;
  stage: "prepare-audio" | "recognize";
  model?: string;
  device?: string;
  computeType?: string;
  attempt?: number;
  retryOf?: string;
}

export type TranscriptionFailureReason =
  | "cuda-unsupported"
  | "cuda-out-of-memory"
  | "cuda-unavailable";

export interface TranscriptionGpuDiagnostics {
  status: "ok" | "unavailable" | "timeout" | "failed";
  errorCode?: string;
  devices?: {
    index: number;
    name: string;
    driverVersion: string;
    memoryTotalMiB?: number;
    memoryFreeMiB?: number;
  }[];
}

export interface TranscriptionProcessDiagnostics extends TranscriptionProcessContext {
  id: string;
  timestamp: string;
  program: string;
  platform: string;
  arch: string;
  exitCode: number | null;
  signal: string | null;
  processErrorCode?: string;
  elapsedMs: number;
  summary: string[];
  appVersion?: string;
  osRelease?: string;
  failureReason?: TranscriptionFailureReason;
  programIdentity?: { sha256?: string; errorCode?: string };
  gpu?: TranscriptionGpuDiagnostics;
  previousAttempts?: TranscriptionProcessDiagnostics[];
}
