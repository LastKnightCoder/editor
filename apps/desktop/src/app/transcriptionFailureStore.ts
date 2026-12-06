import { create } from "zustand";
import type { TranscriptionProcessDiagnostics } from "../../shared/transcription-diagnostics";

interface TranscriptionFailure {
  databaseName: string;
  message: string;
  diagnostics?: TranscriptionProcessDiagnostics;
}

export const useTranscriptionFailureStore = create<{
  failure: TranscriptionFailure | null;
  open: (failure: TranscriptionFailure) => void;
  close: () => void;
}>()(set => ({
  failure: null,
  open: failure => set({ failure }),
  close: () => set({ failure: null }),
}));
