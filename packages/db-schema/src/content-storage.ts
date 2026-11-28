export const INLINE_CONTENT_STORAGE_VERSION = 4;
export const BLOCK_CONTENT_STORAGE_VERSION = 5;

export function isSupportedContentStorageVersion(version: unknown): boolean {
  return version === INLINE_CONTENT_STORAGE_VERSION || version === BLOCK_CONTENT_STORAGE_VERSION;
}
