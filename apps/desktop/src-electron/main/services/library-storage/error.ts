import type { LibraryStorageErrorCode } from "@/commands/contracts/library-storage";

export class LibraryStorageError extends Error {
  constructor(
    readonly code: LibraryStorageErrorCode,
    message: string
  ) {
    super(message);
    this.name = "LibraryStorageError";
  }
}

export function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
