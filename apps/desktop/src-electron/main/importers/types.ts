import type { ImportItem, ImportResource } from "@tau/content-import";
import type { NativeImportInput } from "../../../shared/content-import-native";
import type { OnlineImportRequest } from "../../../shared/content-import-online";

export interface NativeImportContext {
  readonly inputs: readonly NativeImportInput[];
  readonly outputDirectory: string;
  readonly online?: OnlineImportRequest;
  checkpoint(): void;
  emit(item: ImportItem): Promise<void>;
  stage(path: string, fileName: string): Promise<ImportResource>;
  locate(
    paths: readonly string[],
    suffixes?: readonly string[]
  ): Promise<ImportResource | undefined>;
  progress(done: number, total: number): void;
}
export interface NativeImporter {
  readonly id: string;
  run(context: NativeImportContext): Promise<void>;
}
