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
  phase?: "running" | "after-exit";
  sampledAt?: string;
  samples?: number;
  devices?: {
    index: number;
    name: string;
    driverVersion: string;
    memoryTotalMiB?: number;
    memoryFreeMiB?: number;
    minimumMemoryFreeMiB?: number;
  }[];
}

export interface TranscriptionRecognitionDiagnostics {
  subtitlesWritten: boolean;
  operationFinished: boolean;
  output: { status: "missing" | "unreadable" | "empty" | "invalid" | "complete"; bytes?: number };
  recovery:
    | "eligible"
    | "unsupported-program"
    | "unsupported-exit"
    | "missing-completion"
    | "invalid-output";
}

export interface TranscriptionWindowsDiagnostics {
  status: "ok" | "unavailable" | "failed";
  errorCode?: string;
  fileVersion?: string;
  dependencies?: { name: string; version?: string }[];
  crashStatus?: "found" | "not-found" | "unavailable";
  crash?: {
    module: string;
    version?: string;
    exceptionCode: string;
    offset?: string;
    fastFailCode?: string;
    recordedAt: string;
  };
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
  pid?: number;
  programVersion?: string;
  lastProgress?: { percent: number; elapsedMs: number };
  output?: {
    stdout: { bytes: number; lines: number; errorLines: number; truncatedLines: number };
    stderr: { bytes: number; lines: number; errorLines: number; truncatedLines: number };
  };
  summary: string[];
  appVersion?: string;
  osRelease?: string;
  failureReason?: TranscriptionFailureReason;
  programIdentity?: { sha256?: string; errorCode?: string };
  gpu?: TranscriptionGpuDiagnostics;
  gpuDuringRun?: TranscriptionGpuDiagnostics;
  recognition?: TranscriptionRecognitionDiagnostics;
  windows?: TranscriptionWindowsDiagnostics;
  previousAttempts?: TranscriptionProcessDiagnostics[];
}
