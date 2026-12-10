export const EPUB_ARCHIVE_LIMITS = {
  maxEntries: 10_000,
  maxEntryBytes: 16 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
};

export function validateEpubArchiveEntries(
  entries: Iterable<{ filename: string; uncompressedSize: number }>,
  limits = EPUB_ARCHIVE_LIMITS
): void {
  let count = 0;
  let total = 0;
  for (const entry of entries) {
    const path = entry.filename.replace(/\\/g, "/");
    if (/^(?:\/|[a-z]:)/i.test(path) || path.split("/").includes("..")) {
      throw new Error("EPUB 包含不安全的资源路径");
    }
    const size = entry.uncompressedSize;
    total += size;
    if (
      ++count > limits.maxEntries ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > limits.maxEntryBytes ||
      total > limits.maxTotalBytes
    ) {
      throw new Error("EPUB 解压大小或资源数量超过限制");
    }
  }
}

export function validateEpubEntryBytes(bytes: number, declaredSize: number): void {
  if (bytes > declaredSize || bytes > EPUB_ARCHIVE_LIMITS.maxEntryBytes) {
    throw new Error("EPUB 资源解压大小超过限制");
  }
}
