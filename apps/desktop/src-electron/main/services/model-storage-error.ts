import type { ModelStorageErrorCode } from "@/commands/contracts/model-storage";

export class ModelStorageError extends Error {
  constructor(
    public readonly code: ModelStorageErrorCode,
    message: string
  ) {
    super(message);
    this.name = "ModelStorageError";
  }
}

export function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
