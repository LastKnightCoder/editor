import type { ParsedMarkdownContent } from "./content-execution";

export const MAX_READER_CHARS = 4_000_000;

export interface VLResourceDocumentRequest {
  requestId: string;
  projectId: number;
  mainDbName: string;
  resourceId: number;
}

export type VLResourceDocumentResult =
  | ({ success: true; source: string; truncated: boolean } & ParsedMarkdownContent)
  | { success: false; error: string };
