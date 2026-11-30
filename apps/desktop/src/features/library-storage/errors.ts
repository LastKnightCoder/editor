import {
  LIBRARY_STORAGE_ERROR_PREFIX,
  type LibraryStorageErrorCode,
} from "@/commands/contracts/library-storage";

export interface LibraryFailure {
  code?: LibraryStorageErrorCode;
  message: string;
}

const CODED = new RegExp(`${LIBRARY_STORAGE_ERROR_PREFIX}:([a-z-]+):`);

/** 还原主进程附在文案前的错误码；其他错误只保留文案。 */
export function libraryFailure(error: unknown): LibraryFailure {
  const message = error instanceof Error ? error.message : String(error);
  const match = CODED.exec(message);
  if (!match) return { message };
  return {
    code: match[1] as LibraryStorageErrorCode,
    message: message.slice(match.index + match[0].length),
  };
}

export const isDialogCancel = (error: unknown) =>
  error instanceof Error && /cancel/i.test(error.message);
