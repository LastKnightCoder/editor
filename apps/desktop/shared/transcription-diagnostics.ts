import type { LocalTranscriptionEngine } from "./local-transcription";

export interface TranscriptionProcessContext {
  engine: LocalTranscriptionEngine;
  stage: "prepare-audio" | "recognize";
  model?: string;
  device?: string;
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
}
