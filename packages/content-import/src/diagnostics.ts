import type { ImportDiagnostic } from "./types.ts";

export const isSkippedImportDiagnostic = (diagnostic: ImportDiagnostic): boolean =>
  diagnostic.skipped ?? diagnostic.severity === "error";
