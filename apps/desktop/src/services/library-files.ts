import { bindDatabaseCommands } from "./command-context";
import type { LibraryFileContext } from "@/commands/contracts/library-storage";
import { readLibraryFileContext } from "@/commands/library-storage";
import * as files from "@/commands/file";
import {
  toLibraryResourceReference,
  resolveLibraryResourcePath,
  libraryResourceUrl,
} from "@tau/shared/resource-path";

/** 在任何压缩、网络或磁盘 await 之前捕获本次文件操作的所属库。 */
export async function captureLibraryFiles() {
  const context = await readLibraryFileContext();
  const commands = bindDatabaseCommands(files, context);
  return {
    context,
    commands,
    reference: (filename: string) => toLibraryResourceReference(filename, context.directory),
  };
}

export const localLibraryPath = (reference: string, context: LibraryFileContext) =>
  resolveLibraryResourcePath(reference, context);
export const previewLibraryUrl = (reference: string, context: LibraryFileContext) =>
  libraryResourceUrl(reference, context);
