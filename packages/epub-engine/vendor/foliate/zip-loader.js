import { EPUB_ARCHIVE_LIMITS, validateEpubArchiveEntries, validateEpubEntryBytes } from "../../src/archiveLimits.ts";
import { configure, ZipReader, BlobReader, TextWriter, BlobWriter } from "./vendor/zip.js";

export async function makeZipLoader(file) {
  if (file.size > EPUB_ARCHIVE_LIMITS.maxTotalBytes) throw new Error("EPUB 文件大小超过限制");
  configure({ useWebWorkers: false });
  const reader = new ZipReader(new BlobReader(file));
  const controller = new AbortController();
  try {
    const entries = [];
    let total = 0;
    for await (const entry of reader.getEntriesGenerator()) {
      validateEpubArchiveEntries([entry]);
      total += entry.uncompressedSize;
      if (entries.length >= EPUB_ARCHIVE_LIMITS.maxEntries || total > EPUB_ARCHIVE_LIMITS.maxTotalBytes)
        throw new Error("EPUB 解压大小或资源数量超过限制");
      entries.push(entry);
    }
    const map = new Map(entries.map(entry => [entry.filename, entry]));
    const load = async (name, writer) => {
      const entry = map.get(name);
      if (!entry) return null;
      const output = writer.getData();
      void output.catch(() => {});
      const target = writer.writable.getWriter();
      let bytes = 0;
      const writable = new WritableStream({
        async write(chunk) {
          bytes += chunk.byteLength;
          validateEpubEntryBytes(bytes, entry.uncompressedSize);
          await target.write(chunk);
        },
        close: () => target.close(),
        abort: reason => target.abort(reason),
      });
      try {
        return await entry.getData({ writable, getData: () => output }, { checkSignature: true, signal: controller.signal });
      } catch (error) {
        await target.abort(error).catch(() => {});
        throw error;
      } finally {
        target.releaseLock();
      }
    };
    return {
      entries,
      loadText: name => map.has(name) ? load(name, new TextWriter()) : null,
      loadBlob: (name, type) => map.has(name) ? load(name, new BlobWriter(type)) : null,
      getSize: name => map.get(name)?.uncompressedSize ?? 0,
      close: () => { controller.abort(); return reader.close(); },
    };
  } catch (error) {
    await reader.close();
    throw error;
  }
}
