import type { Descendant } from "slate";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";

export type ImportMetadata = import("@tau/db-schema/content-import").ContentImportMetadata;

export type ImportSourceKind = "files" | "folder" | "zip";

export interface ImportFile {
  readonly path: string;
  readonly size: number;
  readonly version: string;
}

export interface ImportResource {
  readonly path: string;
  readonly fileName: string;
  readonly version: string;
  readonly contentHash?: string;
}

export type ImportDatabaseRow = Record<string, string | number | null | Uint8Array>;

/** Reads and generated resources belong to the selected source session. */
export interface ImportSource {
  readonly name: string;
  readonly kind: ImportSourceKind;
  readonly markers: readonly string[];
  files(signal: AbortSignal): AsyncIterable<ImportFile>;
  read(path: string, signal: AbortSignal): AsyncIterable<Uint8Array>;
  readText(path: string, signal: AbortSignal, maxBytes?: number): Promise<string>;
  /** Entries use session-scoped paths readable through this source; payloads stay lazy. */
  archiveEntries?(path: string, signal: AbortSignal): AsyncIterable<ImportFile>;
  /** Read stored columns from a selected SQLite source, with bounded native pages. */
  databaseRows?(
    path: string,
    table: string,
    columns: readonly string[],
    signal: AbortSignal
  ): AsyncIterable<ImportDatabaseRow>;
  stage(
    fileName: string,
    chunks: AsyncIterable<Uint8Array>,
    signal: AbortSignal
  ): Promise<ImportResource>;
}

export interface ImportProbe {
  readSample?(path: string, signal: AbortSignal): Promise<string>;
  archiveEntries?(path: string, signal: AbortSignal): AsyncIterable<ImportFile>;
  readonly name: string;
  readonly kind: ImportSourceKind;
  readonly markers: readonly string[];
  readonly extensions: ReadonlySet<string>;
  readonly paths: readonly string[];
}

export interface ImportMatch {
  readonly confidence: "certain" | "possible";
  readonly reason?: string;
}

export interface ImportDiagnostic {
  readonly sourceId: string;
  readonly code: string;
  readonly message: string;
  readonly severity: "warning" | "error";
  /** Whether the source entry was omitted, independently of warning severity. */
  readonly skipped?: boolean;
}

export type ImportBody =
  | { readonly markdown: string }
  | { readonly nodes: Descendant[]; readonly contracts?: ContentContractDictionary };

export interface ImportDocument {
  readonly parentSourceId?: string;
  readonly metadata?: ImportMetadata;
  readonly folderName?: string;
  readonly unresolvedLinks?: readonly string[];
  readonly kind: "document";
  readonly sourceId: string;
  readonly title: string;
  readonly folder: readonly string[];
  readonly tags?: readonly string[];
  readonly body: ImportBody;
  readonly resources?: readonly ImportResource[];
  readonly diagnostics?: readonly ImportDiagnostic[];
}

/** Rows are emitted separately so a large CSV does not retain the whole table. */
export type ImportTableItem =
  | {
      readonly kind: "table";
      readonly sourceId: string;
      readonly title: string;
      readonly headers: readonly string[];
    }
  | { readonly kind: "table-row"; readonly sourceId: string; readonly cells: readonly string[] };

export type ImportItem =
  | ImportDocument
  | ImportTableItem
  | ({ readonly kind: "diagnostic" } & ImportDiagnostic);

export interface ImportScanContext {
  readonly signal: AbortSignal;
  progress(done: number, total?: number): void;
}

export interface ImporterDefinition {
  /** Local to the declaring plugin. The host adds its namespace. */
  readonly id: string;
  readonly name: string;
  readonly extensions: readonly string[];
  readonly kinds?: readonly ImportSourceKind[];
  detect(probe: ImportProbe, signal: AbortSignal): ImportMatch | null | Promise<ImportMatch | null>;
  scan(source: ImportSource, context: ImportScanContext): AsyncIterable<ImportItem>;
}

export interface RegisteredImporter {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly extensions: readonly string[];
  readonly signal: AbortSignal;
  readonly definition: ImporterDefinition;
}

export interface ImporterRegistration {
  dispose(): void;
}
