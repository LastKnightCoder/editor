export interface LegacyContentEditCache {
  databaseName?: string;
  proposalFilePath: string;
  beforeMarkdown?: string;
  patches: unknown[];
  feedbackHistory: string[];
}
