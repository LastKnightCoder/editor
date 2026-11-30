import type { Descendant } from "slate";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import type { CreatedEntity, ImportTarget } from "@tau/content-import";

export interface ImportCreateRequest {
  origin?: import("@tau/db-schema/content-import").ContentImportOrigin;
  runId?: string;
  target: ImportTarget;
  title: string;
  content: Descendant[];
  contracts?: ContentContractDictionary;
  tags: string[];
  projectId?: number;
  parentItemId?: number;
}

export interface ImportObjectReceipt {
  kind: "project" | "project-item" | "article" | "card" | "database";
  sourceId: string;
  id: number;
  createdAt: number;
  contentId?: number;
  documentId?: string;
}

export type ImportDocumentReceipt = CreatedEntity & ImportObjectReceipt & { revision: string };
