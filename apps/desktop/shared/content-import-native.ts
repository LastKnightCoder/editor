import type { ImportFile, ImportItem, ImportResource } from "@tau/content-import";
import type { OnlineImportRequest } from "./content-import-online";

export interface NativeImportInput {
  path: string;
  disk: string;
}
export interface NativeImportWorkerData {
  importer: string;
  inputs: NativeImportInput[];
  outputDirectory: string;
  cancel: SharedArrayBuffer;
  online?: OnlineImportRequest;
}
export type NativeImportMessage =
  | { kind: "item"; sequence: number; item: ImportItem }
  | { kind: "asset"; sequence: number; path: string; fileName: string }
  | { kind: "locate"; sequence: number; paths: string[]; suffixes: string[] }
  | { kind: "progress"; done: number; total: number }
  | { kind: "done" }
  | { kind: "failure"; message: string };
export type NativeImportReply =
  | { kind: "ack"; sequence: number }
  | { kind: "asset"; sequence: number; resource?: ImportResource; error?: string }
  | { kind: "locate"; sequence: number; resource?: ImportResource; error?: string };
export type NativeImportEvent =
  | { kind: "item"; item: ImportItem }
  | { kind: "progress"; done: number; total: number };
export interface NativeImportRequest {
  importer: string;
  files: readonly ImportFile[];
  databases?: readonly string[];
}
